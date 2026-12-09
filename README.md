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

**Codex CLI (ChatGPT)** 는 `codex-support` 브랜치에서 지원합니다. 마켓플레이스의 `nunchi-codex@devp0tion` 항목을 설치하시면 되고, 자세한 내용은 해당 브랜치의 README를 참고해 주세요.

## 기록하는 것

**에이전트의 다음 판단을 바꿀 것만** 남깁니다:

- **과잉이었음** — 했는데 불필요했던 검증/방어/추상화 → "권장"(강도)
- **판단보다 결과가 좋았음 · 사용자가 좋다고 함** — 효과가 컸던 접근, 사용자가 만족한 작업 방식 → "권장"(방법)
- **과소였음** — 생략했다가 실제로 문제가 된 것 → "벌주는 것"
- **환경 특이사항** — 문서/상식과 다른 이 환경 고유의 동작
- **작업 기록** — 완결한 작업의 접근 절차와 주의점 → 비슷한 작업을 다시 할 때 불러옴
- **관찰** — 아직 검증되지 않은 사례 → 자동으로 불러오지 않고, 반복 확인되면 위 항목으로 승격

판단대로 끝난 일과 일회성 실수는 보정 항목으로 남기지 않습니다.

## 문서

자세한 내용은 [위키](https://github.com/DevP0tion/Nunchi/wiki)에서 확인하실 수 있습니다.

| 페이지 | 내용 |
|---|---|
| [동작 원리](https://github.com/DevP0tion/Nunchi/wiki/동작-원리) | 훅별 주입·점검 흐름, 작업 기록(task), 관찰(observe) |
| [주제와 WorkSpace](https://github.com/DevP0tion/Nunchi/wiki/주제와-WorkSpace) | 세션 주제, 작업공간, 대시보드 WorkSpace 탭 |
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
