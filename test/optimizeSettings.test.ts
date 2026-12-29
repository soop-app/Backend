import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { appWith, USER } from './helpers.js';

const START = { name: '성수역 3번 출구', lat: 37.5447, lng: 127.0557 };
const base = { date: '2026-11-14', startTime: '13:00' };

async function setup(settings?: object) {
  const app = appWith();
  await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId: 'db:1' });
  if (settings) {
    const r = await request(app).put('/api/cart/settings').set('X-User-Id', USER).send(settings);
    expect(r.status).toBe(200);
  }
  return (body: object = {}) => request(app).post('/api/courses/optimize').set('X-User-Id', USER).send({ ...base, ...body });
}
const saved = { start: START, transport: 'car', budgetMin: 30000, budgetMax: 80000 };

describe('최적 경로 + 저장된 코스 설정', () => {
  it('날짜·시간만 보내면 저장된 설정을 사용', async () => {
    const res = await (await setup(saved))();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ transport: 'car', start: START, summary: { budgetMin: 30000, budgetMax: 80000 } });
    expect(res.body.stops[0].travelFromPrevious.mode).toBe('car');
  });

  it('보낸 값이 저장된 값보다 우선', async () => {
    const res = await (await setup(saved))({ start: { ...START, name: '다른 곳' }, transport: 'walk', budgetMax: 10000 });
    expect(res.body).toMatchObject({ transport: 'walk', start: { name: '다른 곳' }, summary: { budgetMin: null, budgetMax: 10000 } });
  });

  it('null 은 예산 없음', async () => {
    const res = await (await setup(saved))({ budgetMax: null });
    expect(res.body.summary).toMatchObject({ budgetMin: null, budgetMax: null, budgetLeft: null });
  });

  it('출발 위치가 어디에도 없으면 409 START_REQUIRED', async () => {
    const res = await (await setup())();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('START_REQUIRED');
  });
});
