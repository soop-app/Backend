import type pg from 'pg';
import type { SavedTaste, Taste, TasteRepository } from './tasteRepository.js';

type Row = Taste & { updated_at: Date };

const COLUMNS = 'food, activities, place, mood, walking, updated_at';

const toTaste = ({ updated_at, ...taste }: Row): SavedTaste => ({ taste, updatedAt: updated_at.toISOString() });

export class PostgresTasteRepository implements TasteRepository {
  constructor(private readonly pool: pg.Pool) {}

  async get(userId: string) {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM user_tastes WHERE user_id = $1`, [userId]);
    return rows[0] ? toTaste(rows[0]) : null;
  }

  async save(userId: string, t: Taste) {
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO user_tastes (user_id, food, activities, place, mood, walking, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (user_id) DO UPDATE SET
         food = EXCLUDED.food, activities = EXCLUDED.activities, place = EXCLUDED.place,
         mood = EXCLUDED.mood, walking = EXCLUDED.walking, updated_at = now()
       RETURNING ${COLUMNS}`,
      [userId, t.food, t.activities, t.place, t.mood, t.walking],
    );
    return toTaste(rows[0]!);
  }
}
