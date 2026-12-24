#!/usr/bin/env bun
// nunchi SubagentStart hook (Bun)
// 서브에이전트는 SessionStart 주입을 받지 못한다 — 규약 1줄 + 코어를 대신 주입한다.
// 공식 스키마상 stdin에 서브에이전트 프롬프트는 없다(agent_type/agent_id만) — 관련 항목 검색은 하지 않는다.
import { hookProjectDir, loadConfig, readStdinJson, resolveDocDir, type MemoryEntryLite } from "./config.ts";
import { formatCoreBlock, formatTopicsBlock, sessionIdLine } from "./topic.ts";
import { writeDelivered } from "../memory/session-state.ts";

const input = await readStdinJson();
const projectDir = hookProjectDir(input);
const sid = input.session_id;
const docDir = () => resolveDocDir(projectDir, loadConfig(projectDir));

const lines = [
  "[nunchi] 이 프로젝트는 작업 강도 보정 규약을 사용한다. 작업 강도 판단이 애매하면 nunchi_search(유의어 확장 쿼리)·nunchi_list 도구로 보정 항목을 조회한다.",
  // 동작 단위는 세션 — 기록은 메인 에이전트가 세션의 작업으로 남긴다
  "기록(nunchi_record·nunchi_update)은 하지 않는다. 한 작업(바꾼 파일·커밋)과 판단이 실제 결과와 어긋난 점·환경 특이사항·따른 보정 항목은 최종 보고에 적어 메인 에이전트가 기록하게 한다.",
];

// 세션 id 줄·주제 블록은 합쳐서 2500자로 묶고 코어는 8000에서 그만큼 뺀다 (additionalContext 1만자 상한 보호)
const head: string[] = sid ? [sessionIdLine(sid)] : [];
let topicMembers: number[] | null = null;
let core: MemoryEntryLite[] = [];
try {
  const { connectMemory } = await import("../memory/client.ts");
  const mem = await connectMemory(projectDir, { noSpawn: true });
  try {
    core = await mem.core();
    // ws:* 실패(구버전 서버·타임아웃)는 주제 없음으로 취급 — 코어는 그대로 나간다
    if (sid) {
      try {
        const { rev, topic, topics, memberIds } = await mem.sessionState(sid);
        // 구버전 서버의 응답에는 topics가 없다 — 대표 주제 하나로 대신한다
        const active = topics ?? (topic ? [topic] : []);
        if (active.length) {
          // 영역 줄부터 줄여 2500 안에 맞춘다 — 끝의 하드 슬라이스가 줄 중간을 자르지 않게
          head.push(formatTopicsBlock(active, false, 2500 - head.join("\n").length - 1));
        }
        // 적용 주제가 있을 때만 주제 밖 코어를 줄인다 — 기본 주제만으로는 줄이지 않는다(스펙 4.7)
        if (topics ? topics.some((t) => t.applied) : topic) topicMembers = memberIds;
        // 주제가 없어도 기록한다 — 이후 PostToolUse가 "주제 없음"을 다시 알리지 않게. agent_id가 없으면 main 파일을 덮어쓰므로 기록하지 않는다
        if (input.agent_id) writeDelivered(docDir(), sid, input.agent_id, rev);
      } catch { /* 주제 조회·기록 실패 — 주제 없음 */ }
    }
  } finally {
    mem.close();
  }
} catch {
  /* 서버 미기동 — 규약 안내만 주입 */
}
const extra = head.join("\n").slice(0, 2500);
if (extra) lines.push(extra);
if (core.length) {
  // ponytail: 하드 슬라이스 — session-start와 동일하게 8천자 캡 (additionalContext 상한 보호)
  lines.push("", formatCoreBlock(core, topicMembers).slice(0, Math.max(0, 8000 - extra.length)));
}

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "SubagentStart",
      additionalContext: lines.join("\n"),
    },
  })
);
process.exit(0);
