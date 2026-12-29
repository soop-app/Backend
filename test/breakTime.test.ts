import { readFile } from 'node:fs/promises';
import pg from 'pg';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { InMemoryPlaceRepository } from '../src/places/inMemoryPlaceRepository.js';
import { PostgresPlaceRepository } from '../src/places/postgresPlaceRepository.js';
import { SEED_PLACES } from '../src/places/seedData.js';
import type { OpeningHours, Place } from '../src/types.js';

const SAT = '2026-11-14';
const withHours = (hours: OpeningHours[], extra: Partial<Place> = {}): Place => ({ ...SEED_PLACES[2]!, hours, stayMinutes: 80, ...extra });
/** 11:30~21:30, 15:00~17:00 휴식 (토요일) */
const BREAK = [{ day: 6, open: '17:00', close: '21:30' }, { day: 6, open: '11:30', close: '15:00' }]; // 일부러 뒤섞음
const appWith = (p: Place) => createApp({ places: new InMemoryPlaceRepository([p]), kakao: null });
const search = async (p: Place, q: object) =>
  (await request(appWith(p)).get('/api/places/search').query({ region: '성수', date: SAT, ...q })).body.places[0];

describe('브레이크 타임: 화면에 보이는 영업시간', () => {
  it('첫 시작~마지막 끝과 쉬는 시간을 따로 알려줌', async () => {
    expect((await search(withHours(BREAK), {})).hoursOnDate).toEqual({ open: '11:30', close: '21:30', breaks: [{ start: '15:00', end: '17:00' }] });
  });
  it('쉬는 시간이 없으면 breaks 는 빈 목록', async () => {
    expect((await search(withHours([{ day: 6, open: '10:00', close: '22:00' }]), {})).hoursOnDate).toEqual({ open: '10:00', close: '22:00', breaks: [] });
  });
});

describe('브레이크 타임: 선택한 시간에 갈 수 있는지', () => {
  const status = async (startTime: string, endTime: string, hours = BREAK) => (await search(withHours(hours), { startTime, endTime })).openStatus;

  it('데이트 시간 중에 쉬는 시간이 끼어 있어도, 쉬기 전후로 머물 수 있으면 open', async () => {
    expect(await status('13:00', '19:00')).toBe('open');
  });
  it('데이트 시간이 모두 쉬는 시간이면 closed', async () => {
    expect(await status('15:00', '17:00')).toBe('closed');
  });
  it('쉬기 전후로 남는 시간이 머무는 시간(80분)보다 짧으면 closed', async () => {
    expect(await status('14:00', '18:00')).toBe('closed');
  });
  it('문 닫는 시각을 넘기면 예전처럼 closed', async () => {
    expect(await status('18:00', '22:00')).toBe('closed');
  });
  it('쉬었다가 새벽까지 여는 곳', async () => {
    const late = [{ day: 6, open: '11:30', close: '15:00' }, { day: 6, open: '17:00', close: '02:00' }];
    expect(await status('13:00', '24:00', late)).toBe('open');
  });
});

describe('브레이크 타임: 경로 최적화', () => {
  const optimize = async (startTime: string) => {
    const app = appWith(withHours(BREAK));
    const user = 'break-user-1';
    await request(app).post('/api/cart/items').set('X-User-Id', user).send({ placeId: 'db:3' });
    return (await request(app).post('/api/courses/optimize').set('X-User-Id', user)
      .send({ date: SAT, startTime, start: { name: '바로 앞', lat: SEED_PLACES[2]!.lat, lng: SEED_PLACES[2]!.lng }, transport: 'walk' })).body.stops[0];
  };
  it('쉬기 전에 다 못 먹으면 쉬는 시간이 끝날 때까지 기다림', async () => {
    expect(await optimize('14:30')).toMatchObject({ startAt: '17:00', leaveAt: '18:20' });
  });
  it('쉬기 전에 끝나면 바로 들어감', async () => {
    expect((await optimize('13:00')).waitMinutes).toBe(0);
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('브레이크 타임 (실제 DB)', () => {
  const pool = new pg.Pool({ connectionString: url });
  afterAll(() => pool.end());

  it('예전 DB(하루 한 줄)의 영업시간을 지키면서, 하루에 두 줄을 넣을 수 있게 바뀜', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`CREATE SCHEMA old_hours; SET LOCAL search_path TO old_hours`);
      const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
      await c.query(schema);
      await c.query(`ALTER TABLE place_hours DROP CONSTRAINT place_hours_pkey; ALTER TABLE place_hours ADD PRIMARY KEY (place_id, day_of_week);
        INSERT INTO places (id, name, category, region, address, lat, lng, price_min, price_max, stay_minutes) VALUES (1, 'a', 'cafe', '성수', 'x', 37, 127, 0, 0, 60);
        INSERT INTO place_hours VALUES (1, 6, '11:30', '15:00')`);
      await c.query(schema);
      await c.query(schema);
      await c.query(`INSERT INTO place_hours VALUES (1, 6, '17:00', '21:30')`);
      const repo = new PostgresPlaceRepository(c as unknown as pg.Pool);
      expect((await repo.findActiveById(1))!.hours).toEqual([{ day: 6, open: '11:30', close: '15:00' }, { day: 6, open: '17:00', close: '21:30' }]);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
