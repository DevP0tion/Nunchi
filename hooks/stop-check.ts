#!/usr/bin/env bun
// nunchi Stop hook (Bun)
// 매 응답 종료 시 이 세션 transcript의 새 줄만 읽어 구간 상태를 쌓고, 아래 중 하나면 점검을 강제한다 (decision: block).
//  (a) 작업 신호(커밋·푸시 또는 편집 EDIT_THRESHOLD회)가 있는데 작업 기록이 없다
//  (b) 작업 신호와 자동 주입된 보정 항목이 있는데, 작업 기록 외의 기록·갱신이 없다
//  (c) CHECK_EVERY턴 동안 기록이 하나도 없다
// .claude/nunchi.json: check-on-commit=false면 커밋·푸시를 작업 신호에서 빼고, check-output=true가 아니면(기본) 결과를 글로 답하지 말라고 지시한다.
// 커밋·푸시 직후에는 post-tool-use가 같은 응답 안에서 기록하라고 먼저 알린다 — 그대로 기록했으면 (a)는 뜨지 않는다.
// 훅은 모델의 답을 숨길 수 없다(suppressOutput은 효과 없음) — check-output은 문구의 지시만 바꾼다.
// 턴 수만 세던 때는 대부분의 세션(사용자 메시지 1~5회)에서 점검이 뜨지 않았다.
// - stop_hook_active 가드로 무한 루프 방지
// - 문구에는 해당하는 질문만 넣는다 (이미 기록한 종류는 다시 묻지 않는다)
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hookProjectDir, isCommit, loadConfig, readStdinJson } from "./config.ts";

const input = await readStdinJson();
const projectDir = hookProjectDir(input); // Claude Code·Codex 밖(다른 harness)이면 점검하지 않고 종료

const CHECK_EVERY = Math.max(
  2,
  parseInt(process.env.NUNCHI_CHECK_EVERY || "10", 10) || 10
);
// 커밋 없이 끝나는 작업을 잡는 기준. 편집마다 점검하면 연속된 작은 수정 턴마다 뜬다 (과거 기록 재생으로 정한 값)
const EDIT_THRESHOLD = 10;
// 서브에이전트에 이만큼 맡기면 편집 10회와 같게 본다 (.claude/nunchi.json의 check-agent-calls, 기본 4, 0이면 보지 않는다).
// 맡길 때마다 점검하면 계획을 나눠 맡기는 세션에서 몇 분마다 뜬다 (과거 기록 재생: 23회 → 45회, 기본값으로 27회)
const cfg = loadConfig(projectDir);
const AGENT_CALLS = cfg["check-agent-calls"];
const AGENT_EDITS = AGENT_CALLS ? EDIT_THRESHOLD / AGENT_CALLS : 0;
const STATE_TTL_MS = 7 * 86400_000;

const sessionId = String(input.session_id || "unknown").replace(/[^\w-]/g, "");
const stateDir = join(tmpdir(), "nunchi");
const statePath = join(stateDir, `${sessionId}.json`);

interface State {
  count: number;
  /** transcript를 여기까지 읽었다 (바이트) — 다음 Stop은 여기서부터 */
  offset: number;
  // ── 구간 값: 점검이 뜨거나 구간이 닫히면 비운다 ──
  edits: number;
  commit: boolean;
  /** 서브에이전트에 작업을 맡긴 횟수 (조사 전용 종류 제외) */
  agents: number;
  /** 작업 기록(task) 신규·갱신이 있었다 */
  taskRec: boolean;
  /** 그 밖의 기록·갱신(재발 방지·권장·환경·관찰)이 있었다 */
  calRec: boolean;
  /** 자동 주입된 보정 항목 id → 라벨 (작업 기록 제외) */
  injected: Record<string, string>;
  /** nunchi_update가 닿은 id */
  updated: number[];
  // ── 세션 값 ──
  /** 주입·검색 결과로 본 작업 기록 id — 이 id의 update는 작업 기록으로 센다 (지난 구간에 주입된 것도) */
  taskIds: number[];
}

const interval = () => ({ count: 0, edits: 0, commit: false, agents: 0, taskRec: false, calRec: false, injected: {}, updated: [] });
let state: State = { ...interval(), offset: 0, taskIds: [] };
try {
  state = { ...state, ...JSON.parse(readFileSync(statePath, "utf8")) };
} catch {
  /* 첫 실행 */
}

const save = () => {
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(statePath, JSON.stringify(state));
  } catch {
    /* 상태 저장 실패는 치명적이지 않음 */
  }
};

// 커밋 직후 안내(post-tool-use)는 응답마다 한 번이다 — 응답이 끝났으니 표시를 지운다
try {
  rmSync(join(stateDir, `${sessionId}.noticed`), { force: true });
} catch {
  /* 남아 있으면 다음 커밋에 안내가 빠질 뿐이다 — 점검은 그대로 뜬다 */
}

// 직전 Stop hook이 이미 진행을 막은 상태면 즉시 통과 (루프 가드).
// 점검에 응답한 기록이 다음 구간의 "기록 있음"으로 세지지 않도록 기준선을 응답 뒤로 옮긴다
if (input.stop_hook_active) {
  try {
    state.offset = statSync(String(input.transcript_path)).size;
    save();
  } catch {
    /* transcript 없음 — 기준선 유지 */
  }
  process.exit(0);
}

/** transcript 줄에서 작업 신호·기록·주입을 구간 상태에 쌓는다 (Claude Code jsonl 형식) */
function scan(text: string): void {
  for (const line of text.split("\n")) {
    // 대부분의 줄은 파싱하지 않는다. 마지막 조건은 검색·목록 결과 줄 — 도구 이름이 없어 앞의 둘에 걸리지 않는다
    if (!line.includes('"tool_use"') && !line.includes("nunchi") && !line.includes('section\\":\\"task')) continue;
    let j: any;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const a = j.attachment;
    if (a?.type === "hook_additional_context" && a.hookEvent === "UserPromptSubmit") {
      const c = Array.isArray(a.content) ? a.content.join("\n") : String(a.content ?? "");
      // "- (#12) [환경 특이사항·신뢰도1] …" — formatMemoryEntries 형식
      if (c.includes("[nunchi]"))
        for (const m of c.matchAll(/\(#(\d+)\) \[([^·\]]+)/g)) {
          if (m[2] === "작업 기록") state.taskIds.push(+m[1]);
          else state.injected[m[1]] = m[2];
        }
    }
    const content = j.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      // nunchi_search·nunchi_list 결과에 나온 작업 기록 id
      if (j.type === "user" && c.type === "tool_result")
        for (const m of JSON.stringify(c.content ?? "").matchAll(/\\"id\\":(\d+),\\"section\\":\\"task\\"/g))
          state.taskIds.push(+m[1]);
      if (j.type !== "assistant" || c.type !== "tool_use") continue;
      const name = String(c.name);
      const inp = c.input ?? {};
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) state.edits++;
      else if (isCommit(name, inp)) state.commit = true;
      // 서브에이전트의 대화 기록은 읽지 않는다 — 맡긴 것 자체를 작업으로 본다. 파일을 읽기만 하는 내장 종류는 뺀다
      else if (/^(Agent|Task)$/.test(name) && !/^(Explore|Plan|claude-code-guide|web-fetch)$/.test(String(inp.subagent_type ?? ""))) state.agents++;
      else if (/nunchi_record$/.test(name)) {
        if (inp.section === "task") state.taskRec = true;
        else state.calRec = true;
      } else if (/nunchi_update$/.test(name)) {
        const id = Number(inp.id);
        if (state.taskIds.includes(id)) state.taskRec = true;
        else state.calRec = true;
        state.updated.push(id);
      }
    }
  }
  state.taskIds = [...new Set(state.taskIds)];
}

/** path의 from 바이트 뒤에 새로 붙은 줄을 scan하고, 읽은 위치를 돌려준다 */
function readNew(path: string, from: number): number {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size < from) from = 0; // 파일이 새로 쓰였으면 처음부터
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    // 쓰는 중인 마지막 줄은 다음 Stop에 읽는다
    const end = buf.lastIndexOf(0x0a) + 1;
    scan(buf.subarray(0, end).toString("utf8"));
    return from + end;
  } finally {
    closeSync(fd);
  }
}

// DB 전체의 마지막 기록 시각은 같은 DB를 쓰는 동시 세션의 기록까지 세므로 쓰지 않는다 — 이 세션의 transcript만 본다.
// 서브에이전트의 대화 기록(subagents/*.jsonl)은 읽지 않는다 — 서브에이전트가 한 작업은 최종 보고로 메인 에이전트에 전달되고, 기록은 메인 에이전트가 한다
try {
  state.offset = readNew(String(input.transcript_path), state.offset);
} catch {
  /* transcript 없음·읽기 실패 — 신호·기록 없음으로 본다 (턴 수 점검은 그대로 뜬다) */
}

state.count += 1;

const commit = cfg["check-on-commit"] && state.commit;
const work = commit || state.edits + state.agents * AGENT_EDITS >= EDIT_THRESHOLD;
const pending = Object.keys(state.injected).filter((id) => !state.updated.includes(+id));
// 주입 항목 재확인만 묻는 점검은 띄우지 않는다 — 실제로 뜬 5회가 모두 기록·갱신 없이 끝났다
const recheck = pending.length > 0 && !state.calRec;
const periodic = state.count >= CHECK_EVERY;
const block = (work && (!state.taskRec || recheck)) || (periodic && !state.taskRec && !state.calRec);

let reason = "";
if (block) {
  const trigger = commit ? "커밋·푸시 뒤" : work ? `편집 ${state.edits}회` + (state.agents ? `·서브에이전트 ${state.agents}회` : "") : `${CHECK_EVERY}턴`;
  const ask: string[] = [];
  if (!state.calRec)
    ask.push(
      `(A) 이번 구간에 에이전트의 판단이 실제 결과와 어긋난 경우가 있었는가? (1) 과잉 대응 (2) 과소 대응 (3) 환경 특이사항 (4) 판단보다 결과가 좋았던 접근·사용자가 좋다고 한 방식(→ 권장·method) — ` +
        `있었다면 nunchi_record(신규) 또는 nunchi_update(action: confirm 재확인 / '권장(강도)'을 따르다 사고 → reverse, '권장(방법)'이 틀렸으면 edit·remove).`
    );
  if (!state.taskRec)
    ask.push(
      `(B) 이번 구간에 완결된 작업(산출물이 남는 요청 단위)이 있는가? — ` +
        `있다면 유사 task 항목을 검색해 nunchi_update(edit 절차 교정 / confirm 재확인), 없으면 nunchi_record(section: task)로 기록.`
    );
  if (!state.calRec)
    ask.push(
      `(C) 검증되지는 않았지만 과잉/과소가 의심된 순간이 있었는가? — ` +
        `있다면 nunchi_record(section: observe)로 관찰만 남길 것 (자동 불러오기 제외 — 부담 없음, 반복되면 promote로 승격).`
    );
  if (pending.length)
    ask.push(
      `(D) 이번 구간에 자동 주입된 항목: ${pending.map((id) => `#${id}(${state.injected[id]})`).join(", ")} — ` +
        `실제로 적용한 항목만: 그대로 유효했으면 nunchi_update(confirm), 어긋났으면 edit(방법) 또는 reverse(권장 강도). 적용하지 않은 항목은 판단하지 말 것.`
    );
  const end = cfg["check-output"]
    ? `해당하는 것이 없으면 "보정·작업 특이사항 없음" 한 줄만 답하고 종료할 것.`
    : `점검 결과는 글로 답하지 않는다 — 해당하는 것이 있으면 기록·갱신 도구만 호출하고, 없으면 아무것도 쓰지 않고 종료할 것.`;
  reason = `[nunchi] 점검(${trigger}): ${ask.join(" ")} ${end}`;
}

// 구간을 닫는다: 점검이 떴거나, 턴 수가 찼거나, 작업 기록이 남았고 더 물을 것이 없다
if (block || periodic || (state.taskRec && !recheck)) state = { ...state, ...interval() };

if (periodic) {
  // 끝난 세션의 상태 파일 정리 — 턴 수가 찬 턴에만 (매 턴 디렉터리를 훑지 않는다)
  try {
    for (const f of readdirSync(stateDir)) {
      const p = join(stateDir, f);
      if (Date.now() - statSync(p).mtimeMs > STATE_TTL_MS) rmSync(p, { force: true });
    }
  } catch {
    /* 정리 실패는 치명적이지 않음 */
  }
}

save();

if (block) process.stdout.write(JSON.stringify({ decision: "block", reason }));
process.exit(0);
