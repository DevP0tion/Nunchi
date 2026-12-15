# 기록 시 유사 후보 반환 + 대시보드 계보·참조 표시 Implementation Plan

> **진행: 1부(Task 1~6) 구현 완료 (466c99c) — 전체 테스트 162개 통과, 실측 재현 일치(후보 12·10/21·83%·세 쌍 3/3). 2부는 Task 7(역참조) 완료(8d0cf47), Task 8~10 구현 완료(2026-12-14) — `bun test` 238개 통과. 화면은 임시 프로젝트에 새 서버를 띄워 헤드리스 브라우저로 확인했다(Task 9의 ①–⑤와 좁은 화면). 계획과 다르게 한 것: 종류별로 라벨과 칩을 한 묶음(`.mr-g`)으로 감싸 줄이 바뀔 때 라벨이 칩과 떨어지지 않게 했고, 표가 가로로 스크롤되는 좁은 화면에서 첨부·관계 줄이 보이는 폭 안에서 줄바꿈하게 했다(`.tablewrap`의 컨테이너 폭 기준). `tests/web.test.ts`에는 `dash` 도우미가 없어 테스트 안에서 정의했다. 문서의 화면 표현 정리(종합 문서 6단계)는 저장소 안에 고칠 곳이 없었다 — 위키는 0.15.0 배포 때 함께 고친다(사용자 결정).**
>
> **인계: 남은 작업은 한 세션이 모아서 진행한다. 순서는 `docs/superpowers/plans/2026-12-10-remaining-work.md`(5단계가 이 계획의 Task 8~10), 이 계획의 현재 상태와 원격 병합 안내는 아래 "통합 세션 인계" 절에 있다.**
>
> **상태: 결정 확정 (2026-12-10).** 흡수 승격 추가 / 벌주는 것 삭제 규칙에 예외 없음 / (가)(Task 1~6)를 먼저 구현하고 주제 계층화·(나)는 그 뒤. 2부(Task 7~10)는 대시보드 새 디자인과 주제 계층화의 대시보드 변경이 커밋된 뒤에 시작한다.

**Goal:** `nunchi_record`가 유사한 기존 항목(관찰 포함)을 응답에 붙여 승격·연결이 실제로 쓰이게 하고(가), 쌓인 계보·참조를 대시보드 Memory 탭에서 보이게 한다(나).

**Architecture:** 저장소(`memory/store.ts`)가 후보 선정(`similar`)·흡수 승격(`promoteInto`)·역참조(`tree().backrefs`)를 소유한다. 소켓 서버는 `mem:add` ack에 `similar`를 싣고 `mem:promote`가 `into`를 받는다. MCP는 후보가 있을 때만 응답에 `similar`·`next`를 더한다. 대시보드는 이미 있는 `mem:tree`를 호출해 펼친 줄에 관계를 그린다. 훅은 건드리지 않는다.

**Tech Stack:** Bun, bun:sqlite, Socket.IO 4.8.3, @modelcontextprotocol/sdk, zod 3, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-10-similar-candidates-lineage-design.md`

## 통합 세션 인계 (2026-12-10)

남은 작업은 한 세션이 모아서 진행한다. 전체 순서는 `docs/superpowers/plans/2026-12-10-remaining-work.md`가 정하고, 이 절은 그 문서가 이 계획에 기대는 부분을 적는다: 이 계획에서 끝난 것과 남은 것, 뒤 단계가 지켜야 할 인터페이스, 원격 dev 병합을 실제로 미리 돌려 본 결과.

아래 값은 확인한 시점의 것이다. 다른 세션이 같은 날 dev를 여러 번 옮겼으므로, 시작할 때 `git log -1`과 `git status --short`로 다시 확인한다.

### 끝난 것과 남은 것

| 항목 | 상태 |
|---|---|
| Task 1~6 — 유사 후보·흡수 승격·`link` 방송·SKILL.md 표 | 끝남 (`466c99c`) |
| Task 7 — `tree().backrefs` | 끝남 (`8d0cf47`) |
| Task 8~10 — 대시보드 관계 줄, 브라우저 검증, 문서·빌드 | 끝남 (2026-12-14) |
| 소급 연결 `link(4→2)`, `link(22→21)` | 끝남 (2026-12-10, 보정 DB에 실행) |
| 소급 연결 `promote(id: 19, into: 20)` | 끝남 (2026-12-14, 사용자 승인 뒤 실행) — 설치본이 0.14.0이라 구버전 서버를 정상 종료하고 개발 버전 서버로 실행했다. 실행 전 백업은 `.claude/nunchi/memory.db.before-promote-19-20.bak`. 이 DB에는 0.15.0 스키마가 먼저 들어갔다(0.14.0이 그대로 여는 것을 확인). 0.14.0은 이 이벤트를 재생하지 못하므로, 설치본을 올리기 전에 저널 재생이 필요해지면 실패한다 |
| 작업 기록 | 끝남 — #13 재확인(신뢰도 2→3), 관찰 #24 신규. 남은 것은 Task 8~10을 마친 뒤의 #18(대시보드)뿐 |

종합 문서 8단계는 소급 연결 세 건과 "관련 task 항목 confirm"을 모두 남은 일로 적고 있다. `link` 두 건과 #13 재확인은 이미 했다. confirm은 부를 때마다 신뢰도가 오르므로 #13을 다시 confirm하지 않는다.

이 절과 종합 문서가 한 세션 진행을 전제로 바꾸는 것: 아래 "Global Constraints"의 "병행 중인 다른 작업의 변경을 건드리지 않는다"·"시작 조건"·"게이트 A"는 여러 세션이 한 작업 폴더를 쓰던 때의 규칙이다. 한 세션이 모두 맡으면, 종합 문서의 앞 단계(대시보드 새 디자인 커밋, 주제 계층화의 대시보드 변경)가 커밋된 것으로 게이트가 풀린다. 빌드 전에 `git status --short`로 의도하지 않은 변경이 없는지 보는 습관은 그대로 둔다.

### 뒤 단계가 지켜야 할 인터페이스

주제 계층화 계획(`2026-12-10-topic-hierarchy.md`)은 이미 아래를 전제로 쓰여 있다(그 계획의 Global Constraints와 Review Focus 8번). 병합·리팩터링 중에 깨지지 않았는지 확인할 목록이다.

- `mem:add` ack는 `{ id, similar }`. `mem.add()`는 숫자, `mem.record()`는 `{ id, similar }`를 돌려준다. 필드는 뒤에 더하기만 한다.
- `nunchi_record` 응답은 후보가 없으면 `similar`·`next` 키가 없고, 있으면 둘 다 있다.
- `similar` 항목의 필드는 `id`, `section`으로 시작한다. `hooks/stop-check.ts`의 `scan()`이 도구 결과에서 `"id":N,"section":"task"`를 정규식으로 찾아 작업 기록 id로 기억한다(`7f07e98`의 112행). 필드를 더하려면 그 둘 뒤에 둔다. `tests/mcp.test.ts`가 응답 원문으로 이 순서를 단언한다.
- `mem:promote`는 `into`가 있으면 `{ id, updated }`를 돌려주고 새 행을 만들지 않는다. `nunchi_update(promote, into)`는 `{ updated }`.
- 흡수 승격의 이벤트는 타입 `promote`, payload `{ sources, into: true }`다. `rebuildDerived`는 `into`가 있으면 INSERT를 건너뛰고 `promoted_to`만 건다. 병합에서 `memory/store.ts`의 `case "promote"` 묶음을 다룰 때 이 분기가 `ins.run` 앞에 남아 있어야 한다.
- `mem:update`의 `link` 분기와 흡수 승격은 `changed()`를 부른다. Task 8의 "행을 연 채로 새 칩이 나타난다"가 여기에 기댄다.
- 구버전 memory server에 `into`를 보내면 아무것도 쓰지 않고 오류로 끝난다(`memory.section`의 NOT NULL). 저장소 함수에 구버전 서버가 넘길 인자를 직접 넣어 확인한 것이고, 실제 구버전 서버를 띄워 본 것은 아니다.

### Task 8~10을 시작할 때

- 대시보드 미커밋본(2026-12-09 20:12 수정)에 Task 8이 가리키는 식별자가 모두 있음을 확인했다: `memOpen`(`{ id, tids }`), `toggleMem`, `memTopicsRow`, `loadMemTopics`, `socket.on("ws:changed"`, `btn-refresh`. `mem:tree` 호출은 아직 없다.
- 주제 계층화 Task 20이 같은 Memory 탭에 주제 태그 필터를 더한다. 그 뒤에 시작하므로 식별자를 다시 찾고, `openMem`이 "필터를 비운다"고 할 때 새 태그 필터도 함께 비운다.
- Task 10의 문구(SKILL.md의 트리 조회 줄, `nunchi_list` 설명)는 아래 용어 표에 맞춘다.

### 원격 dev 병합 — 미리 돌려 본 결과

확인 기준: 로컬 `dev` `7f7ca7e`(`7f07e98`에서 처음 돌렸고, 그 뒤 README 용어 커밋 `7f7ca7e`가 들어와 다시 돌렸다 — 충돌 파일과 구간 수가 같다), 원격 `origin/dev` `b271b44`(2026-12-10에 `git fetch origin`으로 새로 받음 — 원격에만 있는 커밋은 이것 하나), 공통 조상 `d3af51b`. 작업 폴더를 건드리지 않는 아래 명령으로 다시 만들 수 있다.

```
git fetch origin
git merge-tree --write-tree --name-only dev origin/dev
```

첫 줄이 병합 결과 트리의 해시이고, 충돌 구간은 `git show <해시>:<경로>`에 표식과 함께 들어 있다.

`b271b44`는 문구만 바꾼 커밋이다(낱말 단위 diff로 전부 확인 — 동작 변경 없음). 그래서 해결 방침은 하나다: **충돌 구간은 모두 로컬 쪽을 남기고, 그 뒤 로컬 문장에 아래 용어 표를 적용한다.** 원격 쪽 구간에는 로컬이 그 뒤에 고친 코드의 옛 모습이 들어 있으므로(아래 표의 비고) 원격 쪽을 통째로 고르면 기능이 되돌아간다.

충돌하는 파일(13개):

| 파일 | 구간 | 비고 |
|---|---|---|
| `.claude-plugin/plugin.json` | 1 | `description` 한 줄. 결과: `프로젝트별 작업 강도 보정 passive skill — 판단 어긋남 기록과 재귀 개선` |
| `SKILL.md` | 10 | 9개는 같은 문장의 용어 차이. 1개(22줄)는 이 계획이 더한 "기록 응답의 유사 후보" 표가 원격의 제목 변경과 붙어 있어서 난다 — 표를 남긴다 |
| `hooks/session-start.ts` | 1 | 로컬에만 "서브에이전트는 기록하지 않으므로 …" 문장이 있다 |
| `hooks/stop-check.ts` | 2 | 로컬이 점검 방식을 다시 썼다(턴 수 → 작업 신호). 원격 쪽 구간은 옛 본문이다 |
| `hooks/subagent-start.ts` | 1 | 원격 쪽은 서브에이전트에게 기록하라고 안내하는 옛 문장이다. 로컬(`0c3fb1f`)은 기록하지 않는다 |
| `mcp/server.ts` | 3 | `section`·`kind` 설명, `nunchi_record` 설명. 로컬 쪽에 `similar` 안내 문장이 있다 |
| `memory/server.ts` | 1 | 원격 쪽은 `mem:add`가 `{ id }`만 돌려주는 옛 코드(`void enrich(id)`)다. 로컬 쪽에 `similar` 계산이 있다 |
| `memory/store.ts` | 2 | 하나는 주석. 다른 하나는 `search`의 strict 필터 — 로컬 쪽에 `(r.section !== "task" \|\| r.areaHit)` 조건이 있다 |
| `dist/build-info.json`, `dist/hooks/session-start.js`, `dist/hooks/stop-check.js`, `dist/hooks/subagent-start.js`, `dist/mcp/server.js` | — | 손으로 풀지 않는다. 어느 쪽이든 골라 충돌만 끝내고 `bun run build`로 다시 만든다 |

충돌 없이 원격 내용이 들어오는 파일 — 병합 뒤 손볼 곳:

| 파일 | 들어오는 것 | 할 일 |
|---|---|---|
| `docs/perf-test-prompts.md` | "추론"이 든 줄(미리 보기 트리에서 6줄) | "판단"으로 고친다 |
| `SKILL.md`, `hooks/session-start.ts`, `mcp/server.ts`의 충돌 구간 밖 | 원격만 고친 줄이 충돌 없이 들어온다 — 미리 보기 트리에서 "추론"이 각각 4줄, 3줄, 1줄 | "판단"으로 고친다. 충돌 구간만 풀어서는 "추론"이 남는다 |
| `hooks/user-prompt-submit.ts`, `tests/events.test.ts`, `tests/hooks.test.ts`, `tests/store-socket.test.ts`, `tests/store.test.ts` | 주석·테스트 이름의 "회수 → 불러오기" | 그대로 둔다. 테스트가 이 용어들을 문자열로 단언하는 곳은 없다 |
| `dist/memory/server.js` | — | 다시 빌드하면 덮인다 |
| `memory/dashboard/index.html` | 관찰 타일의 툴팁 한 줄(`확신 없는 어긋남 의심 — 자동 회수 제외` → `검증되지 않은 어긋남 의심 — 자동 불러오기 제외`) | 커밋된 dev와는 충돌하지 않는다. 새 디자인이 미커밋인 동안에는 이 파일 때문에 병합이 시작되지 않고, 새 디자인이 커밋된 뒤에는 그 줄이 바뀌었으면 충돌한다 — 새 디자인 쪽을 남기고 툴팁 문구만 맞춘다 |

용어 표:

| 원격이 바꾼 것 | 병합 결과 |
|---|---|
| 예측 어긋남 → 추론 어긋남, 예측보다 → 추론보다, 작업 강도 판단 → 작업 강도 추론 | **에이전트의 판단**으로 통일한다. 사용자 답 원문(2026-12-10): "에이전트의 판단 으로 통일". 로컬 `12053f1`·`7f07e98`·`7f7ca7e`의 표현을 남긴다: "판단 어긋남", "에이전트의 판단이 실제 결과와 어긋나면", "판단보다 결과가 좋았음", "작업 강도 판단". 원격의 "추론"은 받지 않는다 |
| 회수 → 불러오기, 검색 회수 방식 → 검색으로 불러오는 방식 | 받는다 |
| 확신 없는·확신이 없는 → 검증되지 않은, 확신은 없지만 → 검증되지는 않았지만 | 받는다 |
| `('적당히')` 표기 삭제, "'적당히'는 고정 규칙이 아니라" → "작업 강도의 최적 기준은" | 받는다. SKILL.md `description`의 사용자 발화 트리거 키워드 "적당히"는 남긴다 |
| 환경별 → 프로젝트별 (`plugin.json`) | 받는다 |
| 강제한다 → 하게 한다, 예상보다 → 추론보다, 흘러간 → 끝난 | 낱말만 다듬은 것이다. 로컬이 그 문장을 다시 썼으면 로컬을 남긴다 |

로컬에서 병합 기준점 뒤에 새로 쓴 줄에는 옛 용어가 남아 있다. 충돌 구간만 풀면 빠지므로 병합 뒤 한 번 훑는다. `7f7ca7e` 기준으로 "회수" 28줄, "확신" 7줄, "적당히" 3줄, "환경별" 2줄이다(`SKILL.md`, `hooks/`, `mcp/server.ts`, `memory/server.ts`, `memory/store.ts`, `plugin.json`, `docs/perf-test-prompts.md`, 대시보드 툴팁).

병합 뒤 검사:

```
git grep -n -E "추론|예측|회수|확신|적당히|환경별" -- SKILL.md README.md hooks mcp memory .claude-plugin skills tests docs/perf-test-prompts.md
```

남아도 되는 것은 다음뿐이다.

- "회수": `memory/provider/codex.provider.ts`와 `memory/provider/provider.ts`의 "최종 메시지 회수"(출력 파일을 거둔다는 뜻), `memory/tokens.ts`의 "검색의 회수를 줄이지 않는다"·"더 많이 회수했다"(검색 재현율 이야기). 원격도 이 줄들은 바꾸지 않았다.
- "적당히": SKILL.md `description`의 트리거 키워드.
- "환경별": SKILL.md 8행의 "환경별로 학습되는 판단 기준" — 원격도 이 낱말은 남겼다. `plugin.json`의 "환경별"은 "프로젝트별"이 돼야 한다.
- "추론"·"예측"·"확신": 없어야 한다.

미리 보기 트리(`66ecbd0`)에서 충돌 구간 밖에 남는 것을 세어 보면, 고쳐야 할 것은 "추론" 14줄(`docs/perf-test-prompts.md` 6, `SKILL.md` 4, `hooks/session-start.ts` 3, `mcp/server.ts` 1)과 `hooks/stop-check.ts`의 "회수"·"확신" 각 1줄, `SKILL.md`의 "회수" 1줄이다. 충돌 구간 안의 것은 로컬 쪽을 고른 뒤 용어 표로 고친다.

그 뒤 `bun run build` → `bun test` 전체 통과를 본다. 병합 전 기준선: `7f07e98`에 대시보드 새 디자인이 미커밋으로 얹힌 작업 폴더에서 `bun test` 162개가 모두 통과했다(2026-12-10).

### 정해지지 않은 것

- **main의 README**: dev의 README는 `7f7ca7e`에서 "에이전트의 판단"으로 고쳐졌다. GitHub 첫 화면은 main의 README이므로 배포 전까지는 "추론" 표현이 보인다(작업 기록 #21의 주의). 배포 때 함께 올라간다.
- **위키**: 저장소 밖 위키에도 "추론" 표현이 있을 수 있다. 확인하지 않았다.

### 확인하지 않은 것

- 실제 병합은 하지 않았다. 위 표는 `git merge-tree`가 만든 결과 트리에서 읽은 것이다. `SKILL.md`의 10개 구간은 양쪽 첫 줄만 대조했고, 나머지 파일은 구간 전체를 읽었다.
- 병합 결과의 빌드·테스트는 돌리지 않았다.
- 용어 표를 적용한 뒤의 문장이 자연스러운지는 보지 않았다. 원격 커밋은 문장을 함께 다듬은 곳이 있어(예: "추론대로 끝난 평범한 작업") 낱말만 바꾸면 어색한 줄이 생길 수 있다.

## Global Constraints

> 한 세션이 남은 작업을 모두 맡는 경우 아래의 "병행 중인 다른 작업"·"시작 조건"·"게이트 A"는 위 "통합 세션 인계" 절과 종합 문서의 순서로 대체된다.

- **병행 중인 다른 작업의 변경을 건드리지 않는다** (스펙 §5.3): 대시보드 새 디자인의 미커밋 변경(`memory/dashboard/index.html`, `memory/dashboard/style.css`, `tests/web.test.ts`)과 주제 계층화 작업(`docs/superpowers/specs/2026-12-10-topic-hierarchy-design.md`와 그 구현). 되돌리지도, 이 작업의 커밋에 섞지도 않는다. 스테이징은 항상 `git add <명시한 경로>` — `git add -A`·`git add .` 금지.
- **시작 조건**: 스펙 §8 결정 3에서 정한 순서가 올 때까지 어떤 태스크도 시작하지 않는다. 각 태스크를 시작할 때 `git status --short`를 보고, 그 태스크가 고칠 파일에 이 작업 것이 아닌 변경이 있으면 멈추고 사용자에게 알린다 (주제 계층화가 `memory/server.ts`의 `mem:add`·`mcp/server.ts`·`SKILL.md`를 함께 고친다).
- **게이트 A (Task 6·8·9·10)**: 빌드나 대시보드 수정 전에 `git status --short`를 확인한다. `{hooks,mcp,memory}` 아래나 대시보드 세 파일에 이 작업 것이 아닌 변경이 있으면 멈춘다 — 빌드는 그 변경을 dist에 함께 담고, 대시보드 수정은 그 변경과 같은 커밋에 섞인다.
- **커밋은 사용자가 요청할 때만.** 각 태스크의 커밋 단계는 "승인된 경우"의 절차다. 메시지는 타입 접두사만 영문, 제목·본문은 한글, 끝에 그 세션이 안내받은 `Co-Authored-By` 줄(이 계획의 커밋 `466c99c`·`8d0cf47`·`0f6258d`는 `Claude Mythos 5.2 <noreply@anthropic.com>`).
- 파일을 고치기 직전에 `git branch --show-current`가 `dev`인지 확인한다 (보정 항목 #12 — 다른 세션의 릴리스가 브랜치를 바꿀 수 있다).
- 기존 소켓·MCP 인터페이스는 필드·플래그 추가로만 확장한다. 도구·이벤트 타입을 새로 만들지 않는다. events의 CHECK(type 목록)를 바꾸지 않는다.
- `mem.add()`의 반환형(`number`)을 바꾸지 않는다.
- 한글이 든 파일은 Edit 도구로만 고친다. 정규식·백슬래시가 든 스크립트는 heredoc이 아니라 Write 도구로 만든다 (#11, #20).
- memory server를 스폰하는 테스트는 `assignFreePort(dir)` + `rmProject(dir)` (#9).
- `tests/dist.test.ts`의 입력 해시 테스트는 소스가 바뀌면 빌드 전까지 실패한다 — Task 1~5·7~8에서는 각 단계에 적힌 테스트 파일만 돌리고, 전체(`bun test`)는 Task 6·10에서 빌드 뒤에 통과시킨다.
- 지난 설계·계획 문서는 고치지 않는다.

## Review Focus

1. 관찰이 후보에 나온다 — #19↔#20을 놓친 원인이 기본 검색의 관찰 제외였다. → Task 1 `similar: 관찰 포함`.
2. 후보가 과하게 붙지 않는다 — area 단어 1개만 겹치는 항목은 후보가 아니다. → Task 1, Task 5(실측 재현: 21건 중 10건에만 붙는다).
3. 흡수 승격 이벤트의 replay — `promote` + `into`는 INSERT 없이 `promoted_to`만 건다. replay 전후 `memory` 전 행이 같아야 한다. → Task 2 `replay: 흡수 승격`.
4. `mem.add()`는 여전히 숫자를 돌려준다. → Task 3 `add 반환형 유지`.
5. 후보가 없으면 `nunchi_record` 응답에 `similar`·`next` 키가 없다. (주제 계층화 작업이 같은 응답에 주제 필드를 더할 수 있으므로 "키가 `id` 하나뿐"으로 단언하지 않는다.) → Task 4.
6. 후보 계산이 던져도 기록은 성공한다 — `mem:add` 핸들러에서 `store.similar` 호출만 try/catch로 감싸고, 기록(`store.add`)·`changed()`는 그 앞에서 끝나 있어야 한다. 테스트로 주입하기 어려워 리뷰 항목으로 둔다.
7. link·흡수 승격 뒤 `ws:changed`가 방송된다. → Task 3.
8. `similar` 항목의 필드 순서가 `id`, `section`으로 시작한다 — `hooks/stop-check.ts`의 `scan`이 도구 결과에서 `"id":N,"section":"task"`를 찾아 작업 기록 id로 기억한다(스펙 §4.2). → Task 4.

---

## 1부 — (가) 기록 시 유사 후보

### Task 1: store — `similar()`

**Files:**
- Modify: `memory/store.ts` (`createMemoryStore` 안 — `allStmt` 근처에 문 하나, 반환 객체에 메서드 하나. `../memory/tokens.ts`에서 `promptTokens` import 추가)
- Test: `tests/store.test.ts`

**Interfaces:**
- Produces: `similar(id: number, limit = 3): MemoryEntry[]` — `id` 항목의 `area` 검색 단어(`promptTokens(area, 12)` → `stem`)가 다른 항목의 `area`에 2개 이상 걸린 것. 전 섹션, 자기 자신·승격된 관찰(`promoted_to IS NOT NULL`) 제외. 일치 수 내림차순, 같으면 `updated_at` 내림차순. 없는 id는 `[]`.

- [ ] **Step 1: 실패 테스트 작성** (`tests/store.test.ts` 끝에 추가)

```ts
test("similar: area 단어 2개 이상 일치 — 관찰 포함, 1개 일치·자기 자신·승격된 관찰 제외", () => {
  const s = makeStore();
  const obs = s.add({ section: "observe", area: "[환경: Bash 도구 heredoc 안 python 문자열]", rule: "r", evidence: "e" });
  const one = s.add({ section: "env", area: "[Windows: 한글 파일 PowerShell 도구 수정]", rule: "r", evidence: "e" }); // '도구' 1개만 겹침
  const neu = s.add({ section: "env", area: "[Bash 도구: heredoc으로 쓴 스크립트의 백슬래시]", rule: "r", evidence: "e" });
  expect(s.similar(neu).map((e) => e.id)).toEqual([obs]);
  expect(s.similar(one)).toEqual([]);
  expect(s.similar(9999)).toEqual([]);
  // 승격된 관찰은 후보에서 빠지고, 승격 대상이 area로 걸리면 그쪽이 나온다
  const o2 = s.add({ section: "observe", area: "[환경: Bash 도구 heredoc 줄바꿈]", rule: "r", evidence: "e" });
  const pr = s.promote([o2], { section: "env", area: "[배포: 무관한 영역]", rule: "r", evidence: "e" });
  expect(s.similar(neu).map((e) => e.id)).toEqual([obs]); // o2 제외, pr은 area가 달라 안 걸림
  expect(pr).toBeGreaterThan(0);
});

test("similar: 2~3글자 영문은 단어 경계로만, 일치 수 많은 순, 최대 3건", () => {
  const s = makeStore();
  const a = s.add({ section: "task", area: "[릴리스: dev main 브랜치 동기화]", rule: "r", evidence: "e" });
  s.add({ section: "env", area: "[개발환경: devtools mainframe 설정]", rule: "r", evidence: "e" }); // dev는 단어 경계라 불일치, main(4글자)은 부분 일치 → 1개뿐이라 후보 아님
  const three = s.add({ section: "env", area: "[브랜치: dev main 동기화 충돌]", rule: "r", evidence: "e" });
  const two = s.add({ section: "env", area: "[브랜치: dev 에서 main 머지]", rule: "r", evidence: "e" });
  expect(s.similar(a).map((e) => e.id)).toEqual([three, two]);
  for (let i = 0; i < 4; i++) s.add({ section: "env", area: `[브랜치: dev main 건 ${i}]`, rule: "r", evidence: "e" });
  expect(s.similar(a).length).toBe(3);
  expect(s.similar(a)[0].id).toBe(three); // 일치 수가 가장 많은 항목이 먼저
});
```

- [ ] **Step 2: 실패 확인** — `bun test tests/store.test.ts` → `s.similar is not a function`.

- [ ] **Step 3: 구현**

```ts
// 문 (allStmt 근처)
const simStmt = db.prepare(
  `SELECT ${COLS} FROM memory WHERE id != ? AND promoted_to IS NULL ORDER BY updated_at DESC`
);

// 메서드 (tree 앞)
/** 기록 시 유사 후보 — 이 항목 area의 검색 단어가 다른 항목 area에 2개 이상 걸린 것 (관찰 포함).
 *  근거: 2026-12-10 실측 21건 — 기존 검색 그대로는 정밀도 27%, area 2개 이상은 83% (스펙 §4.1).
 *  ponytail: 전 행 JS 필터 — 수백 행 규모, tree()의 도메인 형제와 같은 방식 */
similar(id: number, limit = 3): MemoryEntry[] {
  const cur = getStmt.get(id) as Row | null;
  if (!cur) return [];
  const words = [...new Set(promptTokens(cur.area, 12).map(stem))]; // 구현 중 추가: 조사만 다른 같은 단어를 두 번 세지 않는다
  const hit = (q: string, area: string) =>
    /^[A-Za-z]{2,3}$/.test(q)
      ? new RegExp(`(?<![A-Za-z0-9])${q}(?![A-Za-z0-9])`, "i").test(area)
      : area.toLowerCase().includes(q.toLowerCase());
  return (simStmt.all(id) as MemoryEntry[])
    .map((e) => ({ e, n: words.filter((q) => hit(q, e.area)).length }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n) // 안정 정렬 — 같은 수면 updated_at 내림차순이 유지된다
    .slice(0, limit)
    .map((x) => x.e);
},
```

- [ ] **Step 4: 통과 확인** — `bun test tests/store.test.ts` 전체 통과.
- [ ] **Step 5: 커밋(승인된 경우)** — `git add memory/store.ts tests/store.test.ts` / `feat(memory): 기록 시 유사 후보 선정 — area 단어 2개 이상 일치`

### Task 2: store — 흡수 승격 `promoteInto()` + replay

> 스펙 §8 결정 1이 "추가하지 않음"이면 이 태스크와 Task 3·4의 `into` 부분을 뺀다.

**Files:**
- Modify: `memory/store.ts` (`rebuildDerived`의 `promote` 분기, 반환 객체에 메서드 하나)
- Test: `tests/events.test.ts`

**Interfaces:**
- Produces: `promoteInto(sources: number[], target: number): boolean` — 관찰들의 `promoted_to`를 기존 항목 `target`으로 건다. 새 행 없음, `target`의 내용·신뢰도·`updated_at` 불변. 이벤트: `type 'promote'`, `entry_id = target`, payload `{ sources, into: true }`.
- 오류(throw): 출처 0개 / 대상 없음 / 대상이 관찰 / 출처가 없음·관찰 아님·이미 승격됨 / 출처에 대상 포함.

- [ ] **Step 1: 실패 테스트 작성** (`tests/events.test.ts`, 기존 `promote: 관찰 → 항목 승격` 테스트 아래. 스토어 생성은 그 파일의 기존 방식 그대로)

```ts
test("promoteInto: 관찰을 기존 항목으로 흡수 — 새 행 없음, 대상 불변, 계보 보존", () => {
  // o1·o2 = observe, t = env 항목
  const before = s.get(t)!;
  const count = s.list({ withObserve: true }).length;
  expect(s.promoteInto([o1, o2], t)).toBe(true);
  expect(s.list({ withObserve: true }).length).toBe(count);          // 새 행 없음
  expect(s.get(t)).toEqual(before);                                   // 신뢰도·updated_at 불변
  expect(s.tree(t)!.sources.map((e) => e.id).sort()).toEqual([o1, o2]);
  expect(s.tree(o1)!.promotedTo?.id).toBe(t);
  expect(() => s.promoteInto([o1], t)).toThrow();       // 이미 승격됨
  expect(() => s.promoteInto([], t)).toThrow();         // 출처 없음
  expect(() => s.promoteInto([o3], 9999)).toThrow();    // 대상 없음
  expect(() => s.promoteInto([o3], o4)).toThrow();      // 대상이 관찰
  expect(() => s.promoteInto([t2], t)).toThrow();       // 출처가 관찰 아님
});

test("replay: 흡수 승격 이벤트 — INSERT 없이 promoted_to만, 전 행 동일", () => {
  // add env(t) → observe(o) → promoteInto([o], t) → confirm(t)
  const snap = () => db.query("SELECT id, section, area, rule, evidence, confidence, kind, promoted_to, refs, updated_at FROM memory ORDER BY id").all();
  const before = snap();
  rebuildDerived(db);
  expect(snap()).toEqual(before);
  const ev = s.exportEvents().find((e) => e.type === "promote")!;
  expect(JSON.parse(ev.payload)).toMatchObject({ into: true, sources: [o] });
  expect(ev.entry_id).toBe(t);
});
```

- [ ] **Step 2: 실패 확인** — `bun test tests/events.test.ts`.

- [ ] **Step 3: 구현**

```ts
// rebuildDerived — case "add" / "observe" / "promote" 묶음의 맨 앞
if (ev.type === "promote" && p.into) {
  // 흡수 승격: 기존 항목이 대상이라 행을 만들지 않는다
  for (const sid of (p.sources as number[]) ?? [])
    db.run(`UPDATE memory SET promoted_to = ? WHERE id = ?`, [ev.entry_id, sid]);
  break;
}

// 메서드 (promote 아래)
/** 관찰들을 기존 항목으로 흡수 승격 — 새 행을 만들지 않고 계보만 건다 (다시 확인된 것은 confirm이 담당) */
promoteInto(sources: number[], target: number): boolean {
  if (!sources.length) throw new Error("promote에는 근거 관찰 id가 1개 이상 필요하다");
  return db.transaction(() => {
    const t = getStmt.get(target) as Row | null;
    if (!t) throw new Error(`대상 #${target} 없음`);
    if (t.section === "observe") throw new Error(`대상 #${target}은 관찰이다 — 관찰끼리는 promote(sources)로 묶는다`);
    for (const sid of sources) {
      const cur = getStmt.get(sid) as Row | null;
      if (!cur) throw new Error(`관찰 #${sid} 없음`);
      if (cur.section !== "observe") throw new Error(`#${sid}는 관찰(observe)이 아니다 (${cur.section})`);
      if (cur.promoted_to != null) throw new Error(`#${sid}는 이미 #${cur.promoted_to}로 승격됨`);
    }
    for (const sid of sources) promoteMark.run(target, sid);
    logEvent("promote", target, { sources, into: true });
    return true;
  })();
},
```

(출처에 대상이 들어오는 경우는 "대상이 관찰" 또는 "출처가 관찰 아님" 검사에 걸린다 — 별도 검사 불필요.)

- [ ] **Step 4: 통과 확인** — `bun test tests/events.test.ts tests/store.test.ts`.
- [ ] **Step 5: 커밋(승인된 경우)** — `git add memory/store.ts tests/events.test.ts` / `feat(memory): 관찰을 기존 항목으로 흡수 승격 (promote into)`

### Task 3: 소켓 서버 + 클라이언트

**Files:**
- Modify: `memory/server.ts` (`mem:add`, `mem:promote`, `mem:update`의 link 분기), `memory/client.ts` (`MemoryClient` 타입, `record`·`promoteInto` 메서드)
- Test: `tests/store-socket.test.ts`

**Interfaces:**
- `mem:add` ack: `{ ok, id, similar: MemoryEntry[] }`. 주제 계층화 작업이 먼저 구현됐다면 ack에 소속 주제 필드가 이미 있다 — 그 필드를 지우지 말고 `similar`만 더한다.
- `mem:promote` payload에 `into`가 있으면 흡수 승격 — ack `{ ok, id: into, updated: true }`.
- `mem:update`의 link 분기와 흡수 승격은 `changed()`를 부른다.
- 클라이언트: `record(e): Promise<{ id: number; similar: MemoryEntry[] }>`, `promoteInto(sources: number[], target: number): Promise<boolean>`. `add`는 그대로 `Promise<number>`.

- [ ] **Step 1: 실패 테스트 작성** (`tests/store-socket.test.ts`, 기존 `v0.13 왕복` 테스트와 같은 준비·정리 패턴)

```ts
test("record: 유사 후보(관찰 포함) 반환, add 반환형 유지, promoteInto 왕복, link 뒤 ws:changed", async () => {
  // dir = mkdtemp, await assignFreePort(dir), mem = await connectMemory(dir)
  const o = await mem.add({ section: "observe", area: "[환경: Bash 도구 heredoc 안 문자열]", rule: "r", evidence: "e" });
  expect(typeof o).toBe("number");                                   // add 반환형 유지
  const r = await mem.record({ section: "env", area: "[Bash 도구: heredoc 스크립트의 백슬래시]", rule: "r", evidence: "e" });
  expect(r.similar.map((e) => e.id)).toEqual([o]);
  const none = await mem.record({ section: "env", area: "[배포: 무관한 영역]", rule: "r", evidence: "e" });
  expect(none.similar).toEqual([]);
  expect(await mem.promoteInto([o], r.id)).toBe(true);
  expect((await mem.tree(r.id))!.sources.map((e) => e.id)).toEqual([o]);
  await expect(mem.promoteInto([o], r.id)).rejects.toThrow();        // 이미 승격됨
  // link 뒤 ws:changed — tests/workspace-socket.test.ts의 방송 대기 방식(원시 소켓으로 once)을 따른다
  const changed = onceChanged();                                     // 그 파일의 헬퍼를 옮기거나 같은 식으로 작성
  expect(await mem.link(none.id, [r.id])).toBe(true);
  await changed;
});
```

- [ ] **Step 2: 실패 확인** — `bun test tests/store-socket.test.ts`.

- [ ] **Step 3: 구현**

```ts
// memory/server.ts — mem:add 핸들러 끝 (기록·changed·키워드 처리 뒤)
let similar: MemoryEntry[] = [];
try { similar = store.similar(id); }
catch (e) { console.error(`[${ts()}] similar #${id} 실패 — 기록은 유지`, e); } // 후보 계산이 기록을 막지 않는다
return { id, similar };

// mem:promote 핸들러 맨 앞
if (p.into != null) {
  const updated = store.promoteInto((Array.isArray(p.sources) ? p.sources : []).map(Number), Number(p.into));
  changed();
  return { id: Number(p.into), updated };
}

// mem:update — link 분기
if (Array.isArray(p.link)) {
  const updated = store.link(id, p.link.map(Number));
  changed(); // 대시보드의 관계 줄이 새 참조를 바로 그린다
  return { updated };
}
```

```ts
// memory/client.ts
record: async (e) => { const r = await req("mem:add", e); return { id: r.id, similar: r.similar ?? [] }; }, // ?? [] — 구버전 서버
add: async (e) => (await req("mem:add", e)).id,   // 그대로
promoteInto: async (sources, target) => (await req("mem:promote", { sources, into: target })).updated,
```
`MemoryClient` 타입에 두 메서드를 더한다 (`record`의 인자 타입은 `add`와 같다).

- [ ] **Step 4: 통과 확인** — `bun test tests/store-socket.test.ts tests/workspace-socket.test.ts`.
- [ ] **Step 5: 커밋(승인된 경우)** — `git add memory/server.ts memory/client.ts tests/store-socket.test.ts` / `feat(memory): mem:add가 유사 후보를 돌려주고 link·흡수 승격이 변경을 방송`

### Task 4: MCP — `nunchi_record` 응답·`nunchi_update`의 `into`

**Files:**
- Modify: `mcp/server.ts`
- Test: `tests/mcp.test.ts`

**Interfaces:**
- `nunchi_record` 응답: 후보 없음 → `{ id }`. 후보 있음 → `{ id, similar: [{ id, section, kind, confidence, area, rule }], next }`.
- `nunchi_update` 입력에 `into: number`(선택) — `action: promote`와 함께 쓰면 흡수 승격(`section/area/rule/evidence` 불필요), 응답 `{ updated: true }`.

- [ ] **Step 1: 실패 테스트 작성** (`tests/mcp.test.ts`, 기존 `MCP v0.13: observe 기록 → promote …` 테스트의 `call` 헬퍼 패턴)

```ts
test("MCP: nunchi_record가 유사 후보와 next를 돌려주고, promote into로 흡수 승격", async () => {
  // 1) observe 기록 → 후보 없음: expect("similar" in first).toBe(false); expect("next" in first).toBe(false)
  // 2) env 기록(area 단어 2개 겹침) → similar[0].id === 관찰 id, similar[0]에 evidence 키 없음, next는 문자열
  //    응답 원문(text)에 /"similar":\[\{"id":\d+,"section":"/ — 필드가 id, section 순으로 시작 (stop-check의 scan과 맞춤)
  // 3) nunchi_update { id: 관찰, action: "promote", into: env id } → { updated: true }
  // 4) nunchi_list { tree: env id } → tree.sources[0].id === 관찰 id
  // 5) nunchi_update { id: env id, action: "promote", into: 관찰 id } → isError (출처가 관찰 아님)
}, 30000);
```

- [ ] **Step 2: 실패 확인** — `bun test tests/mcp.test.ts`.

- [ ] **Step 3: 구현**

```ts
/** 유사 후보가 있을 때만 응답에 싣는 조치 안내 — SKILL.md "기록 응답의 유사 후보" 표의 요약 */
const SIMILAR_NEXT =
  "similar의 각 후보가 방금 기록한 항목과 어떤 관계인지 보고 조치한다. " +
  "같은 신호이고 후보가 미승격 관찰: 방금 것도 관찰이면 nunchi_update(promote, id: 후보, sources: [새 id], 새 항목 내용), " +
  "방금 것이 보정 항목·작업 기록이면 nunchi_update(promote, id: 후보, into: 새 id). " +
  "같은 신호이고 방금 것이 관찰·후보가 보정 항목: nunchi_update(promote, id: 새 id, into: 후보) 후 confirm(후보). " +
  "같은 규칙의 중복: confirm(후보) 후 remove(새 id) — 방금 것이 '벌주는 것'이면 사용자에게 확인받고 지운다. " +
  "후속·관련: nunchi_update(link, id: 새 id, refs: [후보]). 무관하면 조치 없음.";

// nunchi_record 핸들러
const { id, similar } = await (await mem()).record({ ...a, sessionId });
if (!similar.length) return ok({ id });
return ok({
  id,
  similar: similar.map(({ id, section, kind, confidence, area, rule }) => ({ id, section, kind, confidence, area, rule })),
  next: SIMILAR_NEXT,
});

// nunchi_update — inputSchema
into: z.number().int().optional().describe("promote 시 흡수할 기존 항목 id — 새 항목을 만들지 않고 관찰(id·sources)의 계보만 건다"),

// promote 분기 맨 앞 (section 필수 검사보다 먼저)
if (into !== undefined) return ok({ updated: await m.promoteInto([id, ...(sources ?? [])], into) });
```

설명 문구:
- `nunchi_record` 끝에 추가: "응답에 similar(유사한 기존 항목)가 오면 next 안내대로 승격·연결한다."
- `nunchi_update`의 promote 설명에 추가: "into를 주면 새 항목을 만들지 않고 기존 항목으로 흡수한다(이미 기록한 항목과 같은 신호의 관찰을 묶을 때)."
- remove 설명은 고치지 않는다(스펙 §8 결정 2 — 예외 없음).

- [ ] **Step 4: 통과 확인** — `bun test tests/mcp.test.ts`.
- [ ] **Step 5: 커밋(승인된 경우)** — `git add mcp/server.ts tests/mcp.test.ts` / `feat(mcp): nunchi_record가 유사 후보를 돌려주고 promote가 into를 받는다`

### Task 5: 규약 문서 + 실측 재현

**Files:**
- Modify: `SKILL.md` ("관찰 레인" 절)
- 스크래치패드 스크립트(커밋하지 않음)

- [ ] **Step 1: `SKILL.md` 수정** (Edit 도구)
  - 승격 줄 끝에 추가: "이미 보정 항목으로 기록한 뒤 같은 신호의 관찰을 발견했으면 `nunchi_update(action: promote, id: 관찰, into: 기존 항목)`으로 흡수한다 — 새 항목을 만들지 않고 계보만 건다."
  - "정제" 줄 아래에 문단 추가:

    ```markdown
    **기록 응답의 유사 후보**: `nunchi_record`는 방금 기록한 항목과 area 단어가 2개 이상 겹치는 기존 항목(관찰 포함, 최대 3건)을 `similar`로 돌려준다. 후보가 오면 관계를 보고 조치한다.

    | 관계 | 조치 |
    |---|---|
    | 같은 신호 — 후보가 미승격 관찰, 방금 것도 관찰 | `promote(id: 후보, sources: [새 id], 새 항목 내용)` |
    | 같은 신호 — 후보가 미승격 관찰, 방금 것이 보정 항목·작업 기록 | `promote(id: 후보, into: 새 id)` |
    | 같은 신호 — 방금 것이 관찰, 후보가 보정 항목·작업 기록 | `promote(id: 새 id, into: 후보)` 후 `confirm(후보)` |
    | 같은 규칙의 중복 | `confirm(후보)` 후 `remove(새 id)` (작업 기록의 절차가 달라졌으면 `edit`). 방금 것이 '벌주는 것'이면 사용자에게 확인받고 지운다 |
    | 후속·관련 | `link(id: 새 id, refs: [후보])` |
    | 무관 | 조치 없음 |

    후보는 area 표현이 비슷할 때만 잡힌다 — 후보가 없다고 중복이 없는 것은 아니다. 기록 전 `nunchi_search`는 여전히 유효하다.
    ```
- [ ] **Step 2: 실측 재현** — Write 도구로 스크래치패드에 스크립트를 만들고(공유 노트 `similar-candidates-sim/sim3.ts`를 바탕으로, 후보 계산만 `createMemoryStore(db).similar(id)`로 교체), **DB 사본**에 돌린다. 기대: 후보 12건, 후보가 붙은 항목 10/21, #20→#19·#4→#2·#22→#21 포함. 어긋나면 평가 스크립트와 구현의 전처리 차이부터 본다(#23의 주의).
- [ ] **Step 3: 커밋(승인된 경우)** — `git add SKILL.md` / `docs(skill): 기록 응답의 유사 후보 조치 규약`

### Task 6: 빌드 + 전체 테스트 — **게이트 A**

- [ ] **Step 1: 게이트 확인** — `git status --short`에 `{hooks,mcp,memory}` 아래 이 작업 것이 아닌 변경이 있으면 멈춘다. 그 상태로 빌드하면 다른 작업의 변경이 dist에 함께 담긴다(스펙 §8 결정 3).
- [ ] **Step 2**: `bun run build` → `bun test` 전체 통과.
- [ ] **Step 3: 커밋(승인된 경우)** — `git add dist memory/dashboard/socket.io.min.js`(빌드가 바꿨을 때만) / `build: dist 갱신 — 유사 후보·흡수 승격`

---

## 2부 — (나) 대시보드 계보·참조

### Task 7: store — `tree()`의 `backrefs`

대시보드 파일을 건드리지 않으므로 게이트 A와 무관하게 1부에 이어서 할 수 있다.

**Files:**
- Modify: `memory/store.ts` (`MemoryTree` 타입, `tree()`)
- Test: `tests/events.test.ts` (기존 `tree: 도메인 형제·자유 참조·canonical 부모` 테스트에 단언 추가)

**Interfaces:**
- Produces: `MemoryTree.backrefs: MemoryEntry[]` — 이 항목을 `refs`에 가진 항목, id 순.

- [ ] **Step 1: 실패 테스트** — 기존 tree 테스트의 `s.link(a, [c])` 뒤에:

```ts
expect(s.tree(c)!.backrefs.map((e) => e.id)).toEqual([a]);
expect(s.tree(a)!.backrefs).toEqual([]);
```

- [ ] **Step 2: 실패 확인** — `bun test tests/events.test.ts`.
- [ ] **Step 3: 구현**

```ts
// 타입
/** 이 항목을 자유 참조로 가리키는 항목 (역참조) */
backrefs: MemoryEntry[];

// 문
const backrefStmt = db.prepare(`SELECT ${COLS}, refs FROM memory WHERE id != ? AND refs != '[]' ORDER BY id`);

// tree() 반환 객체에
backrefs: (backrefStmt.all(id) as (MemoryEntry & { refs: string })[])
  .filter((r) => (JSON.parse(r.refs) as number[]).includes(id))
  .map(({ refs: _r, ...e }) => e),
```

- [ ] **Step 4: 통과 확인** — `bun test tests/events.test.ts tests/store-socket.test.ts tests/mcp.test.ts` (tree를 `toEqual`로 통째 비교하는 기존 단언이 있으면 `backrefs: []`를 더한다).
- [ ] **Step 5: 커밋(승인된 경우)** — `git add memory/store.ts tests/events.test.ts` / `feat(memory): 관계 트리에 역참조(backrefs) 추가`

### Task 8: 대시보드 — 관계 줄 — **게이트 A**

**Files:**
- Modify: `memory/dashboard/index.html` (`memOpen`, `memTopicsRow`, `toggleMem`, `loadMemTopics`, `#rows` 클릭 핸들러), `memory/dashboard/style.css`
- Test: `tests/web.test.ts` (기존 "대시보드 정적 파일: …" 테스트들과 같은 문자열 단언 방식)

줄 번호가 아니라 함수 이름으로 찾는다 — 새 디자인 커밋으로 줄이 바뀐다.

- [ ] **Step 1: 게이트 확인** — `git status --short`에 `memory/dashboard/index.html`·`style.css`·`tests/web.test.ts`가 깨끗한가. 아니면 멈춘다.
- [ ] **Step 2: 실패 테스트** (`tests/web.test.ts`)

```ts
test("대시보드 정적 파일: Memory 탭 관계 줄 — 계보·참조·역참조", () => {
  const html = dash("index.html");
  expect(html).toContain('req("mem:tree"');
  for (const label of ["부모", "출처 관찰", "승격됨", "참조", "참조됨"]) expect(html).toContain(label);
  expect(html).toContain('data-act="rel-open"');
  expect(html).toContain('aria-label="#${e.id} 항목 열기"');
  expect(dash("style.css")).toContain(".mr-lbl");
});
```
(`dash`는 그 파일의 기존 헬퍼.)

- [ ] **Step 3: 실패 확인** — `bun test tests/web.test.ts`.
- [ ] **Step 4: 구현** (Edit 도구)
  - `memOpen`을 `{ id, tids, tree }`로 넓힌다. `toggleMem`은 `ws:memory:topics`와 `mem:tree`를 `Promise.all`로 함께 조회한다.
  - `loadMemTopics`(ws:changed 때 불린다)가 tree도 다시 조회한다 — 조회 뒤 `memOpen?.id !== id`면 버린다(기존 가드 유지).
  - `memRelRow(tree)`: `[["부모", tree.parent ? [tree.parent] : []], ["출처 관찰", tree.sources], ["승격됨 →", tree.promotedTo ? [tree.promotedTo] : []], ["참조", tree.refs], ["참조됨", tree.backrefs]]` 중 비어 있지 않은 것만 `<div class="mt mr">` 안에 `<span class="mr-lbl">라벨</span>` + 칩으로 그린다. 전부 비면 빈 문자열. `memTopicsRow`의 `<td>` 안, 주제 줄 아래에 붙인다.
  - 칩: `<button class="chip rel-chip" data-act="rel-open" data-id="${e.id}" data-key="rel:${kind}:${e.id}" aria-label="#${e.id} 항목 열기" title="${esc(e.area)}">#${e.id} <span class="mark sec-${esc(e.section)}" aria-hidden="true"></span>${esc(e.area)}</button>` — 넘침은 CSS(`max-width` + `text-overflow: ellipsis`)로 줄인다.
  - `openMem(id)`: `rowCache`에 없으면 "초기화" 버튼 핸들러가 하는 일(검색어·필터 비우고 `refresh()`)을 먼저 한다 — 그 핸들러 본문을 함수로 뽑아 둘이 함께 쓴다. 그 뒤 `memOpen`을 그 id로 열고(토글 아님) `render(rowCache)`, 해당 행 `scrollIntoView({ block: "nearest" })` + `focus()`.
  - `#rows` 클릭 핸들러: `b.dataset.act === "rel-open"`이면 `openMem(id)`.
  - `style.css`: `.mr`, `.mr-lbl`, `.rel-chip` — 기존 `.mt`, `.mt-lbl`, `.chip`의 변수·간격을 그대로 쓴다(새 색·크기 값을 만들지 않는다).
- [ ] **Step 5: 통과 확인** — `bun test tests/web.test.ts`.
- [ ] **Step 6: 커밋(승인된 경우)** — `git add memory/dashboard/index.html memory/dashboard/style.css tests/web.test.ts` / `feat(dashboard): Memory 탭 펼친 줄에 계보·참조 표시`

### Task 9: 브라우저 검증 — **게이트 A**

작업 기록 #18의 절차를 따른다.

- [ ] 스크래치패드에 seed 스크립트(Write 도구): `assignFreePort` → `memory-config.json`에 `web: true` → `connectMemory` → 관찰 1·환경 2·작업 기록 2건 기록 → `promoteInto`, `link`로 계보·참조·역참조가 모두 있는 상태를 만든다.
- [ ] 내장 브라우저에서 확인: ① 관계가 있는 행을 열면 종류별 칩이 보인다 ② 관계가 없는 행은 주제 줄만 보인다 ③ 칩을 누르면 그 행이 열리고 포커스가 간다 ④ 구분 타일로 필터를 건 상태에서 가려진 항목의 칩을 누르면 필터가 풀리고 열린다 ⑤ 행을 연 채로 seed 쪽에서 `link`를 하나 더 걸면 새 칩이 저절로 나타난다(Task 3의 `changed()`).
- [ ] 좁은 화면(600px 이하)에서 칩이 줄바꿈되고 넘치지 않는지 본다.
- [ ] 정리: `mem.shutdown()` + `rmProject`.

### Task 10: 문서 + 빌드 + 전체 테스트 — **게이트 A**

- [ ] `SKILL.md`의 트리 조회 줄에 역참조를 더한다: "`nunchi_list(tree: id)`가 승격 계보·도메인 형제·자유 참조·역참조를 반환한다". `mcp/server.ts`의 `nunchi_list` 설명·`tree` 파라미터 설명의 필드 목록에도 `backrefs`를 더한다.
- [ ] `bun run build` → `bun test` 전체 통과.
- [ ] 커밋(승인된 경우) — `git add SKILL.md mcp/server.ts dist` / `docs: 관계 트리 역참조 반영 + dist 갱신`

---

## 구현 뒤 (승인이 있을 때만)

- 기존 세 쌍 소급 연결(스펙 §8 결정 5):
  - `nunchi_update(link, id: 4, refs: [2])`, `nunchi_update(link, id: 22, refs: [21])` — **끝남** (2026-12-10, 사용자 승인 뒤 실행).
  - `nunchi_update(promote, id: 19, into: 20)` — **끝남** (2026-12-14, 위 "끝난 것과 남은 것" 표). 아래는 실행 전의 안내다. 실행 중인 서버가 새 버전일 때만 `into`가 동작한다. 설치본 0.14.0의 MCP 도구에는 `into` 파라미터가 없다. 설치본 갱신은 사용자 머신 절차(메모리: 릴리스 머신 역할). 실행 전에 `nunchi_list(ids: [19, 20])`으로 두 항목이 분석 때와 같은 것인지 확인하고, 사용자 승인을 받는다.
- 버전 범프·릴리스는 이 계획에 없다 (`nunchi:version-update` 스킬).
- 작업 기록:
  - 1부와 Task 7 — **끝남**. #13(스키마 확장)을 재확인했고(신뢰도 2→3), 관찰 #24(병행 세션과 같은 작업 폴더에서 dist 빌드·커밋, 어간 처리 뒤 중복 제거)를 남겼다. #13을 다시 confirm하지 않는다.
  - Task 8~10을 마친 뒤 — #18(대시보드)의 절차가 그대로 맞았으면 confirm, 달랐으면 edit한다.
