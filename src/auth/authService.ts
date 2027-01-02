import { createHash, randomBytes } from 'node:crypto';
import { LoginUnavailableError } from '../errors.js';
import type { AccountRepository, Provider, User } from './accountRepository.js';
import type { AppleRevoke } from './appleRevoke.js';
import type { IdTokenLogin, IdTokenProfile } from './idTokenLogin.js';
import type { KakaoLogin } from './kakaoLogin.js';
import { PROVIDER_LABEL } from './socialLogin.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 마지막으로 쓴 뒤 30일이 지나면 다시 로그인 */
export const SESSION_DAYS = 30;

/** 토큰은 256비트 무작위 값이라, 느린 암호 해시 없이 SHA-256 으로 충분함 */
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** 설정하지 않은 로그인은 null (그 버튼만 503) */
export interface SocialLogins {
  kakao?: KakaoLogin | null;
  google?: IdTokenLogin | null;
  apple?: IdTokenLogin | null;
  /** 탈퇴 때 Apple 연결 끊기. 키가 없으면 null (우리 데이터만 지움) */
  appleRevoke?: AppleRevoke | null;
}

/** 탈퇴 때 앱이 같이 보내는 값 (연결 끊기용, 모두 선택) */
export interface WithdrawOptions {
  kakaoAccessToken?: string;
  /** 탈퇴 직전에 Apple 에서 새로 받은 authorizationCode */
  appleAuthorizationCode?: string;
}

export class AuthService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly logins: SocialLogins,
    private readonly now: () => number = Date.now,
  ) {}

  /** name: 애플은 이름을 토큰에 넣지 않고 첫 로그인 때 앱에만 줘서, 앱이 따로 보내 줌 */
  async login(provider: Provider, socialToken: string, opts: { guestId?: string; name?: string } = {}) {
    const p = await this.verify(provider, socialToken);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.expiry();
    const { user, created } = await this.accounts.signIn({
      provider,
      providerUserId: p.providerUserId,
      nickname: p.nickname ?? opts.name ?? null,
      email: p.email,
      tokenHash: hash(token),
      expiresAt,
      guestId: opts.guestId,
    });
    return { token, expiresAt: expiresAt.toISOString(), isNewUser: created, user };
  }

  /** 우리 서버 토큰의 주인. 틀리거나 만료됐으면 null */
  async authenticate(token: string): Promise<User | null> {
    const h = hash(token);
    const s = await this.accounts.findSession(h, new Date(this.now()));
    if (!s) return null;
    // 계속 쓰는 사람은 로그아웃되지 않게 늘려 줌 (매 요청마다 DB 에 쓰지 않도록 하루에 한 번만)
    if (s.expiresAt.getTime() - this.now() < (SESSION_DAYS - 1) * DAY_MS) await this.accounts.extendSession(h, this.expiry());
    return s.user;
  }

  async logout(token: string): Promise<void> {
    await this.accounts.removeSession(hash(token));
  }

  /** 회원 탈퇴. 카카오·Apple 연결 끊기에 실패해도 우리 데이터는 반드시 지움 */
  async withdraw(user: User, opts: WithdrawOptions = {}): Promise<{ kakaoUnlinked: boolean; appleUnlinked: boolean }> {
    await this.accounts.removeUser(user.id);
    const { kakao, appleRevoke } = this.logins;
    const unlink = async (name: string, run: () => Promise<boolean>) => {
      try {
        return await run();
      } catch (e) {
        console.warn(`[${name}] 연결 끊기 실패:`, (e as Error).message);
        return false;
      }
    };
    const { kakaoAccessToken: kt, appleAuthorizationCode: code } = opts;
    return {
      kakaoUnlinked: user.provider === 'kakao' && kt && kakao ? await unlink('kakao', () => kakao.unlink(kt, user.providerUserId)) : false,
      appleUnlinked:
        user.provider === 'apple' && code && appleRevoke ? await unlink('apple', () => appleRevoke.revoke(code, user.providerUserId)) : false,
    };
  }

  private async verify(provider: Provider, socialToken: string): Promise<IdTokenProfile> {
    if (provider === 'kakao') {
      if (!this.logins.kakao) throw new LoginUnavailableError('카카오');
      const { kakaoId, ...rest } = await this.logins.kakao.verify(socialToken);
      return { providerUserId: kakaoId, ...rest };
    }
    const client = this.logins[provider];
    if (!client) throw new LoginUnavailableError(PROVIDER_LABEL[provider]);
    return client.verify(socialToken);
  }

  private expiry() {
    return new Date(this.now() + SESSION_DAYS * DAY_MS);
  }
}
