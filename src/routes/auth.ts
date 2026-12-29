import { Router, type Response } from 'express';
import { z } from 'zod';
import type { Provider, User } from '../auth/accountRepository.js';
import type { AuthService } from '../auth/authService.js';
import { GUEST_ID, parseOr400, requireLogin } from './common.js';

/** 헤더에 그대로 넣어 보내는 값이라 공백·줄바꿈을 막음 */
export const kakaoToken = z
  .string({ error: 'accessToken(카카오 액세스 토큰)을 넣어 주세요' })
  .regex(/^[\x21-\x7e]{1,2048}$/, { error: 'accessToken 형식이 올바르지 않아요' });

const idToken = (field: string) =>
  z
    .string({ error: `${field}을 넣어 주세요` })
    .max(4096, { error: `${field}이 너무 길어요` })
    .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/, { error: `${field} 형식이 올바르지 않아요` });

const guestId = z.string().regex(GUEST_ID, { error: 'guestId는 영문·숫자·-·_ 8~64자여야 해요' }).optional();

const kakaoSchema = z.object({ accessToken: kakaoToken, guestId }).strict();
const googleSchema = z.object({ idToken: idToken('idToken'), guestId }).strict();
const appleSchema = z
  .object({
    identityToken: idToken('identityToken'),
    /** 애플은 첫 로그인 때만 이름을 줌. 없으면 null 이거나 빼도 됨 */
    name: z.string().trim().max(50, { error: 'name은 50자까지예요' }).nullish(),
    guestId,
  })
  .strict();

export const userView = (u: User) => ({ id: u.id, provider: u.provider, nickname: u.nickname, email: u.email, createdAt: u.createdAt });

export function authRouter(deps: {
  auth: AuthService;
  allowGuest: boolean;
  onLogin: (guestId: string, userId: string) => void;
}): Router {
  const router = Router();

  /** 앱이 카카오·Google·Apple 에서 받은 토큰을 보내면 우리 서버 토큰을 줌. 응답 모양은 셋 다 같음 */
  const login = async (res: Response, provider: Provider, token: string, opts: { guestId?: string; name?: string }) => {
    // 임시 ID 를 안 받는 환경(배포)에서는 옮기기도 하지 않음: 남의 임시 ID 를 적어 데이터를 가져가는 걸 막기 위함
    const guestId = deps.allowGuest ? opts.guestId : undefined;
    const r = await deps.auth.login(provider, token, { guestId, name: opts.name });
    if (guestId) deps.onLogin(guestId, r.user.id);
    res.set('Cache-Control', 'no-store');
    res.status(r.isNewUser ? 201 : 200).json({ token: r.token, expiresAt: r.expiresAt, isNewUser: r.isNewUser, user: userView(r.user) });
  };

  router.post('/kakao', async (req, res) => {
    const body = parseOr400(kakaoSchema, req.body, res);
    if (body) await login(res, 'kakao', body.accessToken, { guestId: body.guestId });
  });

  router.post('/google', async (req, res) => {
    const body = parseOr400(googleSchema, req.body, res);
    if (body) await login(res, 'google', body.idToken, { guestId: body.guestId });
  });

  router.post('/apple', async (req, res) => {
    const body = parseOr400(appleSchema, req.body, res);
    if (body) await login(res, 'apple', body.identityToken, { guestId: body.guestId, name: body.name || undefined });
  });

  /** 로그아웃: 이 기기의 토큰만 무효 */
  router.post('/logout', async (_req, res) => {
    const me = requireLogin(res);
    if (!me) return;
    await deps.auth.logout(me.token);
    res.json({ loggedOut: true });
  });

  return router;
}
