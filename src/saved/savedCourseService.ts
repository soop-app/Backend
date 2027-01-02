import { randomUUID } from 'node:crypto';
import type { CourseResult, CourseService } from '../course/courseService.js';
import { ConflictError, CourseNotFoundError } from '../errors.js';
import { SAVED_MAX, type SavedCourse, type SavedCourseRepository } from './savedCourseRepository.js';

/** 최적 경로 결과를 저장할 수 있게 기억해 두는 시간 */
const DRAFT_TTL_MS = 60 * 60 * 1000; // 1시간
const DRAFT_MAX = 2000;

/** 목록 카드 하나 (홈 '최근 저장한 코스', 마이페이지 '저장한 데이트 코스') */
export interface SavedCourseSummary {
  id: string;
  title: string;
  region: string | null;
  date: string;
  startAt: string;
  endAt: string;
  transport: CourseResult['transport'];
  placeCount: number;
  placeNames: string[];
  costForTwo: number;
  unknownPriceCount: number;
  savedAt: string;
}

export type SavedCourseDetail = SavedCourseSummary & { course: CourseResult };

const summary = (s: SavedCourse): SavedCourseSummary => ({
  id: s.id,
  title: s.title,
  region: s.region,
  date: s.course.date,
  startAt: s.course.summary.startAt,
  endAt: s.course.summary.endAt,
  transport: s.course.transport,
  placeCount: s.course.summary.placeCount,
  placeNames: s.course.stops.map((p) => p.name),
  costForTwo: s.course.summary.costForTwo,
  unknownPriceCount: s.course.summary.unknownPriceCount,
  savedAt: s.savedAt,
});

const detail = (s: SavedCourse): SavedCourseDetail => ({ ...summary(s), course: s.course });

/** 앱이 지역을 안 보냈을 때: 첫 장소 주소에서 구 이름을 꺼냄 ("서울 성동구 …" → "성동구") */
function regionFromAddress(address: string | undefined): string | null {
  return address?.split(/\s+/).find((w) => /^[가-힣]+구$/.test(w)) ?? null;
}

export class SavedCourseService {
  /** 방금 만든 최적 경로. 저장할 때 앱이 보낸 내용을 믿지 않고 서버가 계산한 값을 그대로 저장하기 위함 */
  private readonly drafts = new Map<string, { userId: string; course: CourseResult; expiresAt: number }>();

  constructor(
    private readonly repo: SavedCourseRepository,
    /** 카카오 길찾기 값은 저장할 수 없음 → 저장할 때는 추정치로, 열 때는 새로 조회해서 바꿈 */
    private readonly times: Pick<CourseService, 'retime'>,
    private readonly now: () => number = Date.now,
  ) {}

  /** 최적 경로 결과를 1시간 기억하고 번호(draftId)를 줌 */
  keepDraft(userId: string, course: CourseResult): string {
    const id = randomUUID();
    this.drafts.set(id, { userId, course: structuredClone(course), expiresAt: this.now() + DRAFT_TTL_MS });
    while (this.drafts.size > DRAFT_MAX) this.drafts.delete(this.drafts.keys().next().value!);
    return id;
  }

  /** 로그인하면 로그인 전에 만든 최적 경로도 계정에서 저장할 수 있게 */
  moveDrafts(from: string, to: string): void {
    for (const d of this.drafts.values()) if (d.userId === from) d.userId = to;
  }

  async save(userId: string, req: { draftId: string; title?: string; region?: string }) {
    // 이미 저장한 코스면 그대로 돌려줌 (draft 가 만료된 뒤 다시 눌러도 에러가 나지 않게)
    const already = await this.repo.findByDraft(userId, req.draftId);
    if (already) return { created: false, course: await this.fresh(already) };

    const draft = this.drafts.get(req.draftId);
    if (!draft || draft.userId !== userId || draft.expiresAt < this.now()) {
      throw new CourseNotFoundError('저장할 코스를 찾을 수 없어요. 최적 경로를 다시 만들어 주세요.', 'DRAFT_NOT_FOUND');
    }
    const region = req.region ?? regionFromAddress(draft.course.stops[0]?.address);
    const r = await this.repo.save(userId, {
      id: randomUUID(),
      draftId: req.draftId,
      title: req.title ?? (region ? `${region} 데이트` : '우리의 데이트'),
      region,
      course: await this.times.retime(draft.course, 'estimate'),
      savedAt: new Date(this.now()).toISOString(),
    });
    if (r === 'full') {
      throw new ConflictError('SAVED_FULL', `코스는 최대 ${SAVED_MAX}개까지 저장할 수 있어요. 안 쓰는 코스를 지워 주세요.`);
    }
    // 방금 만든 코스는 화면에서 본 그대로 돌려줌 (저장된 값은 추정치)
    return { created: r.created, course: detail({ ...r.saved, course: draft.course }) };
  }

  /** 저장한 장소와 순서에 지금 조회한 이동 시간을 넣음 */
  private async fresh(s: SavedCourse): Promise<SavedCourseDetail> {
    return detail({ ...s, course: await this.times.retime(s.course, 'live') });
  }

  async list(userId: string, limit: number) {
    const { total, courses } = await this.repo.list(userId, limit);
    return { total, courses: courses.map(summary) };
  }

  async get(userId: string, id: string): Promise<SavedCourseDetail> {
    const c = await this.repo.find(userId, id);
    if (!c) throw new CourseNotFoundError();
    return this.fresh(c);
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.repo.remove(userId, id))) throw new CourseNotFoundError();
  }
}
