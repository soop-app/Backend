import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { kakaoLinkPoint } from '../src/places/placeView.js';
import { appWith, USER } from './helpers.js';

describe('코스 전체 길찾기 링크', () => {
  it.each(['walk', 'car'])('%s: 출발 → 장소들을 방문 순서대로', async (transport) => {
    const app = appWith();
    for (const placeId of ['db:1', 'db:3']) {
      await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId });
    }
    const res = await request(app).post('/api/courses/optimize').set('X-User-Id', USER).send({
      date: '2026-11-14', startTime: '13:00', transport,
      start: { name: '성수역 3번 출구', lat: 37.5447, lng: 127.0557 },
    });
    const [head, ...points] = decodeURIComponent(res.body.directionsUrl).split(`/by/${transport}/`)[1]!.split('/');
    expect(res.body.directionsUrl).toMatch(/^https:\/\/map\.kakao\.com\/link\/by\//);
    expect(head).toBe('성수역 3번 출구,37.5447,127.0557');
    expect(points).toEqual(res.body.stops.map((s: { name: string; lat: number; lng: number }) => `${s.name},${s.lat},${s.lng}`));
  });

  it('transit: 전체 링크는 경유지를 못 넣어 null, 구간 링크는 대중교통(또는 걷기)', async () => {
    const app = appWith();
    const start = { name: '강남역', lat: 37.4979, lng: 127.0276 };
    const optimize = () => request(app).post('/api/courses/optimize').set('X-User-Id', USER)
      .send({ date: '2026-11-14', startTime: '13:00', transport: 'transit', start });
    await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId: 'db:1' });
    const one = (await optimize()).body;
    expect(one.stops[0].travelFromPrevious.mode).toBe('transit');
    expect(one.directionsUrl).toContain('https://map.kakao.com/link/by/traffic/');
    await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId: 'db:3' });
    const two = (await optimize()).body;
    expect(two.directionsUrl).toBeNull();
    expect(two.stops[0].directionsUrl).toContain('/link/by/traffic/');
    expect(two.stops[1].travelFromPrevious.mode).toBe('walk'); // 성수 안에서는 걷는 게 빠름
    expect(two.stops[1].directionsUrl).toContain('/link/by/walk/');
    expect(two.warnings.join(' ')).toMatch(/막차/);
  });

  it('도보 코스에 15분 넘는 구간이 있으면 그 구간만 대중교통', async () => {
    const app = appWith();
    for (const placeId of ['db:1', 'db:3']) await request(app).post('/api/cart/items').set('X-User-Id', USER).send({ placeId });
    const { body } = await request(app).post('/api/courses/optimize').set('X-User-Id', USER)
      .send({ date: '2026-11-14', startTime: '13:00', transport: 'walk', start: { name: '강남역', lat: 37.4979, lng: 127.0276 } });
    expect(body.transport).toBe('walk');
    expect(body.stops.map((s: { travelFromPrevious: { mode: string } }) => s.travelFromPrevious.mode)).toEqual(['transit', 'walk']);
    expect(body.stops[0].directionsUrl).toContain('/link/by/traffic/');
    expect(body.stops[1].directionsUrl).toContain('/link/from/');
    expect(body.directionsUrl).toBeNull();
  });

  it('이름의 쉼표·슬래시가 링크를 깨뜨리지 않음', () => {
    expect(decodeURIComponent(kakaoLinkPoint('A,B/C 카페', { lat: 1, lng: 2 }))).toBe('A B C 카페,1,2');
    expect(decodeURIComponent(kakaoLinkPoint(',/', { lat: 1, lng: 2 }))).toBe('장소,1,2');
  });
});
