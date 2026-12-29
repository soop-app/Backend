import type pg from 'pg';

/** 홈 화면 '데이트 지역'에 보여줄 지역 */
export interface Region {
  name: string; // 화면에 보이는 이름 (예: 성수동). 검색 API 의 region 에 그대로 넣어도 됨
  lat: number; // 검색의 중심 위치
  lng: number;
}

export interface RegionRepository {
  /** 화면에 보여줄 순서대로 */
  list(): Promise<Region[]>;
}

/** 처음 보여줄 지역 (Figma 02-4). 좌표는 각각 성수역·홍대입구역·강남역 근처. db/schema.sql 과 같아야 함 */
export const DEFAULT_REGIONS: Region[] = [
  { name: '성수동', lat: 37.5446, lng: 127.0559 },
  { name: '홍대', lat: 37.5572, lng: 126.9245 },
  { name: '강남', lat: 37.4979, lng: 127.0276 },
];

/** DB 없이 돌려볼 때 쓰는 메모리 저장소 */
export class InMemoryRegionRepository implements RegionRepository {
  constructor(private readonly regions: Region[] = DEFAULT_REGIONS) {}

  async list() {
    return structuredClone(this.regions);
  }
}

export class PostgresRegionRepository implements RegionRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list() {
    const { rows } = await this.pool.query<Region>('SELECT name, lat, lng FROM regions WHERE is_active ORDER BY sort_order, name');
    return rows;
  }
}
