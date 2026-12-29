import { Router } from 'express';
import { z } from 'zod';
import { TASTE_OPTIONS, type SavedTaste, type TasteRepository } from '../taste/tasteRepository.js';
import { parseOr400, requireUserId } from './common.js';

const many = <const T extends readonly [string, ...string[]]>(options: T, field: string) =>
  z
    .array(z.enum(options, { error: `${field}은(는) ${options.join(', ')} 중에서 골라 주세요` }), {
      error: `${field}은(는) 목록이어야 해요 (안 골랐으면 [])`,
    })
    .max(options.length, { error: `${field}에 같은 값이 여러 번 들어 있어요` })
    .refine((v) => new Set(v).size === v.length, { error: `${field}에 같은 값이 여러 번 들어 있어요` });

const one = <const T extends readonly [string, ...string[]]>(options: T, field: string) =>
  z.enum(options, { error: `${field}은(는) ${options.join(', ')} 중 하나여야 해요 (안 골랐으면 null)` }).nullable();

const tasteSchema = z
  .object({
    food: many(TASTE_OPTIONS.food, 'food'),
    activities: many(TASTE_OPTIONS.activities, 'activities'),
    place: one(TASTE_OPTIONS.place, 'place'),
    mood: one(TASTE_OPTIONS.mood, 'mood'),
    walking: one(TASTE_OPTIONS.walking, 'walking'),
  })
  .strict();

/** 저장한 적이 없어도('나중에 하기') 같은 모양으로 줌 */
const view = (s: SavedTaste | null) => ({
  saved: s !== null,
  ...(s?.taste ?? { food: [], activities: [], place: null, mood: null, walking: null }),
  updatedAt: s?.updatedAt ?? null,
});

/** 내 정보. 지금은 취향만 (로그인을 만들면 회원 정보도 여기에) */
export function meRouter(tastes: TasteRepository): Router {
  const router = Router();

  router.get('/taste', async (req, res) => {
    const userId = requireUserId(req, res);
    if (!userId) return;
    res.json(view(await tastes.get(userId)));
  });

  /** 취향 조사 '취향 저장하고 시작하기', 마이페이지 '변경 내용 저장'. 다섯 값을 매번 모두 보냄 */
  router.put('/taste', async (req, res) => {
    const userId = requireUserId(req, res);
    if (!userId) return;
    const body = parseOr400(tasteSchema, req.body, res);
    if (!body) return;
    res.json(view(await tastes.save(userId, body)));
  });

  return router;
}
