import { Router } from 'express';
import { z } from 'zod';
import { SearchUnavailableError } from '../errors.js';
import type { KakaoPlaces } from '../places/placeSearch.js';
import { parseOr400 } from './common.js';

const querySchema = z
  .object({
    q: z
      .string({ error: 'q(검색어)를 넣어 주세요 (예: "성수역 3번 출구")' })
      .trim()
      .min(1, { error: 'q(검색어)가 비어 있어요' })
      .max(50, { error: '검색어는 50글자까지만 돼요' }),
  })
  .strict();

const MAX_RESULTS = 10;

/** 출발 위치 검색 (코스 설정). 역·건물처럼 데이트 장소가 아닌 곳도 나옵니다. */
export function locationsRouter(kakao: KakaoPlaces | null): Router {
  const router = Router();

  router.get('/search', async (req, res) => {
    const query = parseOr400(querySchema, req.query, res);
    if (!query) return;
    if (!kakao) throw new SearchUnavailableError();
    let found;
    try {
      found = await kakao.searchKeyword(query.q, undefined, MAX_RESULTS);
    } catch (err) {
      console.warn('[kakao]', (err as Error).message);
      throw new SearchUnavailableError();
    }
    // 고른 항목의 name·lat·lng 를 그대로 start 로 보내면 됨
    res.json({ locations: found.map((p) => ({ name: p.name, address: p.address, lat: p.lat, lng: p.lng })) });
  });

  return router;
}
