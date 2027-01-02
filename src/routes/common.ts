import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { User } from '../auth/accountRepository.js';
import type { AuthService } from '../auth/authService.js';
import { dayOfWeek, parseHHmm } from '../time.js';
import { TRANSPORTS } from '../types.js';

export const hhmm = z
  .string({ error: 'HH:mm 형식의 시간을 넣어 주세요 (예: "13:00")' })
  .refine((v) => parseHHmm(v) !== null, { error: 'HH:mm 형식이어야 해요 (예: 13:00)' });

export const dateStr = z
  .string({ error: 'date를 넣어 주세요 (예: "2026-11-14")' })
  .refine((v) => dayOfWeek(v) !== null, { error: 'YYYY-MM-DD 형식의 실제 날짜여야 해요' });

export const transportSchema = z.enum(TRANSPORTS, { error: 'transport는 "walk", "car", "transit" 중 하나여야 해요' });

/** zod 가 영어로 만든 메시지가 남아 있으면 한글로 바꿉니다. */
export function toKorean(issue: z.core.$ZodIssue): { field: string; message: string } {
  const field = issue.path.join('.');
  if (issue.code === 'unrecognized_keys') {
    return { field, message: `모르는 항목이 들어 있어요: ${issue.keys.join(', ')}` };
  }
  if (!/[가-힣]/.test(issue.message)) return { field, message: '값의 형식이 올바르지 않아요' };
  return { field, message: issue.message };
}

/** 검증 실패 → 400 응답. 성공하면 값을 돌려줌 */
export function parseOr400<T>(schema: z.ZodType<T>, value: unknown, res: Response): T | null {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  res.status(400).json({
    error: {
      code: 'INVALID_REQUEST',
      message: '요청 값이 올바르지 않아요.',
      details: parsed.error.issues.map(toKorean),
    },
  });
  return null;
}

/** 임시 사용자 ID (개발용): 앱이 처음 켜질 때 만든 무작위 값. 회원 ID 에는 ':' 가 있어서 여기에 맞지 않음 */
export const GUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

export interface Login {
  user: User;
  token: string;
}

/** identify 미들웨어가 res.locals 에 넣어 두는 값 */
interface Identity {
  userId: string | null;
  login: Login | null;
  allowGuest: boolean;
}
const identity = (res: Response) => res.locals as Identity;

/**
 * 모든 /api 요청에서 누구인지 알아냄
 * 1) Authorization: Bearer 토큰 → 회원. 토큰이 틀렸으면 임시 ID 가 있어도 401
 * 2) 토큰이 없으면 X-User-Id → 임시 사용자 (allowGuest 일 때만. 배포 환경에서는 꺼짐)
 */
export function identify(auth: AuthService, allowGuest: boolean): RequestHandler {
  return async (req, res, next) => {
    const id = identity(res);
    id.allowGuest = allowGuest;
    id.userId = null;
    id.login = null;
    const header = req.get('authorization');
    if (header !== undefined) {
      const token = /^Bearer ([A-Za-z0-9_-]{20,200})$/i.exec(header)?.[1];
      const user = token ? await auth.authenticate(token) : null;
      if (user) {
        id.userId = user.id;
        id.login = { user, token: token! };
      } else if (!(req.method === 'POST' && /^\/auth\/(kakao|google|apple)$/.test(req.path))) {
        // 만료된 토큰이 헤더에 남아 있어도 다시 로그인은 할 수 있어야 함
        res.status(401).json({ error: { code: 'INVALID_TOKEN', message: '로그인이 만료됐어요. 다시 로그인해 주세요.' } });
        return;
      }
    } else if (allowGuest) {
      const v = req.get('x-user-id');
      if (v && GUEST_ID.test(v)) id.userId = v;
    }
    next();
  };
}

export function optionalUserId(res: Response): string | null {
  return identity(res).userId;
}

export function requireUserId(_req: Request, res: Response): string | null {
  const id = identity(res);
  if (id.userId) return id.userId;
  if (!id.allowGuest) return loginRequired(res);
  res.status(400).json({
    error: {
      code: 'USER_ID_REQUIRED',
      message: '로그인 토큰(Authorization) 또는 X-User-Id 헤더(영문·숫자·-·_ 8~64자)가 필요해요.',
    },
  });
  return null;
}

/** 회원만 쓸 수 있는 기능 (내 정보·로그아웃·탈퇴) */
export function requireLogin(res: Response): Login | null {
  return identity(res).login ?? loginRequired(res);
}

function loginRequired(res: Response): null {
  res.status(401).json({ error: { code: 'LOGIN_REQUIRED', message: '로그인이 필요해요.' } });
  return null;
}

/** "cafe,restaurant" 처럼 쉼표로 이어진 값을 배열로 */
export const commaList = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v),
    z.array(item),
  );

/** 쿼리의 "true"/"false" → boolean */
export const queryBool = z.enum(['true', 'false'], { error: 'true 또는 false 여야 해요' }).transform((v) => v === 'true');
