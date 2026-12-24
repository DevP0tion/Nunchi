#!/usr/bin/env bun
// nunchi PostToolUse hook (Bun) — 턴 중간에 두 가지를 전달한다.
//  (a) 커밋·푸시 직후: 이번 작업의 기록을 같은 응답 안에서 남기라는 안내
//  (b) 대시보드에서 바뀐 주제
// 매 도구 호출 경로 — 소켓 없이 세션 상태 파일·delivered 파일만 읽는다.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hookProjectDir, isCommit, loadConfig, readStdinJson, resolveDocDir } from "./config.ts";
import { formatTopicsBlock } from "./topic.ts";
import { readDelivered, readSessionState, writeDelivered } from "../memory/session-state.ts";

// 작업 기록이 남으면 종료 점검(stop-check)의 (a)는 뜨지 않으므로, 점검이 함께 묻던 판단 어긋남·주입 항목도 여기서 알린다.
// 단순 커밋·푸시를 빼라고 적지 않으면 커밋만 요청한 응답에서 커밋 절차가 작업 기록으로 남는다 (시험 세션 8회 중 7회)
const COMMIT_NOTICE = [
  "[nunchi] 커밋·푸시 명령이 실행됨 — 이 프로젝트는 작업을 마무리하는 응답 안에서 기록까지 남긴다. " +
    "할 일이 남았으면 그 일을 마친 뒤, 마지막 답을 쓰기 전에 아래에서 해당하는 것만 한다 (이미 한 것은 반복하지 않는다).",
  "- 완결된 작업(앞 응답에서 끝낸 것 포함, 단순 커밋·푸시는 제외): nunchi_search로 유사 task 항목을 찾아 nunchi_update(edit 절차 교정 / confirm 재확인), 없으면 nunchi_record(section: task)",
  "- 판단이 실제 결과와 어긋난 일·사용자가 좋다고 한 방식·환경 특이사항: nunchi_record(신규) 또는 nunchi_update(confirm). 의심만 들었으면 nunchi_record(section: observe)",
  "- 자동 주입된 보정 항목 중 실제로 적용한 것: nunchi_update(confirm·edit·reverse)",
].join("\n");

const input = await readStdinJson();
const projectDir = hookProjectDir(input);
const sid = input.session_id;
if (!sid) process.exit(0);

const out: string[] = [];
try {
  const cfg = loadConfig(projectDir);
  // 기록은 메인 에이전트만 하므로 서브에이전트의 커밋에는 알리지 않는다
  if (cfg["check-on-commit"] && !input.agent_id && isCommit(input.tool_name, input.tool_input)) {
    try {
      // 응답마다 한 번: 표시 파일을 새로 만들었을 때만 알린다 (wx — 이미 있으면 실패). stop-check가 응답 끝에 지운다
      const dir = join(tmpdir(), "nunchi");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${sid.replace(/[^\w-]/g, "")}.noticed`), "", { flag: "wx" });
      out.push(COMMIT_NOTICE);
    } catch {
      /* 이 응답에서 이미 알렸다 */
    }
  }

  const docDir = resolveDocDir(projectDir, cfg);
  const state = readSessionState(docDir, sid);
  // 서브에이전트가 직접 nunchi_topic으로 바꾼 경우: MCP는 호출자를 몰라 메인 delivered를 갱신해 버린다 —
  // 호출한 에이전트는 이미 결과를 받았으므로 그쪽만 현재 rev로 맞추고, 메인은 다음 호출에서 알도록 되돌린다
  const act = input.tool_input?.action;
  if (state && input.agent_id && String(input.tool_name ?? "").endsWith("nunchi_topic") && (act === undefined || act === "set" || act === "clear")) {
    writeDelivered(docDir, sid, input.agent_id, state.rev);
    writeDelivered(docDir, sid, null, 0);
    process.exit(0);
  }
  if (state && state.rev !== readDelivered(docDir, sid, input.agent_id)) {
    // 구버전 서버가 쓴 파일에는 topics가 없다 — 대표 주제 하나로 대신한다
    out.push(formatTopicsBlock(state.topics ?? (state.topic ? [state.topic] : []), true).slice(0, 8000));
    writeDelivered(docDir, sid, input.agent_id, state.rev);
  }
} catch {
  /* 렌더링·기록 실패 — 다음 도구 호출에 다시 알린다 */
}
if (out.length)
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: out.join("\n\n") } }));
process.exit(0);
