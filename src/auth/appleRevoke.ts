import { decodeJwt, importPKCS8, SignJWT, type CryptoKey } from 'jose';
import { z } from 'zod';
import type { FetchLike } from '../kakao/kakaoLocalClient.js';

export interface AppleRevoke {
  /**
   * 회원 탈퇴 때 Apple 연결 끊기. 앱이 탈퇴 직전에 Apple 에서 새로 받은 authorizationCode 를 씀
   * - 코드가 만료·재사용됐거나 다른 사람의 코드면 아무것도 끊지 않고 false
   * - Apple 에 연결할 수 없거나 우리 키 설정이 틀렸으면 예외
   */
  revoke(authorizationCode: string, appleUserId: string): Promise<boolean>;
}

export interface AppleRevokeConfig {
  /** 애플 개발자 계정의 Team ID (10자리) */
  teamId: string;
  /** Sign in with Apple 용으로 만든 키의 Key ID (10자리) */
  keyId: string;
  /** 그 키의 .p8 파일 내용 (-----BEGIN PRIVATE KEY----- 로 시작) */
  privateKey: string;
  /** 코드를 받은 앱의 Bundle ID. 코드가 이 앱에서 나온 것이어야 함 */
  clientId: string;
}

const BASE_URL = 'https://appleid.apple.com';
/** client secret 은 한 번 쓰고 버리므로 짧게 (Apple 허용 최대는 6개월) */
const SECRET_SECONDS = 5 * 60;

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1),
});
const errorSchema = z.object({ error: z.string() });

/** 같은 키로 계속 쓰이므로 한 번만 읽어 둠 */
const keyCache = new Map<string, Promise<CryptoKey>>();

/**
 * Apple 연결 끊기 (Sign in with Apple REST API)
 * 1) client secret(JWT, ES256) 만들기
 * 2) POST /auth/token 으로 authorizationCode 를 토큰으로 교환
 * 3) 받은 id_token 의 sub 가 탈퇴하는 회원인지 확인 (다른 사람의 코드로 남의 연결을 끊지 못하게)
 * 4) POST /auth/revoke
 * 문서: https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens
 *
 * 코드·토큰·비밀키는 오류 메시지에 넣지 않음 (로그에 남지 않게)
 */
export class AppleRevokeClient implements AppleRevoke {
  constructor(
    private readonly cfg: AppleRevokeConfig,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly timeoutMs = 5000,
    private readonly now: () => number = Date.now,
  ) {
    for (const k of ['teamId', 'keyId', 'privateKey', 'clientId'] as const) {
      if (!cfg[k]) throw new Error(`Apple 연결 끊기 설정의 ${k} 가 비어 있어요.`);
    }
  }

  async revoke(authorizationCode: string, appleUserId: string): Promise<boolean> {
    const secret = await this.clientSecret();
    const res = await this.post('/auth/token', {
      client_id: this.cfg.clientId,
      client_secret: secret,
      code: authorizationCode,
      grant_type: 'authorization_code',
    });
    if (res.status === 400 && (await errorCode(res)) === 'invalid_grant') return false; // 만료·재사용·다른 앱의 코드
    if (!res.ok) throw new Error(`Apple 토큰 교환 실패 HTTP ${res.status} ${(await errorCode(res)) ?? ''}`.trim());

    const tokens = tokenSchema.safeParse(await res.json().catch(() => null));
    if (!tokens.success) throw new Error('Apple 토큰 교환 응답이 예상과 달라요.');
    // Apple 서버에서 TLS 로 직접 받은 토큰이라 서명 확인 없이 내용만 읽음 (OpenID Connect 허용 범위)
    let sub: unknown;
    try {
      sub = decodeJwt(tokens.data.id_token).sub;
    } catch {
      throw new Error('Apple id_token 을 읽을 수 없어요.');
    }
    if (sub !== appleUserId) return false;

    const token = tokens.data.refresh_token ?? tokens.data.access_token;
    const hint = tokens.data.refresh_token ? 'refresh_token' : 'access_token';
    const done = await this.post('/auth/revoke', { client_id: this.cfg.clientId, client_secret: secret, token, token_type_hint: hint });
    if (!done.ok) throw new Error(`Apple 연결 끊기 실패 HTTP ${done.status} ${(await errorCode(done)) ?? ''}`.trim());
    return true;
  }

  /** https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret */
  private async clientSecret(): Promise<string> {
    const pem = this.cfg.privateKey.replace(/\\n/g, '\n'); // .env 한 줄에 넣을 때 \n 으로 적어도 됨
    let key = keyCache.get(pem);
    if (!key) {
      key = importPKCS8(pem, 'ES256');
      keyCache.set(pem, key);
      key.catch(() => keyCache.delete(pem));
    }
    let signingKey: CryptoKey;
    try {
      signingKey = await key;
    } catch {
      throw new Error('APPLE_PRIVATE_KEY 를 읽을 수 없어요 (.p8 파일 내용을 그대로 넣어 주세요).');
    }
    const iat = Math.floor(this.now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: this.cfg.keyId })
      .setIssuer(this.cfg.teamId)
      .setSubject(this.cfg.clientId)
      .setAudience(BASE_URL)
      .setIssuedAt(iat)
      .setExpirationTime(iat + SECRET_SECONDS)
      .sign(signingKey);
  }

  private async post(path: string, form: Record<string, string>): Promise<Response> {
    try {
      return await this.fetchImpl(BASE_URL + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error(`Apple(${path})에 연결하지 못했어요.`);
    }
  }
}

/** Apple 오류 응답의 error 값 (invalid_grant, invalid_client …). 없으면 null */
async function errorCode(res: Response): Promise<string | null> {
  const body = errorSchema.safeParse(await res.clone().json().catch(() => null));
  return body.success ? body.data.error.slice(0, 40) : null;
}
