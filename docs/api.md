# 모여봄 — API 명세서

> 실제 코드 기준 (커밋 0f6f729, 2026-11-28 — 처음 작성 07331b4, 2026-10-10). 근거: `backend/src/app.ts`, `routes/*.ts`, `realtime/*.ts`, 각 서비스의 타입. Notion "모여봄 API 명세 작성 틀" 페이지·"모여봄 API 명세 작성 목록" DB와 동기화(예정).
> REST 44개(health 포함) + Socket.io 이벤트. F-13(반대 관점 추천)은 보류라 API가 없다.
> 2026-11-28 추가: 실제 활동 기준 3시간 로그아웃(F-07 — `refresh`의 `activity`, 세션 확인, `session:expired`), 이슈 타임라인(F-14), 카드 배치 잠금·여러 장 함께 옮기기(F-15).

## 공통 규칙

| 항목 | 내용 |
|---|---|
| 주소 | 화면과 같은 출처. 운영 `https://43-201-119-144.sslip.io`, 개발 `http://localhost:5173`(Vite가 `/api`·`/socket.io`를 백엔드 :4000으로 전달) |
| 형식 | 요청·응답 모두 JSON (요청 본문 최대 1MB). 시각은 ISO 8601 문자열(UTC), id는 숫자 문자열 |
| 인증 | httpOnly 쿠키. `access_token`(15분, SameSite=Lax, path `/`) · `refresh_token`(마지막 활동 갱신 후 3시간, SameSite=Strict, path `/api/auth`, 1회용 회전). 배포에서는 Secure. 토큰을 본문이나 헤더로 주고받지 않는다. access token에는 로그인 세션 id(`sid`)가 들어 있다 |
| 로그인 필요 | 아래 표의 "토큰 O". 없거나 만료됐거나, **세션이 끝났으면**(로그아웃·3시간 미사용 — access token이 남아 있어도) `401 {error: "로그인이 필요합니다"}` → 화면이 `POST /api/auth/refresh {activity:false}` 후 한 번 다시 요청. `sid`가 없는 예전 access token도 401 |
| CSRF | GET·HEAD·OPTIONS 외 요청은 `Origin`이 `APP_ORIGIN`과 같아야 함. 다르면 `403 {error: "허용되지 않은 출처의 요청입니다"}` (Origin 없는 요청은 쿠키가 없어 통과시킴) |
| 오류 모양 | `{ error: "사용자에게 보여 줄 문구", code?: "기계용 코드", fields?: ["잘못된 필드"], scope?: "user"\|"ip"\|"global" }`. 처리되지 않은 오류는 `500 {error: "서버 오류"}` (내부 메시지는 로그에만) |
| 보드 권한 | 보드 멤버가 아니면 보드 존재 여부를 숨기려고 **404** `not_found`. 주인만 되는 작업을 참여자가 하면 403 `forbidden`. 경로의 id가 숫자가 아니어도 404. 잠긴 카드의 배치를 바꾸려 하면 `locked`(REST라면 409) |
| AI 기능 꺼짐 | OpenAI 키·S3 버킷이 없으면 해당 API는 `503` |
| 하루 한도 | AI 기능은 계정·IP·서비스 전체 하루 한도(한국 시간 자정 초기화). 넘으면 `429 {code: "quota", scope}`. AI가 끝내 실패하면 차감한 1회를 돌려줌 |

공통 데이터 모양 (`backend/src/boards/types.ts`, `news/feed.ts`):

- **BoardItem** `{ id, type: "article"|"memo"|"photo", articleId, article: ItemArticle|null, content, imageKey, x, y, rotation, scale(0.6~2.5), zIndex, createdBy, updatedAt, version, arranged, locked }` — `x`·`y`는 카드 가운데 좌표, `locked`는 배치 잠금(F-15: 위치·회전·크기 변경 불가, 내용 수정·삭제는 가능)
- **ItemArticle** `{ title, description, source, category, originalLink, publishedAt, collectedAt, submitted, imageUrl }`
- **BoardSnapshot** `{ board: {id, title, ownerId, updatedAt, seq}, role: "owner"|"editor", members: [{userId, nickname, role}], items: BoardItem[], clusters: BoardCluster[], connections: BoardConnection[] }`
- **BoardCluster** `{ id, title, summary, x, y, itemIds[] }` · **BoardConnection** `{ id, fromId, toId, createdBy, version }` (fromId < toId)
- **FeedArticle** `{ id, title, description, source, category, originalLink, publishedAt, collectedAt, imageUrl }`
- **User** `{ id, email|null, nickname, provider: "kakao"|"naver" }`
- 카테고리 코드: `politics` `economy` `society` `world` `tech`(IT·과학) `culture`(생활·문화) `sports` `entertainment` (`news/types.ts`)

---

## 1. 인증 (F-07) — `/api/auth`

| 메서드 | 경로 | 토큰 | 설명 |
|---|---|---|---|
| GET | `/api/auth/providers` | X | 켜져 있는 소셜 로그인 → `200 {kakao: bool, naver: bool}` |
| GET | `/api/auth/kakao?next=` | X | 카카오 인가 페이지로 302. `next`는 로그인 후 돌아갈 **우리 화면 내부 경로**(예: `/invite/abc`, 200자 이하, `//`로 시작 불가). state·next는 10분짜리 httpOnly 쿠키 |
| GET | `/api/auth/kakao/callback` | X | 카카오가 돌려보내는 주소. state 확인 → 로그인/가입 → 토큰 쿠키 설정 → `{APP_ORIGIN}{next 또는 /}`로 302. 실패 시 `/login?error=kakao_{unavailable\|cancelled\|invalid\|failed}` |
| GET | `/api/auth/naver?next=` | X | 네이버 — 카카오와 같은 흐름 |
| GET | `/api/auth/naver/callback` | X | 네이버 콜백 — 실패 시 `/login?error=naver_…` |
| POST | `/api/auth/refresh` | refresh 쿠키 | 토큰 회전 → `200 {user}` + 새 쿠키 두 개. 본문 `{activity: true}`(또는 본문 없음)는 **활동 갱신** — 세션 만료를 지금부터 3시간으로 미룸. `{activity: false}`는 **자동 갱신** — access만 새로 받고 만료 시각은 그대로. refresh가 없거나 무효·만료면 쿠키 삭제 + `401 {error: "다시 로그인해 주세요"}`(끝난 세션은 되살아나지 않음 — 다시 소셜 로그인). 여러 탭은 화면이 Web Locks로 한 줄로 세움(L-01) |
| POST | `/api/auth/logout` | (refresh 쿠키) | 세션 끝내기(refresh 폐기) + 쿠키 삭제 → `204`. 그 세션의 열린 소켓에는 바로 `session:expired`를 보내고 끊음 |
| GET | `/api/auth/me` | O | 내 정보 → `200 {user}`. 계정이 사라졌으면 쿠키 삭제 + 401 |

이메일 가입·로그인 API는 2026-10-06 제거됨.

**실제 활동 기준 3시간 (2026-11-28)**: 화면은 사람이 실제로 입력했을 때만(누르기·키 입력·휠·터치, 페이지 열기 포함) 최대 10분에 한 번 활동 갱신을 보낸다(`frontend/src/auth/activity.ts`). 401·소켓 거절 때의 갱신은 자동 갱신이다. 그래서 방치한 탭은 마지막 입력 뒤 약 2시간 50분~3시간에 로그아웃된다. 같은 브라우저 다른 탭의 활동도 공용 쿠키라 세션을 잇는다.

## 2. 뉴스 (F-02·F-04) — `/api/articles`

| 메서드 | 경로 | 토큰 | 설명 |
|---|---|---|---|
| GET | `/api/articles` | O | 피드 목록 (아래 쿼리) → `200 {articles: FeedArticle[], nextCursor, collectedCursor}` |
| GET | `/api/articles/sources` | O | 언론사 필터 목록(최근 30일 기사 많은 순 40곳) → `200 {sources: [{source, count}]}` |

`GET /api/articles` 쿼리:

| 이름 | 설명 |
|---|---|
| `limit` | 1~100, 기본 30 |
| `before` | 더 보기 커서(이전 응답의 `nextCursor`). 발행 최신순 |
| `collectedAfter` | 재연결 보완용 커서(이전 응답의 `collectedCursor`). 그 뒤에 **수집된** 기사를 수집 순으로. `before`와 같이 쓸 수 없음 |
| `category` | 카테고리 코드 하나 |
| `q` | 검색어(100자). 띄어쓰기·쉼표로 나눈 낱말(최대 5개)이 모두 제목이나 요약에 있는 기사 |
| `source` | 언론사 이름. 여러 곳은 `source=A&source=B`(최대 10곳) |
| `from`·`to` | 발행일 `YYYY-MM-DD`(한국 시간, `to`는 그날 하루 포함) |

오류: 잘못된 값·커서 → `400 {error: "잘못된 요청 파라미터", fields}`, `from > to` → `400 {fields: ["from"]}`. 링크로 추가한 기사(user_submitted)는 피드·검색에 나오지 않는다.

## 3. 보드 (F-05·F-06) — `/api/boards`

| 메서드 | 경로 | 토큰 | 권한 | 설명 |
|---|---|---|---|---|
| GET | `/api/boards` | O | 본인 | 참여 중인 보드 목록 → `200 {boards: [{id, title, role, memberCount, itemCount, updatedAt, thumb: [{x, y, type}]}]}` (thumb은 위 카드부터 최대 10장) |
| POST | `/api/boards` | O | — | `{title}`(1~40자) → `201 {board}`. 만든 사람이 owner. 이름 오류 `400 {fields: ["title"]}` |
| GET | `/api/boards/:boardId` | O | 멤버 | 보드 전체 상태 → `200 BoardSnapshot` (보통은 소켓 `board:join` ack로 받음) |
| PATCH | `/api/boards/:boardId` | O | owner | `{title}` → `204`, 소켓 `board:renamed` |
| DELETE | `/api/boards/:boardId` | O | owner | 보드 삭제 → `204`, 소켓 `board:deleted`, 사진 S3 객체도 삭제(실패하면 매일 정리) |
| POST | `/api/boards/:boardId/articles` | O | 멤버 | 뉴스 화면에서 보드 골라 기사 추가 `{articleId}` → `201 {item}` (그 보드 카드들의 왼쪽 아래), 소켓 `card:added`. 없는/숨은 기사 `400 invalid` |
| GET | `/api/boards/:boardId/timeline` | O | 멤버 | 이슈 타임라인(F-14) — 아래 |

### 이슈 타임라인 (F-14)

`GET /api/boards/:boardId/timeline` — 기사 카드를 발행 시각 순서로. 읽기만 하고 저장하지 않는다(볼 때마다 계산, AI 없음).

| 쿼리 | 범위 |
|---|---|
| (없음) | 보드 전체 |
| `items=1,2,3` | 고른 카드(1~100장) |
| `cluster=5` | AI 이슈 묶음의 카드 |

응답 `200 {scope: "board"|"items"|"cluster", seq, entries: TimelineEntry[], undated: TimelineEntry[], skipped: {notArticle, missing}}`

- **TimelineEntry** `{ articleId, itemIds[], title, source, originalLink, publishedAt, day("YYYY-MM-DD" 한국 시간 | null), memos: [{itemId, content}] }`
- `entries`: 발행 시각 순서, 같은 시각은 기사 id 순. `undated`: 발행일 미상(카드 id 순, 수집 시각으로 대신하지 않음)
- 같은 기사 카드가 여러 장이면 한 줄(`itemIds`에 모두). `memos`는 연결선(F-10)으로 그 기사 카드에 이은 메모
- `skipped.notArticle`: 범위 안의 기사가 아닌 카드(기사에 이은 메모는 제외). `skipped.missing`: `items`로 줬는데 없는(지워진) 카드
- 오류: `items`와 `cluster`를 같이 주거나, 숫자가 아니거나, 0장·101장 이상이면 `400 invalid`. 멤버가 아니거나 없는 묶음이면 `404 not_found`

## 4. 사진 카드 (F-05, S3)

| 메서드 | 경로 | 토큰 | 권한 | 설명 |
|---|---|---|---|---|
| POST | `/api/boards/:boardId/photos` | O | 멤버 | 업로드 허가증 `{contentType: "image/jpeg"\|"image/png"\|"image/webp", size}` → `200 {key, url, fields}` (presigned POST, 5분, S3가 1B~10MB·형식 조건 검사). 형식 오류 `400 invalid_type`, 10MB 초과 `413 too_large`, 버킷 없음 `503 photos_disabled` |
| GET | `/api/boards/:boardId/items/:itemId/photo` | O | 멤버 | 사진 보기 → 5분짜리 presigned GET으로 `302` (`Cache-Control: private, max-age=240`). `<img src>`로 바로 씀. 없는 카드 404 |

순서: ① 허가증 받기 → ② 브라우저가 `url`에 `fields` + 파일을 multipart POST로 S3에 직접 업로드 → ③ 소켓 `card:add {type: "photo", imageKey: key, content?}`(아래 7장). 카드가 없는 사진은 하루 뒤 매일 04:30에 정리.

## 5. 링크 요약 (F-03)

| 메서드 | 경로 | 토큰 | 권한 | 설명 |
|---|---|---|---|---|
| GET | `/api/boards/:boardId/links/quota` | O | — | 오늘 남은 요약 횟수 → `200 {remaining}` |
| POST | `/api/boards/:boardId/links/preview` | O | 멤버 | `{url}` → `200 {article: {id, title, description, source, publishedAt}, reused, summarized, onBoard, remaining}`. 페이지 가져오기·요약·**기사 저장까지 하고 한도도 여기서 씀**, 카드는 만들지 않음. `onBoard`면 이미 이 보드에 있는 기사 |
| POST | `/api/boards/:boardId/links/confirm` | O | 멤버 | `{url, x, y}` → `201 {item}`, 소켓 `card:added`. 미리보기로 저장된 기사가 없으면 `404` "미리보기가 만료됐어요" |
| POST | `/api/boards/:boardId/links` | O | 멤버 | 한 번에 처리(미리보기 없이) `{url, x?, y?}` → `201 {item, reused, summarized, remaining}`. 현재 화면은 preview/confirm을 씀 |

오류(`code`): `invalid_url`·`blocked`(사설 IP 등 SSRF 차단) 400 / `not_html`·`too_large`·`too_many_redirects`·`unreadable` 422 / `fetch_failed`·`summary_failed` 502 / `timeout` 504 / `quota` 429 / 키 없음 503. 한도: 계정 20·IP 50·전체 300회/일. 이미 저장된 주소는 재사용(차감 없음).

## 6. AI 기능 (F-08·F-12)

| 메서드 | 경로 | 토큰 | 권한 | 설명 |
|---|---|---|---|---|
| GET | `/api/boards/:boardId/clusters/quota` | O | — | → `200 {remaining}` |
| POST | `/api/boards/:boardId/clusters` | O | 멤버 | 이슈 묶기 → `201 {seq, clusters, analyzed, excluded, remaining}`, 소켓 `board:clusters`. 기존 클러스터는 교체. 분석 중이면 `409 busy`, 임베딩 실패 `502 ai_failed`, 한도 `429`(계정 10·IP 30·전체 200) |
| DELETE | `/api/boards/:boardId/clusters/:clusterId` | O | 멤버 | 제안 무시 → `204`, 소켓 `board:clusters` |
| PATCH | `/api/boards/:boardId/clusters/:clusterId` | O | 멤버 | AI 이슈 카드 옮기기(2026-12-01) `{x, y}` → `200 {seq, clusters}`, 소켓 `board:clusters`. 좌표가 틀리면 `400 invalid`, 없는 클러스터·멤버 아님 `404` |
| POST | `/api/boards/:boardId/clusters/:clusterId/arrange` | O | 멤버 | 자동 정렬(이슈 카드 둘레로 겹치지 않게, 잠긴 카드 제외 — 2026-12-01) → `200 {items}`(옮겨진 카드), 소켓 `card:moved` |
| POST | `/api/boards/:boardId/clusters/:clusterId/restore` | O | 멤버 | 원래대로(정렬 뒤 아무도 안 옮긴 카드만) → `200 {items}`, 소켓 `card:moved` |
| GET | `/api/boards/:boardId/ask/quota` | O | — | → `200 {remaining}` |
| POST | `/api/boards/:boardId/ask` | O | 멤버 | 보드 질문 `{question}`(2~300자) → `200 {found, answer, sources: [{n, itemId, articleId, title, source, originalLink, similarity}], citations: number[], remaining}`. 답변은 묻는 사람에게만, 저장 안 함. 관련 기사가 없으면 `found: false`(AI 호출·차감 없음). AI 실패 `502 ai_failed`, 한도 `429`(계정 30·IP 60·전체 300) |

## 7. 초대·멤버 (F-07)

| 메서드 | 경로 | 토큰 | 권한 | 설명 |
|---|---|---|---|---|
| GET | `/api/boards/:boardId/invite` | O | owner | 현재 초대 링크(없거나 만료면 새로 만듦) → `200 {token, expiresAt}`. 화면 주소는 `/invite/{token}` |
| POST | `/api/boards/:boardId/invite` | O | owner | 재발급(기존 링크 무효) → `201 {token, expiresAt}` |
| DELETE | `/api/boards/:boardId/members/:userId` | O | owner(남을 내보냄) / 본인(나가기) | → `204`. 내보낸 사람 소켓은 room에서 빠지고 `board:removed`, 나머지에게 `board:members-changed`. 주인은 나갈 수 없음 `400 invalid` |
| GET | `/api/invites/:token` | O | — | 초대 미리보기 → `200 {boardId, title, memberCount}`. 만료·잘못된 토큰 `404 invite_invalid` |
| POST | `/api/invites/:token/accept` | O | — | 참여 → `200 {boardId, joined}`(이미 멤버면 `joined: false`). 새로 들어오면 `board:members-changed` |

초대 링크: 보드당 1개, 7일, 여러 명 사용 가능. 로그인 안 한 사람은 화면이 `/api/auth/{kakao|naver}?next=/invite/{token}`으로 보냄.

## 8. 다이제스트 (F-09) — `/api/digests` (본인 것만)

| 메서드 | 경로 | 토큰 | 설명 |
|---|---|---|---|
| GET | `/api/digests/subscriptions` | O | → `200 {subscriptions: [{id, categories, keywords, sendHour, active, createdAt}]}` |
| POST | `/api/digests/subscriptions` | O | `{categories?, keywords?(5개·각 20자), sendHour: 0~23}` → `201 {subscription}`. 둘 다 비면 400, 3개 초과 `400 invalid` |
| PATCH | `/api/digests/subscriptions/:id` | O | `{categories?, keywords?, sendHour?, active?}` → `200 {subscription}` |
| DELETE | `/api/digests/subscriptions/:id` | O | 구독 삭제(받은 알림은 남김) → `204` |
| POST | `/api/digests/subscriptions/:id/run` | O | 지금 받아보기 → `201 {digest}`. 한도 `429`(계정 5·IP 10·전체 100) |
| GET | `/api/digests?before=&limit=` | O | 알림함(limit 1~50, 기본 20) → `200 {digests: Digest[], unread, nextBefore}` |
| POST | `/api/digests/:id/read` | O | 읽음 → `204` |
| POST | `/api/digests/read-all` | O | 모두 읽음 → `204` |

**Digest** `{ id, subscriptionId, kind: "scheduled"|"manual", slot, status: "ok"|"empty"|"failed", title, summary, articles: [{id, title, source, link}], windowStart, windowEnd, readAt, createdAt }`. 없는 구독·알림은 `404 not_found`.

## 9. 기타

| 메서드 | 경로 | 토큰 | 설명 |
|---|---|---|---|
| GET | `/api/health` | X | `200 {status: "ok", db: true}` / DB 연결 실패 시 `503 {status: "degraded", db: false}` (배포 스크립트의 상태 확인) |

---

## 10. 실시간 (Socket.io)

연결: 같은 출처 `/socket.io`. 연결할 때 `access_token` 쿠키(`sid` 포함, 세션이 살아 있어야 함)와 `Origin`을 검사하고, 실패하면 클라이언트가 `connect_error`(message `"unauthorized"`)를 받음 → 화면이 토큰을 자동 갱신(`activity:false`) 후 다시 연결. 연결되면 서버가 자동으로 `news-feed` room과 본인 room `user:{id}`에 넣는다.

### 클라이언트 → 서버 (ack 있음)

ack 모양: 성공 `{ok: true, ...}` / 실패 `{ok: false, error: "invalid"|"not_found"|"forbidden"|"locked"|"server_error"|사진 오류 코드, message}`. 실패하면 화면이 낙관적 변경을 되돌린다. 보드 이벤트는 모두 보드 멤버만(아니면 `not_found`).

| 이벤트 | 보내는 값 | ack 성공 값 | 다른 참여자에게 |
|---|---|---|---|
| `board:join` | `{boardId}` | `{snapshot: BoardSnapshot}` (멤버 확인 → room 참여 → 스냅샷 순서, C-11) | — |
| `board:leave` | `{boardId}` | `{}` | — |
| `card:add` | 기사 `{boardId, type: "article", articleId, x, y, clientId?}` / 메모 `{…, type: "memo", content(≤2000)}` / 사진 `{…, type: "photo", imageKey, content?}` | `{item, clientId}` | `card:added` |
| `card:move` | `{boardId, itemId, x, y, rotation?(-360~360), scale?(0.6~2.5)}` | `{item}` (맨 위로 올라옴). 잠긴 카드면 `locked` | `card:moved` |
| `cards:move` | `{boardId, itemIds[](1~100), dx, dy}` — 여러 카드를 같은 거리만큼(F-15) | `{items}` (서로의 쌓임 순서를 지킨 채 맨 위로, 같은 version). 하나라도 잠겼으면 `locked`, 지워졌으면 `not_found` — **전체 거절, 아무것도 안 옮김** | 카드마다 `card:moved` |
| `card:lock` | `{boardId, itemIds[](1~100), locked: bool}` — 배치 잠금·풀기(F-15, 멤버 누구나) | `{items}`. 하나라도 지워졌으면 `not_found`(전체 거절) | 카드마다 `card:updated` |
| `card:update` | `{boardId, itemId, content(≤2000)}` — 메모 내용·사진 설명 | `{item}` | `card:updated` |
| `card:delete` | `{boardId, itemId}` | `{version}` (연결선·클러스터에서도 빠짐, 사진이면 S3 삭제) | `card:deleted` |
| `connection:add` | `{boardId, fromId, toId}` | `{connection}`. 같은 카드 `invalid`, 이미 연결 `invalid` | `connection:added` |
| `connection:delete` | `{boardId, connectionId}` | `{version}` | `connection:deleted` |

`card:moving {boardId, itemId, x, y}` — 드래그 중 위치(50~100ms 간격). ack 없음, 저장 없음, room에 들어온 사람만 중계(`volatile`).
`cards:moving {boardId, moves: [{itemId, x, y}](1~100)}` — 여러 장을 끄는 중의 위치. 같은 규칙.

AI 자동 정렬·원래대로(6장)는 잠긴 카드를 옮기지 않는다.

사진 `card:add` 추가 오류: key 모양이 이 보드 것이 아님 `invalid`, 아직 안 올라감 `not_uploaded`, 크기·형식 위반 `invalid_type`(S3 객체 삭제), 이미 다른 카드에 쓴 사진 `invalid`.

### 서버 → 클라이언트

| 이벤트 | 값 | 언제 |
|---|---|---|
| `feed:new-articles` | `{articles: FeedArticle[](최대 50), total, truncated}` | 수집 1회분 저장 시 `news-feed` room 전체. `truncated`면 REST로 다시 받음 |
| `digest:new` | `{digest}` | 다이제스트가 만들어지면 본인 room(여러 탭 모두) |
| `card:added` / `card:moved` / `card:updated` | `{boardId, item, by}` | 카드 변경. REST로 만든 카드(링크·뉴스에서 추가)는 요청한 사람에게도 감 — version으로 한 번만 반영 |
| `card:deleted` | `{boardId, itemId, version, by}` | 카드 삭제 |
| `card:moving` | `{boardId, itemId, x, y, by}` | 다른 사람 드래그 중 |
| `cards:moving` | `{boardId, moves: [{itemId, x, y}], by}` | 다른 사람이 여러 장을 끄는 중 |
| `session:expired` | (없음) | 내 로그인 세션이 끝남(로그아웃은 바로, 3시간 미사용은 1분마다 확인). 곧바로 서버가 연결을 끊음 → 화면은 갱신으로 되살리지 않고 `/api/auth/me`만 확인(다른 탭에서 새로 로그인했으면 다시 연결) |
| `connection:added` | `{boardId, connection, by}` | 연결선 추가 |
| `connection:deleted` | `{boardId, connectionId, version, by}` | 연결선 삭제 |
| `board:clusters` | `{boardId, seq, clusters}` | 분석·제안 무시·이슈 카드 옮기기. `seq`가 지금보다 큰 목록만 반영 |
| `board:renamed` | `{boardId, title}` | 이름 변경 |
| `board:members-changed` | `{boardId}` | 참여·내보내기·나가기 → 화면이 스냅샷을 다시 받아 멤버 갱신 |
| `board:removed` | `{boardId}` | 내가 내보내짐(room에서 빠짐) |
| `board:deleted` | `{boardId}` | 보드 삭제(모두 room에서 빠짐) |

순서 규칙(L-02·L-05): 보드를 바꾸는 트랜잭션은 `boards.seq`를 올려 커밋 순서를 정하고, 카드·연결선의 `version`과 스냅샷의 `board.seq`로 늦게 온 이벤트를 버린다. join ack 전에 받은 이벤트는 스냅샷 `seq`보다 큰 것만 적용(`frontend/src/board/boardState.ts`).
