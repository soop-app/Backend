import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

// .env.local 이 있으면 먼저 읽음 (같은 이름이 둘 다 있으면 .env.local 값 사용)
loadEnv({ path: ['.env.local', '.env'], quiet: true });

/** 쉼표로 이어진 값 → 배열 */
const list = z
  .string()
  .default('')
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  KAKAO_REST_API_KEY: z.string().trim().default(''),
  /** 카카오 디벨로퍼스 앱의 '앱 ID'(숫자). 비워 두면 카카오 로그인이 꺼짐 */
  KAKAO_APP_ID: z
    .string()
    .trim()
    .default('')
    .refine((v) => v === '' || /^\d{1,15}$/.test(v), { error: 'KAKAO_APP_ID 는 숫자여야 해요 (앱 키가 아니라 앱 ID)' }),
  /** Google 클라이언트 ID (쉼표로 여러 개). 비워 두면 Google 로그인이 꺼짐 */
  GOOGLE_CLIENT_IDS: list.refine((v) => v.every((id) => id.endsWith('.apps.googleusercontent.com')), {
    error: 'GOOGLE_CLIENT_IDS 는 .apps.googleusercontent.com 으로 끝나야 해요',
  }),
  /** iOS 앱의 Bundle ID (쉼표로 여러 개). 비워 두면 Apple 로그인이 꺼짐 */
  APPLE_CLIENT_IDS: list,
  DATABASE_URL: z.string().trim().default(''),
  /** 쉼표로 여러 개. 끝의 / 는 떼어 냄 (브라우저가 보내는 Origin 에는 / 가 없음) */
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)),
});

export const config = envSchema.parse(process.env);
