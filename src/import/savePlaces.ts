import type pg from 'pg';
import type { PlaceInput } from './placeCsv.js';

/** 이미 있는 장소 중 어느 것인지 정할 수 없을 때 */
export class PlaceMatchError extends Error {}

/**
 * 장소를 넣거나, 이미 있으면 갱신. 부르는 쪽에서 BEGIN / COMMIT 으로 감싸야 함
 * 같은 장소인지: 카카오 번호가 같거나, 지역+이름이 같음 (둘 다 번호가 있는데 다르면 다른 장소)
 * 폐업으로 숨긴 장소(is_active = FALSE)는 갱신해도 숨긴 그대로 둠
 */
export async function savePlaces(c: pg.ClientBase, places: PlaceInput[]): Promise<{ created: number; updated: number }> {
  let [created, updated] = [0, 0];
  for (const p of places) {
    let id = await findExisting(c, p);
    const values = [
      p.kakaoPlaceId, p.name, p.category, p.region, p.address, p.lat, p.lng, p.priceMin, p.priceMax, p.stayMinutes, p.tags,
      p.subCategory, p.description, p.imageUrl, p.isIndoor, p.stationName, p.stationWalkMinutes, p.verifiedAt,
    ];
    if (id === null) {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO places (kakao_place_id, name, category, region, address, lat, lng, price_min, price_max, stay_minutes, tags,
                             sub_category, description, image_url, is_indoor, station_name, station_walk_minutes, verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
        values,
      );
      id = rows[0]!.id;
      created++;
    } else {
      await c.query(
        `UPDATE places SET kakao_place_id = COALESCE($1, kakao_place_id), name = $2, category = $3, region = $4, address = $5, lat = $6, lng = $7,
                price_min = $8, price_max = $9, stay_minutes = $10, tags = $11, sub_category = $12, description = $13, image_url = $14,
                is_indoor = $15, station_name = $16, station_walk_minutes = $17, verified_at = $18, updated_at = now()
         WHERE id = $19`,
        [...values, id],
      );
      await c.query('DELETE FROM place_hours WHERE place_id = $1', [id]);
      updated++;
    }
    for (const h of p.hours) {
      await c.query('INSERT INTO place_hours (place_id, day_of_week, open_time, close_time) VALUES ($1,$2,$3,$4)', [id, h.day, h.open, h.close]);
    }
  }
  return { created, updated };
}

async function findExisting(c: pg.ClientBase, p: PlaceInput): Promise<string | null> {
  if (p.kakaoPlaceId) {
    const { rows } = await c.query<{ id: string }>('SELECT id FROM places WHERE kakao_place_id = $1', [p.kakaoPlaceId]);
    if (rows[0]) return rows[0].id;
  }
  const { rows } = await c.query<{ id: string }>(
    'SELECT id FROM places WHERE region = $1 AND name = $2 AND ($3::text IS NULL OR kakao_place_id IS NULL)',
    [p.region, p.name, p.kakaoPlaceId],
  );
  if (rows.length > 1) {
    throw new PlaceMatchError(`${p.row}행 '${p.name}': 이름이 같은 장소가 DB 에 ${rows.length}곳 있어요. 카카오 장소 번호를 적어 주세요.`);
  }
  return rows[0]?.id ?? null;
}
