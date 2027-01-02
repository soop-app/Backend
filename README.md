# 데이트 코스 추천 앱: 백엔드 (테스트 버전)

Node.js + TypeScript + Express + PostgreSQL 구조이고, 장소 검색은 카카오 로컬 API를 씁니다.

지금 버전은 **규칙 기반 추천**입니다. AI는 아직 붙이지 않았고, 이동 시간은 **직선거리로 계산한 추정치**예요.

## 1. 실행하기 (Windows)

```powershell
npm install
Copy-Item .env.example .env   # 그다음 .env 를 열어서 값 채우기 (비워 둬도 실행됨)
npm run dev                   # http://localhost:3000
```

- `.env`를 비워 두면 **메모리에 들어 있는 예시 장소 9곳**으로 동작해요. 모두 지어낸 가게예요.
- `KAKAO_REST_API_KEY`를 넣으면 우리 DB에 장소가 부족할 때 카카오에서 찾아서 보충해요.
  - 키는 카카오 디벨로퍼스 > 내 애플리케이션 > 앱 키 > **REST API 키**에서 확인해요.
  - 앱 관리 페이지의 [카카오맵]에서 사용 설정을 **ON**으로 바꿔야 해요.
- `.env`는 GitHub에 올리면 안 돼요. `.gitignore`에 이미 넣어 뒀어요.
- 웹 브라우저(Expo 웹 등)에서 부를 때: 개발용 `localhost`는 바로 돼요. 배포한 웹 주소는 `.env`의 `CORS_ORIGINS`에 넣어요. 안드로이드·iOS 앱은 상관없어요.

### PostgreSQL 쓰기 (선택)

1. PostgreSQL을 설치하고 DB를 만들어요: `psql -U postgres -c "CREATE DATABASE date_app"`
2. `.env`에 연결 주소를 넣어요: `DATABASE_URL=postgres://postgres:비밀번호@localhost:5432/date_app`
3. `npm run db:setup`을 실행해요. 테이블이 만들어지고, DB가 비어 있으면 예시 장소가 들어가요.
4. `npm run dev`

## 2. 요청 보내 보기 (화면 흐름 순서대로)

```powershell
# 1) 검색: 성수동, 토요일 13~19시, 식당·카페
curl.exe "http://localhost:3000/api/places/search?region=%EC%84%B1%EC%88%98%EB%8F%99&date=2026-11-14&startTime=13:00&endTime=19:00&categories=restaurant,cafe" -H "X-User-Id: my-test-user-01"

# 2) 담기 (검색 결과의 id 사용)
curl.exe -X POST http://localhost:3000/api/cart/items -H "X-User-Id: my-test-user-01" -H "Content-Type: application/json" -d "{\"placeId\":\"db:1\"}"
curl.exe -X POST http://localhost:3000/api/cart/items -H "X-User-Id: my-test-user-01" -H "Content-Type: application/json" -d "{\"placeId\":\"db:3\"}"

# 3) 최적 경로 만들기
curl.exe -X POST http://localhost:3000/api/courses/optimize -H "X-User-Id: my-test-user-01" -H "Content-Type: application/json" -d "@examples/optimize.json"
```

`region=` 뒤의 이상한 글자는 "성수동"을 주소용으로 바꾼 거예요. 브라우저 주소창에서는 `region=성수동`으로 그냥 써도 돼요.

### 브라우저로 눌러 보기 (테스트 페이지)

서버를 켜고 <http://localhost:3000/test>를 열면 검색 → 담기 → 최적 경로 → 저장을 버튼으로 확인할 수 있어요. 개발용이라 `NODE_ENV=production`이면 열리지 않아요.

## 3. API (v0.2 — 디자인 흐름: 검색 → 담기 → 최적 경로)

**누구인지 알려주는 방법**
- **회원:** 로그인(카카오·Google·Apple)으로 받은 우리 서버 토큰을 `Authorization: Bearer 토큰` 헤더로 보내요.
- **로그인 전 (개발용):** 앱이 만든 임시 ID를 `X-User-Id` 헤더로 보내요 (영문·숫자·`-`·`_` 8~64자). `NODE_ENV=production`이면 안 통하고 401이에요.
- 둘 다 보내면 토큰만 봐요. 토큰이 틀리거나 만료되면 401 `INVALID_TOKEN`.

| 메서드 | 주소 | 화면 | 하는 일 |
|---|---|---|---|
| POST | `/api/auth/kakao` | 로그인 `카카오로 시작하기` | 카카오 액세스 토큰 → 우리 서버 토큰 |
| POST | `/api/auth/google` | 로그인 `Google로 계속하기` | Google ID 토큰 → 우리 서버 토큰 |
| POST | `/api/auth/apple` | 로그인 `Apple로 시작하기` | Apple ID 토큰 → 우리 서버 토큰 |
| POST | `/api/auth/logout` | 마이페이지 로그아웃 | 이 기기만 로그아웃 |
| GET | `/api/me` | 마이페이지 | 이름·이메일·로그인 방식 |
| DELETE | `/api/me` | 회원 탈퇴 | 모든 데이터 삭제 |
| GET | `/api/regions` | 홈 `데이트 지역` | 지역 목록 `{ regions: [{ name, lat, lng }] }`. `name`을 검색의 `region`에 그대로 넣어요 |
| GET | `/api/places/search` | 홈 → 검색 결과 | 장소 검색 (필터·정렬) |
| GET | `/api/places/recommended` | 홈 `취향에 딱 맞아요`·`전체 보기` | 저장한 취향과 잘 맞는 순서의 우리 DB 장소 |
| GET | `/api/places/:id` | 장소 상세 | 장소 하나 (`db:1`, `kakao:12345`) |
| GET | `/api/locations/search?q=` | 내 코스 `출발 위치` | 출발 위치 후보 최대 10곳 |
| GET | `/api/cart` | 내 코스 | 담은 장소 목록·합계 |
| POST | `/api/cart/items` | 검색 결과 `+ 담기` | `{ "placeId": "db:1" }` |
| DELETE | `/api/cart/items/:placeId` | 내 코스 휴지통 | 빼기 |
| PATCH | `/api/cart/items/:placeId` | 내 코스 `필수로 고정` | `{ "pinned": true }` |
| PUT | `/api/cart/order` | 내 코스 ▲▼ | `{ "placeIds": ["db:3", "db:1"] }` (담긴 전체를 원하는 순서로) |
| PUT | `/api/cart/settings` | 내 코스 `코스 설정` | 출발 위치·이동 수단·예산 저장 (아래) |
| GET | `/api/cart/route-input` | (경로 최적화용) | 계산에 필요한 값만 한 번에 (아래) |
| POST | `/api/courses/optimize` | `최적 경로 만들기` → 완성된 코스 | 방문 순서·시간·비용 계산 |
| POST | `/api/courses` | 완성된 코스 `코스 저장하기` | 방금 본 최적 경로 저장 |
| GET | `/api/courses` | 마이페이지 저장한 코스, 홈 최근 저장한 코스 | 목록 (최근순, 홈은 `?limit=1`) |
| GET | `/api/courses/:id` | 저장한 코스 | 상세 |
| DELETE | `/api/courses/:id` | 저장한 코스 | 삭제 |
| GET | `/api/me/taste` | 마이페이지 나의 취향 | 저장한 취향 (없으면 `saved: false`) |
| PUT | `/api/me/taste` | 취향 조사 마지막, 나의 취향 수정 | 취향 5문항 저장 |
| POST | `/api/courses/recommend` | (보류) | 조건만으로 자동 추천 — 기획상 '고급 AI 코스 생성' 때 다시 사용 |

### 카카오 로그인 `POST /api/auth/kakao`

```json
{ "accessToken": "앱이 카카오에서 받은 액세스 토큰", "guestId": "로그인 전에 쓰던 X-User-Id (선택)" }
```
```json
{ "token": "...", "expiresAt": "...", "isNewUser": true,
  "user": { "id": "user:...", "provider": "kakao", "nickname": "호준", "email": null, "createdAt": "..." } }
```
- 처음이면 201(`isNewUser: true` → 취향 조사 화면), 아니면 200.
- 마지막으로 쓴 뒤 30일이 지나면 만료돼요. 계속 쓰면 저절로 늘어나서 갱신 요청은 필요 없어요.
- `guestId`를 보내면 로그인 전 장바구니·설정·취향·저장 코스를 계정으로 옮겨요. 계정에 이미 있으면 계정 것을 유지하고, 저장 코스만 합쳐요. (개발 모드에서만)
- `nickname`, `email`은 사용자가 동의했을 때만 있어요.
- 서버에는 `KAKAO_APP_ID`(앱 ID 숫자)가 필요해요. **다른 앱에서 받은 토큰을 거르는 데 써요.**

### Google · Apple 로그인 `POST /api/auth/google`, `POST /api/auth/apple`

```json
{ "idToken": "Google 이 앱에 준 ID 토큰", "guestId": "(선택)" }
```
```json
{ "identityToken": "Apple 이 앱에 준 identityToken", "name": "보라 (첫 로그인 때만)", "guestId": "(선택)" }
```
- 응답은 카카오 로그인과 같아요. `user.provider`만 `google`, `apple`로 달라요.
- **Google 은 액세스 토큰이 아니라 ID 토큰**을 보내요. 서버의 `GOOGLE_CLIENT_IDS`에 그 토큰의 `aud`가 있어야 해요.
- **Apple 은 이름을 첫 로그인 때 앱에만 줘요.** 그때 `name`으로 같이 보내지 않으면 다시 받을 수 없어요. 서버의 `APPLE_CLIENT_IDS`에는 iOS 앱의 Bundle ID 를 넣어요.
- 같은 사람이라도 로그인 방법이 다르면 서로 다른 회원이에요. 이메일이 같아도 합치지 않아요.
- 아직 안 한 것: `nonce` 확인.

**회원 탈퇴 `DELETE /api/me`**: 본문은 모두 선택이에요. 연결 끊기에 실패해도 우리 데이터는 지워져요.
```json
{ "kakaoAccessToken": "카카오 회원일 때", "appleAuthorizationCode": "Apple 회원일 때" }
```
응답 `{ "deleted": true, "kakaoUnlinked": false, "appleUnlinked": true }` (끊은 쪽만 `true`)
- **카카오 회원:** 카카오 액세스 토큰을 보내면 카카오 연결도 끊어요.
- **Apple 회원 (#48):** 앱이 탈퇴 직전에 **Apple 로그인을 한 번 더 해서 받은 `authorizationCode`**를 보내요. 이 코드는 5분 안에 한 번만 쓸 수 있어서, 로그인할 때 받은 코드를 저장해 두었다 쓰면 안 돼요. Apple 은 계정을 삭제할 때 이 연결 끊기를 하라고 안내해요.
  - 서버는 코드를 Apple 토큰으로 바꾼 뒤, 그 토큰의 회원이 탈퇴하는 회원과 같을 때만 연결을 끊어요.
  - 서버에 `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`(유료 개발자 계정에서 만든 Sign in with Apple 키)가 없으면 우리 데이터만 지우고 `appleUnlinked: false`예요.
  - 요청은 `APPLE_CLIENT_IDS`의 **첫 번째 값**(실제 앱 Bundle ID)으로 해요. Expo Go(`host.exp.Exponent`)에서 받은 코드로는 끊을 수 없어요.

**새 테이블을 만들 때:** `user_id`가 있으면 `src/auth/postgresAccountRepository.ts`의 `USER_DATA_TABLES`에도 넣어요. 빠뜨리면 DB 테스트가 실패해서 알려줘요.

### 장소 검색 `GET /api/places/search`

| 쿼리 | 예시 | 설명 |
|---|---|---|
| region 또는 lat·lng | `성수동` | "성수동"과 "성수"는 같은 지역으로 봐요 |
| q | `파스타` | 검색어 |
| categories | `restaurant,cafe` | 필터 칩: 식당 `restaurant`, 카페 `cafe`, 전시 `exhibition`, 영화 `movie`, 체험 `activity` |
| indoor | `true` | 실내만 (실내 여부를 모르는 곳은 빠짐) |
| priceMin, priceMax | `0`, `10000` | **1인** 가격(원). 무료=`priceMax=0`, 1만원 이하=`priceMax=10000` |
| date, startTime, endTime | `2026-11-14`, `13:00`, `19:00` | 그날 영업시간 표시·영업 여부 판단 |
| openOnly | `true` | 그 시간에 영업 중인 곳만 (date 필요) |
| sort | `recommended` / `price` / `distance` | 추천순·가격순·거리순 |
| tags | `조용함,감성` | 취향 태그 → `matchPercent` 계산. 안 보내면 저장한 취향을 써요 |
| transport | `walk` / `car` / `transit` | 검색 반경 (도보 1.5km, 차·대중교통 5km) |

응답의 장소 하나: `id, source(db/kakao), name, category, categoryLabel, subCategory(예: 소품샵), description, imageUrl(null이면 기본 이미지), address, lat, lng, nearestStation{name, walkMinutes}, pricePerPerson, priceVerified, isIndoor, stayMinutes, hoursOnDate{open, close, breaks[{start, end}]}, openStatus(open/closed/unknown), matchPercent, mapUrl, inCart`

- `hoursOnDate.breaks`는 브레이크 타임이에요. 데이트 시간 중에 쉬는 시간이 끼어 있어도, 쉬기 전이나 후에 `stayMinutes`만큼 머물 수 있으면 `openStatus`는 `open`이에요.
- 최적 경로는 브레이크 타임에 걸리지 않게 짜요. 필요하면 다시 열 때까지 기다려요 (`waitMinutes`).

### 홈 맞춤 추천 `GET /api/places/recommended`

- 선택 쿼리: `region`(지역), `date`(그날 영업시간), `limit`(1~50, 기본 10)
- 우리 DB 장소만, `matchPercent` 높은 순으로 와요. 같으면 등록한 순서예요.
- 응답: `{ "personalized": true, "total": 9, "places": [...] }`. 로그인 전이거나 취향이 없으면 `personalized`는 `false`, `matchPercent`는 `null`이에요.

### 출발 위치 검색 `GET /api/locations/search?q=성수역 3번 출구`

```json
{ "locations": [ { "name": "성수역 2호선", "address": "서울 성동구 ...", "lat": 37.5446, "lng": 127.0557 } ] }
```
- 사용자가 고른 항목의 `name`, `lat`, `lng`를 그대로 `start`로 보내면 돼요 (`address`는 빼고).
- 결과가 없으면 빈 배열. 카카오 키가 없거나 카카오가 안 되면 503 `SEARCH_UNAVAILABLE`.

### 장바구니 응답 `GET /api/cart` (담기·빼기·고정·순서·설정 응답도 같은 모양)

```json
{
  "items": [
    { "order": 1, "placeId": "db:1", "pinned": false, "addedAt": "...",
      "place": { "id": "db:1", "name": "...", "category": "cafe", "categoryLabel": "카페", "subCategory": null,
                 "imageUrl": null, "address": "...", "lat": 37.54, "lng": 127.05,
                 "nearestStation": { "name": "성수역", "walkMinutes": 8 },
                 "pricePerPerson": 7500, "priceVerified": true, "stayMinutes": 60, "mapUrl": "..." } }
  ],
  "count": 1, "max": 5,
  "costPerPerson": 7500, "costForTwo": 15000, "unknownPriceCount": 0,
  "settings": { "start": { "name": "성수역 3번 출구", "lat": 37.5447, "lng": 127.0557 },
                "transport": "walk", "budgetMin": 30000, "budgetMax": 80000 },
  "budget": { "costForTwo": 15000, "budgetMax": 80000, "remaining": 65000, "overBudget": false }
}
```
- `budget`은 **비용과 예산을 둘 다 2인 기준**으로 비교해요. 디자인의 "N원 여유"는 `budget.remaining`을 쓰면 돼요.

### 코스 설정 `PUT /api/cart/settings`

```json
{
  "start": { "name": "성수역 3번 출구", "lat": 37.5447, "lng": 127.0557 },
  "transport": "walk",
  "budgetMin": 30000,
  "budgetMax": 80000
}
```
- 네 값을 **매번 모두** 보내요 (통째로 바꿈). 안 정한 값은 `null` (`transport` 제외: `"walk"` 도보 / `"car"` 자동차 / `"transit"` 버스·지하철).
- 출발 위치는 **좌표까지 함께** 저장해요. 좌표 없이 이름만 보내면 400.
- 처음 상태: `{ start: null, transport: "walk", budgetMin: null, budgetMax: null }`

### 경로 최적화 입력 묶음 `GET /api/cart/route-input` (4주차 담당용)

```json
{
  "ready": true,
  "missing": [],
  "start": { "name": "성수역 3번 출구", "lat": 37.5447, "lng": 127.0557 },
  "transport": "walk",
  "budgetMin": 30000,
  "budgetMax": 80000,
  "places": [
    { "order": 1, "placeId": "db:3", "name": "...", "category": "restaurant",
      "lat": 37.54, "lng": 127.05, "pinned": true, "stayMinutes": 70, "pricePerPerson": 21500 }
  ]
}
```
- `places`는 사용자가 정한 순서, `pinned: true`는 필수 고정 장소.
- `ready: false`면 `missing`에 모자란 값이 있어요: `"places"`(담은 장소 없음), `"start"`(출발 위치 없음).
- 코드에서 바로 쓰려면 `CartService.routeInput(userId)`를 불러도 같은 값이 나와요.

### 최적 경로 `POST /api/courses/optimize`

```json
{
  "date": "2026-11-14",
  "startTime": "13:00",
  "endTime": "19:00",
  "start": { "name": "성수역 3번 출구", "lat": 37.5446, "lng": 127.0557 },
  "transport": "walk",
  "budgetMin": 50000,
  "budgetMax": 80000
}
```
- 꼭 필요한 건 `date`, `startTime`뿐이에요. `start`, `transport`, 예산을 빼면 **저장된 코스 설정**(`PUT /api/cart/settings`)을 써요. 설정에도 출발 위치가 없으면 409 `START_REQUIRED`.
- 예산은 **2인 기준**. `budgetMin`, `budgetMax` 중 하나라도 보내면 저장된 예산은 안 써요. `null`은 "예산 없음".
- `start`에 좌표가 없으면 이름으로 카카오에서 찾아요.
- 순서 정하는 규칙: ① 필수 고정 장소는 반드시 포함 → ② 가능한 많은 장소 포함 → ③ 이동+대기 시간이 가장 짧게 → ④ 같으면 사용자가 정한 순서에 가깝게
- **이동 시간은 카카오 길찾기**로 구해요: 도보는 카카오맵 도보 경로 조회, 버스·지하철은 카카오맵 대중교통 경로 조회, 자동차는 카카오모빌리티 길찾기(+주차 5분). 추정치로 순서를 정한 뒤 그 순서의 구간만 길찾기로 확인하고 다시 계산해요 (호출 수 절약). 길찾기가 실패하면 그 구간만 직선거리 추정으로 대신하고 `travelFromPrevious.estimated: true`로 알려줘요.
- **오래 걷지 않아요**: 취향 조사의 걷기 선호가 적게면 5분, 보통이면 10분, 많이(또는 안 고름)면 15분이 기준이에요 (`walkLimitMinutes`로 와요). 도보 코스라도 걷기가 기준 **이상**인 구간은 버스·지하철로 바꾸고, 그 구간의 `travelFromPrevious.mode`가 `"transit"`으로 와요 (코스의 `transport`는 `"walk"` 그대로). 버스가 걷기보다 조금 느려도 바꾸지만, **5분 넘게 더 걸리면 그냥 걸어요.** 대중교통 경로를 못 찾거나, 타러 가느라 걷는 시간이 그냥 걷는 것만큼 길면 걷기로 둬요. 기준은 `src/geo.ts`의 `WALK_LIMIT_MINUTES`.
- **버스·지하철(`transit`)**: 구간마다 가장 빨리 도착하는 경로를 써요. 걷기가 기준보다 짧고 더 빠른 구간은 걷기로 바꾸고 `mode`가 `"walk"`로 와요.
  - `travelFromPrevious.transit`: `{ transfers, farePerPerson, steps: [{ type: "walk"/"bus"/"subway", minutes, lines: ["2호선"], from, to }] }`. 걷는 구간, 자동차, 추정치는 `null`이에요. 요금은 코스 비용 합계에 넣지 않아요.
  - 대중교통 구간이 있고 장소가 2곳 이상이면 코스 전체 `directionsUrl`은 `null`이에요 (카카오맵 대중교통 링크는 경유지를 못 넣음). 구간마다 있는 `stops[].directionsUrl`을 쓰세요.
  - 출발 시각을 보낼 수 없는 API라서 그 시각의 막차·배차는 반영되지 않아요.
- 문 열기 전에 도착하면 기다렸다가 시작해요 (`waitMinutes`). 영업 안 하거나 시간 안에 못 넣는 장소는 `dropped`에 이유와 함께 나와요.
- 응답: `draftId`(저장할 때 사용), `start`, `stops[]`(순서, 도착·시작·출발 시각, 머무는 시간, 1인 비용, 이전 위치에서의 이동, 지도·구간 길찾기 링크), `directionsUrl`(코스 전체를 카카오맵으로 여는 링크), `dropped[]`, `summary`(총 소요·이동·대기 시간, 1인/2인 비용, 남은 예산), `warnings[]`

### 코스 저장 `POST /api/courses`

```json
{ "draftId": "최적 경로 응답의 draftId", "title": "봄날의 성수 데이트", "region": "성수동" }
```
- `title`(40자까지), `region`(30자까지)은 선택. 안 보내면 첫 장소 주소의 구 이름으로 정해요 (예: "성동구 데이트").
- 코스 내용은 보내지 않아요. 서버가 계산한 장소·순서·비용을 저장해서 앱에서 바꿀 수 없어요.
- **이동 시간은 저장하지 않아요** (카카오 규칙). DB에는 직선거리로 계산한 추정치만 넣고, 상세를 열 때마다 길찾기로 새로 구해요. 그래서 도착 시각이 처음 본 것과 몇 분 다를 수 있어요. 목록의 `endAt`은 추정치예요.
- 새로 저장하면 201, 같은 `draftId`를 또 보내면 새로 만들지 않고 200으로 같은 코스를 줘요.
- `draftId`는 1시간 동안 쓸 수 있고, 서버를 다시 켜면 사라져요. 그때는 404 `DRAFT_NOT_FOUND` → 최적 경로를 다시 만들어요.
- 한 사람이 최대 100개.

목록 응답: `{ "total": 2, "courses": [ { id, title, region, date, startAt, endAt, transport, placeCount, placeNames[], costForTwo, unknownPriceCount, savedAt } ] }`
상세 응답: 목록의 한 칸 + `course`(최적 경로 응답과 같은 모양, `draftId` 제외. 이동 시간과 시각은 지금 조회한 값). 삭제 응답: `{ "deleted": true, "id": "..." }`

### 취향 `PUT /api/me/taste`

```json
{ "food": ["korean", "western"], "activities": ["cafe", "exhibition"], "place": "indoor", "mood": "quiet", "walking": "less" }
```

| 값 | 고르는 수 | 선택지 |
|---|---|---|
| food | 여러 개 | `korean` 한식, `western` 양식, `japanese` 일식, `chinese` 중식, `other` 기타 |
| activities | 여러 개 | `food_tour` 맛집 탐방, `cafe` 카페, `movie` 영화, `exhibition` 전시회, `experience` 체험 활동, `walk` 산책 |
| place | 하나 | `indoor` 실내, `outdoor` 실외, `any` 상관없음 |
| mood | 하나 | `quiet` 조용한, `active` 활동적인, `emotional` 감성적인 |
| walking | 하나 | `less` 적게, `normal` 보통, `more` 많이 |

- 다섯 값을 **매번 모두** 보내요. 안 고른 건 여러 개는 `[]`, 하나는 `null`.
- "나중에 하기"면 안 보내도 돼요. 그때 조회하면 `saved: false`와 빈 값이 와요.
- 응답(조회·저장 같음): `saved`, 위 다섯 값, `updatedAt`
- 저장하면 검색·상세의 `matchPercent`와 홈 맞춤 추천에 바로 반영돼요. `walking`은 최적 경로를 만들 때 반영돼요.

### 에러

| 에러 코드 | 상태 | 언제 |
|---|---|---|
| INVALID_REQUEST | 400 | 값이 틀림. `details`에 칸별 한글 메시지 |
| INVALID_JSON | 400 | JSON 형식이 깨짐 |
| USER_ID_REQUIRED | 400 | (개발 모드) 토큰도 없고 `X-User-Id`도 없거나 형식이 틀림 |
| LOGIN_REQUIRED | 401 | 로그인해야 하는 기능 |
| INVALID_TOKEN | 401 | 우리 서버 토큰이 틀리거나 만료됨 → 다시 로그인 |
| INVALID_KAKAO_TOKEN, INVALID_GOOGLE_TOKEN, INVALID_APPLE_TOKEN | 401 | 그 회사의 토큰이 틀리거나, 만료됐거나, 다른 앱의 것 |
| LOGIN_UNAVAILABLE | 503 | 그 회사에 확인할 수 없거나, 서버에 설정(`KAKAO_APP_ID`, `GOOGLE_CLIENT_IDS`, `APPLE_CLIENT_IDS`)이 없음 |
| REGION_NOT_FOUND / PLACE_NOT_FOUND | 404 | 지역·장소를 못 찾음 (카카오 장소는 30분 안에 검색한 것만 상세·담기 가능) |
| CART_FULL / CART_EMPTY / CART_CHANGED | 409 | 장바구니 5개 초과 / 비어 있음 / 순서 목록이 담긴 것과 다름 |
| DRAFT_NOT_FOUND | 404 | 저장하려는 최적 경로 결과가 없거나 1시간이 지남 |
| COURSE_NOT_FOUND | 404 | 저장한 코스가 없음 (남의 코스 포함) |
| SAVED_FULL | 409 | 저장한 코스가 100개 |
| START_REQUIRED | 409 | 출발 위치를 요청에도 코스 설정에도 안 정함 |
| COURSE_NOT_POSSIBLE | 409 | 필수 장소를 시간 안에 넣을 수 없거나, 갈 수 있는 장소가 한 곳도 없음 |
| SEARCH_UNAVAILABLE | 503 | 카카오 검색을 쓸 수 없음 (출발 위치 검색) |
| TOO_MANY_REQUESTS | 429 | IP 하나가 1분에 60번 넘게 요청 |

## 4. 아직 정하지 않은 것 (팀 협의)

- **예산 기준**: 디자인 홈에 '총 예산 (2인)'으로 확정. 그런데 내 코스의 '예상 총비용'은 1인 가격 합계라 'N원 여유'가 맞지 않아요 → API는 1인·2인을 둘 다 주고, `budget.remaining`은 2인끼리 비교해요
- **사진**: 카카오는 사진을 안 줘요. 우리 DB `image_url`(직접 찍었거나 허락받은 사진) + 없으면 카테고리별 기본 이미지
- **소품샵**: 필터 칩에 없어서 지금은 '체험' 안의 세부 분류(`subCategory`)

## 5. 지켜야 할 카카오 규칙

- 응답에 **영업시간이나 가격 정보가 없어요.** 그래서 예산과 시간으로 거르려면 우리 DB(`places`, `place_hours`)에 직접 넣어야 해요.
- **대량으로 수집해서 저장하면 안 돼요.** 차단될 수 있어요. 카카오 결과는 요청이 올 때만 쓰고 저장하지 않아요.
- **도보 경로 API**(2026-07-21 신규)는 [공식 문서](https://developers.kakao.com/docs/ko/kakaomap/rest-api)의 요청·응답 형식에 맞췄어요. 2026-12-29에 실제 키로 도보·자동차 모두 확인했어요. 다시 확인하려면 `npm run test:kakao`(또는 `test-kakao.bat`) 결과의 [3]번에서 "(실제 길찾기)"가 나오는지 보세요.
- **대중교통 경로 API**는 하루 1,000건까지 무료이고 넘으면 호출이 막혀요 (유료 설정을 켜면 건당 10원). 무료 한도는 개발자 계정에서 **처음 카카오맵을 켠 앱**에만 있어요. [쿼터 문서](https://developers.kakao.com/docs/ko/getting-started/quota) (2027-01-02 확인)
- **도보·대중교통 시간은 저장하거나 나중에 다시 쓰면 안 된다**고 카카오가 답했어요 ([데브톡 답변](https://devtalk.kakao.com/t/153488), 2026-12-14). 그래서 길찾기 결과를 캐시하지 않고, 저장한 코스에도 넣지 않아요. 길찾기 값을 저장하는 기능을 새로 만들지 마세요.
- **상업적으로 쓸 경우**, 예를 들어 광고 수익을 붙이면 카카오모빌리티 길찾기는 무료 쿼터 안에서도 미리 제휴가 필요해요.

## 6. 실제 장소 넣기

1. 팀원들이 `data/places-template.xlsx`에 장소를 적어요 (구글 시트에 올려서 같이 적어도 돼요). 적는 방법은 두 번째 탭에 있어요.
2. "장소 입력" 탭을 CSV로 저장해요.
3. 먼저 검사하고(DB 없이도 돼요), 문제가 없으면 넣어요.

```powershell
npm run db:import -- 장소.csv --check   # 검사만
npm run db:setup                         # 예전 DB 라면 한 번 다시 실행 (새 칸·지역 목록 추가)
npm run db:import -- 장소.csv           # DB 에 넣기
```

- 틀린 칸이 하나라도 있으면 아무것도 넣지 않고, 몇 행의 어느 칸인지 모두 알려줘요.
- 이미 있는 장소는 갱신해요. 카카오 장소 번호가 같거나, 번호가 없으면 지역과 이름이 같은 곳을 같은 장소로 봐요.
- 태그는 `src/places/tags.ts`의 고정 목록만, 지역은 `regions` 테이블에 있는 것만 써요.
- 카카오 결과를 베껴서 채우지 말고 직접 확인한 값만 적어요.

## 7. 테스트

```powershell
npm test          # 실제 DB 테스트는 아래 변수가 없으면 건너뜀
npm run typecheck
```

실제 PostgreSQL 테스트까지 돌리려면, `db:setup`을 해 둔 DB 주소를 `TEST_DATABASE_URL`에 넣고 실행해요.

```powershell
$env:TEST_DATABASE_URL="postgres://postgres:비밀번호@localhost:5432/date_app"; npm test
```

## 8. 폴더 구조

```
db/schema.sql                 장소 테이블 구조
scripts/dbSetup.ts            테이블 생성 + 예시 데이터
src/server.ts                 실행 진입점
src/app.ts                    Express 앱 (요청 제한, 에러 처리)
dev/test.html                 개발용 테스트 페이지 (/test)
src/routes/                   주소별 요청 검증 (places, cart, courses, common)
src/places/placeSearch.ts     장소 검색·상세 (우리 DB + 카카오)
src/places/placeView.ts       화면에 내려주는 장소 모양
src/cart/                     장바구니 (메모리 / PostgreSQL)
src/auth/                     회원·로그인 상태·카카오/Google/Apple 로그인, Apple 탈퇴 연결 끊기
src/taste/                    취향 조사 (메모리 / PostgreSQL)
src/saved/                    저장한 코스 (메모리 / PostgreSQL)
src/course/optimizeRoute.ts   방문 순서 최적화
src/course/courseService.ts   완성된 코스 응답 만들기
src/recommend/recommendCourse.ts  (보류) 자동 추천
src/kakao/kakaoLocalClient.ts 카카오 장소 검색
src/places/                   장소 저장소 (메모리 / PostgreSQL), 예시 데이터
src/import/, scripts/importPlaces.ts  장소 시트(CSV) → DB
src/time.ts, src/geo.ts       시간·거리 계산
```

## 9. 다음 단계

- [x] 장소 검색·상세, 장바구니, 경로 최적화 (v0.2)
- [x] 코스 저장·조회·삭제
- [x] 카카오·Google·Apple 로그인, 회원 탈퇴, 취향 조사 저장
- [x] Apple 탈퇴 때 연결 끊기 (#48, 가짜 Apple 서버로만 확인)
- [ ] Google·Apple 로그인·Apple 연결 끊기를 실제 계정으로 확인 (클라이언트 ID·애플 유료 개발자 계정 필요, #35)
- [x] 지역 목록, 브레이크 타임, 장소 입력 양식·한 번에 넣기
- [ ] 실제 장소 조사해서 넣기 (직접 확인한 가격·영업시간·사진)
- [x] 이동 시간을 카카오 길찾기(도보·자동차·버스·지하철)로 (실패 시 추정)
- [ ] 자정을 넘기는 일정 지원하기
- [ ] (2차) 연인 연결, 만족도 피드백, 공동 코스
