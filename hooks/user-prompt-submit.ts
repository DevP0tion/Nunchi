#!/usr/bin/env bun
// nunchi UserPromptSubmit hook (Bun)
// 프롬프트 어절로 보정 DB를 검색해 관련 항목만 조용히 주입한다.
// 문구 다듬기·짧은 승인은 검색하지 않고, 같은 세션에 이미 실은 항목은 다시 싣지 않는다.
// 매 메시지 경로 — 서버 미기동이면 스폰하지 않고 즉시 통과한다 (noSpawn).
// 코어(재발 방지·권장(방법) 3+)는 SessionStart가 이미 주입했으므로 제외(excludeCore).
import { readStdinJson, formatMemoryEntries, hookProjectDir, loadConfig, resolveDocDir } from "./config.ts";
import { formatRecommendBlock, formatTopicsBlock } from "./topic.ts";
import { readDelivered, readInjected, writeDelivered, writeInjected } from "../memory/session-state.ts";
import { promptTokens, skipsSearch, stripHandoff } from "../memory/tokens.ts";

const input = await readStdinJson();
const projectDir = hookProjectDir(input);
const raw = String(input.prompt ?? input.user_input ?? "");
// 다른 세션의 handback은 사용자 입력이 아니다
if (/^\s*Another Claude session/.test(raw)) process.exit(0);
// Claude Code가 붙인 태그 블록(<task-notification>, <ide_opened_file>, <browser_instruction> …)은
// 사용자 글이 아니다 — 지우고 남은 글로 검색한다. <pasted_content>도 함께 지워지므로
// 직접 친 글이 하나도 없을 때만 붙여 넣은 자료로 검색한다
const pasted = [...raw.matchAll(/<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g)]
  .map((m) => m[1]).join("\n");
const typed = (raw.replace(/<([\w-]+)[^>]*>[\s\S]*?<\/\1[^>]*>/g, " ").trim() || pasted).trim();
const prompt = stripHandoff(typed);
const sid = input.session_id;
// 세션 id가 없으면 기존 동작 — 검색할 글이 없으면 통과. 있으면 등록·변경 전달은 글이 없어도 한다
if (!prompt && !sid) process.exit(0);

// 검색 단어: 경로·기능어·짧은 영문을 뺀 등장 순 최대 8개 (memory/tokens.ts). 문구 다듬기·짧은 승인이면 검색 생략
const skip = skipsSearch(prompt);
const tokens = skip ? [] : promptTokens(prompt);
if (!tokens.length && !sid) process.exit(0);

try {
  const { connectMemory } = await import("../memory/client.ts");
  const mem = await connectMemory(projectDir, { noSpawn: true });
  try {
    const blocks: string[] = [];
    let oldTopicId: number | undefined;
    // ws:* 실패(구버전 서버·타임아웃)는 코어·검색 주입을 막지 않는다
    if (sid) {
      // 동시 호출: 구버전 서버는 ws:*에 응답하지 않아 순차면 1.5초씩 쌓인다. 소켓은 emit 순서를 보존하고
      // 서버 ws 핸들러는 동기라 등록이 조회보다 먼저 반영된다. 등록 실패는 무시, 조회 실패는 주제 없음 취급
      // recommend: 문구 다듬기·짧은 승인은 첫 작업 요청으로 세지 않는다 (서버가 세션당 한 번만 후보를 싣는다)
      const [reg, st] = await Promise.allSettled([
        mem.registerSession({
          sessionId: sid, title: input.session_title, cwd: input.cwd, prompt: prompt || undefined, recommend: !skip && prompt.length > 0,
        }),
        mem.sessionState(sid),
      ]);
      if (st.status === "fulfilled") {
        // 구버전 서버의 응답에는 topics가 없다 — 대표 주제 하나로 대신한다
        const { rev, topic, topics } = st.value;
        const active = topics ?? (topic ? [topic] : []);
        if (!topics && topic) oldTopicId = topic.id; // 구버전 서버는 검색의 sessionId를 모른다
        try {
          const docDir = resolveDocDir(projectDir, loadConfig(projectDir));
          // 만료로 행이 사라졌다 되살아난 세션(created)은 rev·delivered가 0으로 초기화돼 변경 비교가 안 맞는다 —
          // transcript에는 옛 주제 블록이 남아 있으므로 주제가 없으면 해제를 한 번 알린다
          const revived = reg.status === "fulfilled" && reg.value.created && !active.length;
          if (rev !== readDelivered(docDir, sid) || revived) {
            blocks.push(formatTopicsBlock(active, true));
            writeDelivered(docDir, sid, null, rev);
          }
        } catch { /* 렌더링·기록 실패 — 다음 메시지에 다시 알린다 */ }
      }
      // 권장 블록은 주제 블록 다음, 검색 결과 앞 (구버전 서버는 recommend를 싣지 않는다)
      if (reg.status === "fulfilled" && reg.value.recommend) blocks.push(formatRecommendBlock(sid, reg.value.recommend.topics));
    }
    if (tokens.length) {
      try {
        // 쿼터 분리: 모든 작업을 기록하면 task가 보정 항목보다 빠르게 늘어난다 —
        // 단일 검색에 섞으면 보정 불러오기가 밀리므로 3(보정)+2(작업) 고정 쿼터로 나눈다.
        // strict: 매 메시지 자동 주입은 정밀도 우선 — 흔한 2자 단어 하나로는 주입하지 않는다
        // sessionId: 활성 주제의 태그 기억을 먼저 채운다 (그 행은 topic: true)
        const t = oldTopicId != null ? { topicId: oldTopicId } : sid ? { sessionId: String(sid) } : {};
        const [cal, tasks] = await Promise.all([
          mem.search(tokens, { limit: 3, excludeCore: true, sections: ["prevent", "recommend", "env"], strict: true, ...t }),
          mem.search(tokens, { limit: 2, sections: ["task"], strict: true, ...t }),
        ]);
        // 같은 세션에 이미 실은 항목은 뺀다 (그 뒤 내용이 바뀐 항목은 다시 싣는다)
        let docDir: string | null = null;
        try { docDir = sid ? resolveDocDir(projectDir, loadConfig(projectDir)) : null; } catch { /* 경로 해석 실패 — 중복 제거 없이 싣는다 */ }
        const seen = docDir ? readInjected(docDir, sid) : {};
        const fresh = (rows: typeof cal) => rows.filter((r) => !(r.id in seen) || seen[r.id] !== r.updated_at);
        const [newCal, newTasks] = [fresh(cal), fresh(tasks)];
        const fmt = (rows: typeof cal) =>
          rows.map((r) => { const l = formatMemoryEntries([r]); return r.topic ? l.replace(/^- /, "- [주제] ") : l; }).join("\n");
        if (newCal.length) blocks.push(`[nunchi] 이번 요청 관련 보정 항목:\n${fmt(newCal)}`);
        if (newTasks.length)
          blocks.push(
            `[nunchi] 이번 요청 관련 작업 기록 (유사 작업 플레이북 — 미검증은 단계마다 실제와 대조하며 쓰고, 재확인된 것은 그대로 따른다. 마치면 그대로 유효 → nunchi_update(confirm), 어긋남 → edit로 교정):\n${fmt(newTasks)}`
          );
        if (docDir && newCal.length + newTasks.length) {
          for (const r of [...newCal, ...newTasks]) seen[r.id] = r.updated_at ?? "";
          try { writeInjected(docDir, sid, seen); } catch { /* 기록 실패 — 다음 메시지에 다시 실릴 뿐 */ }
        }
      } catch { /* 검색 실패 — 주제 블록만이라도 내보낸다 */ }
    }
    if (blocks.length) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "UserPromptSubmit",
            // ponytail: 하드 슬라이스 — additionalContext는 1만자를 넘으면 파일로 빠지고 2천자 미리보기만
            // 남는다. 새 기록은 MCP 스키마가 필드 길이를 묶으므로, 상한 전에 쌓인 긴 항목만 잘린다
            additionalContext: blocks.join("\n").slice(0, 8000),
          },
        })
      );
    }
  } finally {
    mem.close();
  }
} catch {
  /* 서버 미기동·타임아웃 — 조용히 통과, 세션을 막지 않는다 */
}
process.exit(0);
