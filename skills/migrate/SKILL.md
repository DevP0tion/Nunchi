---
name: migrate
description: nunchi 보정 DB 마이그레이션이 필요할 때 사용 - 플러그인 업데이트 후 보정 항목이 안 보일 때, 구버전 데이터(0.7.x calibration.md, 0.8.x calibration 테이블, 0.9~0.12.x memory 테이블)를 최신 스키마(memory + events 저널)로 이전할 때, memory.db가 잠겨 있거나 구버전 서버가 떠 있어 마이그레이션이 적용되지 않을 때, 사용자가 "마이그레이션", "migrate", "DB 이전", "스키마 업그레이드"를 언급할 때.
---

# nunchi migrate — 보정 DB 마이그레이션

마이그레이션 자체는 memory server 기동 시 자동 실행된다. 이 스킬의 일은 **구버전 서버를 내리고 새 코드로 재기동한 뒤, 이전 결과를 검증**하는 것이다. 코드를 직접 고치거나 SQL을 손으로 실행하지 않는다.

## 자동 이전 내용 (서버 기동 시 1회, 멱등)

| 출발점 | 이전 |
|---|---|
| 0.7.x `calibration.md` | DB로 임포트, 원본은 `.imported`로 리네임 보존 |
| 0.8.x `calibration` 테이블 | `memory` 테이블로 id 보존 이관 후 제거 |
| 0.8.x 구 KV `memory` 테이블(key/value) | 제거 (플러그인 내 소비자 없음) |
| 0.9~0.12.x `memory` 테이블 | observe CHECK·promoted_to·refs 컬럼 추가(테이블 재구축, id 보존) + 기존 행을 `events` 저널에 add 이벤트로 부트스트랩 |

최신 스키마: `memory(id, section, area, rule, evidence, confidence, keywords, promoted_to, refs, updated_at)`(파생) + `memory_fts`(FTS5 trigram, 파생) + `events`(append-only canonical 저널) + `meta`(파생 반영 스탬프). 파생 상태는 events replay로 재구축 가능하다.

## 절차

1. **이전 전 상태 기록** — 가능하면 `nunchi_list`로 현재 항목 수·id를 확보한다. 서버가 응답하지 않으면 DB 파일을 직접 읽어 `SELECT count(*) FROM calibration`(구) 또는 `FROM memory`(신)로 확인한다.
2. **구버전 서버 종료** — 서버 프로세스가 살아 있는 한 구버전 코드가 DB를 계속 소유한다. Windows에서 확인·종료:
   ```powershell
   Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'memory[/\\]server\.(ts|js)' } | Format-List ProcessId, CommandLine, @{ n = 'Port'; e = { (Get-NetTCPConnection -OwningProcess $_.ProcessId -State Listen).LocalPort } }
   Stop-Process -Id <PID> -Force
   ```
3. **재기동** — `nunchi_list`를 호출하면 auto-start가 새 코드로 서버를 스폰하며 이전이 실행된다.
4. **검증** — `nunchi_list` 결과를 1번 기록과 대조한다: 항목 수 일치, id 보존. 하나라도 어긋나면 사용자에게 보고하고 진행을 멈춘다.

## 문제 해결

- **이전 후 0건인데 원래 데이터가 있었다**: 구버전 서버가 살아 있었던 것. 2번부터 다시.
- **갱신한 뒤 0건이거나 일부만 보이고, 플러그인 설정에서 `path`나 `external_address`를 정해 두었다**: 0.16.0-d3 전의 MCP는 플러그인 설정을 받지 못해, 지정한 곳이 아니라 기본 폴더의 `.claude/nunchi/memory.db`에 기록하기도 했다.
  - 먼저 갱신 전에 열어 둔 세션을 모두 끝내 달라고 사용자에게 부탁한다(데스크톱 앱은 완전히 종료했다가 다시 연다). 남아 있으면 이전 MCP가 기본 폴더의 서버를 다시 띄운다. 그다음 새 세션에서 2번대로 서버를 모두 종료하고 `nunchi_list`로 다시 확인한다. 이때 지정한 외부 서버와 다른 프로젝트가 띄운 외부 서버는 남긴다(있는지 사용자에게 묻는다). 외부 서버는 접속하는 쪽에서 다시 띄우지 못한다.
  - 그래도 보이지 않는 기록은 위 파일에 남아 있다. 아래 두 방법은 기록을 합치지 않고 그 파일로 바꾸므로(이 프로젝트의 서버를 함께 쓰는 곳도 영향을 받는다), 지금 보이는 기록이나 주제가 있으면 먼저 사용자에게 알리고 고르게 한다.
  - 기본 폴더를 쓴다: 프로젝트 `.claude/nunchi.json`에 `"path": ".claude/nunchi"`를 넣고(외부 서버를 지정했으면 `"external-address": null`도), 2번대로 서버를 모두 종료한 뒤(다른 프로젝트가 띄운 외부 서버는 빼고) 새 세션을 시작한다. 떠 있는 서버와 열려 있는 세션은 이전 설정을 계속 쓴다.
  - 지정한 폴더를 계속 쓴다(외부 서버를 지정하지 않았을 때): 2번대로 서버를 모두 종료하고(다른 프로젝트가 띄운 외부 서버는 빼고), 그 폴더의 `memory.db`를 다른 이름으로 바꿔 둔 뒤 `.claude/nunchi/memory.db`를 그 폴더로 복사한다.
- **memory.db 삭제·접근 불가(잠김)**: orphan 서버가 핸들을 쥔 것 — 2번의 프로세스 종료 후 재시도.
- **되돌리기가 필요할 수 있는 대량 DB**: 2번 이후 `memory.db`를 복사해 백업하고 진행한다.
