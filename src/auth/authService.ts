import { createHash, randomBytes } from 'node:crypto';
import type { AccountRepository, User } from './accountRepository.js';
import type { KakaoLogin } from './kakaoLogin.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 마지막으로 쓴 뒤 30일이 지나면 다시 로그인 */
export const SESSION_DAYS = 30;

/** 토큰은 256비트 무작위 값이라, 느린 암호 해시 없이 SHA-256 으로 충분함 */
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export class AuthService {
  constructor(
    private readonly accounts: AccountRepository,
    private readonly kakao: KakaoLogin,
    private readonly now: () => number = Date.now,
  ) {}

  async loginWithKakao(accessToken: string, guestId?: string) {
    const p = await this.kakao.verify(accessToken);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = this.expiry();
    const { user, created } = await this.accounts.signIn({
      provider: 'kakao',
      providerUserId: p.kakaoId,
      nickname: p.nickname,
      email: p.email,
      tokenHash: hash(token),
      expiresAt,
      guestId,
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

  /** 회원 탈퇴. 카카오 연결 끊기에 실패해도 우리 데이터는 반드시 지움 */
  async withdraw(user: User, kakaoAccessToken?: string): Promise<{ kakaoUnlinked: boolean }> {
    await this.accounts.removeUser(user.id);
    if (!kakaoAccessToken) return { kakaoUnlinked: false };
    try {
      return { kakaoUnlinked: await this.kakao.unlink(kakaoAccessToken, user.providerUserId) };
    } catch (e) {
      console.warn('[kakao] 연결 끊기 실패:', (e as Error).message);
      return { kakaoUnlinked: false };
    }
  }

  private expiry() {
    return new Date(this.now() + SESSION_DAYS * DAY_MS);
  }
}
