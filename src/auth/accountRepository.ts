import { randomUUID } from 'node:crypto';

export type Provider = 'kakao'; // 애플 로그인을 만들면 'apple' 추가

export interface User {
  /** 'user:…' — X-User-Id 로는 보낼 수 없는 글자(:)를 넣어서, 임시 ID 로 회원인 척할 수 없게 함 */
  id: string;
  provider: Provider;
  providerUserId: string;
  nickname: string | null;
  email: string | null;
  createdAt: string;
}

export interface SignIn {
  provider: Provider;
  providerUserId: string;
  nickname: string | null;
  email: string | null;
  /** 토큰 원문이 아니라 해시만 저장 (DB 가 새어 나가도 로그인할 수 없게) */
  tokenHash: string;
  expiresAt: Date;
  /** 로그인 전에 쓰던 임시 ID. 있으면 그 데이터를 계정으로 옮김 */
  guestId?: string;
}

/** 회원·로그인 상태 저장소 */
export interface AccountRepository {
  /** 회원을 찾거나 만들고, 임시 데이터를 옮기고, 로그인 상태를 저장 */
  signIn(input: SignIn): Promise<{ user: User; created: boolean }>;
  /** 유효한 로그인이면 회원 정보. 만료됐거나 없으면 null */
  findSession(tokenHash: string, now: Date): Promise<{ user: User; expiresAt: Date } | null>;
  extendSession(tokenHash: string, expiresAt: Date): Promise<void>;
  removeSession(tokenHash: string): Promise<void>;
  /** 회원 탈퇴: 회원·로그인 상태·장바구니·설정·취향·저장한 코스를 모두 삭제 */
  removeUser(userId: string): Promise<void>;
}

export const newUserId = () => `user:${randomUUID()}`;

/** 메모리 저장소들이 사용자 데이터를 옮기고 지울 수 있게 하는 공통 모양 */
export interface UserData {
  /**
   * from 의 데이터를 to 로 옮김.
   * 계정에 이미 있으면 계정 것을 그대로 두고 옮기지 않음 (저장한 코스만 합침)
   */
  moveUser(from: string, to: string): void;
  clearUser(userId: string): void;
}

/** DB 없이 돌려볼 때 쓰는 메모리 저장소 */
export class InMemoryAccountRepository implements AccountRepository {
  private readonly users = new Map<string, User>(); // 'kakao:123' → 회원
  private readonly sessions = new Map<string, { userKey: string; expiresAt: Date }>();

  constructor(private readonly data: UserData[] = []) {}

  async signIn(s: SignIn) {
    const key = `${s.provider}:${s.providerUserId}`;
    const before = this.users.get(key);
    const user: User = {
      id: before?.id ?? newUserId(),
      provider: s.provider,
      providerUserId: s.providerUserId,
      nickname: s.nickname ?? before?.nickname ?? null,
      email: s.email ?? before?.email ?? null,
      createdAt: before?.createdAt ?? new Date().toISOString(),
    };
    this.users.set(key, user);
    if (s.guestId) for (const d of this.data) d.moveUser(s.guestId, user.id);
    this.sessions.set(s.tokenHash, { userKey: key, expiresAt: s.expiresAt });
    return { user: { ...user }, created: !before };
  }

  async findSession(tokenHash: string, now: Date) {
    const s = this.sessions.get(tokenHash);
    const user = s && this.users.get(s.userKey);
    if (!s || !user || s.expiresAt <= now) return null;
    return { user: { ...user }, expiresAt: s.expiresAt };
  }

  async extendSession(tokenHash: string, expiresAt: Date) {
    const s = this.sessions.get(tokenHash);
    if (s) s.expiresAt = expiresAt;
  }

  async removeSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }

  async removeUser(userId: string) {
    for (const [key, u] of this.users) {
      if (u.id !== userId) continue;
      this.users.delete(key);
      for (const [hash, s] of this.sessions) if (s.userKey === key) this.sessions.delete(hash);
    }
    for (const d of this.data) d.clearUser(userId);
  }
}
