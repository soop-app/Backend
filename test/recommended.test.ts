import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SEED_PLACES } from '../src/places/seedData.js';
import type { Taste } from '../src/taste/tasteRepository.js';
import { appWith, USER } from './helpers.js';

const cafeQuiet: Taste = { food: [], activities: ['cafe'], place: null, mood: 'quiet', walking: null };
type App = ReturnType<typeof appWith>;
const save = (app: App, taste: Taste) => request(app).put('/api/me/taste').set('X-User-Id', USER).send(taste).expect(200);
const get = (app: App, query = '', user: string | null = USER) => {
  const req = request(app).get(`/api/places/recommended${query}`);
  return user ? req.set('X-User-Id', user) : req;
};

describe('GET /api/places/recommended 홈 취향 맞춤 목록 (#25)', () => {
  it('저장된 취향과 잘 맞는 순서로 10곳, 지역을 안 고르면 전체에서', async () => {
    const app = appWith();
    await save(app, cafeQuiet);
    const { body } = await get(app).expect(200);
    expect(body.personalized).toBe(true);
    expect(body.total).toBe(SEED_PLACES.length);
    expect(body.places).toHaveLength(Math.min(10, SEED_PLACES.length));
    expect(body.places[0]).toMatchObject({ id: 'db:1', matchPercent: 100, inCart: false });
    const percents = body.places.map((p: { matchPercent: number }) => p.matchPercent);
    expect(percents).toEqual([...percents].sort((a: number, b: number) => b - a));
  });

  it('region 을 보내면 그 지역만 ("성수동" = "성수"), limit 적용', async () => {
    const { body } = await get(appWith(), '?region=성수동&limit=3').expect(200);
    expect(body.total).toBe(SEED_PLACES.filter((p) => p.region === '성수').length);
    expect(body.places).toHaveLength(3);
  });

  it('로그인·취향이 없어도 목록은 주고, 일치율은 null', async () => {
    const { body } = await get(appWith(), '', null).expect(200);
    expect(body.personalized).toBe(false);
    expect(body.places.length).toBeGreaterThan(0);
    expect(body.places.every((p: { matchPercent: number | null }) => p.matchPercent === null)).toBe(true);
  });

  it('담은 장소는 inCart: true', async () => {
    const app = appWith();
    await save(app, cafeQuiet);
    await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId: 'db:1' }).expect(201);
    expect((await get(app)).body.places[0].inCart).toBe(true);
  });

  it('등록 장소가 없는 지역은 빈 목록', async () => {
    expect((await get(appWith(), '?region=부산').expect(200)).body).toMatchObject({ total: 0, places: [] });
  });

  it.each(['?limit=0', '?limit=51', '?sort=price'])('%s → 400', async (query) => {
    expect((await get(appWith(), query)).body.error.code).toBe('INVALID_REQUEST');
  });
});
