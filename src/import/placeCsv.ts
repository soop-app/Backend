import { parse } from 'csv-parse/sync';
import { normalizeRegion } from '../places/region.js';
import { PLACE_TAGS } from '../places/tags.js';
import { dayOfWeek, parseHHmm } from '../time.js';
import { CATEGORY_LABEL, DEFAULT_STAY_MINUTES, type Category, type OpeningHours } from '../types.js';

/** 시트의 첫 줄. data/places-template 의 제목과 같아야 함 */
const DAYS = ['월', '화', '수', '목', '금', '토', '일'] as const;
export const COLUMNS = [
  '이름', '카테고리', '세부 분류', '한 줄 소개', '지역', '주소', '좌표', '카카오 장소 번호',
  '1인 최소 가격', '1인 최대 가격', '머무는 시간(분)', ...DAYS,
  '태그', '실내', '가까운 역', '역에서 도보(분)', '사진 주소', '확인한 날짜',
] as const;
type Column = (typeof COLUMNS)[number];

/** DB 에 넣을 장소 하나 */
export interface PlaceInput {
  row: number; // 시트의 행 번호
  name: string;
  category: Category;
  subCategory: string | null;
  description: string | null;
  region: string; // '동'을 뺀 이름
  address: string;
  lat: number;
  lng: number;
  kakaoPlaceId: string | null;
  priceMin: number;
  priceMax: number;
  stayMinutes: number;
  tags: string[];
  isIndoor: boolean | null;
  stationName: string | null;
  stationWalkMinutes: number | null;
  imageUrl: string | null;
  verifiedAt: string;
  hours: OpeningHours[];
}

export interface RowError {
  row: number;
  column: string;
  message: string;
}

export interface ParseResult {
  places: PlaceInput[];
  errors: RowError[];
  skippedExamples: number;
}

/** UTF-8 이 아니면 엑셀이 저장한 한글 CSV(CP949)로 봄 */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes); // 맨 앞의 BOM 은 저절로 빠짐
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

/** 시트에서 내려받은 CSV → 장소 목록. 틀린 칸은 멈추지 않고 모두 모아서 알려줌 */
export function parsePlacesCsv(bytes: Uint8Array, regionNames: string[]): ParseResult {
  const result: ParseResult = { places: [], errors: [], skippedExamples: 0 };
  const headerError = (message: string) => ({ ...result, errors: [{ row: 1, column: '제목 줄', message }] });

  let rows: string[][];
  try {
    rows = parse(decode(bytes), { relax_column_count: true });
  } catch (e) {
    return headerError(`CSV 파일을 읽지 못했어요: ${(e as Error).message}`);
  }
  const header = (rows[0] ?? []).map((h) => h.trim());
  const missing = COLUMNS.filter((c) => !header.includes(c));
  const unknown = header.filter((h) => h !== '' && !(COLUMNS as readonly string[]).includes(h));
  if (missing.length || unknown.length) {
    const parts = [missing.length && `없는 칸: ${missing.join(', ')}`, unknown.length && `모르는 칸: ${unknown.join(', ')}`];
    return headerError(`첫 줄의 제목이 양식과 달라요. ${parts.filter(Boolean).join(' / ')}`);
  }

  const seen = new Map<string, number>(); // 카카오 번호 또는 지역+이름 → 처음 나온 행
  rows.slice(1).forEach((cells, i) => {
    const row = i + 2;
    if (cells.every((c) => c.trim() === '')) return;
    const cell = (c: Column) => (cells[header.indexOf(c)] ?? '').trim();
    if (cell('이름').startsWith('[예시]')) {
      result.skippedExamples++;
      return;
    }
    const errors: RowError[] = [];
    const place = readRow(row, cell, regionNames, (column, message) => errors.push({ row, column, message }));

    const keys: Array<[Column, string]> = [];
    if (place.kakaoPlaceId) keys.push(['카카오 장소 번호', `kakao:${place.kakaoPlaceId}`]);
    if (place.name) keys.push(['이름', `name:${place.region}:${place.name}`]);
    for (const [column, key] of keys) {
      const first = seen.get(key);
      if (first === undefined) seen.set(key, row);
      else if (!errors.some((e) => e.column === column)) {
        errors.push({ row, column, message: `${first}행과 같은 장소예요. 한 줄만 남겨 주세요` });
        break;
      }
    }
    if (errors.length) result.errors.push(...errors);
    else result.places.push(place);
  });
  return result;
}

/** 한 줄 읽기. 틀린 칸이 있으면 fail 로 알리고, 그 줄의 결과는 쓰지 않음 */
function readRow(row: number, cell: (c: Column) => string, regionNames: string[], fail: (c: Column, message: string) => void): PlaceInput {
  const text = (c: Column, max: number, required = false): string | null => {
    const v = cell(c);
    if (!v && required) fail(c, '꼭 적어 주세요');
    if (v.length > max) fail(c, `${max}글자까지만 돼요`);
    return v || null;
  };
  const integer = (c: Column, min: number, max: number, required = false): number | null => {
    const v = cell(c);
    if (!v) {
      if (required) fail(c, '꼭 적어 주세요');
      return null;
    }
    const n = /^[\d,]+(원|분)?$/.test(v) ? Number(v.replace(/[,원분]/g, '')) : NaN;
    if (!(n >= min && n <= max)) {
      fail(c, `${min.toLocaleString('ko-KR')}~${max.toLocaleString('ko-KR')} 사이의 숫자로 적어 주세요 (지금: "${v}")`);
      return null;
    }
    return n;
  };

  const categoryLabel = cell('카테고리');
  const category = (Object.keys(CATEGORY_LABEL) as Category[]).find((k) => CATEGORY_LABEL[k] === categoryLabel);
  if (!category) fail('카테고리', `${Object.values(CATEGORY_LABEL).join(', ')} 중 하나로 적어 주세요 (지금: "${categoryLabel}")`);

  const region = normalizeRegion(cell('지역'));
  if (!regionNames.some((r) => normalizeRegion(r) === region)) fail('지역', `${regionNames.join(', ')} 중 하나로 적어 주세요 (지금: "${cell('지역')}")`);

  // 구글 지도에서 오른쪽 클릭하면 복사되는 "37.5446, 127.0559" 모양
  const at = /^(\d{1,3}\.\d+)\s*,\s*(\d{1,3}\.\d+)$/.exec(cell('좌표'));
  const [lat, lng] = [Number(at?.[1]), Number(at?.[2])];
  if (!(lat > 33 && lat < 39 && lng > 124 && lng < 132)) fail('좌표', `"37.5446, 127.0559"처럼 위도, 경도 순서로 적어 주세요 (지금: "${cell('좌표')}")`);

  const kakao = cell('카카오 장소 번호');
  const kakaoPlaceId = /^(?:https?:\/\/place\.map\.kakao\.com\/)?(\d{1,15})$/.exec(kakao)?.[1] ?? null;
  if (kakao && !kakaoPlaceId) fail('카카오 장소 번호', `숫자나 카카오맵 장소 주소로 적어 주세요 (지금: "${kakao}")`);

  const priceMin = integer('1인 최소 가격', 0, 1_000_000, true) ?? 0;
  const priceMax = integer('1인 최대 가격', 0, 1_000_000) ?? priceMin;
  if (priceMax < priceMin) fail('1인 최대 가격', '최소 가격보다 작아요');

  const tags = [...new Set(cell('태그').split(',').map((t) => t.trim()).filter(Boolean))];
  const badTags = tags.filter((t) => !(PLACE_TAGS as readonly string[]).includes(t));
  if (badTags.length) fail('태그', `쓸 수 없는 태그예요: ${badTags.join(', ')} (쓸 수 있는 태그: ${PLACE_TAGS.join(', ')})`);

  const indoor = cell('실내');
  if (!['', '예', '아니오'].includes(indoor)) fail('실내', `예 또는 아니오로 적어 주세요. 모르면 비워 두세요 (지금: "${indoor}")`);

  const stationName = text('가까운 역', 30);
  const stationWalkMinutes = integer('역에서 도보(분)', 0, 120);
  if (stationName && !cell('역에서 도보(분)')) fail('역에서 도보(분)', '가까운 역을 적었으면 걸리는 시간도 적어 주세요');
  if (!stationName && stationWalkMinutes !== null) fail('가까운 역', '걸리는 시간을 적었으면 역 이름도 적어 주세요');

  const imageUrl = text('사진 주소', 500);
  if (imageUrl && !(imageUrl.startsWith('https://') && URL.canParse(imageUrl))) fail('사진 주소', 'https:// 로 시작하는 주소로 적어 주세요');

  // 구글 시트는 날짜를 "2026. 12. 29" 로 바꾸기도 함
  const d = /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\.?$/.exec(cell('확인한 날짜'));
  const verifiedAt = d ? `${d[1]}-${d[2]!.padStart(2, '0')}-${d[3]!.padStart(2, '0')}` : '';
  if (dayOfWeek(verifiedAt) === null) fail('확인한 날짜', `가격·영업시간을 확인한 날짜를 "2026-12-29"처럼 적어 주세요 (지금: "${cell('확인한 날짜')}")`);

  const hours = DAYS.flatMap((label, i) => {
    const day = (i + 1) % 7; // 월=1 ... 토=6, 일=0
    const parsed = readHours(cell(label));
    if (typeof parsed === 'string') {
      fail(label, parsed);
      return [];
    }
    return parsed.map((h) => ({ day, ...h }));
  });

  return {
    row,
    name: text('이름', 100, true) ?? '',
    category: category ?? 'activity',
    subCategory: text('세부 분류', 30),
    description: text('한 줄 소개', 200),
    region,
    address: text('주소', 200, true) ?? '',
    lat,
    lng,
    kakaoPlaceId,
    priceMin,
    priceMax,
    stayMinutes: integer('머무는 시간(분)', 10, 600) ?? DEFAULT_STAY_MINUTES[category ?? 'activity'],
    tags,
    isIndoor: indoor === '' ? null : indoor === '예',
    stationName,
    stationWalkMinutes,
    imageUrl,
    verifiedAt,
    hours,
  };
}

/** "11:30-15:00, 17:00-21:30" → 시간대 목록. 쉬는 날은 빈 목록, 틀리면 이유(글자) */
function readHours(value: string): Array<{ open: string; close: string }> | string {
  if (value === '휴무') return [];
  if (value === '') return '영업시간을 적어 주세요. 쉬는 날이면 "휴무"';
  const list: Array<{ open: string; close: string }> = [];
  let lastClose = -1;
  for (const part of value.split(',')) {
    const m = /^(\d{1,2}:\d{2})\s*[-~–]\s*(\d{1,2}:\d{2})$/.exec(part.trim());
    const [open, close] = [m?.[1]?.padStart(5, '0') ?? '', m?.[2]?.padStart(5, '0') ?? ''];
    const [from, to] = [parseHHmm(open), parseHHmm(close)];
    if (from === null || to === null || from === 24 * 60) return `"11:30-21:30"처럼 적어 주세요. 쉬는 시간이 있으면 "11:30-15:00, 17:00-21:30" (지금: "${value}")`;
    if (from === to) return `여는 시각과 닫는 시각이 같아요. 24시간이면 "00:00-24:00" (지금: "${value}")`;
    if (from < lastClose) return `시간이 서로 겹치거나 순서가 바뀌었어요 (지금: "${value}")`;
    lastClose = to < from ? Infinity : to; // 새벽까지 열면 그 뒤에는 더 못 적음
    list.push({ open, close });
  }
  return list;
}
