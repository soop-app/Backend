# RE:ROUTE 백엔드 (soop-app/Backend)

데이트 코스 추천 앱의 서버. Node.js 20 이상 + TypeScript + Express + PostgreSQL.
API 모양, 폴더 구조, 환경 변수는 README.md에 있다. API를 고치기 전에 해당 부분을 먼저 읽는다.

## 명령어

- 설치: `npm install`
- 개발 서버: `npm run dev` (http://localhost:3000, 테스트 화면은 `/test`)
- 테스트 전체: `npm test`
- 테스트 파일 하나: `npx vitest run test/cartAndCourse.test.ts`
- 타입 검사: `npm run typecheck`

코드를 고친 뒤에는 `npm test`와 `npm run typecheck`를 둘 다 돌리고 결과를 보여준다.
`TEST_DATABASE_URL`이 없으면 실제 DB 테스트는 건너뛴다. 건너뛴 개수도 말한다.

## 팀 규칙

- 팀 프로젝트다. main에 직접 push하지 않는다. 이슈 번호를 넣은 브랜치를 만들고 PR을 올린다 (예: `feature/5-place-api`).
- push와 PR 생성은 먼저 물어본다.
- 커밋 메시지: `Feat: 무엇을 했는지 (#이슈번호)`. 설정은 `Setting:`, 문서는 `Docs:`.
- API 응답 모양을 바꾸면 프런트가 깨질 수 있다. 바꾸기 전에 알리고 README.md도 같이 고친다.

## 주의할 점

- `.env`, `.env.local`은 읽거나 출력하거나 커밋하지 않는다. 새 설정은 `.env.example`에 이름만 넣는다.
- `user_id`가 있는 테이블을 만들면 `src/auth/postgresAccountRepository.ts`의 `USER_DATA_TABLES`에도 넣는다.
- `src/places/seedData.ts`의 장소는 지어낸 예시다. 실제 장소의 가격·영업시간은 지어내지 않고, 모르면 비워 두고 알린다.
- 카카오 데이터를 저장하거나 쓰는 코드를 고칠 때는 README.md의 카카오 규칙을 먼저 확인한다.
