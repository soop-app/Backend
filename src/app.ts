import express, { type ErrorRequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { InMemoryAccountRepository, type AccountRepository, type UserData } from './auth/accountRepository.js';
import { AuthService } from './auth/authService.js';
import type { IdTokenLogin } from './auth/idTokenLogin.js';
import type { AppleRevoke } from './auth/appleRevoke.js';
import type { KakaoLogin } from './auth/kakaoLogin.js';
import { InvalidSocialTokenError, PROVIDER_LABEL, SocialLoginUnavailableError } from './auth/socialLogin.js';
import { InMemoryCartRepository, type CartRepository } from './cart/cartRepository.js';
import { CartService } from './cart/cartService.js';
import { cors } from './cors.js';
import { CourseService } from './course/courseService.js';
import { ConflictError, CourseNotFoundError, LoginUnavailableError, PlaceNotFoundError, RegionNotFoundError, SearchUnavailableError } from './errors.js';
import type { PlaceRepository } from './places/placeRepository.js';
import { InMemoryRegionRepository, type RegionRepository } from './places/regionRepository.js';
import { PlaceSearchService, type KakaoPlaces } from './places/placeSearch.js';
import { authRouter } from './routes/auth.js';
import { cartRouter } from './routes/cart.js';
import { identify } from './routes/common.js';
import { coursesRouter } from './routes/courses.js';
import { locationsRouter } from './routes/locations.js';
import { meRouter } from './routes/me.js';
import { placesRouter } from './routes/places.js';
import { regionsRouter } from './routes/regions.js';
import type { TravelTimes } from './routing/travelTimes.js';
import { InMemorySavedCourseRepository, type SavedCourseRepository } from './saved/savedCourseRepository.js';
import { SavedCourseService } from './saved/savedCourseService.js';
import { InMemoryTasteRepository, type TasteRepository } from './taste/tasteRepository.js';

export interface AppOptions {
  places: PlaceRepository;
  /** 홈 화면의 지역 목록. 없으면 기본 지역 */
  regions?: RegionRepository;
  /** 카카오 키가 없으면 null (우리 DB 장소만 사용) */
  kakao: KakaoPlaces | null;
  /** 없으면 메모리 장바구니 (서버를 끄면 사라짐) */
  carts?: CartRepository;
  /** 없으면 메모리에 저장 (서버를 끄면 사라짐) */
  savedCourses?: SavedCourseRepository;
  /** 없으면 메모리에 저장 (서버를 끄면 사라짐) */
  tastes?: TasteRepository;
  /** 로그인 화면의 세 버튼. 없는 것만 꺼짐 (503) */
  kakaoLogin?: KakaoLogin | null;
  googleLogin?: IdTokenLogin | null;
  appleLogin?: IdTokenLogin | null;
  /** 탈퇴 때 Apple 연결 끊기 (APPLE_TEAM_ID·APPLE_KEY_ID·APPLE_PRIVATE_KEY 가 있을 때) */
  appleRevoke?: AppleRevoke | null;
  /** 회원·로그인 상태. 없으면 메모리에 저장 */
  accounts?: AccountRepository;
  /** 로그인 없이 X-User-Id 로 쓸 수 있는지. 배포 환경(NODE_ENV=production)에서는 기본으로 꺼짐 */
  allowGuest?: boolean;
  /** 이동 시간 계산기 (없으면 직선거리 추정) */
  travel?: TravelTimes;
  /** 1분에 IP 하나당 허용할 API 요청 수 (카카오 쿼터 보호) */
  rateLimitPerMinute?: number;
  /** 우리 API 를 부를 수 있는 배포된 웹 주소 (개발용 localhost 는 항상 허용) */
  corsOrigins?: string[];
}

export function createApp(opts: AppOptions) {
  const regions = opts.regions ?? new InMemoryRegionRepository();
  const search = new PlaceSearchService(opts.places, opts.kakao, regions);
  const carts = opts.carts ?? new InMemoryCartRepository();
  const savedCourses = opts.savedCourses ?? new InMemorySavedCourseRepository();
  const tastes = opts.tastes ?? new InMemoryTasteRepository();
  const memoryData = [carts, savedCourses, tastes].filter((r): r is typeof r & UserData => 'moveUser' in r);
  const auth = new AuthService(opts.accounts ?? new InMemoryAccountRepository(memoryData), {
    kakao: opts.kakaoLogin,
    google: opts.googleLogin,
    apple: opts.appleLogin,
    appleRevoke: opts.appleRevoke,
  });
  const allowGuest = opts.allowGuest ?? process.env.NODE_ENV !== 'production';

  const cart = new CartService(carts, opts.places, search);
  const course = new CourseService(cart, opts.places, opts.kakao, opts.travel, tastes);
  const saved = new SavedCourseService(savedCourses, course);

  const app = express();
  app.disable('x-powered-by'); // 서버 종류를 굳이 알리지 않음
  app.use(cors(opts.corsOrigins)); // 요청 제한·본문 읽기보다 먼저 (에러 응답에도 허용 헤더가 붙도록)
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, kakao: opts.kakao !== null });
  });

  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: opts.rateLimitPerMinute ?? 60,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      message: { error: { code: 'TOO_MANY_REQUESTS', message: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' } },
    }),
  );
  app.use('/api', identify(auth, allowGuest));
  app.use('/api/auth', authRouter({ auth, allowGuest, onLogin: (guest, user) => saved.moveDrafts(guest, user) }));
  app.use('/api/regions', regionsRouter(regions));
  app.use('/api/places', placesRouter({ places: opts.places, search, cart, tastes }));
  app.use('/api/locations', locationsRouter(opts.kakao));
  app.use('/api/me', meRouter(tastes, auth));
  app.use('/api/cart', cartRouter(cart));
  app.use('/api/courses', coursesRouter({ places: opts.places, kakao: opts.kakao, course, saved }));

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: '없는 주소예요.' } });
  });

  // 에러 처리: 사용자에게는 내부 정보(스택 등)를 보여주지 않음
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof RegionNotFoundError) {
      res.status(404).json({ error: { code: 'REGION_NOT_FOUND', message: err.message } });
      return;
    }
    if (err instanceof PlaceNotFoundError) {
      res.status(404).json({ error: { code: 'PLACE_NOT_FOUND', message: err.message } });
      return;
    }
    if (err instanceof CourseNotFoundError) {
      res.status(404).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err instanceof InvalidSocialTokenError) {
      const code = `INVALID_${err.provider.toUpperCase()}_TOKEN`;
      res.status(401).json({ error: { code, message: `${PROVIDER_LABEL[err.provider]} 로그인을 확인하지 못했어요. 다시 로그인해 주세요.` } });
      return;
    }
    if (err instanceof SocialLoginUnavailableError) {
      console.warn(`[${err.provider} login]`, err.message);
      res.status(503).json({ error: { code: 'LOGIN_UNAVAILABLE', message: new LoginUnavailableError(PROVIDER_LABEL[err.provider]).message } });
      return;
    }
    if (err instanceof LoginUnavailableError) {
      res.status(503).json({ error: { code: 'LOGIN_UNAVAILABLE', message: err.message } });
      return;
    }
    if (err instanceof SearchUnavailableError) {
      res.status(503).json({ error: { code: 'SEARCH_UNAVAILABLE', message: err.message } });
      return;
    }
    if (err instanceof ConflictError) {
      res.status(409).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'JSON 형식이 올바르지 않아요.' } });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'BODY_TOO_LARGE', message: '요청이 너무 커요.' } });
      return;
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '서버에 문제가 생겼어요.' } });
  };
  app.use(onError);

  return app;
}
