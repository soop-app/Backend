import { Router } from 'express';
import type { RegionRepository } from '../places/regionRepository.js';

/** 홈 화면 '데이트 지역' 목록 */
export function regionsRouter(regions: RegionRepository): Router {
  const router = Router();
  router.get('/', async (_req, res) => {
    res.json({ regions: await regions.list() });
  });
  return router;
}
