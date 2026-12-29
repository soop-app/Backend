import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { COLUMNS, parsePlacesCsv } from '../src/import/placeCsv.js';
import { PlaceMatchError, savePlaces } from '../src/import/savePlaces.js';
import { PostgresPlaceRepository } from '../src/places/postgresPlaceRepository.js';

const REGIONS = ['성수동', '홍대', '강남'];
const GOOD: Record<string, string> = {
  이름: '테스트 파스타', 카테고리: '식당', '세부 분류': '양식', '한 줄 소개': '창가 자리가 있는, 파스타집', 지역: '성수동', 주소: '서울 성동구 테스트로 1',
  좌표: '37.5450, 127.0545', '카카오 장소 번호': '1234567', '1인 최소 가격': '18,000', '1인 최대 가격': '25000원', '머무는 시간(분)': '80',
  월: '휴무', 화: '11:30-15:00, 17:00-21:30', 수: '11:30-21:30', 목: '11:30-21:30', 금: '11:30-02:00', 토: '9:00~24:00', 일: '00:00-24:00',
  태그: '양식, 감성', 실내: '예', '가까운 역': '뚝섬역', '역에서 도보(분)': '5', '사진 주소': 'https://example.com/a.jpg', '확인한 날짜': '2026-12-29',
};
const q = (v: string) => `"${v.replaceAll('"', '""')}"`;
const csv = (...rows: Array<Record<string, string>>) => Buffer.from([COLUMNS, ...rows.map((r) => COLUMNS.map((c) => r[c] ?? ''))].map((r) => r.map(q).join(',')).join('\r\n'));
const parse = (...rows: Array<Record<string, string>>) => parsePlacesCsv(csv(...rows), REGIONS);
const errorsOf = (change: Record<string, string>) => parse({ ...GOOD, ...change }).errors;

describe('장소 시트 읽기', () => {
  it('한 줄을 장소로 바꿈', () => {
    const r = parse(GOOD);
    expect(r.errors).toEqual([]);
    expect(r.places).toEqual([{
      row: 2, name: '테스트 파스타', category: 'restaurant', subCategory: '양식', description: '창가 자리가 있는, 파스타집', region: '성수', address: '서울 성동구 테스트로 1',
      lat: 37.545, lng: 127.0545, kakaoPlaceId: '1234567', priceMin: 18000, priceMax: 25000, stayMinutes: 80, tags: ['양식', '감성'], isIndoor: true,
      stationName: '뚝섬역', stationWalkMinutes: 5, imageUrl: 'https://example.com/a.jpg', verifiedAt: '2026-12-29',
      hours: [
        { day: 2, open: '11:30', close: '15:00' }, { day: 2, open: '17:00', close: '21:30' }, { day: 3, open: '11:30', close: '21:30' }, { day: 4, open: '11:30', close: '21:30' },
        { day: 5, open: '11:30', close: '02:00' }, { day: 6, open: '09:00', close: '24:00' }, { day: 0, open: '00:00', close: '24:00' },
      ],
    }]);
  });

  it('꼭 필요하지 않은 칸은 비워도 됨. 최대 가격은 최소 가격, 머무는 시간은 카테고리 기본값', () => {
    const optional = ['세부 분류', '한 줄 소개', '카카오 장소 번호', '1인 최대 가격', '머무는 시간(분)', '태그', '실내', '가까운 역', '역에서 도보(분)', '사진 주소'];
    const r = parse({ ...GOOD, ...Object.fromEntries(optional.map((c) => [c, ''])) });
    expect(r.errors).toEqual([]);
    expect(r.places[0]).toMatchObject({ subCategory: null, description: null, kakaoPlaceId: null, priceMax: 18000, stayMinutes: 70, tags: [], isIndoor: null, stationName: null, stationWalkMinutes: null, imageUrl: null });
  });

  it('카카오맵 장소 주소를 붙여 넣어도 번호만 꺼냄', () => {
    expect(parse({ ...GOOD, '카카오 장소 번호': 'https://place.map.kakao.com/987' }).places[0]!.kakaoPlaceId).toBe('987');
  });

  it('구글 시트가 날짜를 "2026. 12. 9" 로 바꿔도 읽음', () => {
    expect(parse({ ...GOOD, '확인한 날짜': '2026. 12. 9' }).places[0]!.verifiedAt).toBe('2026-12-09');
  });

  it('엑셀이 저장한 한글 CSV(CP949)와 BOM 이 붙은 UTF-8 을 모두 읽음', () => {
    const text = csv(GOOD).toString();
    expect(parsePlacesCsv(Buffer.from('\uFEFF' + text), REGIONS).places).toHaveLength(1);
    const cp949 = Buffer.concat([Buffer.from([0xc0, 0xcc, 0xb8, 0xa7]), Buffer.from('\r\n')]); // '이름'
    expect(parsePlacesCsv(cp949, REGIONS).errors[0]!.message).not.toContain('이름,'); // '이름' 칸은 알아봄
    expect(parsePlacesCsv(cp949, REGIONS).errors[0]!.message).toContain('카테고리');
  });

  it('빈 줄과 [예시] 줄은 건너뛰고, 줄 번호는 시트의 행 번호와 같음', () => {
    const r = parse({ ...GOOD, 이름: '[예시] 가게' }, {}, { ...GOOD, 카테고리: '술집' });
    expect(r.skippedExamples).toBe(1);
    expect(r.errors).toMatchObject([{ row: 4, column: '카테고리' }]);
  });
});

describe('잘못 적은 칸 알려주기', () => {
  it.each([
    ['이름', ''], ['카테고리', '술집'], ['지역', '성수역'], ['주소', ''], ['좌표', '성수동'], ['좌표', '127.0545, 37.5450'], ['카카오 장소 번호', '없음'],
    ['1인 최소 가격', '만원'], ['1인 최소 가격', ''], ['1인 최대 가격', '1000'], ['머무는 시간(분)', '5'], ['월', ''], ['월', '11시-20시'], ['월', '20:00-20:00'], ['월', '25:00-26:00'],
    ['월', '11:00-15:00, 14:00-20:00'], ['월', '18:00-02:00, 20:00-22:00'], ['태그', '양식, 존맛'], ['실내', '글쎄'], ['역에서 도보(분)', ''], ['사진 주소', 'http://example.com/a.jpg'], ['사진 주소', 'javascript:alert(1)'],
    ['확인한 날짜', ''], ['확인한 날짜', '2026-02-30'],
  ])('%s = "%s"', (column, value) => {
    expect(errorsOf({ [column]: value })).toMatchObject([{ row: 2, column }]);
  });

  it('여러 줄의 여러 오류를 한 번에 모두 알려줌', () => {
    expect(parse({ ...GOOD, 카테고리: 'x', 월: '' }, { ...GOOD, 이름: '', '카카오 장소 번호': '' }).errors.map((e) => [e.row, e.column])).toEqual([[2, '카테고리'], [2, '월'], [3, '이름']]);
  });

  it('같은 장소를 두 번 적으면 알려줌 (카카오 번호 또는 지역+이름)', () => {
    expect(parse(GOOD, { ...GOOD, 이름: '다른 이름' }).errors).toMatchObject([{ row: 3, column: '카카오 장소 번호' }]);
    expect(parse(GOOD, { ...GOOD, '카카오 장소 번호': '' }).errors).toMatchObject([{ row: 3, column: '이름' }]);
  });

  it('첫 줄(제목)이 양식과 다르면 어떤 칸인지 알려줌', () => {
    const r = parsePlacesCsv(Buffer.from('이름,카테고리,별점\r\na,b,c'), REGIONS);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ row: 1 });
    expect(r.errors[0]!.message).toMatch(/좌표/);
    expect(r.errors[0]!.message).toMatch(/별점/);
    expect(parsePlacesCsv(Buffer.from(''), REGIONS).errors).toHaveLength(1);
    expect(parsePlacesCsv(Buffer.from('이름\r\n"닫지 않은 따옴표'), REGIONS).errors).toHaveLength(1);
  });
});

it('저장소의 양식 파일은 그대로 읽을 수 있음', async () => {
  const r = parsePlacesCsv(await readFile(new URL('../data/places-template.csv', import.meta.url)), REGIONS);
  expect(r).toEqual({ places: [], errors: [], skippedExamples: 1 });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('DB 에 넣기 (실제 DB)', () => {
  const pool = new pg.Pool({ connectionString: url });
  afterAll(() => pool.end());
  /** 다른 테스트와 섞이지 않게 임시 공간에서 실행하고 모두 되돌림 */
  const inDb = async (fn: (c: pg.PoolClient, find: (region: string) => ReturnType<PostgresPlaceRepository['findActiveByRegion']>) => Promise<void>) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('CREATE SCHEMA import_test; SET LOCAL search_path TO import_test');
      await c.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
      const repo = new PostgresPlaceRepository(c as unknown as pg.Pool);
      await fn(c, (r) => repo.findActiveByRegion(r));
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };
  const places = (...rows: Array<Record<string, string>>) => {
    const r = parse(...rows);
    expect(r.errors).toEqual([]);
    return r.places;
  };

  it('새로 넣고, 다시 넣으면 같은 장소를 갱신함 (영업시간도 통째로 바뀜)', () =>
    inDb(async (c, find) => {
      expect(await savePlaces(c, places(GOOD))).toEqual({ created: 1, updated: 0 });
      const [before] = await find('성수');
      expect(before).toMatchObject({ name: '테스트 파스타', kakaoPlaceId: '1234567', tags: ['양식', '감성'], nearestStation: { name: '뚝섬역', walkMinutes: 5 } });
      expect(before!.hours).toHaveLength(7);
      const week = Object.fromEntries('월화수목금토일'.split('').map((d) => [d, '휴무']));
      expect(await savePlaces(c, places({ ...GOOD, ...week, 토: '10:00-20:00', 이름: '바뀐 이름', '1인 최대 가격': '30000' }))).toEqual({ created: 0, updated: 1 });
      const after = await find('성수');
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: before!.id, name: '바뀐 이름', priceMax: 30000, hours: [{ day: 6, open: '10:00', close: '20:00' }] });
      expect((await c.query(`SELECT verified_at::text FROM places`)).rows).toEqual([{ verified_at: '2026-12-29' }]);
    }));

  it('카카오 번호가 없으면 지역+이름으로 찾고, 나중에 번호를 적어도 같은 장소로 봄', () =>
    inDb(async (c, find) => {
      const noId = { ...GOOD, '카카오 장소 번호': '' };
      await savePlaces(c, places(noId));
      expect(await savePlaces(c, places(noId))).toEqual({ created: 0, updated: 1 });
      expect(await savePlaces(c, places(GOOD))).toEqual({ created: 0, updated: 1 });
      expect(await savePlaces(c, places(noId))).toEqual({ created: 0, updated: 1 });
      const all = await find('성수');
      expect(all).toHaveLength(1);
      expect(all[0]!.kakaoPlaceId).toBe('1234567'); // 번호를 비워서 다시 넣어도 지워지지 않음
    }));

  it('이름이 같아도 카카오 번호가 다르면 다른 장소, 지역이 달라도 다른 장소', () =>
    inDb(async (c) => {
      await savePlaces(c, places(GOOD));
      expect(await savePlaces(c, places({ ...GOOD, '카카오 장소 번호': '999' }))).toEqual({ created: 1, updated: 0 });
      expect(await savePlaces(c, places({ ...GOOD, '카카오 장소 번호': '', 지역: '홍대' }))).toEqual({ created: 1, updated: 0 });
      // 번호 없이 적으면 둘 중 어느 곳인지 알 수 없음
      await expect(savePlaces(c, places({ ...GOOD, '카카오 장소 번호': '' }))).rejects.toBeInstanceOf(PlaceMatchError);
    }));

  it('폐업으로 숨긴 장소는 다시 넣어도 저절로 나타나지 않음', () =>
    inDb(async (c, find) => {
      await savePlaces(c, places(GOOD));
      await c.query('UPDATE places SET is_active = FALSE');
      await savePlaces(c, places(GOOD));
      expect(await find('성수')).toEqual([]);
    }));

  it('SQL 처럼 생긴 글자도 그냥 글자로 저장', () =>
    inDb(async (c, find) => {
      const name = `'); DROP TABLE places; --`;
      await savePlaces(c, places({ ...GOOD, 이름: name }));
      expect((await find('성수'))[0]!.name).toBe(name);
    }));
});
