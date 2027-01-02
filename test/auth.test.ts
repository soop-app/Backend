import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, type AppOptions } from '../src/app.js';
import { InMemoryAccountRepository } from '../src/auth/accountRepository.js';
import { AuthService, SESSION_DAYS } from '../src/auth/authService.js';
import { InvalidKakaoTokenError, KakaoLoginClient, KakaoLoginUnavailableError, type KakaoLogin } from '../src/auth/kakaoLogin.js';
import { PostgresAccountRepository, USER_DATA_TABLES } from '../src/auth/postgresAccountRepository.js';
import { PostgresCartRepository } from '../src/cart/postgresCartRepository.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';
import { PostgresSavedCourseRepository } from '../src/saved/postgresSavedCourseRepository.js';
import { PostgresTasteRepository } from '../src/taste/postgresTasteRepository.js';

const GUEST = 'guest-user-0001';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** 가짜 카카오: 토큰 "kakao-철수" → 회원번호 철수 */
const fakeLogin = () =>
  ({
    verify: vi.fn(async (t: string) => {
      if (t === 'down') throw new KakaoLoginUnavailableError('secret detail');
      const id = /^kakao-(.+)$/.exec(t)?.[1];
      if (!id) throw new InvalidKakaoTokenError('bad');
      return { kakaoId: id, nickname: `닉네임${id}`, email: null };
    }),
    unlink: vi.fn(async () => true),
  }) satisfies KakaoLogin;

const appWith = (opts: Partial<AppOptions> = {}) =>
  createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, kakaoLogin: fakeLogin(), rateLimitPerMinute: 10_000, ...opts });
type App = ReturnType<typeof appWith>;

const login = async (app: App, who = '1', guestId?: string) => {
  const res = await request(app).post('/api/auth/kakao').send({ accessToken: `kakao-${who}`, guestId });
  expect([200, 201]).toContain(res.status);
  return res.body as { token: string; isNewUser: boolean; user: { id: string; nickname: string } };
};
const bearer = (r: request.Test, token: string) => r.set('Authorization', `Bearer ${token}`);
const taste = { food: ['korean'], activities: [], place: null, mood: null, walking: null };

describe('KakaoLoginClient', () => {
  const client = (routes: Record<string, () => Response>) => {
    const calls: Array<{ path: string; init: RequestInit }> = [];
    const c = new KakaoLoginClient(1234, async (url, init) => {
      const path = new URL(url).pathname;
      calls.push({ path, init });
      return routes[path]!();
    });
    return { c, calls };
  };
  const info = (app_id = 1234, id = 77) => () => json({ id, app_id, expires_in: 100 });

  it('토큰 확인 → 닉네임·확인된 이메일', async () => {
    const { c, calls } = client({
      '/v1/user/access_token_info': info(),
      '/v2/user/me': () => json({ id: 77, kakao_account: { profile: { nickname: '호준' }, email: 'a@example.com', is_email_valid: true, is_email_verified: true } }),
    });
    expect(await c.verify('tok')).toEqual({ kakaoId: '77', nickname: '호준', email: 'a@example.com' });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('동의 안 한 정보·확인 안 된 이메일은 null', async () => {
    const me = (body: object) => client({ '/v1/user/access_token_info': info(), '/v2/user/me': () => json({ id: 77, ...body }) }).c.verify('t');
    expect(await me({})).toEqual({ kakaoId: '77', nickname: null, email: null });
    expect((await me({ kakao_account: { email: 'a@example.com', is_email_valid: true, is_email_verified: false } })).email).toBeNull();
  });

  it('공격: 다른 앱에서 받은 토큰은 거절하고 회원 정보도 묻지 않음', async () => {
    const { c, calls } = client({ '/v1/user/access_token_info': info(9999) });
    await expect(c.verify('t')).rejects.toBeInstanceOf(InvalidKakaoTokenError);
    expect(calls).toHaveLength(1);
  });

  it('401 은 잘못된 토큰, 그 외 오류(일시 장애 400 포함)는 이용 불가', async () => {
    const at = (r: Response) => client({ '/v1/user/access_token_info': () => r }).c.verify('t');
    await expect(at(json({ code: -401 }, 401))).rejects.toBeInstanceOf(InvalidKakaoTokenError);
    await expect(at(json({ code: -1 }, 400))).rejects.toBeInstanceOf(KakaoLoginUnavailableError);
    await expect(at(json({ what: 1 }))).rejects.toBeInstanceOf(KakaoLoginUnavailableError);
  });

  it('연결 끊기: 토큰 주인이 다르면 끊지 않음', async () => {
    const { c, calls } = client({ '/v1/user/access_token_info': info(), '/v1/user/unlink': () => json({ id: 77 }) });
    expect(await c.unlink('t', '88')).toBe(false);
    expect(calls.some((x) => x.path.endsWith('unlink'))).toBe(false);
    expect(await c.unlink('t', '77')).toBe(true);
  });
});

describe('로그인·내 정보·로그아웃', () => {
  it('처음은 201 새 회원, 다음은 200 같은 회원. 기기마다 토큰이 다름', async () => {
    const app = appWith();
    const first = await request(app).post('/api/auth/kakao').send({ accessToken: 'kakao-1' });
    expect(first.status).toBe(201);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body).toMatchObject({ isNewUser: true, user: { provider: 'kakao', nickname: '닉네임1' } });
    const second = await login(app);
    expect(second).toMatchObject({ isNewUser: false, user: { id: first.body.user.id } });
    expect(second.token).not.toBe(first.body.token);

    const me = await bearer(request(app).get('/api/me'), first.body.token);
    expect(me.body).toEqual(first.body.user);
    expect(JSON.stringify(me.body)).not.toContain('providerUserId');

    // 한 기기에서 로그아웃해도 다른 기기는 그대로
    expect((await bearer(request(app).post('/api/auth/logout'), first.body.token)).body).toEqual({ loggedOut: true });
    expect((await bearer(request(app).get('/api/me'), first.body.token)).body.error.code).toBe('INVALID_TOKEN');
    expect((await bearer(request(app).get('/api/me'), second.token)).status).toBe(200);
  });

  it('회원끼리 데이터가 섞이지 않음', async () => {
    const app = appWith();
    const [a, b] = [await login(app, '1'), await login(app, '2')];
    await bearer(request(app).post('/api/cart/items'), a.token).send({ placeId: 'db:1' });
    expect((await bearer(request(app).get('/api/cart'), a.token)).body.count).toBe(1);
    expect((await bearer(request(app).get('/api/cart'), b.token)).body.count).toBe(0);
    expect((await bearer(request(app).get('/api/places/db:1'), a.token)).body.inCart).toBe(true);
  });

  it('공격: 회원 ID 를 X-User-Id 로 보내도 회원 데이터에 접근 못 함', async () => {
    const app = appWith();
    const a = await login(app);
    const res = await request(app).get('/api/cart').set('X-User-Id', a.user.id);
    expect(res.body.error.code).toBe('USER_ID_REQUIRED');
  });

  it('공격: 틀린 토큰이면 X-User-Id 가 있어도 401', async () => {
    const app = appWith();
    for (const h of ['Bearer ' + 'x'.repeat(43), 'Bearer', 'Basic abc', "Bearer ' OR 1=1 --"]) {
      const res = await request(app).get('/api/cart').set('Authorization', h).set('X-User-Id', GUEST);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    }
  });

  it('만료된 토큰이 헤더에 남아 있어도 다시 로그인할 수 있음', async () => {
    const res = await bearer(request(appWith()).post('/api/auth/kakao'), 'x'.repeat(43)).send({ accessToken: 'kakao-1' });
    expect(res.status).toBe(201);
  });

  it('카카오가 거절 → 401, 카카오 장애 → 503(이유 숨김), 설정 없음 → 503', async () => {
    const post = (app: App, accessToken: unknown) => request(app).post('/api/auth/kakao').send({ accessToken });
    expect((await post(appWith(), 'wrong')).body.error.code).toBe('INVALID_KAKAO_TOKEN');
    const down = await post(appWith(), 'down');
    expect(down.status).toBe(503);
    expect(JSON.stringify(down.body)).not.toContain('secret');
    expect((await post(appWith({ kakaoLogin: null }), 'kakao-1')).body.error.code).toBe('LOGIN_UNAVAILABLE');
    for (const bad of [undefined, '', 'a b', 'a\nb', 1, 'x'.repeat(2049)]) expect((await post(appWith(), bad)).status).toBe(400);
  });

  it('회원 전용 기능은 임시 ID 로 못 씀', async () => {
    const app = appWith();
    for (const r of [request(app).get('/api/me'), request(app).delete('/api/me'), request(app).post('/api/auth/logout')]) {
      expect((await r.set('X-User-Id', GUEST)).body.error.code).toBe('LOGIN_REQUIRED');
    }
  });

  it('배포 환경: X-User-Id 는 안 통하고, 로그인하면 됨. 임시 데이터도 옮기지 않음', async () => {
    const accounts = new InMemoryAccountRepository();
    const signIn = vi.spyOn(accounts, 'signIn');
    const app = appWith({ allowGuest: false, accounts });
    expect((await request(app).get('/api/cart').set('X-User-Id', GUEST)).body.error.code).toBe('LOGIN_REQUIRED');
    const a = await login(app, '1', GUEST);
    expect(signIn.mock.calls[0]![0].guestId).toBeUndefined();
    expect((await bearer(request(app).get('/api/cart'), a.token)).status).toBe(200);
    expect((await request(app).get('/api/places/db:1')).status).toBe(200); // 검색·상세는 로그인 없이도 가능
  });

  it('NODE_ENV=production 이면 임시 ID 가 저절로 꺼짐', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      expect((await request(appWith()).get('/api/cart').set('X-User-Id', GUEST)).status).toBe(401);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('AuthService 토큰', () => {
  it('저장소에는 토큰 원문이 아니라 해시만 감', async () => {
    const accounts = new InMemoryAccountRepository();
    const signIn = vi.spyOn(accounts, 'signIn');
    const { token } = await new AuthService(accounts, { kakao: fakeLogin() }).login('kakao', 'kakao-1');
    expect(signIn.mock.calls[0]![0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(signIn.mock.calls[0])).not.toContain(token);
  });

  it(`${SESSION_DAYS}일 안 쓰면 만료, 계속 쓰면 연장`, async () => {
    const day = 24 * 60 * 60 * 1000;
    let now = 0;
    const auth = new AuthService(new InMemoryAccountRepository(), { kakao: fakeLogin() }, () => now);
    const a = await auth.login('kakao', 'kakao-1');
    const b = await auth.login('kakao', 'kakao-1');
    now = 20 * day;
    expect(await auth.authenticate(a.token)).not.toBeNull(); // 여기서 50일째까지 연장
    now = 40 * day;
    expect(await auth.authenticate(a.token)).not.toBeNull();
    expect(await auth.authenticate(b.token)).toBeNull();
  });
});

/** 메모리와 실제 DB 에서 똑같이 동작하는지 같은 시나리오로 확인 */
const url = process.env.TEST_DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: url }) : null;
afterAll(() => pool?.end());
const pgStores = () => ({
  carts: new PostgresCartRepository(pool!),
  savedCourses: new PostgresSavedCourseRepository(pool!),
  tastes: new PostgresTasteRepository(pool!),
  accounts: new PostgresAccountRepository(pool!),
});

describe.each([
  ['메모리', () => appWith()],
  ...(pool ? [['PostgreSQL', () => appWith(pgStores())] as const] : []),
] as Array<[string, () => App]>)('로그인 전 데이터 옮기기·탈퇴 (%s)', (_name, make) => {
  const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const optimize = { date: '2026-11-14', startTime: '13:00', start: { name: '성수역', lat: 37.5447, lng: 127.0557 }, transport: 'walk' };

  it('장바구니·설정·취향·저장 코스가 계정으로 옮겨지고, 로그인 전에 만든 코스도 저장됨', async () => {
    const app = make();
    const guest = `guest-${unique()}`;
    const g = (r: request.Test) => r.set('X-User-Id', guest);
    await g(request(app).post('/api/cart/items')).send({ placeId: 'db:1' });
    await g(request(app).put('/api/cart/settings')).send({ start: null, transport: 'car', budgetMin: null, budgetMax: 50000 });
    await g(request(app).put('/api/me/taste')).send(taste);
    const drafts = [];
    for (let i = 0; i < 2; i++) drafts.push((await g(request(app).post('/api/courses/optimize')).send(optimize)).body.draftId);
    await g(request(app).post('/api/courses')).send({ draftId: drafts[0], title: '로그인 전 코스' });

    const { token } = await login(app, unique(), guest);
    const mine = (path: string) => bearer(request(app).get(path), token);
    expect((await mine('/api/cart')).body).toMatchObject({ count: 1, settings: { transport: 'car', budgetMax: 50000 } });
    expect((await mine('/api/me/taste')).body).toMatchObject({ saved: true, food: ['korean'] });
    expect((await mine('/api/courses')).body).toMatchObject({ total: 1, courses: [{ title: '로그인 전 코스' }] });
    expect((await bearer(request(app).post('/api/courses'), token).send({ draftId: drafts[1] })).status).toBe(201);
    // 임시 ID 에는 남지 않음
    expect((await g(request(app).get('/api/cart'))).body.count).toBe(0);
    expect((await g(request(app).get('/api/courses'))).body.total).toBe(0);
  });

  it('계정에 이미 있으면 계정 것을 유지하고, 저장 코스만 합침', async () => {
    const app = make();
    const [who, guest] = [unique(), `guest-${unique()}`];
    const first = await login(app, who);
    const save = async (auth: (r: request.Test) => request.Test, placeId: string) => {
      await auth(request(app).post('/api/cart/items')).send({ placeId });
      const { draftId } = (await auth(request(app).post('/api/courses/optimize')).send(optimize)).body;
      await auth(request(app).post('/api/courses')).send({ draftId });
    };
    await save((r) => bearer(r, first.token), 'db:3');
    await save((r) => r.set('X-User-Id', guest), 'db:1');
    const { token } = await login(app, who, guest);
    const cart = (await bearer(request(app).get('/api/cart'), token)).body;
    expect(cart.items.map((i: { placeId: string }) => i.placeId)).toEqual(['db:3']);
    expect((await bearer(request(app).get('/api/courses'), token)).body.total).toBe(2);
  });

  it('탈퇴하면 모든 기기에서 로그아웃되고, 다시 가입하면 빈 상태의 새 회원', async () => {
    const app = make();
    const who = unique();
    const a = await login(app, who);
    const other = await login(app, who);
    const auth = (r: request.Test) => bearer(r, a.token);
    await auth(request(app).post('/api/cart/items')).send({ placeId: 'db:1' });
    await auth(request(app).put('/api/me/taste')).send(taste);
    const { draftId } = (await auth(request(app).post('/api/courses/optimize')).send(optimize)).body;
    await auth(request(app).post('/api/courses')).send({ draftId });

    const res = await auth(request(app).delete('/api/me')).send({ kakaoAccessToken: `kakao-${who}` });
    expect(res.body).toEqual({ deleted: true, kakaoUnlinked: true, appleUnlinked: false });
    expect((await bearer(request(app).get('/api/me'), other.token)).status).toBe(401);

    const again = await login(app, who);
    expect(again.isNewUser).toBe(true);
    expect(again.user.id).not.toBe(a.user.id);
    expect((await bearer(request(app).get('/api/cart'), again.token)).body.count).toBe(0);
    expect((await bearer(request(app).get('/api/courses'), again.token)).body.total).toBe(0);
  });

  it('본문 없이 탈퇴해도 되고, 카카오 연결 끊기가 실패해도 우리 데이터는 지워짐', async () => {
    const kakaoLogin = fakeLogin();
    kakaoLogin.unlink.mockRejectedValue(new Error('down'));
    const app = appWith({ kakaoLogin });
    const a = await login(app);
    expect((await bearer(request(app).delete('/api/me'), a.token)).body).toEqual({ deleted: true, kakaoUnlinked: false, appleUnlinked: false });
    const b = await login(app);
    const res = await bearer(request(app).delete('/api/me'), b.token).send({ kakaoAccessToken: 'kakao-1' });
    expect(res.body).toEqual({ deleted: true, kakaoUnlinked: false, appleUnlinked: false });
  });
});

describe.skipIf(!pool)('PostgresAccountRepository (실제 DB)', () => {
  it('같은 사람이 동시에 5번 로그인해도 회원은 하나', async () => {
    const repo = new PostgresAccountRepository(pool!);
    const providerUserId = `race-${Date.now()}`;
    const rs = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        repo.signIn({ provider: 'kakao', providerUserId, nickname: null, email: null, tokenHash: `${providerUserId}-${n}`, expiresAt: new Date(Date.now() + 60_000) }),
      ),
    );
    expect(new Set(rs.map((r) => r.user.id)).size).toBe(1);
    expect(rs.filter((r) => r.created)).toHaveLength(1);
    await repo.removeUser(rs[0]!.user.id);
  });

  it('user_id 가 있는 테이블은 모두 탈퇴할 때 지워짐 (새 테이블을 빠뜨리면 여기서 실패)', async () => {
    const { rows } = await pool!.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'user_id'`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...USER_DATA_TABLES, 'sessions'].sort());
  });
});
