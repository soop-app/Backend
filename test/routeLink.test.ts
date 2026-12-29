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

  it('이름의 쉼표·슬래시가 링크를 깨뜨리지 않음', () => {
    expect(decodeURIComponent(kakaoLinkPoint('A,B/C 카페', { lat: 1, lng: 2 }))).toBe('A B C 카페,1,2');
    expect(decodeURIComponent(kakaoLinkPoint(',/', { lat: 1, lng: 2 }))).toBe('장소,1,2');
  });
});
