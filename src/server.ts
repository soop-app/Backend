import { fileURLToPath } from 'node:url';
import express from 'express';
import pg from 'pg';
import { createApp } from './app.js';
import type { AccountRepository } from './auth/accountRepository.js';
import { AppleRevokeClient } from './auth/appleRevoke.js';
import { IdTokenLoginClient } from './auth/idTokenLogin.js';
import { KakaoLoginClient } from './auth/kakaoLogin.js';
import { PostgresAccountRepository } from './auth/postgresAccountRepository.js';
import { InMemoryCartRepository, type CartRepository } from './cart/cartRepository.js';
import { PostgresCartRepository } from './cart/postgresCartRepository.js';
import { config } from './config.js';
import { KakaoLocalClient } from './kakao/kakaoLocalClient.js';
import { InMemoryPlaceRepository } from './places/inMemoryPlaceRepository.js';
import type { PlaceRepository } from './places/placeRepository.js';
import { PostgresPlaceRepository } from './places/postgresPlaceRepository.js';
import { PostgresRegionRepository, type RegionRepository } from './places/regionRepository.js';
import { SEED_PLACES } from './places/seedData.js';
import { KakaoTravelTimes } from './routing/travelTimes.js';
import { PostgresSavedCourseRepository } from './saved/postgresSavedCourseRepository.js';
import { InMemorySavedCourseRepository, type SavedCourseRepository } from './saved/savedCourseRepository.js';
import { PostgresTasteRepository } from './taste/postgresTasteRepository.js';
import { InMemoryTasteRepository, type TasteRepository } from './taste/tasteRepository.js';

let places: PlaceRepository;
let regions: RegionRepository | undefined; // 없으면 기본 지역
let carts: CartRepository;
let savedCourses: SavedCourseRepository;
let tastes: TasteRepository;
let accounts: AccountRepository | undefined; // 없으면 메모리
if (config.DATABASE_URL) {
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
  places = new PostgresPlaceRepository(pool);
  regions = new PostgresRegionRepository(pool);
  carts = new PostgresCartRepository(pool);
  savedCourses = new PostgresSavedCourseRepository(pool);
  tastes = new PostgresTasteRepository(pool);
  accounts = new PostgresAccountRepository(pool);
  console.log('저장소: PostgreSQL');
} else {
  places = new InMemoryPlaceRepository(SEED_PLACES);
  carts = new InMemoryCartRepository();
  savedCourses = new InMemorySavedCourseRepository();
  tastes = new InMemoryTasteRepository();
  console.log('저장소: 메모리 (예시 장소, 장바구니·저장한 코스·취향은 서버를 끄면 사라짐). DATABASE_URL 을 넣으면 PostgreSQL 사용');
}

const kakao = config.KAKAO_REST_API_KEY ? new KakaoLocalClient(config.KAKAO_REST_API_KEY) : null;
console.log(kakao ? '카카오 장소 검색: 켜짐' : '카카오 장소 검색: 꺼짐 (KAKAO_REST_API_KEY 없음)');

const travel = config.KAKAO_REST_API_KEY ? new KakaoTravelTimes(config.KAKAO_REST_API_KEY) : undefined;
console.log(travel ? '이동 시간: 카카오 길찾기 (실패하면 직선거리 추정)' : '이동 시간: 직선거리 추정');

const kakaoLogin = config.KAKAO_APP_ID ? new KakaoLoginClient(Number(config.KAKAO_APP_ID)) : null;
console.log(kakaoLogin ? '카카오 로그인: 켜짐' : '카카오 로그인: 꺼짐 (KAKAO_APP_ID 없음)');
const googleLogin = config.GOOGLE_CLIENT_IDS.length ? new IdTokenLoginClient('google', config.GOOGLE_CLIENT_IDS) : null;
console.log(googleLogin ? 'Google 로그인: 켜짐' : 'Google 로그인: 꺼짐 (GOOGLE_CLIENT_IDS 없음)');
const appleLogin = config.APPLE_CLIENT_IDS.length ? new IdTokenLoginClient('apple', config.APPLE_CLIENT_IDS) : null;
console.log(appleLogin ? 'Apple 로그인: 켜짐' : 'Apple 로그인: 꺼짐 (APPLE_CLIENT_IDS 없음)');
// 연결 끊기는 실제 앱의 Bundle ID 로만 할 수 있어서 APPLE_CLIENT_IDS 의 첫 번째 값을 씀
const appleRevoke = config.APPLE_TEAM_ID
  ? new AppleRevokeClient({ teamId: config.APPLE_TEAM_ID, keyId: config.APPLE_KEY_ID, privateKey: config.APPLE_PRIVATE_KEY, clientId: config.APPLE_CLIENT_IDS[0]! })
  : null;
console.log(appleRevoke ? `Apple 탈퇴 연결 끊기: 켜짐 (${config.APPLE_CLIENT_IDS[0]})` : 'Apple 탈퇴 연결 끊기: 꺼짐 (APPLE_TEAM_ID·APPLE_KEY_ID·APPLE_PRIVATE_KEY 없음)');
if (process.env.NODE_ENV !== 'production') {
  console.log('개발 모드: 로그인 없이 X-User-Id 로도 쓸 수 있어요. 배포할 때는 꼭 NODE_ENV=production 으로 켜세요.');
}

const server = express();
server.disable('x-powered-by');
if (process.env.NODE_ENV !== 'production') {
  // 개발용 테스트 페이지: 검색 → 담기 → 최적 경로를 눈으로 확인 (배포할 때는 열리지 않음)
  const testPage = fileURLToPath(new URL('../dev/test.html', import.meta.url));
  server.get('/test', (_req, res) => res.sendFile(testPage));
}
server.use(createApp({ places, regions, kakao, carts, savedCourses, tastes, accounts, kakaoLogin, googleLogin, appleLogin, appleRevoke, travel, corsOrigins: config.CORS_ORIGINS }));
server.listen(config.PORT, () => {
  console.log(`서버 실행 중: http://localhost:${config.PORT}`);
  if (process.env.NODE_ENV !== 'production') console.log(`테스트 페이지: http://localhost:${config.PORT}/test`);
});
