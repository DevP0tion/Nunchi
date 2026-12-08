# 눈치 (nunchi)

> 작업 강도 보정("적당히") passive skill for Claude Code

"적당히"는 고정 규칙이 아니라 **환경별로 학습되는 판단 기준**이다. 어떤 프로젝트는 테스트 생략을 벌주고, 어떤 프로젝트는 과잉 검증이 시간 낭비다. nunchi는 **예측과 실제가 어긋난 순간**만 프로젝트별 보정 DB(`memory.db`의 `memory` 테이블)에 축적하고, 세션 시작 시 코어를 자동 주입하고 매 메시지마다 관련 항목을 검색 회수해서 검증 깊이 · 테스트 범위 · 리서치 강도 · 리팩토링 범위를 결정하는 기준으로 재귀 개선한다.

CLAUDE.md나 메모리 문서에 경험을 적어 두는 자기개선은 플러그인 없이도 가능하다. nunchi가 더하는 것은 그 과정의 **시스템화**다 — 기록은 hook이 강제하고, 회수는 검색이 보장하고, 모든 규칙은 신뢰도와 반전을 가진 반증 가능한 가설로 관리된다.

## 설치

**Bun** 이 PATH에 있어야 한다 (확인: `bun --version`). 그 외 의존성 설치는 필요 없다.

Claude Code 안에서:

```
/plugin marketplace add DevP0tion/DevP0tion
/plugin install nunchi@devp0tion
```

- hooks는 자동 등록되며 **다음 세션 시작부터** 동작한다 (설치한 현재 세션에는 미적용).
- 반드시 plugin 시스템으로 설치한다. `.claude/skills/` 폴더에 복사하면 SKILL.md만 로드되고 **hooks가 전혀 동작하지 않는다.**
- 확인: `claude plugin list` 에 `nunchi` 표시. 새 세션 시작 시 컨텍스트에 `[nunchi]` 주입 메시지가 보이면 정상.

**Codex CLI (ChatGPT)** 는 `codex-support` 브랜치에서 지원한다. 마켓플레이스의 `nunchi-codex@devp0tion` 항목을 설치하고, 상세는 해당 브랜치의 README를 참조.

## 기록하는 것

**다음 판단을 바꿀 것만** 남긴다:

- **과잉이었음** — 했는데 불필요했던 검증/방어/추상화 → "권장"(강도)
- **예측보다 좋았음 · 사용자가 좋다고 함** — 효과가 컸던 접근, 사용자가 만족한 작업 방식 → "권장"(방법)
- **과소였음** — 생략했다가 실제로 문제가 된 것 → "벌주는 것"
- **환경 특이사항** — 문서/상식과 다른 이 환경 고유의 동작

예측대로 흘러간 평범한 작업, 일회성 실수는 기록하지 않는다.

## 문서

상세는 [위키](https://github.com/DevP0tion/Nunchi/wiki)에 있다.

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
