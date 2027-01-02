import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';
import { KakaoTravelTimes, PARKING_MINUTES, type FetchLike, type TravelTimes } from '../src/routing/travelTimes.js';
import { InMemorySavedCourseRepository } from '../src/saved/savedCourseRepository.js';
import type { LatLng } from '../src/types.js';

const A = { lat: 37.5446, lng: 127.0557 };
const B = { lat: 37.545, lng: 127.0545 };

/** 카카오맵 도보 경로 조회 공식 문서의 응답 모양 */
const walkOk = (totalDistance: number, totalTime: number) => ({
  status: 'OK',
  route: { properties: { totalDistance, totalTime, landingUrl: 'https://map.kakao.com/link/by/walk/x' }, legs: [] },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function client(respond: (url: URL) => Response | Promise<Response>) {
  const calls: URL[] = [];
  const fetchImpl: FetchLike = async (url) => {
    const u = new URL(url);
    calls.push(u);
    return respond(u);
  };
  const fallbacks: string[] = [];
  const c = new KakaoTravelTimes('test-key', fetchImpl, 1000, (r) => fallbacks.push(r));
  return { c, calls, fallbacks };
}

describe('KakaoTravelTimes', () => {
  it('도보: 공식 문서의 요청 이름(start_x = 경도)과 응답 모양, 초 → 분 올림', async () => {
    const { c, calls } = client(() => json(walkOk(812, 601)));
    const leg = await c.leg(A, B, 'walk');
    expect(leg).toEqual({ minutes: 11, distanceMeters: 812, estimated: false });
    expect(calls[0]!.origin + calls[0]!.pathname).toBe('https://dapi.kakao.com/v2/routing/walk');
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({
      start_x: '127.0557',
      start_y: '37.5446',
      end_x: '127.0545',
      end_y: '37.545',
    });
  });

  it('도보: 출발지와 도착지가 같으면(SAME_POINT) 0분', async () => {
    const { c } = client(() => json({ status: 'SAME_POINT' }));
    expect(await c.leg(A, A, 'walk')).toEqual({ minutes: 0, distanceMeters: 0, estimated: false });
  });

  it('자동차: 카카오모빌리티 길찾기 + 주차 시간', async () => {
    const { c, calls } = client(() => json({ routes: [{ result_code: 0, summary: { distance: 3200, duration: 540 } }] }));
    const leg = await c.leg(A, B, 'car');
    expect(leg).toEqual({ minutes: 9 + PARKING_MINUTES, distanceMeters: 3200, estimated: false });
    expect(calls[0]!.host).toBe('apis-navi.kakaomobility.com');
  });

  it('자동차: 너무 가까우면(104) 0분', async () => {
    const { c } = client(() => json({ routes: [{ result_code: 104 }] }));
    expect(await c.leg(A, B, 'car')).toEqual({ minutes: 0, distanceMeters: 0, estimated: false });
  });

  it.each([
    ['형식이 다른 응답', () => json({ what: 1 })],
    ['경로 없음', () => json({ status: 'ROUTE_RESULT_NOT_FOUND' })],
    ['쿼터 초과', () => json({}, 429)],
  ])('%s → 직선거리 추정으로 대신 (estimated: true)', async (_n, respond) => {
    const { c, fallbacks } = client(respond);
    const leg = await c.leg(A, B, 'walk');
    expect(leg.estimated).toBe(true);
    expect(leg.minutes).toBeGreaterThan(0);
    expect(fallbacks).toHaveLength(1);
  });

  it('네트워크 실패도 추정으로 대신', async () => {
    const c = new KakaoTravelTimes('k', async () => { throw new Error('ECONNRESET'); }, 1000, () => {});
    expect((await c.leg(A, B, 'walk')).estimated).toBe(true);
  });

  it('카카오 규칙: 도보 결과를 캐시하지 않음', async () => {
    const { c, calls } = client(() => json(walkOk(10, 60)));
    await c.leg(A, B, 'walk');
    await c.leg(A, B, 'walk');
    expect(calls).toHaveLength(2);
  });
});

/** 카카오맵 대중교통 경로 조회 공식 문서의 응답 모양 */
const ride = (totalTime: number, name = '2호선') => ({
  properties: { type: 'SUBWAY', totalDistance: 9000, totalTime, transfers: 0, fare: { value: 1550 } },
  steps: [
    { properties: { type: 'WALKING', guidance: '걷기', distance: 200, time: 181 } },
    { properties: { type: 'SUBWAY', guidance: '', distance: 8800, time: 900, stops: [{ name: '강남' }, { name: '역삼' }, { name: '성수' }], vehicles: [{ name, type: '일반' }] } },
  ],
});
const transitOk = (...routes: unknown[]) => ({ status: 'OK', properties: { total: routes.length }, routes });

describe('KakaoTravelTimes 대중교통', () => {
  const FAR = { lat: 37.4979, lng: 127.0276 }; // 강남역 (A 에서 약 5.7km)
  const MID = { lat: 37.5526, lng: 127.0557 }; // A 에서 약 890m

  it('공식 문서의 주소·요청 이름, 가장 빠른 경로, 노선·요금 안내', async () => {
    const { c, calls } = client(() => json(transitOk(ride(2400, '느린 길'), ride(1501))));
    expect(await c.leg(FAR, A, 'transit')).toEqual({
      minutes: 26, distanceMeters: 9000, estimated: false,
      transit: {
        transfers: 0, farePerPerson: 1550,
        steps: [
          { type: 'walk', minutes: 4, lines: [], from: null, to: null },
          { type: 'subway', minutes: 15, lines: ['2호선'], from: '강남', to: '성수' },
        ],
      },
    });
    expect(calls[0]!.origin + calls[0]!.pathname).toBe('https://dapi.kakao.com/v2/routing/publictraffic');
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({ start_x: '127.0276', start_y: '37.4979', end_x: '127.0557', end_y: '37.5446' });
  });

  it('가까운 곳은 대중교통을 조회하지 않고 도보 길찾기', async () => {
    const { c, calls } = client(() => json(walkOk(150, 120)));
    expect(await c.leg(A, B, 'transit')).toEqual({ minutes: 2, distanceMeters: 150, estimated: false, mode: 'walk' });
    expect(calls.map((u) => u.pathname)).toEqual(['/v2/routing/walk']);
  });

  it('조회해 보니 걷는 게 더 빠르면 도보', async () => {
    const { c } = client((u) => json(u.pathname.endsWith('walk') ? walkOk(1000, 840) : transitOk(ride(1800))));
    expect(await c.leg(A, MID, 'transit')).toMatchObject({ mode: 'walk', minutes: 14 });
  });

  it('도보 추정이 더 빨라도 실제 도보가 더 느리면 대중교통', async () => {
    const { c } = client((u) => json(u.pathname.endsWith('walk') ? walkOk(3000, 2400) : transitOk(ride(1800))));
    const leg = await c.leg(A, MID, 'transit');
    expect(leg.minutes).toBe(30);
    expect(leg.mode).toBeUndefined();
  });

  it.each([
    ['경로 없음', () => json({ status: 'NO_RESULTS' })],
    ['형식이 다른 응답', () => json({ status: 'OK', routes: [{}] })],
    ['쿼터 초과', () => json({}, 429)],
  ])('%s → 추정으로 대신, 노선 안내 없음', async (_n, respond) => {
    const { c, fallbacks } = client(respond);
    const leg = await c.leg(FAR, A, 'transit');
    expect(leg.estimated).toBe(true);
    expect(leg.minutes).toBeGreaterThan(0);
    expect(leg.transit).toBeUndefined();
    expect(fallbacks).toHaveLength(1);
  });

  it('카카오 규칙: 대중교통 결과는 캐시하지 않음', async () => {
    const { c, calls } = client(() => json(transitOk(ride(1500))));
    await c.leg(FAR, A, 'transit');
    await c.leg(FAR, A, 'transit');
    expect(calls).toHaveLength(2);
  });
});

describe('걷기 기준 (도보 코스)', () => {
  const NEAR = { lat: 37.5536, lng: 127.0557 }; // A 에서 직선 약 1km
  const FAR = { lat: 37.4979, lng: 127.0276 };
  const byPath = (walk: unknown, transit: unknown) => client((u) => json(u.pathname.endsWith('walk') ? walk : transit));

  it('15분보다 짧으면 걷기, 딱 15분부터 대중교통 (5분까지는 더 걸려도)', async () => {
    const ok = byPath(walkOk(1000, 840), transitOk(ride(300)));
    expect(await ok.c.leg(A, NEAR, 'walk')).toEqual({ minutes: 14, distanceMeters: 1000, estimated: false });
    expect(ok.calls).toHaveLength(1);
    const over = byPath(walkOk(1001, 900), transitOk(ride(1200)));
    expect(await over.c.leg(A, NEAR, 'walk')).toMatchObject({ mode: 'transit', minutes: 20, estimated: false, transit: { farePerPerson: 1550 } });
  });

  it.each([[5, 'transit'], [10, 'transit'], [11, 'walk'], [15, 'walk']])('걷기 10분인 구간, 기준 %i분 → %s', async (limit, mode) => {
    const { c } = byPath(walkOk(600, 600), transitOk(ride(900)));
    expect((await c.leg(A, NEAR, 'walk', limit)).mode ?? 'walk').toBe(mode);
  });

  it.each([['walk', 5], ['walk', 15], ['transit', 5]] as const)('%s 코스, 기준 %i분: 대중교통이 걷기보다 5분 넘게 더 걸리면 걷기', async (transport, limit) => {
    const { c } = byPath(walkOk(1300, 1200), transitOk(ride(1560)));
    expect((await c.leg(A, NEAR, transport, limit)).minutes).toBe(20);
  });

  it('먼 곳도 대중교통이 걷기보다 5분 넘게 더 걸리면 걷기', async () => {
    const { c, calls } = byPath(walkOk(8000, 6000), transitOk(ride(7200)));
    expect(await c.leg(A, FAR, 'walk')).toEqual({ minutes: 100, distanceMeters: 8000, estimated: false });
    expect(calls).toHaveLength(2);
  });

  it('타러 가느라 걷는 시간이 그냥 걷는 것만큼 길면 걷기', async () => {
    const far = ride(700);
    far.steps[0]!.properties.time = 360;
    const { c } = byPath(walkOk(380, 360), transitOk(far));
    expect(await c.leg(A, NEAR, 'walk', 5)).toEqual({ minutes: 6, distanceMeters: 380, estimated: false });
  });

  it('직선으로도 15분이 넘게 먼 곳은 도보를 조회하지 않음', async () => {
    const { c, calls } = byPath(walkOk(1, 1), transitOk(ride(1500)));
    expect((await c.leg(A, FAR, 'walk')).mode).toBe('transit');
    expect(calls.map((u) => u.pathname)).toEqual(['/v2/routing/publictraffic']);
  });

  it('대중교통 경로가 없으면 실제 도보 시간으로 걷기', async () => {
    const { c } = byPath(walkOk(1300, 1200), { status: 'NO_RESULTS' });
    expect(await c.leg(A, NEAR, 'walk')).toEqual({ minutes: 20, distanceMeters: 1300, estimated: false });
  });

  it('길찾기가 모두 안 되면 추정도 같은 기준', async () => {
    const { c } = client(() => json({}, 429));
    expect(await c.leg(A, FAR, 'walk')).toMatchObject({ mode: 'transit', estimated: true });
  });

  it('대중교통 코스도 15분을 넘으면 걷기가 더 빨라도 대중교통', async () => {
    const { c } = byPath(walkOk(1300, 1200), transitOk(ride(1500)));
    const leg = await c.leg(A, NEAR, 'transit');
    expect(leg.minutes).toBe(25);
    expect(leg.mode).toBeUndefined();
  });

  it('중간에 15분 넘게 걷는 경로는 더 빨라도 피함', async () => {
    const longWalk = ride(1000, '많이 걷는 길');
    longWalk.steps[0]!.properties.time = 960;
    const { c } = byPath(walkOk(1, 1), transitOk(longWalk, ride(1500)));
    expect((await c.leg(FAR, A, 'transit')).minutes).toBe(25);
  });
});

describe('취향 조사의 걷기 선호 → 코스', () => {
  it.each([['less', 5], ['normal', 10], ['more', 15], [null, 15], [undefined, 15]])('%s → %i분', async (walking, limit) => {
    const leg = vi.fn(async () => ({ minutes: 7, distanceMeters: 500, estimated: false }));
    const app = createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, travel: { leg }, rateLimitPerMinute: 10_000 });
    const as = (r: request.Test) => r.set('X-User-Id', 'walking-user-0001');
    if (walking !== undefined) await as(request(app).put('/api/me/taste')).send({ food: [], activities: [], place: null, mood: null, walking }).expect(200);
    await as(request(app).post('/api/cart/items')).send({ placeId: 'db:1' });
    const made = (await as(request(app).post('/api/courses/optimize')).send({ date: '2026-11-14', startTime: '13:00', transport: 'walk', start: { name: '출발', ...A } })).body;
    expect(made.walkLimitMinutes).toBe(limit);
    const saved = (await as(request(app).post('/api/courses')).send({ draftId: made.draftId })).body;
    // 저장한 뒤 선호를 바꿔도 저장한 코스는 만들 때의 기준으로 다시 계산
    await as(request(app).put('/api/me/taste')).send({ food: [], activities: [], place: null, mood: null, walking: 'normal' });
    await as(request(app).get(`/api/courses/${saved.id}`)).expect(200);
    expect(leg.mock.calls.map((c) => (c as unknown[])[3])).toEqual([limit, limit]);
  });
});

describe('코스 저장: 카카오 이동 시간은 저장하지 않음', () => {
  it('저장소에는 추정치만, 열 때마다 새로 조회한 값', async () => {
    let minutes = 99;
    const transit = { transfers: 0, farePerPerson: 1550, steps: [] };
    const travel: TravelTimes = { leg: async () => ({ minutes, distanceMeters: 9000, estimated: false, transit }) };
    const repo = new InMemorySavedCourseRepository();
    const app = createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, travel, savedCourses: repo, rateLimitPerMinute: 10_000 });
    const as = (r: request.Test) => r.set('X-User-Id', 'transit-user-0001');
    await as(request(app).post('/api/cart/items')).send({ placeId: 'db:1' });
    const settings = { start: { name: '강남역', lat: 37.4979, lng: 127.0276 }, transport: 'transit', budgetMin: null, budgetMax: null };
    expect((await as(request(app).put('/api/cart/settings')).send(settings)).status).toBe(200);
    const made = (await as(request(app).post('/api/courses/optimize')).send({ date: '2026-11-14', startTime: '13:00' })).body;
    expect(made.transport).toBe('transit');
    expect(made.stops[0].travelFromPrevious).toEqual({ mode: 'transit', minutes: 99, distanceMeters: 9000, estimated: false, transit });
    const saved = (await as(request(app).post('/api/courses')).send({ draftId: made.draftId })).body;
    expect(saved.course.stops[0].arriveAt).toBe('14:39'); // 저장 직후에는 방금 본 그대로

    const stored = (await repo.find('transit-user-0001', saved.id))!.course;
    expect(stored.stops[0]!.travelFromPrevious).toMatchObject({ estimated: true, transit: null });
    expect(stored.stops[0]!.arriveAt).not.toBe('14:39');
    expect(stored.summary.travelMinutes).toBe(stored.stops[0]!.travelFromPrevious.minutes);
    expect(stored.summary.endAt).toBe(stored.stops[0]!.leaveAt);
    expect(stored.warnings.join(' ')).toMatch(/추정치/);

    minutes = 40; // 나중에 열었더니 길찾기 결과가 달라짐
    const opened = (await as(request(app).get(`/api/courses/${saved.id}`))).body;
    expect(opened.course.stops[0]).toMatchObject({ arriveAt: '13:40', travelFromPrevious: { minutes: 40, estimated: false, transit } });
    expect(opened.endAt).toBe(opened.course.stops[0].leaveAt);
    expect(opened.course.warnings.join(' ')).not.toMatch(/추정치/);

    minutes = 11 * 60; // 자정을 넘기면 에러 대신 안내
    const late = await as(request(app).get(`/api/courses/${saved.id}`));
    expect(late.status).toBe(200);
    expect(late.body.course.warnings.join(' ')).toMatch(/영업시간에 맞지 않는/);
  });
});

describe('최적 경로 + 실제 길찾기', () => {
  const USER = 'route-user-0001';
  /** 가짜 길찾기: 구간마다 정해 둔 시간 (모르면 10분) */
  const fakeTravel = (minutes: (from: LatLng, to: LatLng) => number) => {
    const leg = vi.fn(async (from: LatLng, to: LatLng) => ({ minutes: minutes(from, to), distanceMeters: 500, estimated: false }));
    return { leg } satisfies TravelTimes;
  };
  const appWithTravel = (travel: TravelTimes) =>
    createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, travel, rateLimitPerMinute: 10_000 });

  const body = {
    date: '2026-11-14',
    startTime: '13:00',
    start: { name: '성수역 3번 출구', lat: 37.5446, lng: 127.0557 },
    transport: 'walk',
  };

  it('길찾기 값을 쓰면 estimated: false, 추정 안내 문구 없음, 도착 시각에 반영', async () => {
    const travel = fakeTravel(() => 7);
    const app = appWithTravel(travel);
    for (const id of ['db:1', 'db:8']) {
      await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId: id });
    }
    const res = await request(app).post('/api/courses/optimize').set('X-User-Id', USER).send(body);
    expect(res.status).toBe(200);
    for (const s of res.body.stops) expect(s.travelFromPrevious).toMatchObject({ minutes: 7, estimated: false });
    expect(res.body.stops[0].arriveAt).toBe('13:07');
    expect(res.body.summary.travelMinutes).toBe(14);
    expect(res.body.warnings.join(' ')).not.toMatch(/추정치/);
    // 순서가 정해진 구간만 길찾기 (모든 조합을 다 부르지 않음)
    expect(travel.leg.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('길찾기로 보니 더 오래 걸리는 순서면 다른 순서로 바꿈', async () => {
    // 직선거리로는 카페(db:1)가 가깝지만, 실제 길은 출발지 → 카페가 아주 오래 걸린다고 가정
    const cafe = SEED_PLACES.find((p) => p.id === 1)!;
    const travel = fakeTravel((from, to) => (from.lat === body.start.lat && to.lat === cafe.lat && to.lng === cafe.lng ? 60 : 5));
    const app = appWithTravel(travel);
    for (const id of ['db:1', 'db:8']) {
      await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId: id });
    }
    const res = await request(app).post('/api/courses/optimize').set('X-User-Id', USER).send(body);
    expect(res.body.stops.map((s: { placeId: string }) => s.placeId)).toEqual(['db:8', 'db:1']);
    for (const s of res.body.stops) expect(s.travelFromPrevious.estimated).toBe(false);
  });
});
