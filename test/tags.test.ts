import { describe, expect, it } from 'vitest';
import { SEED_PLACES } from '../src/places/seedData.js';
import { PLACE_TAGS, tasteToTags } from '../src/places/tags.js';
import type { Taste } from '../src/taste/tasteRepository.js';

const taste = (t: Partial<Taste> = {}): Taste => ({ food: [], activities: [], place: null, mood: null, walking: null, ...t });

describe('취향 선택지 → 장소 태그', () => {
  it('화면 선택지를 장소 태그 이름으로 바꿈', () => {
    expect(tasteToTags(taste({ food: ['korean', 'chinese'], activities: ['cafe', 'walk'], place: 'outdoor', mood: 'quiet' }))).toEqual(['한식', '중식', '카페', '산책', '야외', '조용함']);
  });
  it("음식 '기타'와 장소 '상관없음'은 일치율에서 빠짐", () => {
    expect(tasteToTags(taste({ food: ['other'], place: 'any' }))).toEqual([]);
  });
  it('걷기 선호는 장소가 아니라 이동에 관한 것이라 태그가 없음', () => {
    expect(tasteToTags(taste({ walking: 'less' }))).toEqual([]);
  });
});

it('예시 장소는 고정 태그 목록에 있는 것만 씀', () => {
  expect(SEED_PLACES.flatMap((p) => p.tags).filter((t) => !(PLACE_TAGS as readonly string[]).includes(t))).toEqual([]);
});
