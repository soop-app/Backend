/** API 가 사용자에게 알려줄 수 있는 에러들 (app.ts 에서 상태 코드로 바꿈) */

export class RegionNotFoundError extends Error {
  constructor(region: string) {
    super(`'${region}' 지역을 찾을 수 없어요.`);
    this.name = 'RegionNotFoundError';
  }
}

export class PlaceNotFoundError extends Error {
  constructor(message = '장소를 찾을 수 없어요.') {
    super(message);
    this.name = 'PlaceNotFoundError';
  }
}

/** 저장한 코스(또는 저장하려는 결과)를 찾을 수 없을 때 → 404 */
export class CourseNotFoundError extends Error {
  constructor(
    message = '저장한 코스를 찾을 수 없어요.',
    readonly code = 'COURSE_NOT_FOUND',
  ) {
    super(message);
    this.name = 'CourseNotFoundError';
  }
}

/** 카카오 검색을 쓸 수 없을 때 (키 없음·사용량 초과·연결 실패) → 503 */
export class SearchUnavailableError extends Error {
  constructor(message = '지금은 위치 검색을 할 수 없어요. 잠시 후 다시 시도해 주세요.') {
    super(message);
    this.name = 'SearchUnavailableError';
  }
}

/** 그 로그인의 설정(KAKAO_APP_ID 등)이 없을 때 → 503 */
export class LoginUnavailableError extends Error {
  constructor(label: string) {
    super(`지금은 ${label} 로그인을 할 수 없어요. 잠시 후 다시 시도해 주세요.`);
    this.name = 'LoginUnavailableError';
  }
}

/** 요청은 맞지만 지금 상태로는 할 수 없을 때 (예: 장바구니가 꽉 참) → 409 */
export class ConflictError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConflictError';
  }
}
