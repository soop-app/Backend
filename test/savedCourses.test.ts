import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { InMemorySavedCourseRepository, SAVED_MAX } from '../src/saved/savedCourseRepository.js';
import { SavedCourseService } from '../src/saved/savedCourseService.js';
import type { CourseResult } from '../src/course/courseService.js';
import { appWith, OTHER_USER, USER } from './helpers.js';

type App = ReturnType<typeof appWith>;
const as = (r: request.Test, user = USER) => r.set('X-User-Id', user);

async function makeCourse(app: App, user = USER, ids = ['db:1', 'db:3']) {
  for (const placeId of ids) await as(request(app).post('/api/cart/items'), user).send({ placeId });
  const res = await as(request(app).post('/api/courses/optimize'), user).send({
    date: '2026-11-14',
    startTime: '13:00',
    endTime: '19:00',
    start: { name: '성수역 3번 출구', lat: 37.5447, lng: 127.0557 },
    transport: 'walk',
  });
  expect(res.status).toBe(200);
  return res.body;
}
const save = (app: App, body: object, user = USER) => as(request(app).post('/api/courses'), user).send(body);

describe('코스 저장', () => {
  it('최적 경로에서 본 그대로 저장되고 상세로 다시 볼 수 있음', async () => {
    const app = appWith();
    const { draftId, ...seen } = await makeCourse(app);
    const res = await save(app, { draftId, title: ' 봄날의 성수 데이트 ', region: '성수동' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: '봄날의 성수 데이트', region: '성수동', date: '2026-11-14', placeCount: 2, startAt: '13:00' });
    expect(res.body.course).toEqual(seen);

    // 저장한 뒤 장바구니를 비워도 저장한 코스는 그대로
    await as(request(app).delete('/api/cart/items/db:1'));
    const got = await as(request(app).get(`/api/courses/${res.body.id}`));
    expect(got.status).toBe(200);
    expect(got.body).toEqual(res.body);
  });

  it('이름·지역을 안 보내면 주소로 정함', async () => {
    const app = appWith();
    const { draftId } = await makeCourse(app);
    expect((await save(app, { draftId })).body).toMatchObject({ title: '성동구 데이트', region: '성동구' });
  });

  it('저장 버튼을 여러 번 눌러도 하나만 저장 (201 → 200)', async () => {
    const app = appWith();
    const { draftId } = await makeCourse(app);
    const first = await save(app, { draftId });
    const again = await save(app, { draftId });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.id).toBe(first.body.id);
    expect((await as(request(app).get('/api/courses'))).body.total).toBe(1);
  });

  it('남의 draftId·없는 draftId → 404 DRAFT_NOT_FOUND', async () => {
    const app = appWith();
    const { draftId } = await makeCourse(app);
    for (const r of [await save(app, { draftId }, OTHER_USER), await save(app, { draftId: crypto.randomUUID() })]) {
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe('DRAFT_NOT_FOUND');
    }
  });

  it.each([
    ['draftId 없음', {}],
    ['draftId 형식 틀림', { draftId: 'abc' }],
    ['빈 이름', { draftId: crypto.randomUUID(), title: '  ' }],
    ['긴 이름', { draftId: crypto.randomUUID(), title: '가'.repeat(41) }],
    ['모르는 항목(코스 내용을 직접 보냄)', { draftId: crypto.randomUUID(), course: {} }],
  ])('%s → 400, 한글 메시지', async (_n, body) => {
    const res = await save(appWith(), body);
    expect(res.status).toBe(400);
    for (const d of res.body.error.details) expect(d.message).toMatch(/[가-힣]/);
  });
});

describe('저장한 코스 목록·삭제', () => {
  it('최근순, total 은 전체 개수, limit=1 은 홈 화면용', async () => {
    const app = appWith();
    for (const title of ['첫째', '둘째', '셋째']) await save(app, { draftId: (await makeCourse(app)).draftId, title });
    const all = await as(request(app).get('/api/courses'));
    expect(all.body.total).toBe(3);
    expect(all.body.courses.map((c: { title: string }) => c.title)).toEqual(['셋째', '둘째', '첫째']);
    expect(all.body.courses[0]).toMatchObject({ placeCount: 2, placeNames: expect.any(Array) });
    expect(all.body.courses[0].course).toBeUndefined(); // 목록은 가볍게
    const one = await as(request(app).get('/api/courses?limit=1'));
    expect(one.body).toMatchObject({ total: 3, courses: [{ title: '셋째' }] });
    for (const limit of ['0', '101', 'abc', '1.5']) {
      expect((await as(request(app).get(`/api/courses?limit=${limit}`))).status).toBe(400);
    }
  });

  it('저장한 게 없으면 빈 목록', async () => {
    expect((await as(request(appWith()).get('/api/courses'))).body).toEqual({ total: 0, courses: [] });
  });

  it('남의 코스는 보기·삭제·목록 모두 안 됨', async () => {
    const app = appWith();
    const { body } = await save(app, { draftId: (await makeCourse(app)).draftId });
    const url = `/api/courses/${body.id}`;
    expect((await as(request(app).get(url), OTHER_USER)).status).toBe(404);
    expect((await as(request(app).delete(url), OTHER_USER)).status).toBe(404);
    expect((await as(request(app).get('/api/courses'), OTHER_USER)).body.total).toBe(0);
    expect((await as(request(app).get(url))).status).toBe(200);
  });

  it('삭제하면 목록·상세에서 사라지고, 다시 지우면 404', async () => {
    const app = appWith();
    const { body } = await save(app, { draftId: (await makeCourse(app)).draftId });
    const url = `/api/courses/${body.id}`;
    expect((await as(request(app).delete(url))).body).toEqual({ deleted: true, id: body.id });
    expect((await as(request(app).get(url))).body.error.code).toBe('COURSE_NOT_FOUND');
    expect((await as(request(app).delete(url))).status).toBe(404);
  });

  it('이상한 id → 404, 헤더 없음 → 400', async () => {
    const app = appWith();
    expect((await as(request(app).get("/api/courses/1' OR '1'='1"))).status).toBe(404);
    for (const r of [request(app).get('/api/courses'), request(app).post('/api/courses'), request(app).get('/api/courses/x'), request(app).delete('/api/courses/x')]) {
      expect((await r).body.error.code).toBe('USER_ID_REQUIRED');
    }
  });
});

describe('SavedCourseService', () => {
  const times = { retime: async (c: CourseResult) => c };
  const course = {
    date: '2026-11-14', transport: 'walk', stops: [{ name: 'A', address: '어딘가' }],
    summary: { startAt: '13:00', endAt: '14:00', placeCount: 1, costForTwo: 0, unknownPriceCount: 0 },
  } as unknown as CourseResult;

  it('1시간이 지난 결과는 저장 못 하지만, 이미 저장한 건 다시 눌러도 괜찮음', async () => {
    let now = 0;
    const s = new SavedCourseService(new InMemorySavedCourseRepository(), times, () => now);
    const a = s.keepDraft(USER, course);
    const b = s.keepDraft(USER, course);
    expect((await s.save(USER, { draftId: a })).course.title).toBe('우리의 데이트'); // 주소에 구가 없을 때
    now = 60 * 60 * 1000 + 1;
    expect((await s.save(USER, { draftId: a })).created).toBe(false);
    await expect(s.save(USER, { draftId: b })).rejects.toMatchObject({ code: 'DRAFT_NOT_FOUND' });
  });

  it(`최대 ${SAVED_MAX}개`, async () => {
    const s = new SavedCourseService(new InMemorySavedCourseRepository(), times);
    for (let i = 0; i < SAVED_MAX; i++) await s.save(USER, { draftId: s.keepDraft(USER, course) });
    await expect(s.save(USER, { draftId: s.keepDraft(USER, course) })).rejects.toMatchObject({ code: 'SAVED_FULL' });
  });
});
