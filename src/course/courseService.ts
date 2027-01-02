import type { CartService } from '../cart/cartService.js';
import { ConflictError, PlaceNotFoundError } from '../errors.js';
import type { PlaceRepository } from '../places/placeRepository.js';
import type { KakaoPlaces } from '../places/placeSearch.js';
import { kakaoLinkPoint, kakaoMapUrl } from '../places/placeView.js';
import { estimatedTravelTimes, type Leg, type TransitRoute, type TravelTimes } from '../routing/travelTimes.js';
import { dayOfWeek, formatMinutes, parseHHmm } from '../time.js';
import type { Category, LatLng, Transport } from '../types.js';
import { DEFAULT_WALK_LIMIT, estimateLeg, WALK_LIMIT_MINUTES } from '../geo.js';
import type { TasteRepository } from '../taste/tasteRepository.js';
import { earliestStart, optimizeRoute, RouteNotPossibleError, type RoutePlace } from './optimizeRoute.js';

export interface OptimizeRequest {
  userId: string;
  date: string;
  day: number;
  startMinutes: number;
  endMinutes?: number;
  /** 아래 값을 빼면(undefined) 저장된 코스 설정을 사용 */
  start?: { name: string; lat?: number; lng?: number };
  transport?: Transport;
  budgetMin?: number | null; // 2인 총예산 범위 (원). null = 예산 없음
  budgetMax?: number | null;
}

export interface CourseStop {
  order: number;
  placeId: string;
  name: string;
  category: Category;
  categoryLabel: string;
  subCategory: string | null;
  imageUrl: string | null;
  address: string;
  lat: number;
  lng: number;
  pinned: boolean;
  arriveAt: string;
  startAt: string; // 문 열 때까지 기다리면 arriveAt 보다 늦음
  leaveAt: string;
  waitMinutes: number;
  stayMinutes: number;
  costPerPerson: number | null;
  priceVerified: boolean;
  hoursVerified: boolean;
  /** mode: 이 구간에서 실제로 쓰는 수단. 도보 코스라도 오래 걷는 구간은 'transit', 대중교통 코스라도 걷는 게 빠른 구간은 'walk'. transit: 버스·지하철 노선 안내 (없으면 null) */
  travelFromPrevious: {
    mode: Transport;
    minutes: number;
    distanceMeters: number;
    estimated: boolean;
    transit: TransitRoute | null;
  };
  mapUrl: string;
  /** 이전 위치 → 이 장소 길찾기 (카카오맵) */
  directionsUrl: string;
}

export interface CourseResult {
  date: string;
  transport: Transport;
  /** 이 시간(분) 이상 걷는 구간은 대중교통으로 바꿈. 걷기 선호에 따라 5·10·15 */
  walkLimitMinutes: number;
  start: { name: string; lat: number; lng: number; departAt: string };
  stops: CourseStop[];
  /**
   * 코스 전체를 카카오맵 길찾기로 여는 링크 ('지도 앱으로 길찾기')
   * 카카오맵 대중교통 링크는 경유지를 못 넣어서, 대중교통 구간이 있고 2곳 이상 가면 null → stops[].directionsUrl 사용
   */
  directionsUrl: string | null;
  dropped: Array<{ placeId: string; name: string; reason: string }>;
  summary: {
    startAt: string;
    endAt: string;
    totalMinutes: number; // 출발부터 마지막 장소를 나올 때까지
    travelMinutes: number;
    waitMinutes: number;
    placeCount: number;
    /** 가격을 아는 장소만 더한 값 */
    costPerPerson: number;
    costForTwo: number;
    unknownPriceCount: number;
    budgetMin: number | null;
    budgetMax: number | null;
    /** 2인 비용 기준 남은 예산 (budgetMax 가 없으면 null) */
    budgetLeft: number | null;
  };
  warnings: string[];
}

const directions = (from: LatLng & { name: string }, to: LatLng & { name: string }) =>
  `https://map.kakao.com/link/from/${kakaoLinkPoint(from.name, from)}/to/${kakaoLinkPoint(to.name, to)}`;

/**
 * 출발 → 모든 장소를 순서대로 잇는 카카오맵 길찾기 링크
 * 형식: https://apis.map.kakao.com/web/guide/ (경유지 최대 5개, 장바구니가 최대 5곳이라 경유지는 많아야 4개)
 */
const wholeRoute = (mode: Transport, points: Array<LatLng & { name: string }>) =>
  `https://map.kakao.com/link/by/${mode === 'transit' ? 'traffic' : mode}/${points.map((p) => kakaoLinkPoint(p.name, p)).join('/')}`;

const travelView = (leg: Leg, transport: Transport): CourseStop['travelFromPrevious'] => ({
  mode: leg.mode ?? transport,
  minutes: leg.minutes,
  distanceMeters: leg.distanceMeters,
  estimated: leg.estimated,
  transit: leg.transit ?? null,
});

const legUrl = (transport: Transport, mode: Transport, from: LatLng & { name: string }, to: LatLng & { name: string }) =>
  mode === transport && mode !== 'transit' ? directions(from, to) : wholeRoute(mode, [from, to]);

const courseUrl = (start: LatLng & { name: string }, stops: CourseStop[]) =>
  stops.length > 1 && stops.some((s) => s.travelFromPrevious.mode === 'transit')
    ? null
    : wholeRoute(stops[0]!.travelFromPrevious.mode, [start, ...stops]);

function warningsFor(stops: CourseStop[], costForTwo: number, budgetMax: number | null): string[] {
  const warnings: string[] = [];
  if (stops.some((s) => s.travelFromPrevious.estimated)) {
    warnings.push('일부 이동 시간은 길찾기 대신 직선거리로 계산한 추정치예요.');
  }
  if (stops.some((s) => s.travelFromPrevious.mode === 'transit')) {
    warnings.push('버스·지하철 시간은 출발 시각을 반영하지 않아요. 막차와 배차는 출발 전에 카카오맵에서 확인하세요.');
  }
  if (stops.some((s) => !s.priceVerified || !s.hoursVerified)) {
    warnings.push('카카오에서 찾은 장소는 가격·영업시간이 확인되지 않아 비용·시간 계산이 정확하지 않을 수 있어요.');
  }
  if (stops.some((s) => s.waitMinutes > 0)) warnings.push('문 여는 시간을 기다려야 하는 장소가 있어요.');
  if (budgetMax !== null && costForTwo > budgetMax) {
    warnings.push(`예상 비용(2인 ${costForTwo.toLocaleString('ko-KR')}원)이 예산을 넘어요.`);
  }
  return warnings;
}

export class CourseService {
  constructor(
    private readonly cart: CartService,
    private readonly places: PlaceRepository,
    private readonly kakao: KakaoPlaces | null,
    private readonly travel: TravelTimes = estimatedTravelTimes,
    private readonly tastes: Pick<TasteRepository, 'get'> | null = null,
  ) {}

  /** 길찾기로 구한 구간을 기억해 두고, 아직 모르는 구간은 직선거리 추정으로 */
  private planWithRealLegs(base: Omit<Parameters<typeof optimizeRoute>[0], 'travel'>) {
    const known = new Map<string, Leg>();
    const keyOf = (fromId: string, toId: string) => `${fromId}>${toId}`;
    const pointOf = (id: string) => (id === 'start' ? base.start : base.places.find((p) => p.placeId === id)!);
    const run = () =>
      optimizeRoute({
        ...base,
        travel: (fromId, from, to) =>
          known.get(keyOf(fromId, to.placeId)) ?? {
            ...estimateLeg(from, to, base.transport, base.walkLimit),
            estimated: true,
          },
      });
    return async () => {
      // 1) 추정치로 순서를 정하고 2) 그 순서의 구간만 길찾기로 실제 값을 구해 3) 다시 계산 (최대 3번)
      for (let round = 0; round < 3; round++) {
        const plan = run();
        const missing: Array<[string, string]> = [];
        let prev = 'start';
        for (const st of plan.stops) {
          if (!known.has(keyOf(prev, st.place.placeId))) missing.push([prev, st.place.placeId]);
          prev = st.place.placeId;
        }
        if (missing.length === 0) return plan;
        const legs = await Promise.all(
          missing.map(([a, b]) => this.travel.leg(pointOf(a), pointOf(b), base.transport, base.walkLimit)),
        );
        missing.forEach(([a, b], i) => known.set(keyOf(a, b), legs[i]!));
      }
      return run();
    };
  }

  async optimize(req: OptimizeRequest): Promise<CourseResult> {
    const items = await this.cart.items(req.userId);
    if (items.length === 0) throw new ConflictError('CART_EMPTY', '내 코스에 담긴 장소가 없어요. 장소를 먼저 담아 주세요.');

    const saved = await this.cart.settings(req.userId);
    const startInput = req.start ?? saved.start;
    if (!startInput) {
      throw new ConflictError('START_REQUIRED', '출발 위치가 없어요. 코스 설정에서 출발 위치를 먼저 정해 주세요.');
    }
    const transport = req.transport ?? saved.transport;
    const walking = (await this.tastes?.get(req.userId))?.taste.walking;
    const walkLimit = walking ? WALK_LIMIT_MINUTES[walking] : DEFAULT_WALK_LIMIT;
    // 예산은 둘 중 하나라도 보내면 보낸 값만 사용 (저장된 값과 섞여 최소 > 최대가 되지 않게)
    const budget = req.budgetMin === undefined && req.budgetMax === undefined ? saved : req;
    const budgetMin = budget.budgetMin ?? null;
    const budgetMax = budget.budgetMax ?? null;

    const start = await this.resolveStart(startInput);

    // 우리 DB 장소는 영업시간을 함께 가져옴
    const routePlaces: RoutePlace[] = await Promise.all(
      items.map(async (i, idx) => {
        const m = /^db:(\d+)$/.exec(i.placeId);
        const p = m ? await this.places.findActiveById(Number(m[1])) : null;
        return {
          placeId: i.placeId,
          name: p?.name ?? i.place.name,
          lat: p?.lat ?? i.place.lat,
          lng: p?.lng ?? i.place.lng,
          stayMinutes: p?.stayMinutes ?? i.place.stayMinutes,
          pinned: i.pinned,
          hours: p ? p.hours : null,
          userOrder: idx,
        };
      }),
    );

    let plan;
    try {
      plan = await this.planWithRealLegs({
        start,
        day: req.day,
        startMinutes: req.startMinutes,
        endMinutes: req.endMinutes,
        transport,
        walkLimit,
        places: routePlaces,
      })();
    } catch (e) {
      if (e instanceof RouteNotPossibleError) throw new ConflictError('COURSE_NOT_POSSIBLE', e.message);
      throw e;
    }

    const byId = new Map(items.map((i) => [i.placeId, i]));
    let prev: LatLng & { name: string } = start;
    const stops: CourseStop[] = plan.stops.map((s, idx) => {
      const item = byId.get(s.place.placeId)!;
      const here = { name: s.place.name, lat: s.place.lat, lng: s.place.lng };
      const travelFromPrevious = travelView(s.travel, transport);
      const stop: CourseStop = {
        order: idx + 1,
        placeId: s.place.placeId,
        name: s.place.name,
        category: item.place.category,
        categoryLabel: item.place.categoryLabel,
        subCategory: item.place.subCategory,
        imageUrl: item.place.imageUrl,
        address: item.place.address,
        lat: here.lat,
        lng: here.lng,
        pinned: s.place.pinned,
        arriveAt: formatMinutes(s.arrive),
        startAt: formatMinutes(s.begin),
        leaveAt: formatMinutes(s.leave),
        waitMinutes: s.wait,
        stayMinutes: s.place.stayMinutes,
        costPerPerson: item.place.pricePerPerson,
        priceVerified: item.place.priceVerified,
        hoursVerified: s.place.hours !== null,
        travelFromPrevious,
        mapUrl: item.place.mapUrl || kakaoMapUrl(here.name, here),
        directionsUrl: legUrl(transport, travelFromPrevious.mode, prev, here),
      };
      prev = here;
      return stop;
    });

    const known = stops.filter((s) => s.costPerPerson !== null);
    const costPerPerson = known.reduce((sum, s) => sum + s.costPerPerson!, 0);
    const costForTwo = costPerPerson * 2;
    const last = plan.stops[plan.stops.length - 1]!;

    return {
      date: req.date,
      transport,
      walkLimitMinutes: walkLimit,
      start: { ...start, departAt: formatMinutes(req.startMinutes) },
      stops,
      directionsUrl: courseUrl(start, stops),
      dropped: plan.dropped.map((d) => ({ placeId: d.place.placeId, name: d.place.name, reason: d.reason })),
      summary: {
        startAt: formatMinutes(req.startMinutes),
        endAt: formatMinutes(last.leave),
        totalMinutes: last.leave - req.startMinutes,
        travelMinutes: plan.travelMinutes,
        waitMinutes: plan.waitMinutes,
        placeCount: stops.length,
        costPerPerson,
        costForTwo,
        unknownPriceCount: stops.length - known.length,
        budgetMin,
        budgetMax,
        budgetLeft: budgetMax === null ? null : budgetMax - costForTwo,
      },
      warnings: warningsFor(stops, costForTwo, budgetMax),
    };
  }

  /**
   * 장소와 순서는 그대로 두고 이동 시간과 시각만 다시 계산 (저장한 코스용)
   * - estimate: 직선거리 추정만 사용. 카카오 길찾기 값은 저장할 수 없어서 저장할 때 씀
   * - live: 길찾기를 새로 조회. 저장한 코스를 열 때 씀
   */
  async retime(course: CourseResult, source: 'estimate' | 'live'): Promise<CourseResult> {
    const { transport, start } = course;
    const travel = source === 'live' ? this.travel : estimatedTravelTimes;
    const points = [start, ...course.stops];
    const [legs, hours] = await Promise.all([
      Promise.all(course.stops.map((s, i) => travel.leg(points[i]!, s, transport, course.walkLimitMinutes))),
      Promise.all(
        course.stops.map(async (s) => {
          const m = /^db:(\d+)$/.exec(s.placeId);
          return m ? ((await this.places.findActiveById(Number(m[1])))?.hours ?? null) : null;
        }),
      ),
    ]);

    const departAt = parseHHmm(start.departAt)!;
    const day = dayOfWeek(course.date)!;
    let now = departAt;
    let travelMinutes = 0;
    let waitMinutes = 0;
    let closed = false;
    const stops = course.stops.map((s, i): CourseStop => {
      const travelFromPrevious = travelView(legs[i]!, transport);
      const arrive = now + travelFromPrevious.minutes;
      const open = earliestStart(hours[i]!, day, arrive, s.stayMinutes, 24 * 60);
      if (open === null) closed = true;
      const begin = open ?? arrive;
      now = begin + s.stayMinutes;
      travelMinutes += travelFromPrevious.minutes;
      waitMinutes += begin - arrive;
      return {
        ...s,
        arriveAt: formatMinutes(arrive),
        startAt: formatMinutes(begin),
        leaveAt: formatMinutes(now),
        waitMinutes: begin - arrive,
        travelFromPrevious,
        directionsUrl: legUrl(transport, travelFromPrevious.mode, points[i]!, s),
      };
    });
    const warnings = warningsFor(stops, course.summary.costForTwo, course.summary.budgetMax);
    if (closed) warnings.push('이동 시간을 다시 계산하니 영업시간에 맞지 않는 장소가 있어요. 최적 경로를 다시 만들어 보세요.');
    return {
      ...course,
      stops,
      directionsUrl: courseUrl(start, stops),
      summary: { ...course.summary, endAt: formatMinutes(now), totalMinutes: now - departAt, travelMinutes, waitMinutes },
      warnings,
    };
  }

  /** 출발 위치: 좌표가 오면 그대로, 이름만 오면 카카오에서 찾음 (예: "성수역 3번 출구") */
  private async resolveStart(s: NonNullable<OptimizeRequest['start']>): Promise<LatLng & { name: string }> {
    if (s.lat !== undefined && s.lng !== undefined) return { name: s.name, lat: s.lat, lng: s.lng };
    if (this.kakao) {
      const [hit] = await this.kakao.searchKeyword(s.name).catch(() => []);
      if (hit) return { name: s.name, lat: hit.lat, lng: hit.lng };
    }
    throw new PlaceNotFoundError(`출발 위치 '${s.name}'을(를) 찾지 못했어요. 지도에서 위치를 골라 주세요.`);
  }
}
