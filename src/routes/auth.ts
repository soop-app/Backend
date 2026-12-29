import { Router } from 'express';
import { z } from 'zod';
import type { User } from '../auth/accountRepository.js';
import type { AuthService } from '../auth/authService.js';
import { LoginUnavailableError } from '../errors.js';
import { GUEST_ID, parseOr400, requireLogin } from './common.js';

/** 헤더에 그대로 넣어 보내는 값이라 공백·줄바꿈을 막음 */
export const kakaoToken = z
  .string({ error: 'accessToken(카카오 액세스 토큰)을 넣어 주세요' })
  .regex(/^[\x21-\x7e]{1,2048}$/, { error: 'accessToken 형식이 올바르지 않아요' });

const loginSchema = z
  .object({
    accessToken: kakaoToken,
    guestId: z.string().regex(GUEST_ID, { error: 'guestId는 영문·숫자·-·_ 8~64자여야 해요' }).optional(),
  })
  .strict();

export const userView = (u: User) => ({ id: u.id, provider: u.provider, nickname: u.nickname, email: u.email, createdAt: u.createdAt });

export function authRouter(deps: {
  /** KAKAO_APP_ID 가 없으면 null */
  auth: AuthService | null;
  allowGuest: boolean;
  onLogin: (guestId: string, userId: string) => void;
}): Router {
  const router = Router();

  /** 카카오 로그인: 앱이 카카오에서 받은 토큰을 보내면 우리 서버 토큰을 줌 */
  router.post('/kakao', async (req, res) => {
    const body = parseOr400(loginSchema, req.body, res);
    if (!body) return;
    if (!deps.auth) throw new LoginUnavailableError();
    // 임시 ID 를 안 받는 환경(배포)에서는 옮기기도 하지 않음: 남의 임시 ID 를 적어 데이터를 가져가는 걸 막기 위함
    const guestId = deps.allowGuest ? body.guestId : undefined;
    const r = await deps.auth.loginWithKakao(body.accessToken, guestId);
    if (guestId) deps.onLogin(guestId, r.user.id);
    res.set('Cache-Control', 'no-store');
    res.status(r.isNewUser ? 201 : 200).json({ token: r.token, expiresAt: r.expiresAt, isNewUser: r.isNewUser, user: userView(r.user) });
  });

  /** 로그아웃: 이 기기의 토큰만 무효 */
  router.post('/logout', async (_req, res) => {
    const login = requireLogin(res);
    if (!login) return;
    await deps.auth!.logout(login.token);
    res.json({ loggedOut: true });
  });

  return router;
}
