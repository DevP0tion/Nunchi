# 주제 계층화 · 주제 태그 · 권장 주제 질문 Implementation Plan

> **진행(2026-12-13): 구간 1(Task 1–13), 구간 2(Task 14–17, 14b), 구간 3(Task 18–21, 대시보드)을 모두 구현했고 `bun test` 237개가 통과했다(모두 dev에 커밋, 푸시 전). 구간 3의 화면은 임시 프로젝트에 새 서버를 띄워 헤드리스 브라우저로 확인했다(보드·이동 폼·드래그·상세·"그대로 저장"·새 주제 대화상자·Memory 탭 필터, 다크 모드와 375px 폭). 드래그는 합성 이벤트로 확인했고 실제 마우스 드래그는 하지 않았다. Task 19는 계획의 "remove 뒤 add 두 번"이 아니라 교체 한 번으로 구현했다(스펙 9절 20번). 사용자 결정(스펙 2절 21번)으로 확인 단계 A는 0.15.0 배포 전으로 미뤘다 — 아래 "확인 단계 A"와 "진행 단위"의 순서 문구보다 이 줄이 맞다. 구현 중 정한 세부는 스펙 9절 14–20번에 있다. 남은 것: 확인 단계 A, 위키 3개 페이지(`개발`, `동작-원리`, `주제와-WorkSpace`)의 PreToolUse·작업공간 설명 갱신.**
>
> **상태: 사용자 확인 받음 (2026-12-12, 스펙 2절 17–20번) — 21개 태스크 전부를 dev에서 진행한다. 같은 날 스펙에 더해진 두 결정(핵심 영역 = 태그된 기억 전부, 기본 주제)을 아래 태스크에 반영했다.**
>
> **순서: `docs/superpowers/plans/2026-12-10-remaining-work.md`의 3·4단계다.** 그 문서의 1단계(대시보드 새 디자인 커밋)와 2단계(원격 dev 병합)가 먼저다. 순서·게이트가 그 문서와 다르면 그 문서가 맞다.

**Goal:** 주제에 상위 주제를 두고, 주제를 기억의 태그로 쓰며(여러 개), 세션의 첫 작업 요청 때 권장 주제를 사용자에게 물어 적용한다. 폴더는 참조 정보로만 쓴다.

**Architecture:** 주제 저장소(`memory/topics.ts`)가 계층·적용 주제·활성 주제 계산·폴더 어긋남 계산·권장 점수를 소유한다. 소켓 서버(`memory/server.ts`)는 상태 파일에 활성 주제 배열을 싣고, 폴더 어긋남의 (세션, 주제)별 상태와 권장 후보 계산을 맡는다. MCP(`mcp/server.ts`)는 `nunchi_topic`에 `ask` 동작을 더해 사용자에게 직접 묻고(elicitation), 쓸 수 없으면 에이전트의 질문 도구로 넘긴다. 훅은 여러 주제 블록과 권장 블록을 렌더링하고 PreToolUse 훅은 삭제한다.

**Tech Stack:** Bun, bun:sqlite, Socket.IO 4.8.3, @modelcontextprotocol/sdk 1.29.0, zod 3, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-10-topic-hierarchy-design.md` — 절 번호는 이 문서를 가리킨다. 계획과 스펙이 다르면 스펙이 맞다. 다른 점을 찾으면 멈추고 사용자에게 알린다.

**기준 커밋:** dev `8a3d305`. 아래 행 번호는 이 커밋 기준이다. 그 뒤의 커밋과 원격 dev 병합으로 밀리므로 각 태스크를 시작할 때 다시 찾는다. 병합이 훅·MCP의 용어를 바꾸므로, 이 계획과 스펙에 적힌 문구는 병합 뒤의 용어에 맞춘다(정보 항목과 지시는 그대로).

## Global Constraints

- **이 계획의 커밋에 다른 작업의 변경을 섞지 않는다**: 대시보드 새 디자인(`memory/dashboard/index.html`, `memory/dashboard/style.css`, `tests/web.test.ts`)은 이 계획을 시작하기 전에 따로 커밋돼 있어야 한다(종합 문서 1단계). 스테이징은 항상 `git add <명시한 경로>` — `git add -A`·`git add .` 금지.
- **게이트 A (빌드하는 태스크: 17·21)**: 빌드 전에 `git status --short`를 본다. `{hooks,mcp,memory}` 아래에 이 작업 것이 아닌 변경이 있으면 멈춘다 — 빌드는 그 변경을 dist에 함께 담는다.
- **게이트 B (5부 전체)**: 대시보드 새 디자인이 커밋되기 전에는 5부를 시작하지 않는다. `git status --short`에 `memory/dashboard/`의 미커밋 변경이 보이면 멈추고 사용자에게 알린다.
- **커밋은 사용자가 요청할 때만.** 메시지는 타입 접두사만 영문, 제목·본문은 한글. 귀속 줄은 그 세션이 받은 귀속 안내를 따른다. 모델 식별자를 커밋·코드 주석에 넣지 않는다.
- 파일을 고치기 직전에 `git branch --show-current`가 `dev`인지 확인한다.
- 기존 소켓·MCP 인터페이스는 필드·플래그·동작 추가로만 넓힌다. 도구·소켓 이벤트를 새로 만들지 않는다. events의 CHECK(type 목록)를 바꾸지 않는다. 주제·세션 정보를 events 저널에 넣지 않는다.
- `mem.add()`의 반환형(`number`)과 `mem.record()`의 `{ id, similar }`를 바꾸지 않는다(필드 추가는 가능). `similar` 항목의 필드는 `id, section`으로 시작한다(`hooks/stop-check.ts`의 `scan`이 이 순서에 기댄다).
- 메인 에이전트와 서브에이전트를 구분해 다르게 처리하는 코드를 새로 넣지 않는다(동작 단위는 세션). `hooks/post-tool-use.ts` 16–23행의 기존 특례는 그대로 둔다.
- 한글이 든 파일은 Edit 도구로만 고친다. 정규식·백슬래시가 든 스크립트는 heredoc이 아니라 Write 도구로 만든다.
- memory server를 스폰하는 테스트는 `assignFreePort(dir)` + `rmProject(dir)`.
- `tests/dist.test.ts`의 입력 해시 테스트는 소스가 바뀌면 빌드 전까지 실패한다 — 각 태스크에서는 적힌 테스트 파일만 돌리고, 전체(`bun test`)는 Task 17·21에서 빌드 뒤에 통과시킨다.
- **기존 테스트는 아래 "고치는 기존 테스트"에 적힌 것만 고치거나 지운다.** 그 밖의 기존 테스트가 깨지면 고치지 말고 멈춰서 사용자에게 알린다(스펙 3절 실패 기준 7).
- 지난 설계·계획 문서는 고치지 않는다.

## 고치는 기존 테스트 (8a3d305 기준)

| 위치 | 처리 | 태스크 |
|---|---|---|
| `tests/hooks.test.ts` 813행에서 시작하는 `pre-tool-use: 작업공간 밖 Edit만 경고…` 테스트 | 삭제 | 16 |
| `tests/hooks.test.ts` 927·942행의 `pre-tool-use.ts` 무출력 단언 | 그 줄만 삭제 | 16 |
| `tests/hooks.test.ts` 978행의 진입점 목록 | `"pre-tool-use"`를 뺀다 | 16 |
| `tests/dist.test.ts` 85행 근처의 `dist/hooks/pre-tool-use.js` 실행 | 삭제 | 16 |
| `tests/workspace-socket.test.ts` 119행 `mem:add sessionId → 자동 소속 / confirm…` | 앞부분을 "태그 없이 기록"으로, confirm 부분은 `topics`로 태그한 뒤 확인하도록 고친다 | 9 |
| `tests/topic-format.test.ts` 60행 `작업공간: … — 이 폴더들 안에서 작업한다` | `참조 폴더: memory/dashboard, docs`로 | 14 |
| `tests/topics.test.ts` 80행 `areas: 3+·observe 제외·코어 제외·30개 상한` | 이름에서 "3+"를 빼고, 주제 신뢰도 3 미만인 태그 기억도 들어오며 주제 신뢰도 내림차순임을 단언한다 | 4 |
| `tests/workspace-socket.test.ts` 150행 `ws:topic:rate / unlink → 상태 파일 areas 갱신`의 156행 | "주제 신뢰도 1 < 3이라 빈 배열" 단언을 "태그하면 바로 들어온다"(`[m]`)로 고친다. 나머지 단언은 그대로 | 4 |

2026-12-13 추가(스펙 3절 (바)) — 어긋남을 다루지 않는 테스트가 임시 프로젝트에 없는 폴더로 주제를 저장한다. **단언은 바꾸지 않고** 주제를 저장하기 전에 그 폴더를 임시 프로젝트에 만든다.

| 위치 | 처리 | 태스크 |
|---|---|---|
| `tests/workspace-socket.test.ts` `주제 생성·소속·세션 설정 → 상태 파일 rev 1, areas 포함` | `src` 폴더를 만든다 | 8 |
| `tests/workspace-socket.test.ts` `내용이 그대로면 rev 유지, 바뀌면 증가` | `x/y` 폴더를 만든다 | 8 |
| `tests/hooks.test.ts` 예산 테스트(주제 20개, 폴더 `src`) | `src` 폴더를 만든다 | 8 |
| `tests/hooks.test.ts` pre-tool-use 테스트(`src/`) | `src` 폴더를 만든다(Task 16에서 테스트째 삭제) | 8 |
| `tests/mcp.test.ts` `topic_id 경로`가 든 테스트의 `create` | 폴더를 만들고 `session_id`를 넘긴다 | 12 |

2026-12-13 추가(구간 2) — 표에 없었지만 스펙 3절 (가)·(다)가 직접 뒤집는 단언이다.

| 위치 | 처리 | 태스크 |
|---|---|---|
| `tests/topic-format.test.ts` `작업공간: (지정 없음)` 단언 | 폴더가 없으면 줄이 없다 — `not.toContain("작업공간")`으로 바꾼다 | 14 |
| `tests/hooks.test.ts` `build ENTRIES…`의 `hooks.PreToolUse[0]` 단언 2줄 | `hooks.PreToolUse`가 없다는 단언 1줄로 바꾼다 | 16 |
| `tests/hooks.test.ts` pre-tool-use 무출력 단언에만 쓰이던 `const file` 줄 | 단언과 함께 지운다 | 16 |

`tests/workspace-socket.test.ts` `이름 60·설명 200·폴더 200자 상한`은 고치지 않는다 — 길이 검사를 어긋남 검사보다 먼저 한다.

`topic_id`를 읽는 단언(`tests/topics.test.ts` 135·159행, `tests/workspace-socket.test.ts` 184행, `tests/mcp.test.ts` 290행 `topic_id 경로`)과 "현재 주제 없음" 단언은 **고치지 않고 통과해야 한다.**

## Review Focus

1. 기본 주제가 없는 프로젝트에서 상위 관계 없는 주제 하나만 적용한 세션의 주입 결과가 폴더 줄과 핵심 영역 제목 줄만 빼고 0.14.0과 같다(실패 기준 7). → Task 14 `회귀: 단일 주제`.
2. 활성 주제 집합이 그대로면 `topic_rev`가 오르지 않는다(실패 기준 8). → Task 7.
3. 질문이 취소·시간 초과·미지원으로 끝나면 `ask`가 주제를 적용하지 않는다(실패 기준 11). → Task 13.
4. 권장 블록은 세션당 한 번이다. 재개·압축·두 번째 요청에 다시 나오지 않는다(실패 기준 10). → Task 10·15.
5. 상위 주제 삭제가 하위 주제와 태그가 붙은 기억을 지우지 않는다(실패 기준 12). → Task 3.
6. 없는 주제 이름으로 기록하면 **기억이 저장되지 않는다** — 이름 검증이 `store.add`보다 먼저다. → Task 9.
7. 폴더 어긋남 상태는 (세션, 주제)별이다. 한 주제를 무시해도 다른 주제의 첫 어긋남은 경고한다. → Task 8.
8. `nunchi_record` 응답의 `similar` 필드 순서가 그대로다. → Task 12.
9. 도구 호출마다 소켓 왕복이 생기지 않는다(실패 기준 14) — PostToolUse는 지금처럼 상태 파일만 읽는다.
10. 기본 주제는 활성일 뿐 적용 주제가 아니다(스펙 4.12, 실패 기준 11·15). `session_topics`에 기본 주제 행이 저절로 생기지 않고, 기본 주제만 활성인 세션에도 권장 질문이 나오며, 코어가 `#id · area` 줄로 줄지 않는다. → Task 4·10·15.

---

## 1부 — 저장소

### Task 1: 공용 경로 모듈

**Files:** Create `memory/paths.ts` · Modify `hooks/topic.ts` · Test `tests/topic-format.test.ts`(기존 통과 확인)

- `hooks/topic.ts`의 `norm`과 `inWorkspace`(80행)를 `memory/paths.ts`로 옮긴다. `memory/paths.ts`는 `node:path`만 import한다.
- `hooks/topic.ts`는 `export { inWorkspace } from "../memory/paths.ts"`로 다시 내보낸다(Task 16 전까지 `hooks/pre-tool-use.ts`가 쓴다).
- 새 테스트 없음. `bun test tests/topic-format.test.ts tests/hooks.test.ts`가 그대로 통과한다.

### Task 2: 스키마와 마이그레이션

**Files:** Modify `memory/topics.ts`(`applyTopicSchema`) · Test `tests/topics.test.ts`

**Produces:**

```
topics         + parent_id INTEGER                          -- NULL = 최상위
               + is_default INTEGER NOT NULL DEFAULT 0      -- 1인 행은 많아야 하나
session_topics (session_id TEXT NOT NULL, topic_id INTEGER NOT NULL,
                at TEXT NOT NULL, PRIMARY KEY (session_id, topic_id))
sessions       + recommend_off INTEGER NOT NULL DEFAULT 0
               + recommended   INTEGER NOT NULL DEFAULT 0
```

- 컬럼 추가는 `pragma_table_info`로 없을 때만 `ALTER TABLE … ADD COLUMN`(`memory/store.ts`의 기존 감지 방식과 같게).
- `sessions.topic_id`가 NULL이 아닌 행은 `session_topics`로 옮기고(`at` = `last_seen`) 컬럼 값을 NULL로 비운다. 컬럼은 남기고 주석으로 "더는 읽지 않는다"를 적는다.
- FK·CASCADE·CHECK를 쓰지 않는다.

**Tests:**
- `마이그레이션: 0.14.0 DB의 sessions.topic_id가 적용 주제로 옮겨진다` — 0.14.0 스키마를 손으로 만든 DB(주제 1개, `topic_id`가 있는 세션 1개)에 `createTopicStore`를 두 번 호출한다. `session_topics`에 1행, `sessions.topic_id`는 NULL, 두 번째 호출 뒤에도 같다.

### Task 3: 계층

**Files:** Modify `memory/topics.ts` · Test `tests/topics.test.ts`

**Produces:**
- `export const TOPIC_DEPTH_MAX = 5`
- `Topic`에 `parent_id: number | null`, `is_default: number`, `TopicSummary`에 `depth: number`(최상위 = 1)
- `create({ name, description?, folders?, parentId?, isDefault? })`, `update(id, { name?, description?, folders?, parentId?, isDefault? })` — `parentId`가 `undefined`면 유지, `null`이면 최상위. `isDefault`가 `undefined`면 유지, `true`면 같은 트랜잭션에서 다른 주제의 `is_default`를 모두 0으로 내린다(스펙 4.12)
- `defaultTopic(): number | null`
- `chain(id): number[]` — 최상위에서 자신까지의 id
- `children(id): Topic[]`
- `list()`는 계층 순서(상위 바로 뒤에 하위, 같은 층은 이름순)로 돌려준다
- `remove(id)` — 하위 주제를 삭제된 주제의 상위에 다시 연결한다. `session_topics`의 해당 행을 지운다. 반환값은 그 주제를 적용했던 session_id들(기존과 같다)

**Tests:**
- `계층: 순환 거부` — 자기 자신, 자식, 손자를 상위로 지정하면 던진다.
- `계층: 깊이 6단계 거부` — 5단계까지는 되고 6단계 생성·이동(하위 사슬 포함)은 던진다.
- `계층: 상위 삭제 시 하위 재연결·기억 보존` — A › B › C에서 B를 지우면 C의 상위가 A, B의 태그 행만 사라지고 기억과 C의 태그는 남는다.
- `계층: list 순서와 depth`.
- `기본 주제: 하나만 유지·삭제하면 없음` — A를 기본으로 한 뒤 B를 기본으로 하면 A가 풀린다. `isDefault`를 생략한 `update`는 유지한다. B를 지우면 `defaultTopic()`이 null.

### Task 4: 세션의 적용 주제와 활성 주제

**Files:** Modify `memory/topics.ts` · Test `tests/topics.test.ts`, `tests/workspace-socket.test.ts`(150행 테스트의 156행만)

**Produces:**
- `applyTopics(sessionId, ids: number[], mode: "replace" | "add" | "remove"): void` — 없는 주제 id는 던진다. `replace`에 빈 배열이면 전부 해제
- `setSessionTopic(sessionId, topicId | null)` — `applyTopics(…, "replace")`의 기존 이름 유지(기존 호출부·테스트용)
- `activeTopics(sessionId): { id: number; applied: boolean; depth: number; isDefault: boolean }[]` — 적용 주제와 기본 주제, 그리고 그 상위 전체. 중복 없이, 깊이 오름차순(같은 깊이는 이름순). `isDefault`는 기본 주제 자신만 참. 기본 주제는 `session_topics`에 쓰지 않는다 — 여기서 계산해 더할 뿐이다
- `primaryTopic(sessionId): number | null` — **적용 주제** 중 가장 깊은 것, 같으면 `at`이 가장 늦은 것. 적용 주제가 없으면 null(기본 주제는 대표 주제가 되지 않는다)
- `areas(topicId)` — 주제 신뢰도 조건을 없앤다: 태그된 기억 전부(observe·코어 제외)를 주제 신뢰도 내림차순으로 `TOPIC_AREA_MAX`개까지. `TOPIC_AREA_MIN` 상수를 지운다(스펙 2절 17번). `members`의 정렬이 주제 신뢰도 내림차순이 아니면 여기서 정렬한다
- `session()`·`sessions()`의 `topic_id`는 `primaryTopic` 값으로 채운다. `SessionRow`에 `recommend_off: number`, `recommended: number`
- `activeMemberIds(sessionId): number[]` — 활성 주제 전체 태그 기억의 합집합
- `confirmInTopic(sessionId, memoryId): boolean` — 활성 주제 중 그 기억에 태그로 붙은 **모든** 주제의 신뢰도 +1
- `setRecommendOff(sessionId, off: boolean): void`, `markRecommended(sessionId): boolean`(이번에 처음 켰으면 `true`)
- `endSession`·`expireSessions`가 `session_topics` 행도 지운다

**Tests:**
- `활성 주제: 상속·정렬·대표 주제` — A › B, C(최상위)에서 B와 C를 적용하면 활성은 [A(상속), C, B] 순서, 대표는 B.
- `적용: replace·add·remove`.
- `confirmInTopic: 태그가 붙은 활성 주제 전부 +1` — 상위 A와 하위 B에 모두 태그된 기억은 둘 다 오르고, 활성이 아닌 주제는 그대로다.
- `세션 종료·만료가 session_topics를 지운다`.
- `기본 주제: 적용 없이 활성` — 적용 주제가 없는 세션의 `activeTopics`에 기본 주제와 그 상위가 있고(`applied: false`, 기본 주제만 `isDefault: true`), `primaryTopic`은 null, `session_topics`는 0행, `activeMemberIds`에 기본 주제의 태그 기억이 들어 있다. `applyTopics(…, "replace", [])` 뒤에도 기본 주제는 활성이다. 기본 주제를 직접 적용하면 `applied`와 `isDefault`가 함께 참이고 대표 주제가 된다.
- 80행 테스트를 고친다(위 표): 주제 신뢰도 1·2·3인 태그 기억이 모두 들어오고 3·2·1 순서다.
- 기존 `tests/topics.test.ts` 135·159행이 그대로 통과한다.

### Task 5: 폴더 어긋남 계산

**Files:** Modify `memory/topics.ts`(`createTopicStore(db, projectDir = process.cwd())`) · Modify `memory/server.ts` 216행(`createTopicStore(db, projectDir)`) · Test `tests/topics.test.ts`

**Produces:**
- `folderIssues(t: { id?: number; parentId: number | null; folders: string[] }): { missing: string[]; outside: string[]; against: string | null }`
  - `missing`: 디스크에 없는 폴더(`existsSync(resolve(projectDir, p))`)
  - `outside`: 상위 사슬에서 처음 만나는 폴더가 있는 상위 주제의 폴더 밖인 폴더(`inWorkspace` 사용, 상위에 폴더 있는 주제가 없으면 빈 배열)
  - `against`: 그 상위 주제의 이름
- 계산만 한다. 저장을 막지 않는다(막는 것은 서버, Task 8).

**Tests:** `폴더 어긋남 계산: missing·outside` — 폴더 없는 중간 주제를 건너뛰어 조부모 폴더와 비교하는 경우 포함.

### Task 6: 권장 점수와 비슷한 이름

**Files:** Modify `memory/topics.ts` · Test `tests/topics.test.ts`

**Produces:**
- `recommend(p: { tokens: string[]; cwd: string | null; hitIds: number[]; exclude?: number[] }): { id: number; name: string; description: string; score: number; reasons: string[] }[]`
  - `exclude`의 주제는 후보에서 뺀다(이미 활성인 주제 — 기본 주제와 그 상위. 스펙 4.5)
  - 점수: 이름 어절 일치 3(한 번), 설명 어절 일치 1(한 번), `hitIds`의 기억에 그 주제 태그가 붙어 있으면 건당 2, `cwd`가 참조 폴더 안이면 2(폴더가 있는 주제만)
  - 어절 비교는 `memory/tokens.ts`의 `promptTokens`·`stem`으로 양쪽을 같은 방식으로 다듬는다
  - 2점 미만 제외, 상위와 하위가 함께 있으면 하위만, 점수 내림차순(같으면 이름순) 상위 3개
  - `reasons`: `"이름 일치"`, `"설명 일치"`, `"관련 기억 N건"`, `"참조 폴더"`
  - 가중치·임계값·개수는 파일 상단 상수(`RECOMMEND_*`)
- `similarNames(name: string, max = 5): string[]` — 다듬은 이름이 서로 포함 관계이거나 어절이 하나 이상 같은 기존 주제 이름

**Tests:** `권장: 신호별 점수와 임계값`, `권장: 상위·하위 중 하위만`, `권장: 최대 3개`, `권장: exclude의 주제는 빠진다`, `비슷한 이름`.

---

## 2부 — 서버

### Task 7: 상태 파일과 세션 상태

**Files:** Modify `memory/session-state.ts`(타입) · Modify `memory/server.ts`(`topicState` 224행, `syncSessionStates` 237행, `stateOf` 460행) · Test `tests/workspace-socket.test.ts`

**Produces:**
- `TopicState`에 `parentId: number | null`, `depth: number`, `applied: boolean`, `isDefault: boolean`
- `SessionStateFile`에 `topics?: TopicState[]`(넓은 것 → 좁은 것). `topic`은 대표 주제를 **기존 필드만으로** 채운다(구버전 훅 호환 — `parentId`·`depth`·`applied`·`isDefault`를 넣지 않는다). 기본 주제만 활성인 세션은 `topic: null`에 `topics`만 있다
- `syncSessionStates`는 `topics` 배열을 비교해 달라질 때만 rev를 올린다. 활성 주제가 없고 파일도 없으면 건너뛴다(기존과 같다). 기본 주제가 있으면 세션 행이 있는 모든 세션에 파일이 생긴다
- `ws:session` 응답: `{ rev, topic, topics, memberIds, recommendOff }` — `memberIds`는 `activeMemberIds`

**Tests:**
- `rev 불변: 같은 활성 집합` — 적용 순서만 바꿔 다시 적용하거나 무관한 주제를 고쳐도 rev가 그대로다.
- `상태 파일: topics 배열과 대표 topic`.
- `기본 주제: 지정하면 주제 없는 세션의 상태 파일에 topics가 생기고 rev가 한 번 오른다` — `topic`은 null. 같은 지정으로 다시 저장해도 rev는 그대로다. 기본 지정을 풀면 `topics`가 비고 rev가 한 번 더 오른다.
- 기존 `tests/workspace-socket.test.ts` 184행이 그대로 통과한다.

### Task 8: 주제 저장과 세션 적용 소켓

**Files:** Modify `memory/server.ts`(`ws:topic:create`·`update`·`remove` 475–487행, `ws:session:set` 511행, `ws:board` 468행, `ws:topic` 472행, `ws:session:end` 505행) · Test `tests/workspace-socket.test.ts`

**Produces:**
- `ws:topic:create`·`ws:topic:update`: `parentId`, `sessionId`, `isDefault` 추가(`isDefault` 생략 = 유지)
- 폴더 어긋남 상태(스펙 4.3): 서버 메모리의 `Map<string, "warned" | "ignored">`. 키 = `<범위>|<주제 키>`. 범위는 `sessionId`가 있으면 `s:<sid>`, 없으면 `c:<socket.id>`. 주제 키는 id, 생성 중이면 다듬은 이름
  - 검사 대상은 저장하는 그 주제뿐이다(하위 주제는 보지 않는다 — 스펙 9절 14번). 길이 상한 검사가 먼저다
  - 저장 전에 `folderIssues`를 계산한다. 어긋남이 있고 상태가 없으면 `warned`로 두고 던진다: `폴더 어긋남 — <세부>. 다시 저장하면 그대로 저장한다`
  - `warned`·`ignored`에서 어긋난 저장이 오면 저장하고 `ignored`로 둔다
  - `warned`에서 어긋남 없는 저장이 오면 상태를 지운다
  - 생성 성공 시 이름 키의 상태를 id 키로 옮긴다
  - 세션 종료·만료, 소켓 `disconnect` 때 그 범위의 키를 지운다
- `ws:session:set`: 기존 `topicId`(교체, null이면 전부 해제) 유지. 추가 `topicIds: number[]`, `add: boolean`, `remove: boolean`, `recommendOff: boolean`. 응답 `{ rev, topic, topics, recommendOff }`. `recommendOff`만 보내면 주제는 건드리지 않는다
- `ws:board`: 주제에 `parent_id`·`depth`·`is_default`·`missing`·`outside`, 세션에 `topics: [{ id, applied }]`·`recommend_off`
- `ws:topic`: `parent`, `children`, `is_default`, `missing`, `outside` 추가. `sessions`는 그 주제가 **적용 주제이거나 적용 주제의 상위인** 세션(기본 주제라는 이유만으로 활성인 세션은 넣지 않는다 — 넣으면 기본 주제의 상세에 모든 세션이 나온다)

**Tests:**
- `폴더 어긋남: 첫 시도 거부 → 재시도 저장 → 그 주제는 이후 바로 저장`.
- `폴더 어긋남: 다른 주제는 다시 경고`.
- `폴더 어긋남: 고쳐서 저장하면 다음 어긋남에 다시 경고`.
- `폴더 어긋남: sessionId 없는 요청은 소켓 연결 단위` — 새 연결에서는 다시 경고.
- `세션 적용: 교체·add·remove·recommendOff`.
- `보드: parent_id·depth·missing·outside와 세션의 topics`.
- `기본 주제: 소켓으로 지정·교체, 보드의 is_default, topicId: null로 해제해도 활성`.

### Task 9: 기록·확인·검색

**Files:** Modify `memory/server.ts`(`mem:add` 308행, `mem:update` 365행, `mem:search` 413행) · Test `tests/workspace-socket.test.ts`(119행 테스트 수정 포함)

**Produces:**
- `mem:add`: `topics?: string[]`, `newTopics?: boolean` 추가. **세션 주제 자동 소속(310–311·319행)을 지운다**
  - `store.add` **전에** 이름을 검증한다. 없는 이름이 있고 `newTopics`가 아니면 던진다: `없는 주제: <이름> (비슷한 주제: A, B · 전체 N개) — 맞는 이름으로 바꾸거나 new_topics: true로 다시 보내면 만든다`
  - `newTopics`면 없는 이름을 이름만으로 만든다
  - 응답에 `tagged: string[]`(붙인 주제 이름)을 더한다. `topics`를 생략했고 `sessionId`의 활성 주제가 있으면 `active: string[]`(활성 주제 이름)을 더한다
  - 응답의 키 순서는 `id`, `similar` 다음에 새 필드
- `mem:update(confirm)` + `sessionId`: `topics.confirmInTopic`(Task 4에서 바뀐 동작)
- `mem:search`: `sessionId`가 오면 `activeMemberIds`로 먼저 채운다. `topicId`가 오면 기존대로 그 주제. 순서는 검색 점수 그대로

**Tests:**
- 119행 테스트: `mem:add sessionId → 태그 없이 기록(응답 active에 세션 주제 이름) / topics로 태그 / confirm sessionId → 전체·주제 신뢰도 +1`.
- `기록: 없는 주제 이름은 거부하고 기억을 저장하지 않는다` — 오류 문구에 비슷한 주제, 기억 수 불변.
- `기록: newTopics로 주제 생성`.
- `검색: 활성 주제 전체의 태그 기억을 먼저 채운다`.

### Task 10: 권장 후보와 설정

**Files:** Modify `hooks/config.ts`(`"topic-recommend": boolean`, 기본 `true`, `auto-start`와 같은 방식) · Modify `memory/server.ts`(`ws:session:register` 496행) · Test `tests/workspace-socket.test.ts`, `tests/session-start.test.ts` 또는 설정을 다루는 기존 테스트 파일

**Produces:**
- `ws:session:register` 요청에 `recommend?: boolean`. 다음을 모두 채우면 응답에 `recommend: { topics: [{ id, name, description, reasons }] }`(0–3개)을 싣고 `markRecommended`를 켠다
  - `recommend === true`, 설정 `topic-recommend`가 꺼져 있지 않음, 세션의 `recommend_off`가 0, `recommended`가 0, `prompt`가 비어 있지 않음
  - 세션에 **적용 주제**가 이미 있으면 `recommended`만 켜고 `recommend`를 싣지 않는다. 판정은 `activeTopics`의 `applied`로 한다 — 기본 주제만 활성인 세션은 적용 주제가 없으므로 권장을 낸다
  - 후보: `topics.recommend({ tokens: promptTokens(prompt), cwd, hitIds, exclude })`. `hitIds`는 `store.search(tokens, { strict: true, limit: 5 })`의 id, `exclude`는 그 세션의 활성 주제 id
- 플래그 없는 요청(구버전 훅)은 계산하지 않고 `recommended`도 켜지 않는다
- `mem:info`(301행) 응답에 `topicTags: true`를 더한다

**Tests:**
- `권장: 첫 요청에만 후보를 싣는다` — 두 번째 등록에는 없다.
- `권장: 적용 주제가 있으면 싣지 않는다`, `권장: recommend_off·topic-recommend false`, `권장: 플래그 없는 등록은 recommended를 켜지 않는다`.
- `권장: 후보 0개면 topics가 빈 배열`(훅이 새 주제 제안으로 처리한다).
- `권장: 기본 주제만 활성인 세션에도 싣고, 후보에 기본 주제와 그 상위는 없다`.

---

## 3부 — client와 MCP

### Task 11: client

**Files:** Modify `memory/client.ts`(인터페이스 84–110행, 구현 286–300행) · Test `tests/client.test.ts`

**Produces:**
- `record(e)`의 입력에 `topics?: string[]`, `newTopics?: boolean`, 반환에 `tagged?: string[]`, `active?: string[]`
- `createTopic(t)`의 입력에 `parentId?`, `sessionId?`
- `setSessionTopics(sessionId, p: { topicIds?: number[]; add?: boolean; remove?: boolean; recommendOff?: boolean }): Promise<{ rev; topic; topics; recommendOff }>`. 기존 `setSessionTopic(sessionId, topicId)`는 유지
- `sessionState(sessionId)` 반환에 `topics`, `recommendOff`
- `registerSession(p)`의 입력에 `recommend?: boolean`, 반환에 `recommend?: { topics }`
- `search`·`list`는 그대로(주제 이름 → id 변환은 MCP가 한다)
- **구버전 서버 보호**(스펙 7절, 9절 15번): 새 필드를 쓰는 호출이 처음 올 때 `mem:info`를 한 번 물어 `topicTags`를 기억한다(접속 때의 프로젝트 확인은 `force`·`external-address`에서 건너뛰므로 거기에 기대지 않는다). `mem:info`가 실패하거나 `topicTags`가 없으면 `topics`·`newTopics`가 있는 `record`, `setSessionTopics`, `parentId`가 있는 `createTopic`은 요청을 보내지 않고 던진다: `memory server가 구버전이다 — 서버를 종료한 뒤 다시 시작한다`. 새 필드를 쓰지 않는 호출은 그대로 보낸다

**Tests:** `구버전 서버: 새 필드 호출은 보내지 않고 실패한다` — `mem:info`에 `topicTags`가 없는 가짜 Socket.IO 서버를 띄워 `setSessionTopics`가 던지고 `ws:session:set`이 한 번도 오지 않았음을 확인한다. 기존 `setSessionTopic`은 그대로 보낸다.

### Task 12: MCP 필드

**Files:** Modify `mcp/server.ts`(`nunchi_record` 78행, `nunchi_list`·`nunchi_search`, `nunchi_topic` 210행) · Test `tests/mcp.test.ts`

**Produces:**
- `nunchi_record`: `topics: z.array(z.string().max(60)).optional()`, `new_topics: z.boolean().optional()`. 응답은 기존 `{ id }` 또는 `{ id, similar, next }`에 `tagged`(붙였을 때)와, `active`가 왔을 때 `note: "태그 없음 — 적용 중인 주제: A, B. 맞는 것이 있으면 nunchi_topic(link)로 붙인다"`를 더한다. `similar`의 필드 순서는 그대로
- `nunchi_list`·`nunchi_search`: `topic: z.string().max(60).optional()` — 이름을 id로 바꿔 `list`는 그 주제의 `memberIds`로 `ids` 필터, `search`는 `topicId`. 없는 이름은 `fail`
- `nunchi_topic`
  - `create`: `parent`(상위 주제 이름). `parent`나 `folders`가 오면 `session_id` 필수(`fail`)
  - `set`: `names: string[]`, `add: boolean`. 둘 다 없으면 기존대로 교체
  - `clear`: `name`·`topic_id`가 오면 그 주제만 뺀다
  - `set`·`clear`: `recommend: boolean` — 세션의 권장 질문 켜고 끄기. `set`에 `recommend`만 주면 주제는 그대로 둔다. `clear`는 `recommend`가 와도 해제를 한다(지정 없으면 전부)
  - `list`: 주제마다 `parent`(이름), `depth`, `missing`, `outside`. 기본 주제에는 `default: true`. 기본 주제를 지정·해제하는 입력은 만들지 않는다(대시보드 전용, 스펙 4.12)
  - `link`·`unlink`의 주제 미지정 시 대표 주제(`sessionState().topic`) — 기존 코드 그대로 동작한다
  - `set`·`clear`의 응답은 Task 14의 여러 주제 렌더링(`formatTopicsBlock`)을 쓴다. Task 14 전에는 대표 주제 하나로 `formatTopicBlock`
  - 도구 설명을 스펙 4.9대로 고친다
- `session_id` 설명 문구의 "주제 자동 소속"을 지운다

**Tests:** `nunchi_record: topics·없는 이름·new_topics`, `nunchi_record: 태그 없음 안내`, `nunchi_topic: create에 parent·folders가 오면 session_id 필수`, `nunchi_topic: set names·add, clear name, recommend`, `nunchi_list·nunchi_search: topic 필터`. 기존 290행 `topic_id 경로`가 그대로 통과한다.

### Task 13: MCP `ask`

**Files:** Modify `mcp/server.ts` · Test `tests/mcp.test.ts`

**Produces:** `nunchi_topic`의 `action`에 `"ask"`. 입력: `session_id`(필수), `names: string[]`(기존 주제 이름), `proposals: { name: string(≤60); description: string(≤200) }[]`, `new_topics: boolean`.

1. 검사(위반은 `fail`):
   - `names`의 이름이 모두 있는 주제
   - `proposals`의 이름이 기존 주제와 같으면 `names`로 옮긴다
   - `names` + `proposals` 합이 1–3개. `names`가 3개 미만이면 `proposals`가 1개 이상
   - `proposals`의 이름이 `similarNames`에 걸리고 `new_topics`가 아니면 `fail`: `비슷한 기존 주제: A — names에 넣거나 new_topics: true로 다시 보낸다`
2. 세션의 `recommendOff`가 켜져 있으면 묻지 않고 `plain("이 세션은 권장 질문이 꺼져 있다")`.
3. `server.server.getClientCapabilities()?.elicitation`이 없으면 **미지원** 결과.
4. 있으면 묻는다. 요청 오류(예외)는 미지원으로, 시간 초과는 취소로 처리한다.

```ts
const ASK_TIMEOUT_MS = 120_000;
// 입력란은 기본형(boolean)만 — 다중 선택 입력란이 화면에 그려지는지 확인되지 않았다
const properties: Record<string, { type: "boolean"; title: string; description: string; default: false }> = {};
options.forEach((o, i) => {
  properties[`t${i + 1}`] = { type: "boolean", title: o.isNew ? `새 주제: ${o.name}` : o.name, description: o.description, default: false };
});
properties.off = { type: "boolean", title: "이 세션에서 묻지 않기", description: "이 세션에서는 주제를 다시 묻지 않는다", default: false };
const res = await server.server.elicitInput(
  { message: "이 작업에 적용할 주제를 고른다 (여러 개 가능, 고르지 않으면 적용하지 않는다)", requestedSchema: { type: "object", properties } },
  { timeout: ASK_TIMEOUT_MS }
);
```

5. 결과 처리(스펙 4.5의 표):
   - `accept`: 체크한 새 주제는 `createTopic({ name, description })`으로 만들고, 체크한 주제 전부를 `setSessionTopics(sid, { topicIds, add: true })`로 더한다. `off`면 `recommendOff: true`. 아무것도 체크하지 않았으면 적용하지 않는다. `writeDelivered`를 기존 `set`과 같게 호출하고 주제 블록(없으면 "주제를 적용하지 않았다")을 돌려준다
   - `decline`: 적용하지 않고 `plain("사용자가 주제를 적용하지 않기로 했다")`
   - `cancel`·시간 초과: 적용하지 않고 선택지 목록 + `답을 받지 못했다 — 다시 묻지 않고 주제 없이 진행한다. 사용자가 지켜보지 않는 실행이면 1번 기존 주제를 nunchi_topic(set)으로 적용하고 보고에 적는다`
   - 미지원: 적용하지 않고 선택지 목록 + `직접 묻지 못했다 — 질문 도구(AskUserQuestion, 복수 선택, "적용 안 함"과 "이 세션에서 묻지 않기" 포함)로 묻고, 고른 주제는 nunchi_topic(set, names, add)(새 주제는 create 뒤)로 적용한다. 질문 도구가 없으면 일반 응답으로 묻는다`
   - 선택지 목록은 기존 주제를 먼저, `1.`부터 번호를 붙인다

**Tests** (`tests/mcp.test.ts`의 stdio 하네스를 넓힌다 — `initialize`의 `capabilities`에 `elicitation: { form: {} }`을 넣고, 서버가 보낸 `method: "elicitation/create"` 요청을 받아 같은 `id`로 `result`를 써 준다. 지금의 `pump`는 `id`가 있는 메시지를 모두 응답으로 저장하므로 `method`가 있으면 요청으로 따로 다룬다):
- `ask: 수락 — 기존 주제 적용·새 주제 생성과 적용·묻지 않기`.
- `ask: 거절은 적용하지 않는다`, `ask: 취소는 적용하지 않고 선택지를 돌려준다`.
- `ask: elicitation 미지원 클라이언트는 대체 지시` — `capabilities: {}`로 초기화.
- `ask: 선택지 구성 검사`(합 0개, 4개, 기존 2개에 새 주제 없음), `ask: 비슷한 새 이름 거부와 new_topics 통과`, `ask: 권장이 꺼진 세션`.
- 시간 초과는 `ASK_TIMEOUT_MS`를 환경 변수(`NUNCHI_ASK_TIMEOUT_MS`, 테스트 전용)로 줄여 검증한다.

### 확인 단계 A (사용자)

Task 13까지 끝나면 빌드해(`bun run build`, 게이트 A) 사용자에게 확인을 요청하고 멈춘다. 확인 절차:

1. 떠 있는 0.14.0 memory server를 종료한다(`skills/version-update/SKILL.md` 7단계의 `mem:shutdown` 방법). 구버전 서버가 남아 있으면 `ask`가 `memory server가 구버전이다`로 실패한다.
2. 터미널에서 이 저장소를 플러그인으로 불러와 세션을 연다: `claude --plugin-dir <이 저장소 경로>`(공식 문서의 개발용 불러오기 방법). 설치된 nunchi 플러그인과 겹쳐 도구가 둘로 보이면 설치본을 그 세션에서 끈다.
3. 그 세션에서 주제를 하나 만든 뒤 `nunchi_topic(action: "ask", …)`를 호출시켜 본다.
4. 데스크톱 앱은 설치된 플러그인 버전을 쓰므로 여기서는 확인할 수 없다. 배포 뒤 첫 세션에서 같은 확인을 한다.

- 대화상자가 뜨고 고른 주제가 적용되면 그대로 4부로 간다.
- 대화상자가 뜨지 않거나 120초 동안 멈추면: `ask`에서 elicitation 호출(3–4단계)을 빼고 항상 미지원 결과를 돌려주도록 고친 뒤 4부로 간다. 이 판단은 사용자가 한다.

---

## 4부 — 훅과 문서

### Task 14: 주제 블록 렌더링

**Files:** Modify `hooks/topic.ts`(`formatTopicBlock` 33행, `fitTopicBlock` 51행, `formatCoreBlock` 59행) · Modify `mcp/server.ts`(`set`·`clear`·`ask` 응답) · Test `tests/topic-format.test.ts`

**Produces:**
- `formatTopicBlock(t, changed, maxAreas)`: 폴더 줄을 `참조 폴더: a, b`로, 폴더가 없으면 줄을 내지 않는다. 핵심 영역 제목 줄을 `주제 핵심 영역(주제 신뢰도순, 전문은 nunchi_list(ids)로 조회):`로 바꾼다. `t.isDefault`면 이름 뒤에 ` (기본)`. 나머지는 그대로
- `formatTopicsBlock(topics: TopicState[], changed = false, budget = Infinity): string`
  - 1개이고 `parentId`가 null이면 `formatTopicBlock`과 같은 출력
  - 그 밖에는 스펙 4.7의 여러 주제 형식(넓은 것 → 좁은 것, 깊이만큼 들여쓰기, 기본 주제는 이름 뒤에 ` (기본)`, 핵심 영역 줄 끝에 `(주제 이름)`)
  - 여러 주제의 핵심 영역은 **합쳐서 `TOPIC_AREA_MAX`(30)개까지**, 좁은 주제 것부터 채운다. 같은 기억이 여러 주제에 태그돼 있으면 가장 좁은 주제 것 한 줄만 낸다. `hooks/topic.ts`는 `memory/topics.ts`를 import하지 않으므로(bun:sqlite 금지) 상수는 `memory/session-state.ts`로 옮기거나 그 파일에 둔 것을 양쪽이 쓴다
  - 예산을 넘으면 ① 핵심 영역 줄을 넓은 주제 것부터 ② 설명과 참조 폴더 순서로 줄인다. 주제 이름 줄은 남긴다
- `formatCoreBlock`은 시그니처 그대로(`memberIds`에 합집합이 들어온다)

**Tests:** 60행 수정, `회귀: 단일 주제·상위 없음은 폴더 줄과 핵심 영역 제목 줄만 다르다`, `여러 주제 형식`, `여러 주제의 핵심 영역은 합쳐서 30개·좁은 주제 우선·중복 한 줄`, `기본 주제 표시 (기본)`, `예산 초과 시 줄이는 순서`, `폴더 없는 주제는 폴더 줄이 없다`.

### Task 14b: rev 비교에서 `applied` 빼기 (2026-12-13 추가, 스펙 9절 18번)

**Files:** Modify `memory/server.ts`(`syncSessionStates`) · Test `tests/workspace-socket.test.ts`

- rev를 올릴지 정하는 비교는 `topics`의 각 항목에서 `applied`를 뺀 것으로 한다. 그 밖의 차이(`applied`만 바뀜, 대표 주제만 바뀜)는 파일만 고치고 rev는 그대로 둔다.
- **Tests:** `rev 불변: 상속으로 활성인 상위를 직접 적용` — A › B에서 B를 적용한 뒤 A를 더해도 rev가 그대로이고 상태 파일의 A는 `applied: true`가 된다. `rev 불변: 기본 주제만 활성인 세션이 그 기본 주제를 직접 적용` — 적용·해제 모두 rev가 그대로다.

### Task 15: 훅

**Files:** Modify `hooks/user-prompt-submit.ts`, `hooks/session-start.ts`, `hooks/subagent-start.ts`, `hooks/post-tool-use.ts` · Test `tests/hooks.test.ts`

**Produces:**
- 공통: 상태에 `topics`가 있으면 `formatTopicsBlock`, 없으면(구버전 서버) `topic` 하나로 `formatTopicBlock`. `PostToolUse`의 서브에이전트 특례는 그대로
- 코어 블록: `topics`에 `applied`인 주제가 하나도 없으면(주제 없음, 또는 기본 주제만 활성) `formatCoreBlock`에 `memberIds`로 `null`을 넘겨 코어 전문을 싣는다. `applied`가 하나라도 있으면 지금처럼 합집합을 넘긴다(스펙 4.7)
- **UserPromptSubmit**:
  - `registerSession`에 `recommend: !skipsSearch(prompt) && prompt.length > 0`
  - 검색에 `topicId` 대신 `sessionId`를 넘긴다(39·69행 근처의 `topicId` 변수 제거)
  - 응답에 `recommend`가 있으면 주제 블록 다음, 검색 결과 앞에 권장 블록을 넣는다. 문구는 스펙 4.5의 권장 블록 — `ask` 호출 지시, `proposals` 줄, **무인 실행 지시 줄**(`사용자가 지켜보지 않는 실행이면 ask를 부르지 않고 1번 기존 주제를 nunchi_topic(set)으로 적용한 뒤 보고에 적는다. 기존 후보가 없으면 주제 없이 진행한다`), 주제 변경 지시 줄을 모두 넣는다. `proposals` 줄은 기존 후보 수로 정한다(3개: "proposals 없이 호출한다" / 2개: 1개 / 1개: 1–2개 / 0개: 목록 대신 "맞는 기존 주제가 없다"와 1–3개)
- **SessionStart**: 규약 줄을 스펙 4.7대로 고친다(권장 블록이 나오면 `nunchi_topic(ask)`, 크게 바뀌면 다시, 스스로 적용하지 않기, 기록할 때 `topics`로 태그). resume·compact에서 `recommendOff`면 `[nunchi] 권장 질문 꺼짐 — 주제가 바뀌어도 다시 묻지 않는다` 한 줄. `TOPIC_BUDGET`(81행)은 그대로

**Tests:**
- `user-prompt-submit: 첫 작업 요청에 권장 블록, 두 번째에는 없음`.
- `user-prompt-submit: 검색 생략 프롬프트는 첫 작업 요청으로 세지 않는다` — "진행해" 다음의 실제 요청에 권장 블록이 나온다.
- `user-prompt-submit: 기존 후보 수에 따른 proposals 줄`(0·2·3개).
- `user-prompt-submit: 권장 블록에 무인 실행 지시 줄이 있다`.
- `session-start: 권장을 끈 세션의 resume·compact 안내 줄`.
- `subagent-start·post-tool-use: 여러 주제 렌더링`.
- `기본 주제만 활성인 세션: session-start(resume)·subagent-start가 주제 블록에 (기본)을 싣고 코어는 전문이다`.
- "현재 주제 없음" 단언들이 그대로 통과한다(기본 주제가 없는 프로젝트).

### Task 16: PreToolUse 훅 삭제

**Files:** Delete `hooks/pre-tool-use.ts`, `dist/hooks/pre-tool-use.js` · Modify `hooks/hooks.json`(43행이 든 PreToolUse 항목 전체), `build.ts`(19행), `hooks/topic.ts`(`inWorkspace` 재수출 제거 — 다른 사용처가 없을 때만), `tests/hooks.test.ts`, `tests/dist.test.ts`

- "고치는 기존 테스트" 표의 16번 항목만 고친다.
- `grep -rn "pre-tool-use\|PreToolUse" --include=*.ts --include=*.json --include=*.md . | grep -v node_modules | grep -v docs/superpowers`의 결과가 README·SKILL(Task 17에서 고친다)뿐인지 확인한다.

### Task 17: 문서·빌드·전체 테스트

**Files:** Modify `SKILL.md`(98–108행 주제 규약), `skills/topic/SKILL.md`, `README.md`

- `SKILL.md`: 주제 설정 시점(103행) → 권장 질문 규약과 "스스로 적용하지 않기". 작업공간 경고의 의미(106행) → 삭제하고 "폴더는 참조"로. 상위 주제와 좁은 주제 우선, 기록 시 태그(`topics`, 없는 이름의 처리), 여러 주제에서의 코어 축소(107행 — 적용 주제가 있을 때만)를 더한다. 104행의 핵심 영역 설명을 "태그된 기억 전부, 주제 신뢰도순, 최대 30개"로 고치고, 기본 주제(대시보드에서 지정, 모든 세션에서 활성, `clear`로 빠지지 않음, 권장 질문은 그대로)를 한 항목으로 더한다.
- `skills/topic/SKILL.md`: 여러 주제 적용(`names`, `add`), 한 주제만 빼기, 권장 켜고 끄기.
- `README.md`: 주제 계층·태그·권장 질문, 기본 주제, 핵심 영역의 새 기준, `topic-recommend`, PreToolUse 훅 삭제.
- 게이트 A → `bun run build` → `bun test` 전체 통과. 실패가 "고치는 기존 테스트" 밖이면 멈추고 보고한다.
- 4부까지의 결과를 사용자에게 보고한다: 태스크별 테스트 수, 확인 단계 A의 결과, 스펙과 달라진 점.

---

## 5부 — 대시보드 (게이트 B: 새 디자인 커밋 뒤)

대상: `memory/dashboard/index.html`, `memory/dashboard/style.css`, `tests/web.test.ts`. 색·간격은 기존 토큰만 쓴다. 스펙 4.10.

### Task 18: 보드의 계층과 세션 칩

- 카드를 `ws:board`의 순서(계층 순서)대로 놓고, 하위 카드는 제목 위에 상위 이름 경로(`Nunchi 전반 › 대시보드`)를 보인다.
- 폴더 목록에 어긋남 표시(`missing`: "없는 폴더", `outside`: "상위 폴더 밖") — 아이콘과 글자로, 색만으로 구분하지 않는다. "작업공간 폴더" 표기를 "참조 폴더"로 바꾼다.
- 세션 칩은 세션의 `topics` 중 `applied`인 주제의 카드마다 그린다. 적용 주제가 없는 세션은 "주제 없음" 카드에. 기본 주제 카드에는 그 주제를 직접 적용한 세션만 그린다.
- `is_default`인 주제의 카드 제목 옆에 "기본" 표시(글자).
- **Tests** (`tests/web.test.ts`): 계층 경로 표시, 어긋남 표시, 한 세션이 두 카드에 나온다, 기본 표시.

### Task 19: 드래그·키보드 메뉴

- 칩을 다른 카드로 끌면 `ws:session:set`을 한 번 보낸다: `topicIds`에 (적용 주제 − 원래 카드의 주제 + 대상 주제)를 실어 교체한다(스펙 9절 20번 — 처음 계획은 `remove`·`add` 두 번이었다). "주제 없음" 카드로 끌면 `topicId: null`(전부 해제).
- 키보드 메뉴에 "옮기기", "추가로 적용", "이 주제 빼기", "권장 질문 끄기/켜기"(`recommendOff`).
- **Tests**: 옮기기 뒤 원래 카드에서 칩이 사라지고 대상에 생긴다. 추가로 적용 뒤 두 카드에 모두 있다.

### Task 20: 폼·상세·Memory 탭

- 새 주제·편집 폼에 "상위 주제" 선택(없음 + 주제 목록, 편집 시 자기 자신과 후손 제외). 저장 요청에 `parentId`를 싣는다. 폴더 어긋남 경고는 기존 오류 영역에 서버 문구 그대로 보이고, 다시 저장하면 통과한다.
- 새 주제 대화상자와 상세 화면에 "기본 주제 — 모든 세션에 항상 반영" 확인란. 저장 요청에 `isDefault`를 싣는다. 다른 주제가 이미 기본이면 확인란 설명에 "지금 기본 주제: <이름> — 저장하면 바뀐다"를 보인다.
- 상세 화면에 상위 주제와 하위 주제 목록, 기본 주제면 제목 옆 "기본" 표시.
- Memory 탭 목록 필터에 주제 태그 선택을 더한다(`ws:topic`의 `members` 또는 기존 `ids` 필터).
- **Tests**: 상위 주제 선택 저장, 어긋남 경고 뒤 재저장 통과, 태그 필터, 기본 주제 확인란 저장.

### Task 21: 빌드·전체 테스트·보고

- 게이트 A → `bun run build` → `bun test` 전체 통과.
- 사용자에게 보고한다. 버전 올리기(0.15.0)와 배포는 이 계획의 범위가 아니다(종합 문서 7단계) — 사용자가 지시하면 `nunchi:version-update` 스킬 절차를 따른다. 변경 내역에는 스펙 3절의 동작 변경 여섯 가지((가)–(바))와 기본 주제를 적는다.

---

## 진행 단위

한 세션이 종합 문서의 순서대로 맡는다. 멈춰서 사용자의 확인을 받는 지점은 셋이다.

- 구간 1: 1부–3부(Task 1–13)와 확인 단계 A의 빌드까지. 확인 요청을 남기고 멈춘다.
- 구간 2: 4부(Task 14–17). 확인 단계 A의 결과를 받은 뒤 시작한다.
- 구간 3: 5부(Task 18–21). 게이트 B가 풀린 뒤.

구현을 다른 세션이나 에이전트에 맡길 때는 구간 단위로 맡기고, 파일이 겹치므로 한 번에 하나만 돌린다. 맡길 때는 이 계획과 스펙의 경로, 구간의 범위, 확인 단계 A의 결과를 프롬프트에 넣는다.
