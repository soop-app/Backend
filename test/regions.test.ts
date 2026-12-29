import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createApp, type AppOptions } from '../src/app.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { normalizeRegion } from '../src/places/region.js';
import { DEFAULT_REGIONS, InMemoryRegionRepository, PostgresRegionRepository, type RegionRepository } from '../src/places/regionRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';

const appWith = (o: Partial<AppOptions> = {}) => createApp({ places: new InMemoryPlaceRepository(SEED_PLACES), kakao: null, ...o });
const url = process.env.TEST_DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: url }) : null;
afterAll(() => pool?.end());

describe.each([['메모리', () => new InMemoryRegionRepository()], ...(pool ? [['PostgreSQL', () => new PostgresRegionRepository(pool)] as const] : [])] as Array<[string, () => RegionRepository]>)(
  'GET /api/regions (%s)',
  (_n, regions) => {
    it('홈 화면 순서대로 성수동·홍대·강남. 로그인 없이 볼 수 있음', async () => {
      const res = await request(appWith({ regions: regions(), allowGuest: false })).get('/api/regions');
      expect(res.status).toBe(200);
      expect(res.body.regions.map((r: { name: string }) => r.name)).toEqual(['성수동', '홍대', '강남']);
      expect(Object.keys(res.body.regions[0])).toEqual(['name', 'lat', 'lng']);
    });

    it('목록의 이름을 그대로 검색에 넣으면 됨. 등록된 장소가 없는 지역도 404 가 아니라 빈 결과', async () => {
      const app = appWith({ regions: regions() });
      const { regions: list } = (await request(app).get('/api/regions')).body;
      const total: Record<string, number> = {};
      for (const r of list) {
        const res = await request(app).get('/api/places/search').query({ region: r.name });
        expect([r.name, res.status]).toEqual([r.name, 200]);
        expect(res.body.center).toEqual({ lat: r.lat, lng: r.lng });
        total[r.name] = res.body.total;
      }
      expect(total).toEqual({ 성수동: 9, 홍대: 2, 강남: 0 });
    });
  },
);

it('등록된 지역은 중심 위치를 카카오에 묻지 않음', async () => {
  const kakao = { searchKeyword: vi.fn(async () => []), searchCategory: vi.fn(async () => []), findNearestStation: vi.fn(async () => null) };
  await request(appWith({ kakao })).get('/api/places/search').query({ region: '강남' });
  expect(kakao.searchKeyword).not.toHaveBeenCalled();
});

it('목록에 없는 지역은 예전처럼 404', async () => {
  expect((await request(appWith()).get('/api/places/search').query({ region: '제주' })).body.error.code).toBe('REGION_NOT_FOUND');
});

it('지역 이름은 겹치지 않고, 실제 서울 안의 좌표', () => {
  expect(new Set(DEFAULT_REGIONS.map((r) => normalizeRegion(r.name))).size).toBe(DEFAULT_REGIONS.length);
  for (const r of DEFAULT_REGIONS) {
    expect(r.lat).toBeGreaterThan(37.42); expect(r.lat).toBeLessThan(37.71);
    expect(r.lng).toBeGreaterThan(126.76); expect(r.lng).toBeLessThan(127.19);
  }
});

it.skipIf(!pool)('DB: 숨긴 지역은 목록에서 빠지고, 순서를 바꿀 수 있고, schema.sql 을 다시 실행해도 바꾼 내용이 유지됨', async () => {
  const { readFile } = await import('node:fs/promises');
  const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  const c = await pool!.connect();
  try {
    await c.query('BEGIN');
    await c.query('CREATE SCHEMA region_test; SET LOCAL search_path TO region_test');
    await c.query(schema);
    await c.query(`UPDATE regions SET is_active = FALSE WHERE key = '홍대'; UPDATE regions SET sort_order = 0 WHERE key = '강남'`);
    await c.query(schema);
    expect((await new PostgresRegionRepository(c as unknown as pg.Pool).list()).map((r) => r.name)).toEqual(['강남', '성수동']);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});
