import { createLocalJWKSet, exportJWK, exportPKCS8, generateKeyPair, jwtVerify, SignJWT, UnsecuredJWT } from 'jose';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type AppOptions } from '../src/app.js';
import { AppleRevokeClient, type AppleRevoke } from '../src/auth/appleRevoke.js';
import { IdTokenLoginClient } from '../src/auth/idTokenLogin.js';
import type { KakaoLogin } from '../src/auth/kakaoLogin.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';

const BUNDLE_ID = 'com.example.reroute';
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const NOW = Date.UTC(2027, 0, 2, 9, 0, 0);

let pkcs8: string;
let ourPublicKey: CryptoKey;

beforeAll(async () => {
  const k = await generateKeyPair('ES256', { extractable: true });
  pkcs8 = await exportPKCS8(k.privateKey);
  ourPublicKey = k.publicKey;
});
afterEach(() => vi.restoreAllMocks());

/** Apple 이 토큰 교환 응답으로 주는 id_token (서명은 확인하지 않으므로 내용만 중요) */
const idTokenFor = (sub: string) => new UnsecuredJWT({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, sub }).encode();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call {
  path: string;
  form: URLSearchParams;
}

/** 가짜 Apple 서버. 경로별 응답을 정하고, 받은 요청을 기록 */
function fakeApple(routes: Partial<Record<'/auth/token' | '/auth/revoke', () => Response | Promise<Response>>>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname as '/auth/token' | '/auth/revoke';
    expect(new URL(url).origin).toBe('https://appleid.apple.com');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded');
    calls.push({ path, form: new URLSearchParams(String(init.body)) });
    const route = routes[path];
    if (!route) throw new Error(`예상하지 못한 요청 ${path}`);
    return route();
  });
  const client = (o: { privateKey?: string } = {}) =>
    new AppleRevokeClient({ teamId: TEAM_ID, keyId: KEY_ID, privateKey: o.privateKey ?? pkcs8, clientId: BUNDLE_ID }, fetchImpl, 1000, () => NOW);
  return { calls, client };
}

const tokenOk = (sub = 'apple-user-1', extra: object = { refresh_token: 'refresh-1' }) => () =>
  json({ access_token: 'access-1', token_type: 'Bearer', expires_in: 3600, id_token: idTokenFor(sub), ...extra });

describe('Apple 연결 끊기 (가짜 Apple 서버)', () => {
  it('코드 → 토큰 교환 → refresh_token 으로 연결 끊기', async () => {
    const { calls, client } = fakeApple({ '/auth/token': tokenOk(), '/auth/revoke': () => new Response(null, { status: 200 }) });
    expect(await client().revoke('code-1', 'apple-user-1')).toBe(true);
    expect(calls.map((c) => c.path)).toEqual(['/auth/token', '/auth/revoke']);
    const [token, revoke] = calls as [Call, Call];
    expect(Object.fromEntries(token.form)).toMatchObject({ client_id: BUNDLE_ID, code: 'code-1', grant_type: 'authorization_code' });
    expect(Object.fromEntries(revoke.form)).toMatchObject({ client_id: BUNDLE_ID, token: 'refresh-1', token_type_hint: 'refresh_token' });
  });

  it('client secret 은 우리 키로 서명한 ES256 JWT (Apple 이 정한 값들)', async () => {
    const { calls, client } = fakeApple({ '/auth/token': tokenOk(), '/auth/revoke': () => new Response(null, { status: 200 }) });
    await client().revoke('code-1', 'apple-user-1');
    const secret = calls[0]!.form.get('client_secret')!;
    const { payload, protectedHeader } = await jwtVerify(secret, ourPublicKey, { currentDate: new Date(NOW) });
    expect(protectedHeader).toEqual({ alg: 'ES256', kid: KEY_ID });
    expect(payload).toEqual({ iss: TEAM_ID, sub: BUNDLE_ID, aud: 'https://appleid.apple.com', iat: NOW / 1000, exp: NOW / 1000 + 300 });
    expect(calls[1]!.form.get('client_secret')).toBe(secret);
  });

  it('refresh_token 이 없으면 access_token 으로 끊음', async () => {
    const { calls, client } = fakeApple({ '/auth/token': tokenOk('apple-user-1', {}), '/auth/revoke': () => new Response(null, { status: 200 }) });
    expect(await client().revoke('code-1', 'apple-user-1')).toBe(true);
    expect(Object.fromEntries(calls[1]!.form)).toMatchObject({ token: 'access-1', token_type_hint: 'access_token' });
  });

  it('만료·재사용된 코드(invalid_grant) → false, 연결 끊기 요청 안 함', async () => {
    const { calls, client } = fakeApple({ '/auth/token': () => json({ error: 'invalid_grant' }, 400) });
    expect(await client().revoke('old-code', 'apple-user-1')).toBe(false);
    expect(calls.map((c) => c.path)).toEqual(['/auth/token']);
  });

  it('공격: 다른 사람의 코드 → 그 사람의 연결을 끊지 않음', async () => {
    const { calls, client } = fakeApple({ '/auth/token': tokenOk('someone-else'), '/auth/revoke': () => new Response(null, { status: 200 }) });
    expect(await client().revoke('code-of-other', 'apple-user-1')).toBe(false);
    expect(calls.map((c) => c.path)).toEqual(['/auth/token']);
  });

  it('우리 설정이 틀렸거나(invalid_client) Apple 장애·연결 실패·이상한 응답 → 예외 (메시지에 코드·토큰 없음)', async () => {
    const cases: Array<Parameters<typeof fakeApple>[0]> = [
      { '/auth/token': () => json({ error: 'invalid_client' }, 400) },
      { '/auth/token': () => new Response('down', { status: 503 }) },
      { '/auth/token': () => Promise.reject(new TypeError('fetch failed')) },
      { '/auth/token': () => json({ access_token: 'a' }) },
      { '/auth/token': () => json({ access_token: 'a', id_token: 'not-a-jwt' }) },
      { '/auth/token': tokenOk(), '/auth/revoke': () => json({ error: 'invalid_request' }, 400) },
    ];
    for (const routes of cases) {
      const err = await fakeApple(routes).client().revoke('secret-code', 'apple-user-1').catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).not.toMatch(/secret-code|refresh-1|access-1|BEGIN/);
    }
  });

  it('비밀키가 잘못되면 Apple 에 요청하기 전에 예외', async () => {
    const { calls, client } = fakeApple({});
    await expect(client({ privateKey: 'not a key' }).revoke('code-1', 'apple-user-1')).rejects.toThrow('APPLE_PRIVATE_KEY');
    expect(calls).toEqual([]);
  });

  it('.env 한 줄에 \\n 으로 적은 비밀키도 읽음', async () => {
    const { client } = fakeApple({ '/auth/token': tokenOk(), '/auth/revoke': () => new Response(null, { status: 200 }) });
    expect(await client({ privateKey: pkcs8.trim().replace(/\n/g, '\\n') }).revoke('code-1', 'apple-user-1')).toBe(true);
  });

  it('설정이 비어 있으면 만들 수 없음', () => {
    expect(() => new AppleRevokeClient({ teamId: '', keyId: KEY_ID, privateKey: pkcs8, clientId: BUNDLE_ID })).toThrow('teamId');
  });
});

describe('회원 탈퇴 DELETE /api/me 의 Apple 연결 끊기', () => {
  let appleLogin: IdTokenLoginClient;
  let signIdentity: (sub: string) => Promise<string>;

  beforeAll(async () => {
    const k = await generateKeyPair('RS256');
    const jwks = { keys: [{ ...(await exportJWK(k.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] };
    appleLogin = new IdTokenLoginClient('apple', [BUNDLE_ID], createLocalJWKSet(jwks as Parameters<typeof createLocalJWKSet>[0]));
    signIdentity = (sub) =>
      new SignJWT({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, sub }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt().setExpirationTime('10m').sign(k.privateKey);
  });

  const appWith = (opts: Partial<AppOptions>) =>
    createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, appleLogin, rateLimitPerMinute: 10_000, ...opts });
  const unique = () => `apple-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  async function signUp(app: ReturnType<typeof appWith>, provider: 'apple' | 'kakao', sub: string) {
    const body = provider === 'apple' ? { identityToken: await signIdentity(sub) } : { accessToken: 'kakao-token' };
    const res = await request(app).post(`/api/auth/${provider}`).send(body);
    expect(res.status).toBe(201);
    return (r: request.Test) => r.set('Authorization', `Bearer ${res.body.token}`);
  }

  it('Apple 회원이 코드를 보내면 연결도 끊고, 응답에 appleUnlinked: true', async () => {
    const appleRevoke = { revoke: vi.fn<AppleRevoke['revoke']>(async () => true) };
    const app = appWith({ appleRevoke });
    const sub = unique();
    const auth = await signUp(app, 'apple', sub);
    const res = await auth(request(app).delete('/api/me')).send({ appleAuthorizationCode: 'code-1' });
    expect(res.body).toEqual({ deleted: true, kakaoUnlinked: false, appleUnlinked: true });
    expect(appleRevoke.revoke).toHaveBeenCalledWith('code-1', sub);
    expect((await auth(request(app).get('/api/me'))).status).toBe(401);
  });

  it('Apple 이 실패하거나, 코드가 없거나, 키 설정이 없어도 우리 데이터는 지워짐', async () => {
    const failing = { revoke: vi.fn<AppleRevoke['revoke']>(async () => { throw new Error('down'); }) };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [opts, body] of [
      [{ appleRevoke: failing }, { appleAuthorizationCode: 'code-1' }],
      [{ appleRevoke: failing }, {}],
      [{ appleRevoke: null }, { appleAuthorizationCode: 'code-1' }],
    ] as const) {
      const app = appWith(opts);
      const auth = await signUp(app, 'apple', unique());
      const res = await auth(request(app).delete('/api/me')).send(body);
      expect(res.body).toEqual({ deleted: true, kakaoUnlinked: false, appleUnlinked: false });
      expect((await auth(request(app).get('/api/me'))).status).toBe(401);
    }
    expect(failing.revoke).toHaveBeenCalledTimes(1); // 코드가 없을 때는 Apple 에 묻지 않음
  });

  it('카카오 회원이 Apple 코드를 보내도 Apple 에는 요청하지 않음', async () => {
    const appleRevoke = { revoke: vi.fn<AppleRevoke['revoke']>(async () => true) };
    const kakaoLogin = {
      verify: vi.fn(async () => ({ kakaoId: unique(), nickname: null, email: null })),
      unlink: vi.fn(async () => true),
    } satisfies KakaoLogin;
    const app = appWith({ appleRevoke, kakaoLogin });
    const auth = await signUp(app, 'kakao', '');
    const res = await auth(request(app).delete('/api/me')).send({ appleAuthorizationCode: 'code-1' });
    expect(res.body).toEqual({ deleted: true, kakaoUnlinked: false, appleUnlinked: false });
    expect(appleRevoke.revoke).not.toHaveBeenCalled();
  });

  it('코드 형식이 이상하면 400 이고 탈퇴되지 않음', async () => {
    const app = appWith({ appleRevoke: { revoke: vi.fn(async () => true) } });
    const auth = await signUp(app, 'apple', unique());
    for (const bad of ['', 'a b', 'x'.repeat(1025), 123]) {
      expect((await auth(request(app).delete('/api/me')).send({ appleAuthorizationCode: bad })).status).toBe(400);
    }
    expect((await auth(request(app).get('/api/me'))).status).toBe(200);
  });
});
