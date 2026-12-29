import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';

const app = (corsOrigins?: string[], rateLimitPerMinute = 10_000) =>
  createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, corsOrigins, rateLimitPerMinute });

const preflight = (a: ReturnType<typeof app>, origin: string) =>
  request(a)
    .options('/api/cart/settings')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'PUT')
    .set('Access-Control-Request-Headers', 'content-type,x-user-id');

describe('CORS (웹 브라우저에서 부를 때)', () => {
  it.each(['http://localhost:8081', 'http://127.0.0.1:19006'])('개발용 주소 %s 는 사전 요청 허용', async (origin) => {
    const res = await preflight(app(), origin);
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(res.headers['access-control-allow-methods']).toMatch(/PUT/);
    expect(res.headers['access-control-allow-methods']).toMatch(/PATCH/);
    expect(res.headers['access-control-allow-headers']).toMatch(/X-User-Id/);
    expect(res.headers['access-control-allow-headers']).toMatch(/Authorization/);
  });

  it('실제 요청과 에러 응답에도 허용 헤더가 붙음', async () => {
    const res = await request(app()).get('/api/cart').set('Origin', 'http://localhost:8081');
    expect(res.status).toBe(400);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:8081');
    expect(res.headers.vary).toMatch(/Origin/);
  });

  it.each(['https://evil.example', 'http://localhost.evil.example', 'http://localhost:8081.evil.example', 'null'])(
    '허용하지 않은 주소 %s 는 헤더 없음',
    async (origin) => {
      expect((await preflight(app(), origin)).headers['access-control-allow-origin']).toBeUndefined();
    },
  );

  it('CORS_ORIGINS 로 배포 주소를 추가', async () => {
    const res = await preflight(app(['https://app.example.com']), 'https://app.example.com');
    expect(res.headers['access-control-allow-origin']).toBe('https://app.example.com');
  });

  it('사전 요청은 요청 횟수 제한에 세지 않고, 429 에도 허용 헤더가 붙음', async () => {
    const a = app(undefined, 1);
    await preflight(a, 'http://localhost:8081');
    await preflight(a, 'http://localhost:8081');
    const get = () => request(a).get('/api/places/db:1').set('Origin', 'http://localhost:8081');
    expect((await get()).status).toBe(200);
    const blocked = await get();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['access-control-allow-origin']).toBe('http://localhost:8081');
  });

  it('앱(Origin 없음)은 그대로 동작', async () => {
    expect((await request(app()).get('/health')).status).toBe(200);
  });
});
