import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { InvalidSocialTokenError, SocialLoginUnavailableError } from './socialLogin.js';

export interface IdTokenProfile {
  providerUserId: string;
  nickname: string | null;
  email: string | null;
}

export interface IdTokenLogin {
  /** 앱이 받은 ID 토큰(JWT)을 확인하고 회원 정보를 꺼냄 */
  verify(idToken: string): Promise<IdTokenProfile>;
}

const SETTINGS = {
  // https://developers.google.com/identity/sign-in/android/backend-auth
  google: { issuer: ['https://accounts.google.com', 'accounts.google.com'], keys: 'https://www.googleapis.com/oauth2/v3/certs' },
  // https://developer.apple.com/documentation/signinwithapple/verifying-a-user
  apple: { issuer: ['https://appleid.apple.com'], keys: 'https://appleid.apple.com/auth/keys' },
};

/** 토큰이 아니라 공개키를 받아오는 쪽의 문제 (사용자가 다시 로그인해도 해결되지 않음) */
const isKeyServerProblem = (e: unknown) =>
  !(e instanceof errors.JOSEError) ||
  e instanceof errors.JWKSTimeout ||
  e instanceof errors.JWKSInvalid ||
  e.code === 'ERR_JOSE_GENERIC';

/**
 * Google·Apple 로그인 확인. 둘 다 서명된 ID 토큰을 주므로 방법이 같음:
 * 회사의 공개키로 서명을 확인하고, 발급한 곳(iss)·우리 앱(aud)·만료(exp)를 확인
 *
 * 꼭 aud 를 비교해야 합니다. 비교하지 않으면 다른 앱이 받은 토큰으로도 우리 서비스에 그 사람으로 로그인할 수 있습니다.
 */
export class IdTokenLoginClient implements IdTokenLogin {
  private readonly keys: JWTVerifyGetKey;

  constructor(
    private readonly provider: 'google' | 'apple',
    /** 우리 앱의 클라이언트 ID 들 (iOS·안드로이드·웹이 서로 다를 수 있음) */
    private readonly clientIds: string[],
    keys?: JWTVerifyGetKey,
  ) {
    if (clientIds.length === 0) throw new Error(`${provider} 클라이언트 ID 가 없어요.`);
    this.keys = keys ?? createRemoteJWKSet(new URL(SETTINGS[provider].keys)); // 공개키는 jose 가 잠시 기억해 둠
  }

  async verify(idToken: string): Promise<IdTokenProfile> {
    let p: JWTPayload;
    try {
      ({ payload: p } = await jwtVerify(idToken, this.keys, {
        issuer: SETTINGS[this.provider].issuer,
        audience: this.clientIds,
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['sub', 'exp'],
      }));
    } catch (e) {
      if (isKeyServerProblem(e)) throw new SocialLoginUnavailableError(this.provider, (e as Error).message);
      throw new InvalidSocialTokenError(this.provider, (e as Error).message);
    }
    if (typeof p.sub !== 'string' || !p.sub) throw new InvalidSocialTokenError(this.provider, 'sub 가 비어 있어요.');
    const verified = p.email_verified === true || p.email_verified === 'true'; // 애플은 글자 "true" 로 줄 때가 있음
    return {
      providerUserId: p.sub,
      nickname: typeof p.name === 'string' ? p.name.trim().slice(0, 50) || null : null, // 애플 토큰에는 이름이 없음
      email: verified && typeof p.email === 'string' ? p.email : null,
    };
  }
}
