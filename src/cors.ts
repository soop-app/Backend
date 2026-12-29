import type { RequestHandler } from 'express';

/** 개발용 주소 (Expo 웹 등): 내 컴퓨터에서 띄운 웹은 포트와 상관없이 허용 */
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

/**
 * 웹 브라우저에서 우리 API 를 부를 수 있게 허용 (안드로이드·iOS 앱에는 영향 없음)
 * 개발용 주소는 항상 허용하고, 배포한 웹 주소는 CORS_ORIGINS 에 적은 것만 허용합니다.
 */
export function cors(allowedOrigins: string[] = []): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, res, next) => {
    res.vary('Origin');
    const origin = req.get('origin');
    if (!origin || !(LOCAL_ORIGIN.test(origin) || allowed.has(origin))) {
      next();
      return;
    }
    res.set('Access-Control-Allow-Origin', origin);
    if (req.method === 'OPTIONS' && req.get('access-control-request-method')) {
      // 브라우저가 본 요청 전에 보내는 사전 확인 요청
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      res.set('Access-Control-Allow-Headers', 'Content-Type, X-User-Id, Authorization');
      res.set('Access-Control-Max-Age', '600');
      res.status(204).end();
      return;
    }
    next();
  };
}
