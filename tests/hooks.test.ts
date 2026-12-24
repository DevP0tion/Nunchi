// bun test tests/hooks.test.ts
// 훅 4종 스모크: stdin에 hook JSON을 넣고 stdout을 검증한다. 실서버를 시드해서 사용.
import { expect, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";
import { io as ioc } from "socket.io-client";
import { loadConfig, resolveDocDir } from "../hooks/config.ts";
import { assignFreePort, connectMemory, type MemoryClient } from "../memory/client.ts";
import { resolveMemoryPort } from "../memory/memory-config.ts";
import { Database } from "bun:sqlite";
import { readDelivered, readSessionState, writeDelivered, writeSessionState } from "../memory/session-state.ts";
import { formatTopicList } from "../hooks/topic.ts";
import { rmProject, setTopic } from "./helpers.ts";

const hookPath = (name: string) => fileURLToPath(new URL(`../hooks/${name}`, import.meta.url));

async function runHook(name: string, dir: string, input: object): Promise<string> {
  const proc = Bun.spawn(["bun", hookPath(name)], {
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    stdout: "pipe", stderr: "ignore",
  });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out;
}

/** 코어 1건 + 저신뢰 1건이 시드된 프로젝트와 열린 클라이언트 */
async function seeded(): Promise<{ dir: string; mem: MemoryClient }> {
  const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-"));
  await assignFreePort(dir);
  const mem = await connectMemory(dir);
  await mem.add({
    section: "prevent", area: "[배포: 게이트]", rule: "배포 게이트를 생략하지 않는다",
    evidence: "2026-06-12 생략으로 장애", confidence: 3,
  });
  await mem.add({
    section: "recommend", area: "[테스트: 스크립트]", rule: "일회성 스크립트 테스트 생략 가능",
    evidence: "2026-06-20 과잉이었음",
  });
  return { dir, mem };
}

test(
  "session-start: 규약 + 코어(확정 규칙)만 주입, 전문 주입 없음",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const raw = await runHook("session-start.ts", dir, { source: "startup" });
      const ctx = JSON.parse(raw).hookSpecificOutput.additionalContext as string;
      expect(ctx).toContain("nunchi_search");
      expect(ctx).toContain("배포 게이트를 생략하지 않는다"); // 코어는 주입
      expect(ctx).not.toContain("일회성 스크립트"); // 저신뢰는 주입 안 함
      expect(ctx).toContain("완결된 작업"); // task 기록 규약 요약
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "session-start: 10k 상한선 — 코어가 크면 8k 슬라이스, 규약/ponytail 줄은 생존",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-10k-"));
    await assignFreePort(dir);
    const mem = await connectMemory(dir);
    try {
      // ~60개 항목 × 각 ~200자 = ~12k 생성 → 8k 슬라이스 후 규약 줄 추가 = 총 <10k
      const longRule = "A".repeat(100); // 100자
      const longEvidence = "E".repeat(100); // 100자
      for (let i = 0; i < 60; i++) {
        await mem.add({
          section: "prevent",
          area: `[area-${i}]`,
          rule: longRule,
          evidence: longEvidence,
          confidence: 3,
        });
      }
      const raw = await runHook("session-start.ts", dir, { source: "startup" });
      const ctx = JSON.parse(raw).hookSpecificOutput.additionalContext as string;
      expect(ctx.length).toBeLessThanOrEqual(10000);
      expect(ctx).toContain("nunchi_search"); // 규약 줄 생존
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 관련 항목 주입, 코어 제외, 무관련·서버다운은 무출력",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const hit = await runHook("user-prompt-submit.ts", dir, {
        prompt: "일회성 스크립트에도 테스트가 필요할까?",
      });
      const ctx = JSON.parse(hit).hookSpecificOutput.additionalContext as string;
      expect(ctx).toContain("일회성 스크립트 테스트 생략 가능");
      expect(ctx).not.toContain("배포 게이트"); // 코어는 SessionStart 몫 — 제외
      // 무관련 프롬프트 → 무출력
      expect(await runHook("user-prompt-submit.ts", dir, { prompt: "zzqq xxyy" })).toBe("");
      // 흔한 2자 단어 하나만 걸리는 프롬프트 → 무출력 (부분 문자열 적중 하나는 근거가 약하다)
      expect(await runHook("user-prompt-submit.ts", dir, { prompt: "생략 관련 질문" })).toBe("");
      // 빈 프롬프트 → 무출력
      expect(await runHook("user-prompt-submit.ts", dir, { prompt: "" })).toBe("");
    } finally {
      await mem.shutdown();
      // 서버 종료 후: noSpawn이므로 조용히 통과 (스폰 없음)
      expect(await runHook("user-prompt-submit.ts", dir, { prompt: "테스트 스크립트" })).toBe("");
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 시스템이 붙인 블록이 아닌 사용자 글로 검색, 비사용자 메시지는 무출력",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const run = (prompt: string) => runHook("user-prompt-submit.ts", dir, { prompt });
      const q = "일회성 스크립트에도 테스트가 필요할까?";
      // 앞에 붙은 안내문 블록이 8토큰을 다 차지해도 뒤의 사용자 질문으로 검색
      const pre = `<ide_opened_file>The user opened the file tests/foo.ts in the IDE editor</ide_opened_file>\n${q}`;
      expect(await run(pre)).toContain("일회성 스크립트 테스트 생략 가능");
      // 백그라운드 작업 완료 알림 — 내용이 매칭돼도 사용자 입력이 아니므로 무출력
      expect(await run("<task-notification><summary>일회성 스크립트 테스트 완료</summary></task-notification>")).toBe("");
      // 다른 세션의 handback — 무출력
      expect(await run("Another Claude session sent a message: 일회성 스크립트 테스트 결과")).toBe("");
      // 붙여 넣은 자료만 있으면 그 내용으로 검색
      expect(await run(`<pasted_content id="ab12">${q}</pasted_content id="ab12">`)).toContain("일회성 스크립트");
      // 다른 세션이 넘긴 인계 메시지 — 머리말 줄·Task 표지·노트 안내를 떼고 배경과 지시로 검색
      const handoff = (background: string, task: string, notes: string) =>
        ["Background (from the session that started this one):", background,
          "", "Task:", task, "", `Shared notes folder for this group of sessions: ${notes}`].join("\n");
      expect(await run(handoff("일회성 스크립트 테스트를 이어받는다", "준비되면 알려 줘", "C:/notes"))).toContain("일회성 스크립트 테스트 생략 가능");
      expect(await run(handoff("저장소 폴더를 같이 쓴다", q, "C:/notes"))).toContain("일회성 스크립트 테스트 생략 가능");
      expect(await run(handoff("저장소 폴더를 같이 쓴다", "준비되면 알려 줘", "일회성 스크립트 테스트"))).toBe("");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 긴 항목이 걸려도 주입은 8천자 이하 (additionalContext 1만자 상한 보호)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-ups-cap-"));
    await assignFreePort(dir);
    const mem = await connectMemory(dir);
    try {
      // 상한 도입 전에 쌓인 긴 항목 (실측 최대 3,446자) — 쿼터 5건이 모두 걸리게 시드
      for (const section of ["env", "env", "env", "task", "task"] as const)
        await mem.add({ section, area: "[드롭다운: 키보드]", rule: "드롭다운 " + "가".repeat(3000), evidence: "2026-10-06 e" });
      const raw = await runHook("user-prompt-submit.ts", dir, { prompt: "드롭다운 고쳐줘" });
      const ctx = JSON.parse(raw).hookSpecificOutput.additionalContext as string;
      expect(ctx.startsWith("[nunchi]")).toBe(true);
      expect(ctx.length).toBeLessThanOrEqual(8000);
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 보정·작업 두 블록을 각 쿼터로 출력, 한쪽 0건이면 생략",
  async () => {
    const { dir, mem } = await seeded(); // prevent 코어 + recommend 저신뢰
    try {
      await mem.add({ section: "task", area: "[리팩토링: 스토어]", rule: "접근: 테스트 먼저", evidence: "2026-07-09 완료" });
      // 작업 기록은 area(작업 유형)에 걸려야 한다 — 본문의 "테스트"만 걸리면 보정 블록만 나온다
      const bodyOnly = await runHook("user-prompt-submit.ts", dir, { prompt: "테스트 접근을 어떻게 잡을까" });
      expect(JSON.parse(bodyOnly).hookSpecificOutput.additionalContext).not.toContain("관련 작업 기록");
      // "테스트" → recommend(테스트 생략), "스토어" → task area 둘 다 매칭
      const both = await runHook("user-prompt-submit.ts", dir, { prompt: "스토어 테스트 접근을 어떻게 잡을까" });
      const ctx = JSON.parse(both).hookSpecificOutput.additionalContext as string;
      expect(ctx).toContain("관련 보정 항목");
      expect(ctx).toContain("일회성 스크립트 테스트 생략 가능"); // 보정 블록
      expect(ctx).toContain("관련 작업 기록");
      expect(ctx).toContain("[작업 기록·미검증]"); // 작업 기록은 신뢰도 숫자 대신 검증 단계
      expect(ctx).toContain("[권장·강도·신뢰도1]"); // 그 밖의 섹션은 숫자 그대로
      expect(ctx).toContain("접근: 테스트 먼저"); // task 블록
      // task만 매칭되는 프롬프트 → 보정 블록 생략
      const onlyTask = await runHook("user-prompt-submit.ts", dir, { prompt: "리팩토링 스토어 절차" });
      const ctx2 = JSON.parse(onlyTask).hookSpecificOutput.additionalContext as string;
      expect(ctx2).toContain("관련 작업 기록");
      expect(ctx2).not.toContain("관련 보정 항목");
      // 재확인 2번 → "재확인 2회". 절차(rule)를 고치면 다시 미검증
      const tid = (await mem.list({ section: "task" }))[0].id;
      await mem.update(tid, { confirm: true });
      await mem.update(tid, { confirm: true });
      expect(await runHook("user-prompt-submit.ts", dir, { prompt: "리팩토링 스토어 절차" })).toContain("[작업 기록·재확인 2회]");
      await mem.update(tid, { rule: "접근: 타입부터 고친다" });
      expect(await runHook("user-prompt-submit.ts", dir, { prompt: "리팩토링 스토어 절차" })).toContain("[작업 기록·미검증]");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "subagent-start: 규약 + 코어 주입, 서버 다운이면 규약만",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const raw = await runHook("subagent-start.ts", dir, { agent_type: "general-purpose" });
      const ctx = JSON.parse(raw).hookSpecificOutput.additionalContext as string;
      expect(ctx).toContain("nunchi_search"); // 규약 안내
      expect(ctx).toContain("배포 게이트를 생략하지 않는다"); // 코어
      expect(ctx).not.toContain("일회성 스크립트"); // 저신뢰는 프롬프트 없이는 주입 안 함
      // 기록은 메인 에이전트 몫 — 서브에이전트는 어긋남을 보고에 적는다
      expect(ctx).toContain("최종 보고");
      expect(ctx).not.toContain("section: task");
    } finally {
      await mem.shutdown();
      // 서버 다운: 규약 1줄은 그래도 주입 (도구 사용 안내는 유효)
      const raw = await runHook("subagent-start.ts", dir, { agent_type: "general-purpose" });
      expect(JSON.parse(raw).hookSpecificOutput.additionalContext).toContain("nunchi_search");
      await rmProject(dir);
    }
  },
  30000
);

test(
  "훅 공통: CLAUDE_PROJECT_DIR이 없으면(Claude Code 밖의 harness) 보정 DB를 싣지 않고 무출력",
  async () => {
    const { dir, mem } = await seeded();
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    const runBare = async (name: string, input: object) => {
      const proc = Bun.spawn(["bun", hookPath(name)], {
        env, stdin: new TextEncoder().encode(JSON.stringify(input)), stdout: "pipe", stderr: "ignore",
      });
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      return out;
    };
    try {
      // stdin의 cwd가 시드된 프로젝트를 가리켜도 주입하지 않는다
      expect(await runBare("user-prompt-submit.ts", { cwd: dir, prompt: "일회성 스크립트에도 테스트가 필요할까?" })).toBe("");
      expect(await runBare("session-start.ts", { cwd: dir, source: "startup" })).toBe("");
      expect(await runBare("subagent-start.ts", { cwd: dir, agent_type: "x" })).toBe("");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "훅 공통: Codex용 배포본은 CLAUDE_PROJECT_DIR 없이도 세션 폴더로 동작, 같은 환경 변수를 받은 Claude Code용 배포본은 무출력",
  async () => {
    const { dir, mem } = await seeded();
    // 설치본처럼 dist를 실행한다 — 두 배포본은 매니페스트 폴더로 구분된다 (codex-support 브랜치에는 .claude-plugin이 없다)
    const root = mkdtempSync(join(tmpdir(), "nunchi-hook-codex-"));
    cpSync(fileURLToPath(new URL("../dist/hooks", import.meta.url)), join(root, "dist", "hooks"), { recursive: true });
    mkdirSync(join(root, ".claude-plugin"));
    // Codex가 플러그인 훅에 넘기는 변수 전부 — 프로젝트 폴더를 알려 주는 변수는 없다
    const env: Record<string, string | undefined> = {
      ...process.env, NUNCHI_CHECK_EVERY: "2",
      PLUGIN_ROOT: root, PLUGIN_DATA: root, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: root,
    };
    delete env.CLAUDE_PROJECT_DIR;
    const sid = `c${Date.now()}`;
    // 세션 폴더(dir)는 stdin의 cwd로 받는다. 도구 이벤트만 cwd가 그 도구를 실행한 폴더라서, 훅 프로세스의 작업 폴더가 세션 폴더다
    const run = async (name: string, input: { tool_name?: string } & Record<string, unknown> = {}) => {
      const [at, cwd] = input.tool_name ? [dir, root] : [root, dir];
      const proc = Bun.spawn(["bun", join(root, "dist", "hooks", name)], {
        cwd: at, env, stdout: "pipe", stderr: "ignore",
        stdin: new TextEncoder().encode(JSON.stringify({ session_id: sid, cwd, ...input })),
      });
      const out = await new Response(proc.stdout).text();
      await proc.exited;
      return out;
    };
    // post-tool-use가 먼저 — user-prompt-submit이 주제 변경을 알리고 나면 알릴 것이 없다. stop-check는 2턴째에 점검한다
    const runAll = async () => ({
      tool: await run("post-tool-use.js", { tool_name: "Bash" }),
      start: await run("session-start.js", { source: "startup" }),
      prompt: await run("user-prompt-submit.js", { prompt: "일회성 스크립트에도 테스트가 필요할까?" }),
      sub: await run("subagent-start.js", { agent_id: "a1", agent_type: "worker" }),
      stop: (await run("stop-check.js")) + (await run("stop-check.js")),
      end: await run("session-end.js", { reason: "other" }),
    });
    const rev = async () => (await mem.sessionState(sid)).rev;
    try {
      await setTopic(mem, sid, await mem.createTopic({ name: "배포 주제" }));
      expect(await runAll()).toEqual({ tool: "", start: "", prompt: "", sub: "", stop: "", end: "" });
      expect(await rev()).toBe(1); // 세션 행도 그대로다

      renameSync(join(root, ".claude-plugin"), join(root, ".codex-plugin"));
      const out = await runAll();
      expect(ctxOf(out.tool)).toContain("현재 주제: 배포 주제");
      expect(ctxOf(out.start)).toContain("[배포: 게이트]");
      expect(ctxOf(out.prompt)).toContain("일회성 스크립트 테스트 생략 가능");
      expect(ctxOf(out.sub)).toContain("[배포: 게이트]");
      expect(JSON.parse(out.stop).decision).toBe("block");
      expect([out.end, await rev()]).toEqual(["", 0]); // session-end는 출력 없이 세션 행을 지운다

      // Codex용 배포본이라도 플러그인 훅으로 실행된 것이 아니면 무출력
      delete env.PLUGIN_ROOT;
      expect(await run("session-start.js", { source: "startup" })).toBe("");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000
);

/** 기록 도구 호출 1건이 담긴 transcript 행 (Claude Code jsonl 형식) */
const toolUseLine = (name: string, input: object = {}) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name, input }] } }) + "\n";
/** UserPromptSubmit 훅이 자동 주입한 블록이 담긴 transcript 행 */
const injectedLine = (text: string) =>
  JSON.stringify({ type: "attachment", attachment: { type: "hook_additional_context", hookEvent: "UserPromptSubmit", content: [`[nunchi] 이번 요청 관련 항목:\n${text}`] } }) + "\n";

test(
  "stop-check: 작업 신호(커밋·푸시, 편집 10회)가 있으면 턴 수와 무관하게 점검, 문구는 빠진 기록만 묻는다",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-stop-work-"));
    const REC = "mcp__plugin_nunchi_nunchi__nunchi_record";
    const UPD = "mcp__plugin_nunchi_nunchi__nunchi_update";
    const commit = toolUseLine("Bash", { command: "git add -A && git commit -m x" });
    let n = 0;
    /** 새 세션: transcript에 줄을 쌓고 Stop을 한 번 돌린다 */
    const session = () => {
      const transcript = join(dir, `s${++n}.jsonl`);
      writeFileSync(transcript, "");
      const sid = `w${Date.now()}-${n}`;
      return async (...lines: string[]) => {
        appendFileSync(transcript, lines.join(""));
        const out = await runHook("stop-check.ts", dir, { session_id: sid, transcript_path: transcript, cwd: dir });
        return out ? (JSON.parse(out).reason as string) : "";
      };
    };
    try {
      // 커밋 + 기록 없음 → 첫 턴에도 점검. 다음 턴은 같은 커밋을 다시 세지 않는다
      let stop = session();
      const r1 = await stop(commit);
      expect(r1).toContain("커밋·푸시 뒤");
      expect(r1).toContain("(A)");
      expect(r1).toContain("(B) 이번 구간에 완결된 작업");
      expect(r1).toContain("글로 답하지 않는다"); // 기본값: 결과를 글로 답하지 않는다 (check-output)
      expect(r1).not.toContain("한 줄만 답하고");
      expect(await stop()).toBe("");
      // 환경 기록만 있고 커밋 → 작업 기록만 묻는다
      stop = session();
      const r2 = await stop(toolUseLine(REC, { section: "env" }), toolUseLine("PowerShell", { command: "git push origin dev" }));
      expect(r2).toContain("(B)");
      expect(r2).not.toContain("(A)");
      // 작업 기록 + 커밋 → 통과. git의 하위 명령이 아닌 commit은 세지 않는다
      stop = session();
      expect(await stop(toolUseLine(REC, { section: "task" }), commit)).toBe("");
      expect(await stop(toolUseLine("Bash", { command: "git log --grep commit" }))).toBe("");
      // 편집 9회 → 통과, 10회째 → 점검
      stop = session();
      expect(await stop(toolUseLine("Edit").repeat(9))).toBe("");
      expect(await stop(toolUseLine("Write"))).toContain("편집 10회");
      // 서브에이전트에 4번 맡기면 편집 10회와 같다 — 3번까지 통과, 4번째에 점검. 조사 전용 종류는 세지 않는다
      stop = session();
      const agent = toolUseLine("Agent", { subagent_type: "general-purpose" });
      expect(await stop(agent.repeat(3), toolUseLine("Agent", { subagent_type: "Explore" }))).toBe("");
      expect(await stop(agent)).toContain("편집 0회·서브에이전트 4회");
      // 기준은 프로젝트 .claude/nunchi.json의 check-agent-calls — 0이면 서브에이전트 호출을 작업으로 보지 않는다
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "check-agent-calls": 1 }));
      stop = session();
      expect(await stop(agent)).toContain("서브에이전트 1회");
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "check-agent-calls": 0 }));
      stop = session();
      expect(await stop(agent.repeat(9))).toBe("");
      // check-on-commit: false — 커밋·푸시를 작업 신호로 보지 않는다. 편집 기준은 그대로이고 문구도 편집으로 나온다
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "check-on-commit": false }));
      stop = session();
      expect(await stop(commit)).toBe("");
      const rOff = await stop(toolUseLine("Edit").repeat(10));
      expect(rOff).toContain("편집 10회");
      expect(rOff).not.toContain("커밋·푸시 뒤");
      // check-output: true — 점검은 그대로 뜨고, 끝 지시만 "한 줄만 답하고"로 바뀐다 (어느 조건으로 뜬 점검이든)
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "check-output": true }));
      stop = session();
      const rOut = await stop(commit);
      expect(rOut).toContain("커밋·푸시 뒤");
      expect(rOut).toContain("(B)");
      expect(rOut).toContain("한 줄만 답하고");
      expect(rOut).not.toContain("글로 답하지 않는다");
      stop = session();
      expect(await stop(toolUseLine("Edit").repeat(10))).toContain("한 줄만 답하고");
      // 잘못된 값은 기본값으로 읽는다 — check-on-commit은 켜짐, check-output은 꺼짐
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "check-on-commit": "no", "check-output": 1 }));
      stop = session();
      expect(await stop(commit)).toContain("글로 답하지 않는다");
      rmSync(join(dir, ".claude"), { recursive: true });
      // 주입된 보정 항목은 지목해서 묻는다 — 갱신한 항목은 뺀다
      const injected = injectedLine("- (#6) [재발 방지·신뢰도1] [릴리스]: r (근거: e)\n- [주제] (#12) [환경 특이사항·신뢰도2] [git]: r (근거: e)");
      const confirm12 = toolUseLine(UPD, { id: 12, action: "confirm" });
      const taskRec = toolUseLine(REC, { section: "task" });
      stop = session();
      const r5 = await stop(injected, confirm12, commit);
      expect(r5).toContain("(D) 이번 구간에 자동 주입된 항목: #6(재발 방지) —");
      expect(r5).not.toContain("#12");
      // 작업 기록이 있어도 보정 기록이 없으면 판단 어긋남과 함께 묻는다 — 작업 신호가 없는 턴에는 묻지 않고 구간도 열어 둔다
      const injected6 = injectedLine("- (#6) [재발 방지·신뢰도1] [릴리스]: r (근거: e)");
      stop = session();
      expect(await stop(injected6, taskRec)).toBe("");
      const r6 = await stop(commit);
      expect(r6).toContain("(A)");
      expect(r6).toContain("(D)");
      expect(r6).not.toContain("(B)");
      // 둘 다 있으면 주입 항목 재확인만 남는다 — 점검하지 않고 구간을 닫는다 (닫지 않으면 다음 작업이 이미 기록된 것으로 통과한다)
      stop = session();
      expect(await stop(injected, toolUseLine(REC, { section: "env" }), taskRec, commit)).toBe("");
      stop = session();
      expect(await stop(injected, confirm12, taskRec, commit)).toBe("");
      const r7 = await stop(commit);
      expect(r7).toContain("(B)");
      expect(r7).not.toContain("(D)");
      // 주입된 항목을 모두 갱신했으면 통과
      stop = session();
      expect(await stop(injected6, toolUseLine(UPD, { id: 6, action: "confirm" }), taskRec, commit)).toBe("");
      // 지난 구간에 주입된 작업 기록 id의 재확인도 작업 기록으로 센다
      stop = session();
      expect(await stop(injectedLine("- (#10) [작업 기록·미검증] [릴리스: 배포]: r (근거: e)"), commit)).toContain("(B)");
      expect(await stop(toolUseLine(UPD, { id: 10, action: "confirm" }), commit)).toBe("");
      // 검색 결과로 본 작업 기록 id의 재확인도 작업 기록이다 — 결과 줄에는 도구 이름이 없다
      stop = session();
      const found = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t",
        content: [{ type: "text", text: JSON.stringify({ rows: [{ id: 31, section: "task", area: "[릴리스: 배포]" }] }) }] }] } }) + "\n";
      expect(await stop(found, toolUseLine(UPD, { id: 31, action: "confirm" }), commit)).toBe("");
      // 서브에이전트의 대화 기록(<transcript>/subagents/agent-*.jsonl)은 읽지 않는다
      stop = session();
      const sub = join(dir, `s${n}`, "subagents");
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(sub, "agent-a.jsonl"), commit);
      expect(await stop()).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60000
);

test(
  "stop-check: N턴째에 점검, 구간 내 이 세션의 기록이 있으면 생략",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-stop-"));
    const transcript = join(dir, "session.jsonl");
    writeFileSync(transcript, '{"type":"user"}\n');
    const sid = `t${Date.now()}`;
    const run = (extra: object = {}) =>
      runHook("stop-check.ts", dir, { session_id: sid, transcript_path: transcript, cwd: dir, ...extra });
    try {
      process.env.NUNCHI_CHECK_EVERY = "2"; // 최소 주기로 단축
      // 1턴: 통과, 2턴: 점검(block)
      expect(await run()).toBe("");
      const parsed = JSON.parse(await run());
      expect(parsed.decision).toBe("block");
      expect(parsed.reason).toContain("nunchi_record"); // 기록 지시가 도구 기준
      expect(parsed.reason).toContain("완결된 작업"); // (B) 작업 점검 문구
      // 다음 구간: 1턴째(Stop 전)에 기록 → 2턴째 점검 생략
      appendFileSync(transcript, toolUseLine("mcp__plugin_nunchi_nunchi__nunchi_record"));
      expect(await run()).toBe("");
      expect(await run()).toBe("");
      // 기록 없는 다음 구간은 다시 점검 — 지난 구간의 기록을 두 번 세지 않는다
      expect(await run()).toBe("");
      expect(JSON.parse(await run()).decision).toBe("block");
      // 점검(block)에 응답해 기록한 턴(stop_hook_active — 루프 가드로 즉시 통과)은
      // 다음 구간의 기록으로 세지 않는다 — 다음 구간도 기록이 없으면 다시 점검
      appendFileSync(transcript, toolUseLine("mcp__plugin_nunchi_nunchi__nunchi_record"));
      expect(await run({ stop_hook_active: true })).toBe("");
      expect(await run()).toBe("");
      expect(JSON.parse(await run()).decision).toBe("block");
    } finally {
      delete process.env.NUNCHI_CHECK_EVERY;
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000
);

test(
  "stop-check: 같은 DB를 쓰는 다른 세션의 기록은 이 세션의 점검을 생략시키지 않는다",
  async () => {
    const { dir, mem } = await seeded(); // 두 세션이 공유하는 memory server
    const [ta, tb] = [join(dir, "a.jsonl"), join(dir, "b.jsonl")];
    writeFileSync(ta, "");
    writeFileSync(tb, "");
    const stamp = Date.now();
    const run = (sid: string, transcript_path: string) =>
      runHook("stop-check.ts", dir, { session_id: sid, transcript_path, cwd: dir });
    try {
      process.env.NUNCHI_CHECK_EVERY = "2";
      expect(await run(`a${stamp}`, ta)).toBe("");
      // 세션 B가 같은 DB에 기록 — DB 전체의 마지막 기록 시각은 바뀌지만 A는 아무것도 기록하지 않았다
      await mem.add({ section: "env", area: "[b]", rule: "r", evidence: "2026-10-06 세션 B" });
      appendFileSync(tb, toolUseLine("mcp__plugin_nunchi_nunchi__nunchi_record"));
      expect(JSON.parse(await run(`a${stamp}`, ta)).decision).toBe("block");
      // transcript를 읽을 수 없으면 기록 없음으로 본다 (과검)
      expect(await run(`c${stamp}`, join(dir, "missing.jsonl"))).toBe("");
      expect(JSON.parse(await run(`c${stamp}`, join(dir, "missing.jsonl"))).decision).toBe("block");
    } finally {
      delete process.env.NUNCHI_CHECK_EVERY;
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "stop-check: 7일 지난 세션 상태 파일은 점검 때 정리",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-stop3-"));
    const stateDir = join(tmpdir(), "nunchi");
    mkdirSync(stateDir, { recursive: true });
    const old = join(stateDir, `old-${Date.now()}.json`);
    writeFileSync(old, '{"count":3,"offset":0}');
    const eightDaysAgo = (Date.now() - 8 * 86400_000) / 1000;
    utimesSync(old, eightDaysAgo, eightDaysAgo);
    const sid = `prune${Date.now()}`;
    try {
      process.env.NUNCHI_CHECK_EVERY = "2";
      await runHook("stop-check.ts", dir, { session_id: sid, cwd: dir });
      await runHook("stop-check.ts", dir, { session_id: sid, cwd: dir }); // 점검 턴
      expect(existsSync(old)).toBe(false);
      expect(existsSync(join(stateDir, `${sid}.json`))).toBe(true); // 현재 세션 상태는 보존
    } finally {
      delete process.env.NUNCHI_CHECK_EVERY;
      rmSync(join(stateDir, `${sid}.json`), { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000
);

test(
  "v0.13.5 권장: 라벨 강도·방법, method 3+는 코어, ponytail 우선 문구에 권장(방법) 예외",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-rec-"));
    await assignFreePort(dir);
    const mem = await connectMemory(dir);
    try {
      await mem.add({ section: "recommend", kind: "method", area: "[리뷰: 요청]", rule: "리뷰 요청을 먼저 보낸다", evidence: "2026-11-05 사용자가 좋다고 함", confidence: 3 });
      await mem.add({ section: "recommend", kind: "level", area: "[문서: 오타]", rule: "오타 수정은 리뷰 없이 바로 반영한다", evidence: "2026-11-05 과잉이었음", confidence: 3 });
      // ponytail 활성 + ponytail 우선
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "ponytail@x": true } }));
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "policy-priority": "ponytail" }));
      const ss = JSON.parse(await runHook("session-start.ts", dir, { source: "startup" })).hookSpecificOutput.additionalContext as string;
      expect(ss).toContain("[확정 규칙 — '재발 방지'·'권장(방법)' 신뢰도 높음(3+). 항상 지킨다]");
      expect(ss).toContain("(#1) [권장·방법·신뢰도3]"); // method 3+ → 코어
      expect(ss).not.toContain("오타 수정은"); // level 3+ → 코어 아님
      expect(ss).toContain("반복 확인된 사용자 선호이므로 예외로 지키고");
      expect(ss).toContain("'권장(방법)'이 틀렸으면 edit·remove");
      const sa = JSON.parse(await runHook("subagent-start.ts", dir, { agent_type: "general-purpose" })).hookSpecificOutput.additionalContext as string;
      expect(sa).toContain("[확정 규칙 — '재발 방지'·'권장(방법)' 신뢰도 높음(3+). 항상 지킨다]");
      // 매 메시지 주입: level은 보정 쿼터로 불러옴, 라벨 강도
      const up = JSON.parse(await runHook("user-prompt-submit.ts", dir, { prompt: "오타 수정 리뷰" })).hookSpecificOutput.additionalContext as string;
      expect(up).toContain("[권장·강도·신뢰도3]");
      expect(up).not.toContain("[권장·방법"); // method 3+는 코어라 excludeCore로 제외
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

// ── 워크스페이스 탭: 세션 등록·주제 블록·코어 축소·주제 우선 쿼터 ──
const ctxOf = (raw: string): string => (raw ? (JSON.parse(raw).hookSpecificOutput.additionalContext as string) : "");
const docDirOf = (dir: string) => resolveDocDir(dir, loadConfig(dir));
/** 대시보드용 원시 소켓으로 ws:* 1회 호출 — 접속·응답 각각 5초 타임아웃 (테스트가 매달리지 않게) */
async function wsCall(dir: string, ev: string, p: object = {}): Promise<any> {
  const s = ioc(`http://127.0.0.1:${resolveMemoryPort(dir)}`, { reconnection: false, timeout: 5000 });
  try {
    await new Promise<void>((res, rej) => {
      s.once("connect", () => res());
      s.once("connect_error", rej);
    });
    return await s.timeout(5000).emitWithAck(ev, p);
  } finally {
    s.close();
  }
}
/** ws:board의 세션 목록 */
async function boardSessions(dir: string): Promise<{ session_id: string; label: string }[]> {
  return (await wsCall(dir, "ws:board")).sessions;
}

test(
  "session-start: 세션 id 줄·주제 목록 주입, 세션 등록",
  async () => {
    const { dir, mem } = await seeded();
    try {
      await mem.createTopic({ name: "탭 개발", description: "워크스페이스 탭" });
      const ctx = ctxOf(await runHook("session-start.ts", dir, { source: "startup", session_id: "s1", session_title: "탭 설계" }));
      expect(ctx).toContain("이 세션 id: s1");
      expect(ctx).toContain("탭 개발");
      expect(ctx).toContain("배포 게이트를 생략하지 않는다"); // 주제 없으면 코어 전문
      expect((await mem.sessionState("s1")).topic).toBe(null); // 접근 가능
      expect((await boardSessions(dir)).find((x) => x.session_id === "s1")?.label).toBe("탭 설계");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "session-start compact + 주제: 소속 코어 전문, 비소속 코어 #id · area",
  async () => {
    const { dir, mem } = await seeded(); // 코어 #1 (배포 게이트)
    try {
      const other = await mem.add({
        section: "prevent", area: "[린트: 규칙]", rule: "린트 경고를 무시하지 않는다", evidence: "2026-06-13 무시로 장애", confidence: 3,
      });
      const t = await mem.createTopic({ name: "배포 주제" });
      await mem.linkTopic(t, [1]);
      await setTopic(mem, "s1", t);
      const st = await mem.sessionState("s1");
      const ctx = ctxOf(await runHook("session-start.ts", dir, { source: "compact", session_id: "s1" }));
      expect(ctx).toContain("배포 게이트를 생략하지 않는다"); // 소속 — 전문
      expect(ctx).not.toContain("린트 경고를 무시하지 않는다"); // 비소속 — 전문 없음
      expect(ctx).toContain(`#${other} · [린트: 규칙]`);
      expect(ctx).toContain("현재 주제: 배포 주제");
      expect(readDelivered(docDirOf(dir), "s1")).toBe(st.rev); // 이미 받았으므로 첫 메시지에 재주입 안 함
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "session-start fork: 주제 없음 줄",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const ctx = ctxOf(await runHook("session-start.ts", dir, { source: "fork", session_id: "s2" }));
      expect(ctx).toContain("현재 주제 없음");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 대시보드 변경 후 첫 메시지에 변경 블록, 두 번째엔 없음",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      await setTopic(mem, "s1", t); // 대시보드·명령으로 바꾼 것과 같다 (delivered 미기록)
      const run = () =>
        runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "일회성 스크립트에도 테스트가 필요할까?" });
      const first = ctxOf(await run());
      expect(first).toContain("주제 정보가 갱신됨");
      expect(first).toContain("일회성 스크립트 테스트 생략 가능"); // 검색 주입도 그대로
      expect(ctxOf(await run())).not.toContain("주제 정보가 갱신됨");
      // 주제 해제도 한 번만 알린다
      await setTopic(mem, "s1", null);
      expect(ctxOf(await run())).toContain("현재 주제 없음");
      expect(ctxOf(await run())).not.toContain("현재 주제 없음");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 문구 다듬기·짧은 승인은 검색 생략, 같은 세션 재주입 생략(compact 뒤에는 다시)",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const q = "일회성 스크립트에도 테스트가 필요할까?";
      const run = (prompt: string, sid?: string) =>
        runHook("user-prompt-submit.ts", dir, { ...(sid && { session_id: sid }), prompt });
      // 검색 생략: 항목에 걸리는 단어가 있어도 싣지 않는다
      expect(await run("스크립트 문구를 좀 더 자연스럽게 고쳐줘")).toBe("");
      expect(await run("네, 진행")).toBe("");
      // 같은 세션: 첫 메시지에만 싣는다. 다른 세션·세션 id 없는 호출은 영향 없다
      expect(await run(q, "dd1")).toContain("일회성 스크립트 테스트 생략 가능");
      expect(await run(q, "dd1")).toBe("");
      expect(await run(q, "dd2")).toContain("일회성 스크립트 테스트 생략 가능");
      expect(await run(q)).toContain("일회성 스크립트 테스트 생략 가능");
      // 내용이 바뀐 항목은 다시 싣는다
      const id = (await mem.search(["스크립트"]))[0].id;
      await mem.update(id, { evidence: "2026-06-21 다시 확인" });
      expect(await run(q, "dd1")).toContain("2026-06-21 다시 확인");
      expect(await run(q, "dd1")).toBe("");
      // compact: 앞서 실은 항목이 컨텍스트에서 사라졌으므로 다시 싣는다
      await runHook("session-start.ts", dir, { session_id: "dd1", source: "compact" });
      expect(await run(q, "dd1")).toContain("일회성 스크립트 테스트 생략 가능");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 검색할 글이 없어도 세션 등록·변경 전달은 한다",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      await setTopic(mem, "s1", t);
      const ctx = ctxOf(await runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "a" }));
      expect(ctx).toContain("주제 정보가 갱신됨");
      expect((await boardSessions(dir)).some((x) => x.session_id === "s1")).toBe(true);
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 주제 소속 결과가 [주제] 표시로 먼저",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const env = (rule: string) => ({ section: "env", area: "[환경: 지브라]", rule, evidence: "근거" }) as const;
      await mem.add(env("zebra alpha"));
      const b = await mem.add(env("zebra beta"));
      await mem.add(env("zebra gamma"));
      const t = await mem.createTopic({ name: "지브라" });
      await mem.linkTopic(t, [b]);
      await setTopic(mem, "s1", t);
      const ctx = ctxOf(await runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "zebra 관련 질문" }));
      const first = ctx.split(/\r?\n/).find((l) => l.includes("(#"));
      expect(first).toContain("- [주제] (#");
      expect(first).toContain("zebra beta");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "subagent-start: 주제 블록 + agent별 delivered",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      await mem.linkTopic(t, [1]);
      const st = await setTopic(mem, "s1", t);
      const ctx = ctxOf(await runHook("subagent-start.ts", dir, { session_id: "s1", agent_id: "a1", agent_type: "general-purpose" }));
      expect(ctx).toContain("이 세션 id: s1");
      expect(ctx).toContain("현재 주제: 배포 주제");
      expect(ctx).toContain("배포 게이트를 생략하지 않는다"); // 소속 코어 전문
      expect(readDelivered(docDirOf(dir), "s1", "a1")).toBe(st.rev);
      expect(readDelivered(docDirOf(dir), "s1")).toBe(0); // main은 그대로
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "구버전/미기동 서버에서도 코어 주입 유지 (1.5초 이내)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-down-"));
    await assignFreePort(dir); // 포트만 배정 — 서버는 없다
    try {
      const t0 = Date.now();
      const raw = await runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "일회성 스크립트 테스트" });
      expect(raw).toBe("");
      expect(Date.now() - t0).toBeLessThan(3000);
      // subagent-start는 서버가 없어도 규약 + 세션 id 줄은 낸다
      const ctx = ctxOf(await runHook("subagent-start.ts", dir, { session_id: "s1", agent_id: "a1" }));
      expect(ctx).toContain("nunchi_search");
      expect(ctx).toContain("이 세션 id: s1");
    } finally {
      await rmProject(dir);
    }
  },
  30000
);

test(
  "session-start: 세션 id 줄·주제 목록·주제 블록이 붙어도 additionalContext 1만자 미만, 규약·SKILL·ponytail 줄 생존",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-budget-"));
    await assignFreePort(dir);
    const mem = await connectMemory(dir);
    try {
      const ids: number[] = [];
      for (let i = 0; i < 60; i++)
        ids.push(await mem.add({ section: "prevent", area: `[area-${i}]`, rule: "A".repeat(100), evidence: "E".repeat(100), confidence: 3 }));
      let t = 0;
      mkdirSync(join(dir, "src")); // 디스크에 없는 폴더는 첫 저장이 거부된다
      for (let i = 0; i < 20; i++) t = await mem.createTopic({ name: `주제-${i}`, description: "설".repeat(200), folders: ["src"] });
      await mem.linkTopic(t, ids); // 소속 코어는 전문이라 코어 블록이 8k를 채운다
      // 주제 핵심 영역 30개(최대)·긴 area — 주제 블록만으로 2500을 넘는다 (코어는 영역에서 빠지므로 env로)
      const areaIds: number[] = [];
      for (let i = 0; i < 30; i++)
        areaIds.push(await mem.add({ section: "env", area: `[영역-${i}: ${"가".repeat(90)}]`, rule: "r", evidence: "e" }));
      await mem.linkTopic(t, areaIds);
      for (const m of areaIds) for (let k = 0; k < 2; k++) await wsCall(dir, "ws:topic:rate", { topicId: t, memoryId: m, delta: 1 });
      await setTopic(mem, "s1", t);
      expect(readSessionState(docDirOf(dir), "s1")?.topic?.areas.length).toBe(30);
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "ponytail@x": true } }));
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ port: resolveMemoryPort(dir), "policy-priority": "ponytail" }));
      const ctx = ctxOf(await runHook("session-start.ts", dir, { source: "compact", session_id: "s1" }));
      expect(ctx).toContain("현재 주제: 주제-19");
      // 영역 줄을 먼저 줄여 규약 줄이 잘리지 않는다
      expect(ctx).toContain(formatTopicList([]));
      expect(ctx).toMatch(/- 외 \d+개\n/);
      expect(ctx.length).toBeLessThan(10000);
      expect(ctx).toContain("기록 규약 전문(SKILL.md)");
      expect(ctx).toContain("ponytail 활성");
      // subagent-start도 같은 예산
      const sa = ctxOf(await runHook("subagent-start.ts", dir, { session_id: "s1", agent_id: "a1" }));
      expect(sa.length).toBeLessThan(10000);
      expect(sa).toContain("현재 주제: 주제-19");
      expect(sa).toMatch(/- 외 \d+개\n/); // 영역을 줄인 끝 — 줄 중간에서 잘리지 않았다
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  60000
);

test(
  "session-start resume·compact: 주제가 없으면 주제 없음 줄 (startup은 아님), subagent는 주제 없어도 agent delivered 기록",
  async () => {
    const { dir, mem } = await seeded();
    try {
      expect(ctxOf(await runHook("session-start.ts", dir, { source: "resume", session_id: "s3" }))).toContain("현재 주제 없음");
      expect(ctxOf(await runHook("session-start.ts", dir, { source: "compact", session_id: "s3" }))).toContain("현재 주제 없음"); // 요약에 옛 주제가 남을 수 있다
      expect(ctxOf(await runHook("session-start.ts", dir, { source: "startup", session_id: "s3" }))).not.toContain("현재 주제 없음");
      await mem.registerSession({ sessionId: "s4" });
      await runHook("subagent-start.ts", dir, { session_id: "s4", agent_id: "a9" });
      expect(readDelivered(docDirOf(dir), "s4", "a9")).toBe(0); // 파일이 생겼는지는 아래서 확인
      expect(existsSync(join(docDirOf(dir), "sessions", "s4.a9.delivered"))).toBe(true);
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "ws:*에 응답하지 않는 구버전 서버: 훅이 2.5초 안에 끝나고 코어·검색 주입은 그대로",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-old-"));
    const port = await assignFreePort(dir);
    const row = { id: 7, section: "env", area: "[환경: 지브라]", rule: "zebra 규칙", evidence: "근거", confidence: 3 };
    // mem:info·core·search만 답하는 가짜 구버전 서버 — ws:*는 ack를 영영 부르지 않는다
    const srv = new Server();
    srv.on("connection", (sock) =>
      sock.onAny((ev: string, ...args: unknown[]) => {
        const ack = args[args.length - 1] as (r: object) => void;
        if (ev === "mem:info") ack({ ok: true, projectDir: dir });
        else if (ev === "mem:core") ack({ ok: true, rows: [row] });
        else if (ev === "mem:search") ack({ ok: true, rows: [{ ...row, confidence: 1 }] });
      })
    );
    srv.listen(port);
    try {
      const t0 = Date.now();
      const up = ctxOf(await runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "zebra 관련 질문" }));
      expect(Date.now() - t0).toBeLessThan(2500);
      expect(up).toContain("zebra 규칙");
      const t1 = Date.now();
      const ss = ctxOf(await runHook("session-start.ts", dir, { source: "resume", session_id: "s1" }));
      expect(Date.now() - t1).toBeLessThan(2500);
      expect(ss).toContain("zebra 규칙"); // 코어
      expect(ss).toContain("이 세션 id: s1");
      expect(ss).not.toContain("현재 주제 없음"); // 조회 실패면 무효화 줄도 내지 않는다
    } finally {
      await srv.close();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "0.14.0 서버(ws:session에 topics 없음): 검색에 세션 id가 아니라 대표 주제 id를 넘긴다",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-014-"));
    const port = await assignFreePort(dir);
    const searches: Record<string, unknown>[] = [];
    const topic = { id: 3, name: "옛 주제", description: "", folders: [], areas: [] };
    const srv = new Server();
    srv.on("connection", (sock) =>
      sock.onAny((ev: string, ...args: unknown[]) => {
        const ack = args[args.length - 1] as (r: object) => void;
        if (ev === "mem:info") ack({ ok: true, projectDir: dir });
        else if (ev === "ws:session:register") ack({ ok: true, created: false });
        else if (ev === "ws:session") ack({ ok: true, rev: 1, topic, memberIds: [] });
        else if (ev === "mem:search") {
          searches.push(args[0] as Record<string, unknown>);
          ack({ ok: true, rows: [] });
        }
      })
    );
    srv.listen(port);
    try {
      const up = ctxOf(await runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "zebra 관련 질문" }));
      expect(up).toContain("현재 주제: 옛 주제");
      expect(searches.length).toBe(2);
      for (const p of searches) {
        expect(p.topicId).toBe(3);
        expect(p.sessionId).toBeUndefined();
      }
    } finally {
      await srv.close();
      await rmProject(dir);
    }
  },
  30000
);

// ── 워크스페이스 탭: PostToolUse·SessionEnd 훅 ──
test(
  "post-tool-use: rev 변경 시 1회 전달, 메인·서브에이전트 각각",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      await setTopic(mem, "s1", t);
      const run = (extra: object = {}) => runHook("post-tool-use.ts", dir, { session_id: "s1", tool_name: "Read", ...extra });
      const first = JSON.parse(await run());
      expect(first.hookSpecificOutput.hookEventName).toBe("PostToolUse");
      expect(first.hookSpecificOutput.additionalContext).toContain("주제 정보가 갱신됨");
      expect(first.hookSpecificOutput.additionalContext).toContain("현재 주제: 배포 주제");
      expect(await run()).toBe("");
      expect(ctxOf(await run({ agent_id: "a1" }))).toContain("현재 주제: 배포 주제");
      expect(await run({ agent_id: "a1" })).toBe("");
      // 주제 해제도 한 번만
      await setTopic(mem, "s1", null);
      expect(ctxOf(await run())).toContain("현재 주제 없음");
      expect(await run()).toBe("");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "post-tool-use: 서브에이전트의 nunchi_topic set — 호출자 delivered만 맞추고 메인에는 다음 호출에서 전달",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      const { rev } = await setTopic(mem, "s1", t);
      writeDelivered(docDirOf(dir), "s1", null, rev); // MCP가 메인 delivered로 기록한 것과 같다
      const call = { session_id: "s1", agent_id: "a1", tool_name: "mcp__plugin_nunchi_nunchi__nunchi_topic" };
      expect(await runHook("post-tool-use.ts", dir, call)).toBe("");
      expect(readDelivered(docDirOf(dir), "s1", "a1")).toBe(rev);
      // 서브에이전트의 다음 도구 호출은 중복 블록이 없다
      expect(await runHook("post-tool-use.ts", dir, { ...call, tool_name: "Read" })).toBe("");
      // 메인은 한 번만 알게 된다
      const main = { session_id: "s1", tool_name: "Read" };
      expect(ctxOf(await runHook("post-tool-use.ts", dir, main))).toContain("현재 주제: 배포 주제");
      expect(await runHook("post-tool-use.ts", dir, main)).toBe("");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "post-tool-use: 커밋·푸시 직후 기록을 안내한다 — 응답마다 한 번, 서브에이전트와 check-on-commit: false는 제외",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-notice-"));
    const sid = `n${Date.now()}`;
    const use = async (command: string, extra: object = {}) =>
      ctxOf(await runHook("post-tool-use.ts", dir, { session_id: sid, tool_name: "Bash", tool_input: { command }, ...extra }));
    const stop = (extra: object = {}) => runHook("stop-check.ts", dir, { session_id: sid, cwd: dir, ...extra });
    try {
      // 커밋이 아닌 명령과 서브에이전트의 커밋에는 붙지 않고, 이 응답의 안내를 써 버리지도 않는다
      expect(await use("git log --grep commit")).toBe("");
      expect(await use("git commit -m x", { agent_id: "a1" })).toBe("");
      const notice = await use("git add -A && git commit -m x");
      expect(notice).toContain("nunchi_record(section: task)");
      // 커밋만 요청한 응답에서 커밋 절차를 작업 기록으로 남기지 않게 한다
      expect(notice).toContain("단순 커밋·푸시는 제외");
      // 작업 기록이 남으면 종료 점검의 (a)는 뜨지 않으므로 판단 어긋남과 주입 항목도 안내가 함께 묻는다
      expect(notice).toContain("환경 특이사항");
      expect(notice).toContain("자동 주입된 보정 항목");
      // 같은 응답의 다음 커밋·푸시에는 다시 붙지 않는다
      expect(await use("git push origin dev")).toBe("");
      // 응답이 끝나면 다음 커밋에 다시 붙는다 — 점검에 답한 뒤의 종료(stop_hook_active)도 같다
      await stop();
      expect(await use("git push origin dev", { tool_name: "PowerShell" })).toBe(notice);
      await stop({ stop_hook_active: true });
      // 주제가 바뀐 호출과 겹치면 한 출력에 함께 싣는다 (훅의 출력은 JSON 하나다)
      writeSessionState(docDirOf(dir), sid, { rev: 1, topic: { id: 1, name: "배포 주제", description: "", folders: [], areas: [] } });
      const both = await use("git commit -m y");
      expect(both).toContain(notice);
      expect(both).toContain("현재 주제: 배포 주제");
      // 커밋·푸시를 작업 신호로 보지 않는 설정이면 안내하지 않는다
      await stop();
      writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ "check-on-commit": false }));
      expect(await use("git commit -m z")).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000
);

test(
  "user-prompt-submit: 만료 후 되살아난 세션에 주제 해제를 한 번 알린다",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      await mem.registerSession({ sessionId: "s1" });
      await setTopic(mem, "s1", t);
      const run = () => runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt: "일회성 스크립트에도 테스트가 필요할까?" });
      expect(ctxOf(await run())).toContain("현재 주제: 배포 주제");
      // 24시간 비활성으로 만료: last_seen을 과거로 돌리고 ws:board가 만료 처리하게 한다
      const db = new Database(join(docDirOf(dir), "memory.db"));
      db.run(`UPDATE sessions SET last_seen = strftime('%Y-%m-%d %H:%M:%f','now','-25 hours') WHERE session_id = 's1'`);
      db.close();
      expect((await boardSessions(dir)).some((x) => x.session_id === "s1")).toBe(false);
      expect(ctxOf(await run())).toContain("현재 주제 없음");
      expect(ctxOf(await run())).not.toContain("현재 주제 없음");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "post-tool-use: 깨진 상태 파일 → 무출력 exit 0",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-"));
    try {
      const sessions = join(docDirOf(dir), "sessions");
      mkdirSync(sessions, { recursive: true });
      writeFileSync(join(sessions, "s1.json"), "{깨짐");
      expect(await runHook("post-tool-use.ts", dir, { session_id: "s1" })).toBe("");
      writeFileSync(join(sessions, "s1.json"), JSON.stringify({ rev: 1, topic: { name: 5 } })); // 형식 불일치
      expect(await runHook("post-tool-use.ts", dir, { session_id: "s1" })).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000
);

test(
  "session_id 없는 pre/post·서버 미기동 session-end → 무출력, 서버를 띄우지 않는다",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-"));
    await assignFreePort(dir); // 다른 프로젝트 서버 포트와 겹치지 않게
    try {
      expect(await runHook("post-tool-use.ts", dir, { tool_name: "Read" })).toBe("");
      expect(await runHook("session-end.ts", dir, { session_id: "s1" })).toBe("");
      expect(await runHook("session-end.ts", dir, {})).toBe("");
      await expect(connectMemory(dir, { noSpawn: true })).rejects.toThrow();
    } finally {
      await rmProject(dir);
    }
  },
  30000
);

test(
  "session-end: 세션 행·파일 삭제",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const t = await mem.createTopic({ name: "배포 주제" });
      await mem.registerSession({ sessionId: "s1" });
      await setTopic(mem, "s1", t);
      const stateFile = join(docDirOf(dir), "sessions", "s1.json");
      expect(existsSync(stateFile)).toBe(true);
      expect((await boardSessions(dir)).some((x) => x.session_id === "s1")).toBe(true);
      await runHook("session-end.ts", dir, { session_id: "s1" });
      expect((await boardSessions(dir)).some((x) => x.session_id === "s1")).toBe(false);
      expect(existsSync(stateFile)).toBe(false);
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test("build ENTRIES에 신규 훅 포함, hooks.json 등록", async () => {
  const { ENTRIES } = await import("../build.ts");
  for (const f of ["post-tool-use", "session-end"]) expect(ENTRIES).toContain(`hooks/${f}.ts`);
  const hooks = JSON.parse(await Bun.file(new URL("../hooks/hooks.json", import.meta.url)).text()).hooks;
  expect(hooks.PreToolUse).toBeUndefined(); // 작업공간 밖 편집 경고 훅은 없앴다 (스펙 3절 (가))
  expect(hooks.PostToolUse[0].matcher).toBeUndefined();
  expect(hooks.PostToolUse[0].hooks[0].timeout).toBe(5);
  expect(hooks.SessionEnd[0].hooks[0].command).toContain("dist/hooks/session-end.js");
});

test(
  "hooks.json: 훅의 가장 긴 출력도 additionalContextLimit 안에 든다 (Codex는 넘으면 앞뒤만 남긴다)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-limit-"));
    await assignFreePort(dir);
    const mem = await connectMemory(dir);
    const sid = `limit${Date.now()}`;
    try {
      // 글자당 바이트가 가장 많은 한글로 훅의 상한(8,000자)을 넉넉히 넘긴다 — 상한만 올리고 한도를 그대로 두면 실패한다.
      // 한도 7,500토큰 = Claude Code의 훅 출력 상한 1만 자 × 3바이트 ÷ 4
      const ko = (n: number) => "가".repeat(n);
      for (let i = 0; i < 20; i++)
        await mem.add({ section: "prevent", area: `[배포: ${i}]`, rule: ko(500), evidence: ko(200), confidence: 3 });
      for (const section of ["env", "env", "env", "task", "task"] as const)
        await mem.add({ section, area: "[드롭다운: 키보드]", rule: ko(3000), evidence: "2026-12-25 e" });
      writeSessionState(docDirOf(dir), sid, { rev: 1, topic: { id: 1, name: "배포", description: ko(12000), folders: [], areas: [] } });
      writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "ponytail@x": true } }));
      const out = {
        SessionStart: await runHook("session-start.ts", dir, { source: "startup" }),
        UserPromptSubmit: await runHook("user-prompt-submit.ts", dir, { prompt: "드롭다운 고쳐줘" }),
        SubagentStart: await runHook("subagent-start.ts", dir, { agent_type: "x" }),
        PostToolUse: await runHook("post-tool-use.ts", dir, { session_id: sid, tool_name: "Bash", tool_input: { command: "git commit -m x" } }),
      };
      const { hooks } = JSON.parse(await Bun.file(new URL("../hooks/hooks.json", import.meta.url)).text());
      const bad = Object.entries(out).flatMap(([event, raw]) => {
        const tokens = Math.ceil(Buffer.byteLength(ctxOf(raw)) / 4); // Codex가 어림하는 방법
        const limit = hooks[event][0].hooks[0].additionalContextLimit;
        // 기본 한도(2,500)도 넘지 못하는 출력이면 시드가 모자란 것이다
        return tokens > 2500 && tokens <= limit ? [] : [`${event}: ${tokens}토큰, 한도 ${limit}`];
      });
      expect(bad).toEqual([]);
    } finally {
      rmSync(join(tmpdir(), "nunchi", `${sid}.noticed`), { force: true });
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

// ── 주제 계층: 권장 블록·여러 주제 렌더링·기본 주제 ──
const UNATTENDED =
  "사용자가 지켜보지 않는 실행이면 ask를 부르지 않고 1번 기존 주제를 nunchi_topic(set)으로 적용한 뒤 보고에 적는다. 기존 후보가 없으면 주제 없이 진행한다";

test(
  "user-prompt-submit: 첫 작업 요청에 권장 블록, 두 번째에는 없음",
  async () => {
    const { dir, mem } = await seeded();
    try {
      await mem.createTopic({ name: "대시보드", description: "화면" });
      await mem.createTopic({ name: "릴리스" });
      const run = (prompt: string) => runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt });
      const first = ctxOf(await run("대시보드 화면 릴리스 — 일회성 스크립트에도 테스트가 필요할까?"));
      expect(first).toContain("[nunchi] 권장 주제 (기존 2개):\n1. 대시보드 — 화면 (근거: 이름 일치, 설명 일치)\n2. 릴리스 (근거: 이름 일치)\n");
      expect(first).toContain('nunchi_topic(action: "ask", session_id: "s1", names: [위 주제 이름], proposals: [{name, description}])');
      expect(first).toContain("도구가 사용자에게 직접 묻고 고른 주제를 적용한다");
      expect(first).toContain("이후 작업 주제가 크게 바뀌면 nunchi_topic(list)에서 후보를 골라 같은 방식으로 다시 호출한다");
      // 권장 블록은 검색 결과 앞
      expect(first.indexOf("권장 주제")).toBeLessThan(first.indexOf("일회성 스크립트 테스트 생략 가능"));
      expect(ctxOf(await run("대시보드 화면과 릴리스를 다시 본다"))).not.toContain("권장 주제");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 검색 생략 프롬프트는 첫 작업 요청으로 세지 않는다",
  async () => {
    const { dir, mem } = await seeded();
    try {
      await mem.createTopic({ name: "대시보드" });
      const run = (prompt: string) => runHook("user-prompt-submit.ts", dir, { session_id: "s1", prompt });
      expect(ctxOf(await run("네, 진행"))).not.toContain("권장 주제");
      expect(ctxOf(await run("대시보드 버튼 색을 바꾼다"))).toContain("[nunchi] 권장 주제 (기존 1개):\n1. 대시보드 (근거: 이름 일치)");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "user-prompt-submit: 기존 후보 수에 따른 proposals 줄",
  async () => {
    const { dir, mem } = await seeded();
    try {
      for (const name of ["대시보드", "릴리스", "배포"]) await mem.createTopic({ name });
      const run = async (sid: string, prompt: string) => ctxOf(await runHook("user-prompt-submit.ts", dir, { session_id: sid, prompt }));
      const three = await run("s3", "대시보드 릴리스 배포 점검");
      expect(three).toContain("권장 주제 (기존 3개)");
      expect(three).toContain('nunchi_topic(action: "ask", session_id: "s3", names: [위 주제 이름])를 호출한다. proposals 없이 호출한다');
      const two = await run("s2", "대시보드 릴리스 점검");
      expect(two).toContain("권장 주제 (기존 2개)");
      expect(two).toContain("proposals에는 이 요청에 맞는 새 주제를 1개 넣는다(기존 주제와 겹치지 않게)");
      expect(await run("s1", "배포 점검")).toContain("proposals에는 이 요청에 맞는 새 주제를 1–2개 넣는다(기존 주제와 겹치지 않게)");
      const zero = await run("s0", "고양이 사진 정리");
      expect(zero).toContain("[nunchi] 권장 주제: 맞는 기존 주제가 없다");
      expect(zero).not.toContain("1. ");
      expect(zero).toContain('nunchi_topic(action: "ask", session_id: "s0", proposals: [{name, description}])');
      expect(zero).toContain("proposals에는 이 요청에 맞는 새 주제를 1–3개 넣는다(기존 주제와 겹치지 않게)");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  60000
);

test(
  "user-prompt-submit: 권장 블록에 무인 실행 지시 줄이 있다",
  async () => {
    const { dir, mem } = await seeded();
    try {
      await mem.createTopic({ name: "대시보드" });
      const run = async (sid: string, prompt: string) => ctxOf(await runHook("user-prompt-submit.ts", dir, { session_id: sid, prompt }));
      expect(await run("s1", "대시보드 점검")).toContain(UNATTENDED);
      expect(await run("s2", "고양이 사진 정리")).toContain(UNATTENDED); // 후보가 없어도 같은 지시
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "session-start: 권장을 끈 세션의 resume·compact 안내 줄",
  async () => {
    const { dir, mem } = await seeded();
    try {
      const OFF = "[nunchi] 권장 질문 꺼짐 — 주제가 바뀌어도 다시 묻지 않는다";
      const run = async (source: string) => ctxOf(await runHook("session-start.ts", dir, { source, session_id: "s1" }));
      await mem.registerSession({ sessionId: "s1" });
      expect(await run("resume")).not.toContain(OFF);
      await mem.setSessionTopics("s1", { recommendOff: true });
      expect(await run("resume")).toContain(OFF);
      expect(await run("compact")).toContain(OFF);
      expect(await run("startup")).not.toContain(OFF);
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "subagent-start·post-tool-use: 여러 주제 렌더링",
  async () => {
    const { dir, mem } = await seeded(); // 코어 #1 (배포 게이트)
    try {
      const other = await mem.add({
        section: "prevent", area: "[린트: 규칙]", rule: "린트 경고를 무시하지 않는다", evidence: "2026-06-13 무시로 장애", confidence: 3,
      });
      const p = await mem.createTopic({ name: "상위 주제" });
      const c = await mem.createTopic({ name: "하위 주제", parentId: p });
      await mem.linkTopic(p, [1]);
      await mem.registerSession({ sessionId: "s1" });
      await mem.setSessionTopics("s1", { topicIds: [c] });
      const sa = ctxOf(await runHook("subagent-start.ts", dir, { session_id: "s1", agent_id: "a1" }));
      expect(sa).toContain("[nunchi] 적용 중인 주제 (넓은 것 → 좁은 것. 규칙이 충돌하면 좁은 주제를 따른다):\n- 상위 주제\n  - 하위 주제");
      expect(sa).toContain("배포 게이트를 생략하지 않는다"); // 상위 주제의 태그도 활성 — 전문
      expect(sa).toContain(`#${other} · [린트: 규칙]`); // 적용 주제가 있으니 주제 밖 코어는 줄인다
      const post = ctxOf(await runHook("post-tool-use.ts", dir, { session_id: "s1", tool_name: "Read" }));
      expect(post).toContain("[nunchi] 주제 정보가 갱신됨\n[nunchi] 적용 중인 주제");
      expect(post).toContain("- 상위 주제\n  - 하위 주제");
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);

test(
  "post-tool-use: 구버전 서버가 쓴 상태 파일(topics 없음)은 대표 주제 하나로 보인다",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-hook-"));
    try {
      const sessions = join(docDirOf(dir), "sessions");
      mkdirSync(sessions, { recursive: true });
      const topic = { id: 3, name: "옛 주제", description: "구버전", folders: ["src"], areas: [{ id: 9, area: "[옛: 영역]" }] };
      writeFileSync(join(sessions, "s1.json"), JSON.stringify({ rev: 1, topic }));
      const ctx = ctxOf(await runHook("post-tool-use.ts", dir, { session_id: "s1", tool_name: "Read" }));
      expect(ctx).toContain("[nunchi] 현재 주제: 옛 주제 — 구버전\n참조 폴더: src");
      expect(ctx).toContain("- #9 [옛: 영역]");
      expect(ctx).not.toContain("적용 중인 주제");
      writeFileSync(join(sessions, "s1.json"), JSON.stringify({ rev: 2, topic: null }));
      expect(ctxOf(await runHook("post-tool-use.ts", dir, { session_id: "s1", tool_name: "Read" }))).toContain("현재 주제 없음");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000
);

test(
  "기본 주제만 활성인 세션: session-start(resume)·subagent-start가 주제 블록에 (기본)을 싣고 코어는 전문이다",
  async () => {
    const { dir, mem } = await seeded(); // 코어 #1 (배포 게이트)
    try {
      await mem.add({
        section: "prevent", area: "[린트: 규칙]", rule: "린트 경고를 무시하지 않는다", evidence: "2026-06-13 무시로 장애", confidence: 3,
      });
      const d = await mem.createTopic({ name: "기본 주제" });
      await mem.linkTopic(d, [1]);
      await wsCall(dir, "ws:topic:update", { id: d, isDefault: true });
      await mem.registerSession({ sessionId: "s1" });
      for (const ctx of [
        ctxOf(await runHook("session-start.ts", dir, { source: "resume", session_id: "s1" })),
        ctxOf(await runHook("subagent-start.ts", dir, { session_id: "s1", agent_id: "a1" })),
      ]) {
        expect(ctx).toContain("[nunchi] 현재 주제: 기본 주제 (기본)");
        expect(ctx).not.toContain("현재 주제 없음");
        expect(ctx).toContain("배포 게이트를 생략하지 않는다");
        expect(ctx).toContain("린트 경고를 무시하지 않는다"); // 기본 주제만으로는 코어를 줄이지 않는다
        expect(ctx).not.toContain("주제 밖");
      }
    } finally {
      await mem.shutdown();
      await rmProject(dir);
    }
  },
  30000
);
