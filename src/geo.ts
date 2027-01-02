import type { LatLng, Transport } from './types.js';

/** 두 좌표 사이의 직선거리(미터). 하버사인 공식 */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export const WALK_METERS_PER_MINUTE = 75; // 시속 4.5km

/**
 * 이동 시간 "추정치". 실제 길찾기 API가 아니라 직선거리에 보정값을 곱한 값입니다.
 * - 도보: 길이 구불구불하니 직선거리 × 1.3, 분속 75m(시속 4.5km)
 * - 차량: 직선거리 × 1.4, 시내 평균 시속 25km, 주차 시간 5분 추가
 * - 대중교통: 직선거리 × 1.4, 평균 시속 20km, 정류장까지 걷고 기다리는 시간 10분 추가
 */
export function estimateTravel(a: LatLng, b: LatLng, mode: Transport): { distanceMeters: number; minutes: number } {
  const straight = distanceMeters(a, b);
  if (straight < 1) return { distanceMeters: 0, minutes: 0 };

  if (mode === 'walk') {
    const road = straight * 1.3;
    return { distanceMeters: Math.round(road), minutes: Math.ceil(road / WALK_METERS_PER_MINUTE) };
  }
  const road = straight * 1.4;
  if (mode === 'transit') return { distanceMeters: Math.round(road), minutes: Math.ceil(road / (20_000 / 60)) + 10 };
  return { distanceMeters: Math.round(road), minutes: Math.ceil(road / (25_000 / 60)) + 5 };
}

/** 걷기 선호(취향 조사)별 기준(분). 한 번에 이 시간 이상 걷는 구간은 대중교통으로 바꿈 (2027-01-02 결정, #18) */
export const WALK_LIMIT_MINUTES = { less: 5, normal: 10, more: 15 } as const;
/** 걷기 선호를 고르지 않은 사람의 기준 */
export const DEFAULT_WALK_LIMIT = WALK_LIMIT_MINUTES.more;
/** 대중교통이 걷기보다 이 시간(분) 넘게 더 걸리면 기준을 넘어도 걷게 함 */
export const MAX_RIDE_DELAY_MINUTES = 5;

/**
 * 코스의 한 구간을 추정. 고른 이동수단과 실제로 쓰는 수단이 다르면 mode 를 함께 돌려줌
 * - 도보·대중교통 코스: walkLimit 분 이상 걸으면 대중교통 (걷기보다 MAX_RIDE_DELAY_MINUTES 넘게 더 걸리면 걷기)
 * - 대중교통 코스: 그 안에서는 걷는 게 더 빠르거나 같으면 도보
 * 길찾기 API 를 쓸 수 없을 때와, 방문 순서를 처음 정할 때 사용
 */
export function estimateLeg(
  a: LatLng,
  b: LatLng,
  transport: Transport,
  walkLimit: number = DEFAULT_WALK_LIMIT,
): { distanceMeters: number; minutes: number; mode?: Transport } {
  if (transport === 'car') return estimateTravel(a, b, 'car');
  const walk = estimateTravel(a, b, 'walk');
  const ride = estimateTravel(a, b, 'transit');
  const worthRiding = ride.minutes <= walk.minutes + MAX_RIDE_DELAY_MINUTES;
  const mode = (walk.minutes >= walkLimit && worthRiding) || (transport === 'transit' && ride.minutes < walk.minutes) ? 'transit' : 'walk';
  return { ...(mode === 'walk' ? walk : ride), ...(mode !== transport && { mode }) };
}
