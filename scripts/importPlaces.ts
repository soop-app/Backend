/**
 * 장소 시트(CSV)를 DB 에 한 번에 넣기. 틀린 칸이 하나라도 있으면 아무것도 넣지 않습니다.
 *   npm run db:import -- 파일.csv            DB 에 넣기 (.env 의 DATABASE_URL 사용)
 *   npm run db:import -- 파일.csv --check    검사만 하기 (DB 없이도 됨)
 */
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from '../src/config.js';
import { parsePlacesCsv } from '../src/import/placeCsv.js';
import { PlaceMatchError, savePlaces } from '../src/import/savePlaces.js';
import { DEFAULT_REGIONS, PostgresRegionRepository } from '../src/places/regionRepository.js';

const args = process.argv.slice(2);
const check = args.includes('--check');
const files = args.filter((a) => a !== '--check');

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

if (files.length !== 1) stop('사용법: npm run db:import -- 파일.csv [--check]');
if (!check && !config.DATABASE_URL) stop('.env 에 DATABASE_URL 을 먼저 넣어 주세요. 검사만 하려면 뒤에 --check 를 붙이세요.');
const bytes = await readFile(files[0]!).catch(() => stop(`파일을 열 수 없어요: ${files[0]}`));

const pool = config.DATABASE_URL && !check ? new pg.Pool({ connectionString: config.DATABASE_URL }) : null;
try {
  const regions = pool ? await new PostgresRegionRepository(pool).list() : DEFAULT_REGIONS;
  const { places, errors, skippedExamples } = parsePlacesCsv(bytes, regions.map((r) => r.name));
  if (skippedExamples) console.log(`[예시] 줄 ${skippedExamples}개는 건너뛰었어요.`);
  if (errors.length) {
    console.error(`\n고칠 곳이 ${errors.length}개 있어요. 아무것도 넣지 않았어요.`);
    for (const e of errors) console.error(`  ${e.row}행 · ${e.column}: ${e.message}`);
    process.exitCode = 1;
  } else if (places.length === 0) {
    console.log('넣을 장소가 없어요.');
  } else if (!pool) {
    console.log(`장소 ${places.length}곳, 모두 문제없어요. (검사만 했고 DB 에는 넣지 않았어요)`);
  } else {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const r = await savePlaces(c, places);
      await c.query('COMMIT');
      console.log(`새로 넣은 장소 ${r.created}곳, 갱신한 장소 ${r.updated}곳`);
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
} catch (e) {
  console.error(e instanceof PlaceMatchError ? `${e.message}\n아무것도 넣지 않았어요.` : `DB 에 넣지 못했어요: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
