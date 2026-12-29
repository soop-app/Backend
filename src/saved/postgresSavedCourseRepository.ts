import type pg from 'pg';
import type { CourseResult } from '../course/courseService.js';
import { SAVED_MAX, type SavedCourse, type SavedCourseRepository } from './savedCourseRepository.js';

interface Row {
  id: string;
  draft_id: string;
  title: string;
  region: string | null;
  course: CourseResult;
  created_at: Date;
}

const COLUMNS = 'id, draft_id, title, region, course, created_at';

const toCourse = (r: Row): SavedCourse => ({
  id: r.id,
  draftId: r.draft_id,
  title: r.title,
  region: r.region,
  course: r.course,
  savedAt: r.created_at.toISOString(),
});

export class PostgresSavedCourseRepository implements SavedCourseRepository {
  constructor(private readonly pool: pg.Pool) {}

  async save(userId: string, course: SavedCourse) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      // 저장 버튼을 동시에 여러 번 눌러도 하나만 들어가고, 최대 개수도 넘지 않도록 사용자별로 잠금
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`saved:${userId}`]);
      const same = await c.query<Row>(`SELECT ${COLUMNS} FROM saved_courses WHERE user_id = $1 AND draft_id = $2`, [
        userId,
        course.draftId,
      ]);
      if (same.rows[0]) {
        await c.query('COMMIT');
        return { saved: toCourse(same.rows[0]), created: false };
      }
      const { rows } = await c.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM saved_courses WHERE user_id = $1',
        [userId],
      );
      if (rows[0]!.n >= SAVED_MAX) {
        await c.query('COMMIT');
        return 'full' as const;
      }
      await c.query(
        `INSERT INTO saved_courses (id, user_id, draft_id, title, region, course, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [course.id, userId, course.draftId, course.title, course.region, JSON.stringify(course.course), course.savedAt],
      );
      await c.query('COMMIT');
      return { saved: course, created: true };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }

  async findByDraft(userId: string, draftId: string) {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM saved_courses WHERE user_id = $1 AND draft_id = $2`,
      [userId, draftId],
    );
    return rows[0] ? toCourse(rows[0]) : null;
  }

  async list(userId: string, limit: number) {
    const [count, page] = await Promise.all([
      this.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM saved_courses WHERE user_id = $1', [userId]),
      this.pool.query<Row>(
        `SELECT ${COLUMNS} FROM saved_courses WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT $2`,
        [userId, limit],
      ),
    ]);
    return { total: count.rows[0]!.n, courses: page.rows.map(toCourse) };
  }

  async find(userId: string, id: string) {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM saved_courses WHERE user_id = $1 AND id = $2`,
      [userId, id],
    );
    return rows[0] ? toCourse(rows[0]) : null;
  }

  async remove(userId: string, id: string) {
    const r = await this.pool.query('DELETE FROM saved_courses WHERE user_id = $1 AND id = $2', [userId, id]);
    return (r.rowCount ?? 0) > 0;
  }
}
