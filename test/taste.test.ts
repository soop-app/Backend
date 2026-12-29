import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresTasteRepository } from '../src/taste/postgresTasteRepository.js';
import { TASTE_OPTIONS, type Taste } from '../src/taste/tasteRepository.js';
import { appWith, OTHER_USER, USER } from './helpers.js';

const taste: Taste = { food: ['korean', 'western'], activities: ['cafe'], place: 'indoor', mood: 'quiet', walking: 'less' };
const empty = { food: [], activities: [], place: null, mood: null, walking: null };
type App = ReturnType<typeof appWith>;
const get = (app: App, user = USER) => request(app).get('/api/me/taste').set('X-User-Id', user);
const put = (app: App, body: object, user = USER) => request(app).put('/api/me/taste').set('X-User-Id', user).send(body);

describe('취향 조사', () => {
  it('저장 전에는 saved: false 와 빈 값', async () => {
    expect((await get(appWith())).body).toEqual({ saved: false, ...empty, updatedAt: null });
  });

  it('저장 → 조회 → 덮어쓰기, 다른 사람에게는 안 보임', async () => {
    const app = appWith();
    const saved = await put(app, taste);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ saved: true, ...taste, updatedAt: expect.any(String) });
    expect((await get(app)).body).toEqual(saved.body);
    expect((await get(app, OTHER_USER)).body.saved).toBe(false);
    expect((await put(app, empty)).body).toMatchObject({ saved: true, ...empty });
  });

  it.each([
    ['선택지 밖 값', { ...taste, food: ['pizza'] }],
    ['하나만 고르는 문항에 여러 개', { ...taste, mood: ['quiet', 'active'] }],
    ['중복', { ...taste, food: ['korean', 'korean'] }],
    ['빠진 값', { food: [], activities: [] }],
    ['모르는 항목', { ...taste, extra: 1 }],
  ])('%s → 400, 한글 메시지', async (_n, body) => {
    const res = await put(appWith(), body);
    expect(res.status).toBe(400);
    for (const d of res.body.error.details) expect(d.message).toMatch(/[가-힣]/);
  });

  it('헤더 없음 → 400', async () => {
    expect((await request(appWith()).get('/api/me/taste')).body.error.code).toBe('USER_ID_REQUIRED');
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('PostgresTasteRepository (실제 DB)', () => {
  const pool = new pg.Pool({ connectionString: url });
  const repo = new PostgresTasteRepository(pool);
  const user = `pgtaste-${Date.now()}`;
  afterAll(async () => {
    await pool.query('DELETE FROM user_tastes WHERE user_id = $1', [user]);
    await pool.end();
  });

  it('저장·덮어쓰기·조회', async () => {
    expect(await repo.get(user)).toBeNull();
    expect((await repo.save(user, taste)).taste).toEqual(taste);
    expect((await repo.save(user, empty)).taste).toEqual(empty);
    expect((await repo.get(user))!.taste).toEqual(empty);
  });

  it('코드의 모든 선택지를 DB도 받아줌', async () => {
    for (const place of TASTE_OPTIONS.place) await repo.save(user, { ...taste, place });
    for (const mood of TASTE_OPTIONS.mood) await repo.save(user, { ...taste, mood });
    for (const walking of TASTE_OPTIONS.walking) await repo.save(user, { ...taste, walking });
    const all = { ...taste, food: [...TASTE_OPTIONS.food], activities: [...TASTE_OPTIONS.activities] };
    expect((await repo.save(user, all)).taste).toEqual(all);
  });
});
