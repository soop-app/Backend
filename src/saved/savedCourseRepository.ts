import type { UserData } from '../auth/accountRepository.js';
import type { CourseResult } from '../course/courseService.js';

/** 한 사람이 저장할 수 있는 최대 코스 수 */
export const SAVED_MAX = 100;

export interface SavedCourse {
  id: string; // UUID
  /** 어떤 최적 경로 결과를 저장한 것인지 (저장 버튼을 두 번 눌러도 하나만 저장되게) */
  draftId: string;
  title: string;
  region: string | null; // 화면 표시용 (예: 성수동)
  /** 저장한 순간의 코스 그대로 (나중에 장소 정보가 바뀌어도 그대로 보임) */
  course: CourseResult;
  savedAt: string; // ISO 시각
}

/** 저장한 코스 보관소. 모든 메서드는 본인(userId) 코스만 다룹니다. */
export interface SavedCourseRepository {
  /** 같은 draftId 가 이미 있으면 새로 만들지 않고 그 코스를 돌려줌. 꽉 찼으면 'full' */
  save(userId: string, course: SavedCourse): Promise<{ saved: SavedCourse; created: boolean } | 'full'>;
  findByDraft(userId: string, draftId: string): Promise<SavedCourse | null>;
  /** 최근에 저장한 순서 */
  list(userId: string, limit: number): Promise<{ total: number; courses: SavedCourse[] }>;
  find(userId: string, id: string): Promise<SavedCourse | null>;
  /** 없으면 false */
  remove(userId: string, id: string): Promise<boolean>;
}

/** DB 없이 돌려볼 때 쓰는 메모리 저장소 (서버를 끄면 사라짐) */
export class InMemorySavedCourseRepository implements SavedCourseRepository, UserData {
  private readonly byUser = new Map<string, SavedCourse[]>(); // 앞쪽이 최근

  private of(userId: string) {
    return this.byUser.get(userId) ?? [];
  }

  async save(userId: string, course: SavedCourse) {
    const mine = this.of(userId);
    const same = mine.find((c) => c.draftId === course.draftId);
    if (same) return { saved: structuredClone(same), created: false };
    if (mine.length >= SAVED_MAX) return 'full' as const;
    this.byUser.set(userId, [structuredClone(course), ...mine]);
    return { saved: structuredClone(course), created: true };
  }

  async findByDraft(userId: string, draftId: string) {
    return structuredClone(this.of(userId).find((c) => c.draftId === draftId) ?? null);
  }

  async list(userId: string, limit: number) {
    const mine = this.of(userId);
    return { total: mine.length, courses: structuredClone(mine.slice(0, limit)) };
  }

  async find(userId: string, id: string) {
    return structuredClone(this.of(userId).find((c) => c.id === id) ?? null);
  }

  async remove(userId: string, id: string) {
    const mine = this.of(userId);
    const next = mine.filter((c) => c.id !== id);
    this.byUser.set(userId, next);
    return next.length !== mine.length;
  }

  moveUser(from: string, to: string) {
    const mine = this.of(to);
    const room = SAVED_MAX - mine.length;
    const moved = this.of(from).filter((g) => !mine.some((m) => m.draftId === g.draftId)).slice(0, room);
    if (moved.length === 0) return;
    this.byUser.set(to, [...moved, ...mine].sort((a, b) => b.savedAt.localeCompare(a.savedAt)));
    this.byUser.set(from, this.of(from).filter((g) => !moved.includes(g)));
  }

  clearUser(userId: string) {
    this.byUser.delete(userId);
  }
}
