import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Taste } from '../src/taste/tasteRepository.js';
import { appWith, OTHER_USER, USER } from './helpers.js';

// 예시 장소 db:1 태그 ['조용함','감성','카페'] / 취향 → ['카페','조용함']
const cafeQuiet: Taste = { food: [], activities: ['cafe'], place: null, mood: 'quiet', walking: null };
type App = ReturnType<typeof appWith>;
const save = (app: App, taste: Taste, user = USER) => request(app).put('/api/me/taste').set('X-User-Id', user).send(taste).expect(200);
const search = async (app: App, query = '', user: string | null = USER) => {
  const req = request(app).get(`/api/places/search?region=성수${query}`);
  const res = await (user ? req.set('X-User-Id', user) : req).expect(200);
  return res.body.places as { id: string; matchPercent: number | null }[];
};
const match = (places: { id: string; matchPercent: number | null }[], id: string) => places.find((p) => p.id === id)!.matchPercent;

describe('검색·상세가 저장된 취향을 사용 (#24)', () => {
  it('tags 를 안 보내면 저장된 취향으로 일치율을 계산하고 높은 순으로 정렬', async () => {
    const app = appWith();
    await save(app, cafeQuiet);
    const places = await search(app);
    expect(match(places, 'db:1')).toBe(100);
    const percents = places.map((p) => p.matchPercent!);
    expect(percents).toEqual([...percents].sort((a, b) => b - a));
    expect(percents.at(-1)).toBeLessThan(100);
  });

  it('tags 를 보내면 저장된 취향보다 우선 (기존 앱 호환)', async () => {
    const app = appWith();
    await save(app, cafeQuiet);
    expect(match(await search(app, '&tags=양식'), 'db:1')).toBe(0);
  });

  it('취향을 저장하지 않은 사람·로그인 안 한 사람은 null', async () => {
    const app = appWith();
    await save(app, cafeQuiet);
    expect(match(await search(app, '', OTHER_USER), 'db:1')).toBeNull();
    expect(match(await search(app, '', null), 'db:1')).toBeNull();
  });

  it('상세도 저장된 취향 사용', async () => {
    const app = appWith();
    await save(app, cafeQuiet);
    const res = await request(app).get('/api/places/db:1').set('X-User-Id', USER).expect(200);
    expect(res.body.matchPercent).toBe(100);
  });
});
