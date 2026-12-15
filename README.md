# 눈치 (nunchi)

> 작업 강도 보정 passive skill for Claude Code

nunchi는 **작업할 때마다 AI가 그 프로젝트에 최적화되도록 하는 재귀 개선**을 만들고자 한 플러그인입니다. 최적화의 기준은 프로젝트마다 다릅니다. 테스트를 생략하면 곧바로 사고로 이어지는 프로젝트가 있고, 꼼꼼한 검증이 시간 낭비가 되는 프로젝트도 있습니다.

그래서 nunchi는 **에이전트의 판단이 실제 결과와 달랐던 사례**와 **완결한 작업의 진행 절차**를 프로젝트별 보정 DB(기본 `.claude/nunchi/memory.db`)에 기록합니다. 검증되지 않은 사례는 따로 모아 두었다가 반복 확인등으로 검증되면 보정 항목으로 승격합니다. 세션을 시작할 때 핵심 항목을, 메시지마다 그 요청과 관련된 항목을 자동으로 불러와 검증 깊이 · 테스트 범위 · 리서치 강도 · 리팩토링 범위를 정하는 기준으로 씁니다. 그 작업의 결과가 다시 기록되어 다음 작업의 기준을 최적화하고, 이 순환이 반복될수록 판단이 프로젝트에 맞춰집니다.

nunchi는 이 순환을 **시스템화**했습니다. 기록할 것이 있는지는 hook이 커밋·푸시나 편집이 쌓인 뒤(그리고 기본 10턴마다) 점검하게 하고, 불러오기는 매 메시지 검색이 맡으며, 모든 규칙은 신뢰도가 붙은 가설로 관리되어 틀린 것으로 드러나면 고쳐집니다.

## 설치

먼저 **Bun** 이 PATH에 있어야 합니다 (확인: `bun --version`). 그 외 의존성은 따로 설치하지 않아도 됩니다.

Claude Code 안에서 아래 두 줄을 실행해 주세요:

```
/plugin marketplace add DevP0tion/DevP0tion
/plugin install nunchi@devp0tion
```

- hooks는 자동 등록되며 **다음 세션 시작부터** 동작합니다 (설치한 현재 세션에는 적용되지 않습니다).
- 반드시 plugin 시스템으로 설치해 주세요. `.claude/skills/` 폴더에 복사하면 SKILL.md만 로드되고 **hooks가 전혀 동작하지 않습니다.**
- `claude plugin list` 에 `nunchi`가 보이고, 새 세션 시작 시 컨텍스트에 `[nunchi]`로 시작하는 안내가 보이면 정상입니다.

## Codex CLI (ChatGPT) 지원

Codex CLI는 Claude Code와 호환되는 plugin/hooks 체계를 씁니다(hooks.json 형식과 전 이벤트, `additionalContext` 주입, Stop `decision: block`, plugin 번들 MCP 서버, `CLAUDE_PLUGIN_ROOT` 호환 환경 변수까지 같습니다). Codex 지원은 이 `codex-support` 브랜치 전용이며, 마켓플레이스에 **`nunchi-codex`** 항목으로 등록되어 있습니다(소스가 이 브랜치로 고정됩니다).

Codex 안에서:

```
/plugin marketplace add DevP0tion/DevP0tion
/plugin install nunchi-codex@devp0tion
```

설치 후 **`/hooks`에서 nunchi의 hook을 검토·신뢰(trust)해야 동작합니다.** Codex는 plugin 번들 hook을 자동으로 신뢰하지 않습니다.

Claude Code와의 차이:

- **userConfig(설정 UI) 없음** — 전역 설정 대신 프로젝트 `.claude/nunchi.json`을 씁니다(경로는 두 도구 공통입니다).
- **보정 DB 공유** — 보정 DB(memory server의 `memory.db`) 경로가 같으므로, 한 프로젝트를 Claude Code와 Codex로 번갈아 작업해도 기록이 하나로 쌓입니다.
- **MCP 도구 동일** — 기록·검색(`nunchi_record`·`nunchi_search` 등)은 plugin 번들 MCP 서버로 제공되며, Codex도 매니페스트의 `mcpServers`로 똑같이 불러옵니다(도구 이름 접두어 `mcp__nunchi__` 동일).
- **SKILL.md 규약** — Codex에는 Skill 도구가 없으므로 SessionStart 주입 메시지에 SKILL.md 절대 경로가 들어갑니다. 모델이 기록할 때 이 파일을 직접 읽습니다.
- **ponytail 감지·`model` 키워드 보강은 Claude Code 전용** — ponytail은 Claude Code plugin이고, 키워드 보강은 `claude` CLI를 호출합니다. Codex 단독 환경에서는 자동으로 꺼집니다.
- **Bun 요구사항 동일** — hooks와 MCP 서버가 `bun`으로 실행되므로 PATH에 있어야 합니다.

## 기록하는 것

**에이전트의 다음 판단을 바꿀 것만** 남깁니다:

- **과잉이었음** — 했는데 불필요했던 검증/방어/추상화 → "권장"(강도)
- **판단보다 결과가 좋았음 · 사용자가 좋다고 함** — 효과가 컸던 접근, 사용자가 만족한 작업 방식 → "권장"(방법)
- **과소였음** — 생략했다가 실제로 문제가 된 것 → "벌주는 것"
- **환경 특이사항** — 문서/상식과 다른 이 환경 고유의 동작
- **작업 기록** — 완결한 작업의 접근 절차와 주의점 → 비슷한 작업을 다시 할 때 불러옴
- **관찰** — 아직 검증되지 않은 사례 → 자동으로 불러오지 않고, 반복 확인되면 위 항목으로 승격

판단대로 끝난 일과 일회성 실수는 보정 항목으로 남기지 않습니다.

## 주제

세션마다 지금 하는 작업의 주제를 붙일 수 있습니다. 주제가 붙으면 그 주제에 태그된 기록을 먼저 불러오고, 압축·재개 뒤에도 주제 정보를 다시 전달합니다.

- **권장 질문** — 세션의 첫 작업 요청에서 요청 내용·관련 기록·작업 폴더를 보고 맞는 기존 주제를 골라, 새 주제 제안과 함께 어떤 주제를 적용할지 묻습니다. 고른 주제만 적용하고, 고르지 않으면 주제 없이 진행합니다(답할 사람이 없는 무인 실행에서는 첫 번째 기존 후보를 적용하고 그 사실을 보고에 남깁니다). 질문의 "이 세션에서 묻지 않기"로 그 세션의 질문을 끌 수 있고, 프로젝트 전체에서 끄려면 `.claude/nunchi.json`에 `"topic-recommend": false`를 넣어 주세요.
- **여러 주제와 상위 주제** — 한 세션에 주제를 여러 개 적용할 수 있고, 주제는 상위 주제를 가질 수 있습니다. 하위 주제를 적용하면 상위 주제도 함께 반영되며, 규칙이 충돌하면 더 좁은 주제를 따릅니다.
- **태그** — 기록에는 지정한 주제만 태그됩니다(한 기록에 여러 개 가능). 주제 정보에는 태그된 기록을 주제 신뢰도가 높은 순으로 최대 30개까지 핵심 영역으로 보여 줍니다(주제가 여럿이면 합쳐서 30개, 좁은 주제 것부터).
- **기본 주제** — 대시보드에서 주제 하나를 기본 주제로 지정하면 모든 세션에 항상 반영됩니다. 세션 주제를 해제해도 남고, 권장 질문은 그대로 나옵니다.
- **참조 폴더** — 주제에 붙인 폴더는 주제를 고르는 단서로만 씁니다. 폴더 밖 파일을 고쳐도 경고하지 않습니다.

주제의 생성·수정·삭제는 대시보드 WorkSpace 탭에서, 이 세션의 주제 변경은 `/nunchi:topic`으로 합니다.

## 문서

자세한 내용은 [위키](https://github.com/DevP0tion/Nunchi/wiki)에서 확인하실 수 있습니다.

| 페이지 | 내용 |
|---|---|
| [동작 원리](https://github.com/DevP0tion/Nunchi/wiki/동작-원리) | 훅별 주입·점검 흐름, 작업 기록(task), 관찰(observe) |
| [주제와 WorkSpace](https://github.com/DevP0tion/Nunchi/wiki/주제와-WorkSpace) | 세션 주제, 상위 주제·기본 주제, 참조 폴더, 대시보드 WorkSpace 탭 |
| [설정](https://github.com/DevP0tion/Nunchi/wiki/설정) | `.claude/nunchi.json`·userConfig 키, 튜닝 |
| [Memory server](https://github.com/DevP0tion/Nunchi/wiki/Memory-server) | 서버 구조, 검색, 키워드 보강, 외부 서버 |
| [문서 기반 자기개선과의 차이](https://github.com/DevP0tion/Nunchi/wiki/문서-기반-자기개선과의-차이) | CLAUDE.md·메모리 문서 방식과의 비교 |
| 응용 — [gstack](https://github.com/DevP0tion/Nunchi/wiki/응용-gstack) · [bkit](https://github.com/DevP0tion/Nunchi/wiki/응용-bkit) · [superpowers](https://github.com/DevP0tion/Nunchi/wiki/응용-superpowers) · [ponytail](https://github.com/DevP0tion/Nunchi/wiki/응용-ponytail) | 다른 스킬 모음과 함께 쓰기 |
| [개발](https://github.com/DevP0tion/Nunchi/wiki/개발) | 소스에서 실행, 빌드, 저장소 구조 |

## 제거

```
/plugin uninstall nunchi@devp0tion
```

## 라이선스

[MIT](LICENSE)
