import type pg from 'pg';
import { SAVED_MAX } from '../saved/savedCourseRepository.js';
import { newUserId, type AccountRepository, type Provider, type SignIn, type User } from './accountRepository.js';

interface Row {
  id: string;
  provider: Provider;
  provider_user_id: string;
  nickname: string | null;
  email: string | null;
  created_at: Date;
}

const toUser = (r: Row): User => ({
  id: r.id,
  provider: r.provider,
  providerUserId: r.provider_user_id,
  nickname: r.nickname,
  email: r.email,
  createdAt: r.created_at.toISOString(),
});

/** 사용자 데이터가 들어 있는 테이블. 새 테이블을 만들면 여기에도 추가해야 탈퇴할 때 지워집니다. */
export const USER_DATA_TABLES = ['cart_items', 'cart_settings', 'user_tastes', 'saved_courses'] as const;

export class PostgresAccountRepository implements AccountRepository {
  constructor(private readonly pool: pg.Pool) {}

  async signIn(s: SignIn) {
    return this.tx(async (c) => {
      // 같은 사람이 동시에 로그인해도 회원은 하나만 생김 (UNIQUE + ON CONFLICT)
      const id = newUserId();
      const { rows } = await c.query<Row>(
        `INSERT INTO users (id, provider, provider_user_id, nickname, email)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (provider, provider_user_id) DO UPDATE SET
           nickname = COALESCE(EXCLUDED.nickname, users.nickname),
           email = COALESCE(EXCLUDED.email, users.email)
         RETURNING id, provider, provider_user_id, nickname, email, created_at`,
        [id, s.provider, s.providerUserId, s.nickname, s.email],
      );
      const user = toUser(rows[0]!);
      if (s.guestId) await this.moveGuest(c, s.guestId, user.id);
      await c.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [user.id]);
      await c.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [
        s.tokenHash,
        user.id,
        s.expiresAt,
      ]);
      return { user, created: user.id === id };
    });
  }

  async findSession(tokenHash: string, now: Date) {
    const { rows } = await this.pool.query<Row & { expires_at: Date }>(
      `SELECT u.id, u.provider, u.provider_user_id, u.nickname, u.email, u.created_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > $2`,
      [tokenHash, now],
    );
    return rows[0] ? { user: toUser(rows[0]), expiresAt: rows[0].expires_at } : null;
  }

  async extendSession(tokenHash: string, expiresAt: Date) {
    await this.pool.query('UPDATE sessions SET expires_at = $2 WHERE token_hash = $1', [tokenHash, expiresAt]);
  }

  async removeSession(tokenHash: string) {
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async removeUser(userId: string) {
    await this.tx(async (c) => {
      for (const table of USER_DATA_TABLES) await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
      await c.query('DELETE FROM users WHERE id = $1', [userId]); // sessions 는 함께 지워짐 (ON DELETE CASCADE)
    });
  }

  /** 계정에 이미 있으면 계정 것을 그대로 두고 옮기지 않음 (저장한 코스만 합침) */
  private async moveGuest(c: pg.PoolClient, from: string, to: string) {
    // 장바구니·저장 코스 저장소와 같은 잠금을 써서, 옮기는 동안 개수 제한이 깨지지 않게 함
    for (const key of [from, to, `saved:${from}`, `saved:${to}`].sort()) {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
    }
    for (const table of ['cart_items', 'cart_settings', 'user_tastes'] as const) {
      await c.query(
        `UPDATE ${table} SET user_id = $2
         WHERE user_id = $1 AND NOT EXISTS (SELECT 1 FROM ${table} WHERE user_id = $2)`,
        [from, to],
      );
    }
    await c.query(
      `UPDATE saved_courses SET user_id = $2 WHERE id IN (
         SELECT g.id FROM saved_courses g
         WHERE g.user_id = $1
           AND NOT EXISTS (SELECT 1 FROM saved_courses m WHERE m.user_id = $2 AND m.draft_id = g.draft_id)
         ORDER BY g.created_at DESC, g.id
         LIMIT GREATEST(0, $3 - (SELECT count(*) FROM saved_courses WHERE user_id = $2)))`,
      [from, to, SAVED_MAX],
    );
  }

  private async tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
}
