import type { UserData } from '../auth/accountRepository.js';

/** 취향 조사 선택지 (Figma 01-1 ~ 01-5). 화면 글자는 오른쪽 주석 */
export const TASTE_OPTIONS = {
  /** 1. 음식 (여러 개) */
  food: ['korean', 'western', 'japanese', 'chinese', 'other'], // 한식·양식·일식·중식·기타
  /** 2. 데이트 활동 (여러 개) */
  activities: ['food_tour', 'cafe', 'movie', 'exhibition', 'experience', 'walk'], // 맛집 탐방·카페·영화·전시회·체험 활동·산책
  /** 3. 장소 (하나) */
  place: ['indoor', 'outdoor', 'any'], // 실내·실외·상관없음
  /** 4. 분위기 (하나) */
  mood: ['quiet', 'active', 'emotional'], // 조용한·활동적인·감성적인
  /** 5. 걷기 (하나) */
  walking: ['less', 'normal', 'more'], // 적게·보통·많이
} as const;

type Option<K extends keyof typeof TASTE_OPTIONS> = (typeof TASTE_OPTIONS)[K][number];

export interface Taste {
  food: Option<'food'>[];
  activities: Option<'activities'>[];
  /** 안 고르고 넘어갔으면 null */
  place: Option<'place'> | null;
  mood: Option<'mood'> | null;
  walking: Option<'walking'> | null;
}

export interface SavedTaste {
  taste: Taste;
  updatedAt: string; // ISO 시각
}

export interface TasteRepository {
  /** 저장한 적이 없으면 null */
  get(userId: string): Promise<SavedTaste | null>;
  /** 통째로 바꿈 */
  save(userId: string, taste: Taste): Promise<SavedTaste>;
}

/** DB 없이 돌려볼 때 쓰는 메모리 저장소 */
export class InMemoryTasteRepository implements TasteRepository, UserData {
  private readonly tastes = new Map<string, SavedTaste>();

  async get(userId: string) {
    return structuredClone(this.tastes.get(userId) ?? null);
  }

  async save(userId: string, taste: Taste) {
    const saved = { taste: structuredClone(taste), updatedAt: new Date().toISOString() };
    this.tastes.set(userId, saved);
    return structuredClone(saved);
  }

  moveUser(from: string, to: string) {
    const taste = this.tastes.get(from);
    if (!taste || this.tastes.has(to)) return;
    this.tastes.set(to, taste);
    this.tastes.delete(from);
  }

  clearUser(userId: string) {
    this.tastes.delete(userId);
  }
}
