import type { Provider } from './accountRepository.js';

export const PROVIDER_LABEL: Record<Provider, string> = { kakao: '카카오', google: 'Google', apple: 'Apple' };

/** 토큰이 가짜거나, 만료됐거나, 우리 앱에서 받은 것이 아닐 때 → 401 INVALID_…_TOKEN */
export class InvalidSocialTokenError extends Error {
  constructor(
    readonly provider: Provider,
    message: string,
  ) {
    super(message);
  }
}

/** 로그인 회사(카카오·Google·Apple)에 확인할 수 없을 때 → 503 */
export class SocialLoginUnavailableError extends Error {
  constructor(
    readonly provider: Provider,
    message: string,
  ) {
    super(message);
  }
}
