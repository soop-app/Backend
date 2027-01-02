import { readFile } from 'node:fs/promises';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from 'jose';
import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type AppOptions } from '../src/app.js';
import { IdTokenLoginClient } from '../src/auth/idTokenLogin.js';
import type { KakaoLogin } from '../src/auth/kakaoLogin.js';
import { PostgresAccountRepository } from '../src/auth/postgresAccountRepository.js';
import { InvalidSocialTokenError, SocialLoginUnavailableError } from '../src/auth/socialLogin.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';

const GOOGLE_ID = 'ours.apps.googleusercontent.com';
const APPLE_ID = 'com.example.reroute';
const ISS = { google: 'https://accounts.google.com', apple: 'https://appleid.apple.com' };
const AUD = { google: GOOGLE_ID, apple: APPLE_ID };

type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
let real: Keys;
let attacker: Keys;
let jwks: { keys: object[] };
let clients: { google: IdTokenLoginClient; apple: IdTokenLoginClient };

beforeAll(async () => {
  [real, attacker] = [await generateKeyPair('RS256'), await generateKeyPair('RS256')];
  jwks = { keys: [{ ...(await exportJWK(real.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] };
  const local = createLocalJWKSet(jwks as Parameters<typeof createLocalJWKSet>[0]);
  clients = { google: new IdTokenLoginClient('google', ['other-of-ours.apps.googleusercontent.com', GOOGLE_ID], local), apple: new IdTokenLoginClient('apple', [APPLE_ID], local) };
});
afterEach(() => vi.unstubAllGlobals());

const make = (provider: 'google' | 'apple', claims: JWTPayload = {}, o: { key?: Keys; kid?: string; exp?: string | null } = {}) => {
  const jwt = new SignJWT({ iss: ISS[provider], aud: AUD[provider], sub: 'person-1', ...claims }).setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' }).setIssuedAt();
  if (o.exp !== null) jwt.setExpirationTime(o.exp ?? '10m');
  return jwt.sign((o.key ?? real).privateKey);
};

describe.each(['google', 'apple'] as const)('ID 토큰 확인 (%s)', (provider) => {
  const verify = (t: string) => clients[provider].verify(t);
  const rejects = async (t: string) => expect(verify(t)).rejects.toBeInstanceOf(InvalidSocialTokenError);

  it('올바른 토큰 → 회원번호·이름·확인된 이메일', async () => {
    const t = await make(provider, { name: ' 호준 ', email: 'a@example.com', email_verified: true });
    expect(await verify(t)).toEqual({ providerUserId: 'person-1', nickname: '호준', email: 'a@example.com' });
  });

  it('이메일: 글자 "true" 도 인정, 확인 안 됐으면 null', async () => {
    const email = async (email_verified?: unknown) => (await verify(await make(provider, { email: 'a@example.com', email_verified }))).email;
    expect(await email('true')).toBe('a@example.com');
    for (const v of [false, 'false', undefined]) expect(await email(v)).toBeNull();
  });

  it('공격: 다른 앱에서 받은 토큰', async () => rejects(await make(provider, { aud: 'evil-app' })));
  it('공격: 다른 회사가 발급했다는 토큰', async () => rejects(await make(provider, { iss: 'https://evil.example.com' })));
  it('공격: 다른 키로 서명한 토큰', async () => rejects(await make(provider, {}, { key: attacker })));
  it('공격: 모르는 키 번호', async () => rejects(await make(provider, {}, { key: attacker, kid: 'k2' })));
  it('만료된 토큰·만료 시각이 없는 토큰', async () => {
    await rejects(await make(provider, {}, { exp: '-1m' }));
    await rejects(await make(provider, {}, { exp: null }));
  });
  it('회원번호(sub)가 빈 토큰', async () => rejects(await make(provider, { sub: '' })));
  it('공격: 서명 없는 토큰(alg none)·공개키를 비밀번호처럼 쓴 HS256', async () => {
    const claims = { iss: ISS[provider], aud: AUD[provider], sub: 'person-1' };
    await rejects(new UnsecuredJWT(claims).setExpirationTime('10m').encode());
    const secret = new TextEncoder().encode(JSON.stringify(jwks.keys[0]));
    await rejects(await new SignJWT(claims).setProtectedHeader({ alg: 'HS256', kid: 'k1' }).setExpirationTime('10m').sign(secret));
  });
  it('공격: 내용만 바꾼 토큰', async () => {
    const [h, , s] = (await make(provider)).split('.');
    const body = Buffer.from(JSON.stringify({ iss: ISS[provider], aud: AUD[provider], sub: 'victim', exp: 9999999999 })).toString('base64url');
    await rejects(`${h}.${body}.${s}`);
  });

  it('실제 공개키 주소에서 키를 받고, 두 번째부터는 다시 받지 않음', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify(jwks), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    const c = new IdTokenLoginClient(provider, [AUD[provider]]);
    await c.verify(await make(provider));
    await c.verify(await make(provider));
    expect(fetch.mock.calls.map((x) => String(x[0]))).toEqual([{ google: 'https://www.googleapis.com/oauth2/v3/certs', apple: 'https://appleid.apple.com/auth/keys' }[provider]]);
  });

  it('공개키를 못 받으면 잘못된 토큰이 아니라 이용 불가', async () => {
    const t = await make(provider);
    for (const f of [async () => new Response('x', { status: 500 }), async () => new Response('<html>'), async () => new Response('{}'), async () => { throw new TypeError('fetch failed'); }]) {
      vi.stubGlobal('fetch', f);
      await expect(new IdTokenLoginClient(provider, [AUD[provider]]).verify(t)).rejects.toBeInstanceOf(SocialLoginUnavailableError);
    }
  });
});

it('Google 과 Apple 토큰은 서로 바꿔 쓸 수 없음', async () => {
  await expect(clients.apple.verify(await make('google'))).rejects.toBeInstanceOf(InvalidSocialTokenError);
  await expect(clients.google.verify(await make('apple'))).rejects.toBeInstanceOf(InvalidSocialTokenError);
});

const url = process.env.TEST_DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: url }) : null;
afterAll(() => pool?.end());

const appWith = (opts: Partial<AppOptions> = {}) =>
  createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, googleLogin: clients.google, appleLogin: clients.apple, rateLimitPerMinute: 10_000, ...opts });
const google = (app: ReturnType<typeof appWith>, body: object) => request(app).post('/api/auth/google').send(body);
const apple = (app: ReturnType<typeof appWith>, body: object) => request(app).post('/api/auth/apple').send(body);

describe.each([['메모리', () => appWith()], ...(pool ? [['PostgreSQL', () => appWith({ accounts: new PostgresAccountRepository(pool) })] as const] : [])] as Array<[string, () => ReturnType<typeof appWith>]>)(
  '로그인 화면의 Google·Apple 버튼 (%s)',
  (_n, makeApp) => {
    const unique = () => `p-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    it('Google: 처음 201, 다음 200 같은 회원. 받은 토큰으로 내 정보 조회', async () => {
      const [app, sub] = [makeApp(), unique()];
      const claims = { sub, name: '보라', email: 'b@example.com', email_verified: true };
      const a = await google(app, { idToken: await make('google', claims) });
      expect(a.status).toBe(201);
      expect(a.body).toMatchObject({ isNewUser: true, user: { provider: 'google', nickname: '보라', email: 'b@example.com' } });
      const b = await google(app, { idToken: await make('google', claims) });
      expect([b.status, b.body.user.id]).toEqual([200, a.body.user.id]);
      expect((await request(app).get('/api/me').set('Authorization', `Bearer ${b.body.token}`)).body).toEqual(a.body.user);
    });

    it('Apple: 첫 로그인 때 받은 이름·이메일이 다음 로그인에서 지워지지 않음', async () => {
      const [app, sub] = [makeApp(), unique()];
      const a = await apple(app, { identityToken: await make('apple', { sub, email: 'x@privaterelay.appleid.com', email_verified: 'true' }), name: '보라' });
      expect(a.body.user).toMatchObject({ provider: 'apple', nickname: '보라', email: 'x@privaterelay.appleid.com' });
      const b = await apple(app, { identityToken: await make('apple', { sub }), name: null });
      expect(b.status).toBe(200);
      expect(b.body.user).toEqual(a.body.user);
    });

    it('회원번호가 우연히 같아도 Google 과 Apple 은 다른 회원', async () => {
      const [app, sub] = [makeApp(), unique()];
      const a = await google(app, { idToken: await make('google', { sub }) });
      const b = await apple(app, { identityToken: await make('apple', { sub }) });
      expect(b.status).toBe(201);
      expect(b.body.user.id).not.toBe(a.body.user.id);
    });

    it('로그인 전 장바구니가 옮겨지고, 탈퇴할 때 카카오에는 요청하지 않음', async () => {
      const kakaoLogin = { verify: vi.fn(), unlink: vi.fn() } satisfies KakaoLogin;
      const app = appWith({ kakaoLogin });
      const guestId = 'guest-user-0001';
      await request(app).post('/api/cart/items').set('X-User-Id', guestId).send({ placeId: 'db:1' });
      const { token } = (await google(app, { idToken: await make('google'), guestId })).body;
      const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
      expect((await auth(request(app).get('/api/cart'))).body.count).toBe(1);
      expect((await auth(request(app).delete('/api/me')).send({ kakaoAccessToken: 'someone' })).body).toEqual({ deleted: true, kakaoUnlinked: false, appleUnlinked: false });
      expect(kakaoLogin.unlink).not.toHaveBeenCalled();
      expect((await auth(request(app).get('/api/me'))).status).toBe(401);
    });
  },
);

describe('Google·Apple 오류 응답', () => {
  it('가짜 토큰 401, 형식 오류 400, 설정 없음 503 (다른 버튼은 그대로)', async () => {
    const app = appWith();
    expect((await google(app, { idToken: await make('google', {}, { key: attacker }) })).body.error.code).toBe('INVALID_GOOGLE_TOKEN');
    expect((await apple(app, { identityToken: await make('google') })).body.error.code).toBe('INVALID_APPLE_TOKEN');
    for (const bad of [undefined, 1, '', 'abc', 'a.b', 'a.b.c\n', `a.b.${'x'.repeat(4096)}`]) expect((await google(app, { idToken: bad })).status).toBe(400);
    expect((await apple(app, { identityToken: 'a.b.c', name: 'x'.repeat(51) })).status).toBe(400);
    const off = appWith({ appleLogin: null });
    const res = await apple(off, { identityToken: await make('apple') });
    expect([res.status, res.body.error.code]).toEqual([503, 'LOGIN_UNAVAILABLE']);
    expect(res.body.error.message).toContain('Apple');
    expect((await google(off, { idToken: await make('google') })).status).toBe(201);
  });

  it('만료된 우리 토큰이 헤더에 남아 있어도 다시 로그인할 수 있음', async () => {
    const app = appWith();
    const old = `Bearer ${'x'.repeat(43)}`;
    expect((await google(app, { idToken: await make('google') }).set('Authorization', old)).status).toBe(201);
    expect((await apple(app, { identityToken: await make('apple') }).set('Authorization', old)).status).toBe(201);
  });
});

it.skipIf(!pool)('예전 users 테이블(google 불가)에 schema.sql 을 다시 실행하면 Google 회원을 넣을 수 있음', async () => {
  const c = await pool!.connect();
  try {
    await c.query('BEGIN');
    await c.query(`CREATE SCHEMA old_v6; SET LOCAL search_path TO old_v6, public;
      CREATE TABLE old_v6.users (id TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK (provider IN ('kakao', 'apple')), provider_user_id TEXT NOT NULL,
        nickname TEXT, email TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (provider, provider_user_id))`);
    const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await c.query(schema);
    await c.query(schema); // 두 번 실행해도 괜찮아야 함
    const { rowCount } = await c.query(`INSERT INTO old_v6.users (id, provider, provider_user_id) VALUES ('user:t', 'google', '1')`);
    expect(rowCount).toBe(1);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});
