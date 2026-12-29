import { z } from 'zod';
import type { FetchLike } from '../kakao/kakaoLocalClient.js';
import { InvalidSocialTokenError, SocialLoginUnavailableError } from './socialLogin.js';

/** 카카오가 "이 토큰은 가짜거나 만료됐다"고 했거나, 우리 앱에서 받은 토큰이 아닐 때 → 401 */
export class InvalidKakaoTokenError extends InvalidSocialTokenError {
  constructor(message: string) {
    super('kakao', message);
  }
}
/** 카카오에 물어볼 수 없을 때 (연결 실패·일시 장애) → 503 */
export class KakaoLoginUnavailableError extends SocialLoginUnavailableError {
  constructor(message: string) {
    super('kakao', message);
  }
}

export interface KakaoProfile {
  kakaoId: string;
  nickname: string | null; // 동의 안 했으면 null
  email: string | null; // 동의 안 했거나 확인되지 않은 이메일이면 null
}

export interface KakaoLogin {
  /** 토큰을 카카오에 확인하고 회원 정보를 가져옴 */
  verify(accessToken: string): Promise<KakaoProfile>;
  /** 카카오 연결 끊기 (회원 탈퇴). 토큰 주인이 kakaoId 와 다르면 아무것도 안 하고 false */
  unlink(accessToken: string, kakaoId: string): Promise<boolean>;
}

const BASE_URL = 'https://kapi.kakao.com';
const tokenInfoSchema = z.object({ id: z.number().int().positive(), app_id: z.number().int() });
const profileSchema = z.object({
  id: z.number().int().positive(),
  kakao_account: z
    .object({
      profile: z.object({ nickname: z.string().optional() }).optional(),
      email: z.string().optional(),
      is_email_valid: z.boolean().optional(),
      is_email_verified: z.boolean().optional(),
    })
    .optional(),
});

/**
 * 카카오 로그인 확인
 * 문서: https://developers.kakao.com/docs/latest/ko/kakaologin/rest-api
 *
 * 꼭 app_id 를 비교해야 합니다. 비교하지 않으면 다른 앱이 받은 토큰으로도 우리 서비스에 그 사람으로 로그인할 수 있습니다.
 */
export class KakaoLoginClient implements KakaoLogin {
  constructor(
    private readonly appId: number,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly timeoutMs = 5000,
  ) {}

  async verify(accessToken: string): Promise<KakaoProfile> {
    const kakaoId = await this.ownerOf(accessToken);
    const me = profileSchema.safeParse(await this.call('GET', '/v2/user/me', accessToken));
    if (!me.success || me.data.id !== kakaoId) throw new KakaoLoginUnavailableError('회원 정보 응답이 예상과 달라요.');
    const account = me.data.kakao_account;
    const emailOk = account?.is_email_valid === true && account.is_email_verified === true;
    return {
      kakaoId: String(kakaoId),
      nickname: account?.profile?.nickname?.trim().slice(0, 50) || null,
      email: emailOk ? (account?.email ?? null) : null,
    };
  }

  async unlink(accessToken: string, kakaoId: string): Promise<boolean> {
    if (String(await this.ownerOf(accessToken)) !== kakaoId) return false;
    await this.call('POST', '/v1/user/unlink', accessToken);
    return true;
  }

  /** 우리 앱에서 받은 유효한 토큰이면 주인의 회원번호 */
  private async ownerOf(accessToken: string): Promise<number> {
    const info = tokenInfoSchema.safeParse(await this.call('GET', '/v1/user/access_token_info', accessToken));
    if (!info.success) throw new KakaoLoginUnavailableError('토큰 정보 응답이 예상과 달라요.');
    if (info.data.app_id !== this.appId) throw new InvalidKakaoTokenError('다른 앱의 토큰이에요.');
    return info.data.id;
  }

  private async call(method: 'GET' | 'POST', path: string, accessToken: string): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(BASE_URL + path, {
        method,
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new KakaoLoginUnavailableError('카카오에 연결하지 못했어요.');
    }
    const body: unknown = await res.json().catch(() => null);
    if (res.ok) return body;
    if (res.status === 401) throw new InvalidKakaoTokenError('유효하지 않은 카카오 토큰이에요.');
    throw new KakaoLoginUnavailableError(`카카오 오류 HTTP ${res.status}`);
  }
}
