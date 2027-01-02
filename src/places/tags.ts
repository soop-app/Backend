import type { Taste } from '../taste/tasteRepository.js';

/**
 * 장소에 붙일 수 있는 태그 (고정 목록). 장소를 넣을 때 여기 없는 태그는 거절합니다.
 * 새 태그가 필요하면 여기에 추가하고 입력 양식(data/)도 같이 고칩니다.
 */
export const PLACE_TAGS = [
  // 음식
  '한식', '양식', '일식', '중식',
  // 할 거리
  '맛집', '카페', '영화', '전시', '체험', '산책', '사진', '소품', '게임',
  // 장소
  '실내', '야외', '뷰',
  // 분위기
  '조용함', '활동적', '감성', '시끌벅적',
] as const;
export type PlaceTag = (typeof PLACE_TAGS)[number];

/** 취향 조사 선택지 → 장소 태그. null 은 일치율 계산에서 뺌 */
const FOOD: Record<Taste['food'][number], PlaceTag | null> = { korean: '한식', western: '양식', japanese: '일식', chinese: '중식', other: null };
const ACTIVITY: Record<Taste['activities'][number], PlaceTag> = {
  food_tour: '맛집', cafe: '카페', movie: '영화', exhibition: '전시', experience: '체험', walk: '산책',
};
const PLACE: Record<NonNullable<Taste['place']>, PlaceTag | null> = { indoor: '실내', outdoor: '야외', any: null };
const MOOD: Record<NonNullable<Taste['mood']>, PlaceTag> = { quiet: '조용함', active: '활동적', emotional: '감성' };

/** 걷기 선호(walking)는 장소가 아니라 이동에 관한 것이라 태그로 바꾸지 않음 (#18, geo.ts 의 WALK_LIMIT_MINUTES) */
export function tasteToTags(t: Taste): PlaceTag[] {
  return [...t.food.map((v) => FOOD[v]), ...t.activities.map((v) => ACTIVITY[v]), t.place && PLACE[t.place], t.mood && MOOD[t.mood]].filter(
    (tag): tag is PlaceTag => tag !== null,
  );
}
