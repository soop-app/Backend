import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { appWith, fakeKakao, kakaoPlace } from './helpers.js';

const search = (app: ReturnType<typeof appWith>, q?: string) =>
  request(app).get('/api/locations/search').query(q === undefined ? {} : { q });

describe('GET /api/locations/search', () => {
  it('데이트 장소가 아닌 곳(역)도 후보로 주고, 필요한 값만 내려줌', async () => {
    const kakao = fakeKakao({}, [kakaoPlace('1', '잠실역 2호선', null), kakaoPlace('2', '잠실역 8호선', null)]);
    const res = await search(appWith(kakao), ' 잠실역 ');
    expect(res.status).toBe(200);
    expect(res.body.locations).toHaveLength(2);
    expect(res.body.locations[0]).toEqual({ name: '잠실역 2호선', address: '서울 송파구 (카카오 주소)', lat: 37.5135, lng: 127.1 });
    expect(kakao.searchKeyword).toHaveBeenCalledWith('잠실역', undefined, 10);
  });

  it('결과 없음 → 빈 배열', async () => {
    expect((await search(appWith(fakeKakao()), '없는곳')).body).toEqual({ locations: [] });
  });

  it.each([[undefined], ['  '], ['가'.repeat(51)]])('검색어가 이상하면 400 (%s)', async (q) => {
    const res = await search(appWith(fakeKakao()), q);
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].message).toMatch(/검색어/);
  });

  it('카카오 키가 없거나 실패하면 503, 내부 이유는 숨김', async () => {
    const broken = fakeKakao();
    broken.searchKeyword.mockRejectedValue(new Error('secret reason'));
    for (const app of [appWith(null), appWith(broken)]) {
      const res = await search(app, '잠실역');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('SEARCH_UNAVAILABLE');
      expect(JSON.stringify(res.body)).not.toContain('secret');
    }
  });
});
