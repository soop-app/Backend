import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  KAKAO_REST_API_KEY: z.string().trim().default(''),
  DATABASE_URL: z.string().trim().default(''),
  /** 쉼표로 여러 개. 끝의 / 는 떼어 냄 (브라우저가 보내는 Origin 에는 / 가 없음) */
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)),
});

export const config = envSchema.parse(process.env);
