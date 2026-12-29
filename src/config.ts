import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

// .env.local 이 있으면 먼저 읽음 (같은 이름이 둘 다 있으면 .env.local 값 사용)
loadEnv({ path: ['.env.local', '.env'], quiet: true });

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  KAKAO_REST_API_KEY: z.string().trim().default(''),
  /** 카카오 디벨로퍼스 앱의 '앱 ID'(숫자). 비워 두면 카카오 로그인이 꺼짐 */
  KAKAO_APP_ID: z
    .string()
    .trim()
    .default('')
    .refine((v) => v === '' || /^\d{1,15}$/.test(v), { error: 'KAKAO_APP_ID 는 숫자여야 해요 (앱 키가 아니라 앱 ID)' }),
  DATABASE_URL: z.string().trim().default(''),
  /** 쉼표로 여러 개. 끝의 / 는 떼어 냄 (브라우저가 보내는 Origin 에는 / 가 없음) */
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)),
});

export const config = envSchema.parse(process.env);
