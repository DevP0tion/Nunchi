// bun test tests/mcp.test.ts
// MCP 핸드셰이크 + tools/list 스모크. stdio는 개행 구분 JSON-RPC.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { io as ioc } from "socket.io-client";
import { DEFAULTS, loadConfig, resolveDocDir } from "../hooks/config.ts";
import { assignFreePort, connectMemory, type MemoryClient } from "../memory/client.ts";
import { resolveMemoryPort } from "../memory/memory-config.ts";
import { readDelivered } from "../memory/session-state.ts";
import { rmProject } from "./helpers.ts";

const SERVER = fileURLToPath(new URL("../mcp/server.ts", import.meta.url));

test(
  "MCP tools/call: nunchi_record(section:task) 성공, task 대상 reverse는 isError",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-mcp2-"));
    await assignFreePort(dir); // 빈 포트 배정 — 실행 중인 프로젝트 서버와의 포트 충돌 방지
    const proc = Bun.spawn(["bun", SERVER], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    const reader = proc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const responses = new Map<number, { result?: { isError?: boolean; content: { text: string }[] } }>();
    const pump = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          try { const msg = JSON.parse(line); if (msg.id != null) responses.set(msg.id, msg); } catch { /* 불완전 */ }
        }
      }
    })().catch(() => {});
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + "\n");
    const waitFor = async (id: number) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const r = responses.get(id);
        if (r) return r;
        await new Promise((res) => setTimeout(res, 20));
      }
      throw new Error(`timeout waiting for id ${id}`);
    };
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" },
      }});
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await proc.stdin.flush();
      await waitFor(1);
      // nunchi_record with section: task → 성공
      send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nunchi_record", arguments: {
        section: "task", area: "[리팩토링: 스토어]", rule: "접근: 테스트 먼저 / 주의: CHECK 재구축", evidence: "2026-07-09 완료",
      }}});
      await proc.stdin.flush();
      const rec = await waitFor(2);
      expect(rec.result?.isError).toBeFalsy();
      const recId = JSON.parse(rec.result!.content[0].text).id as number;
      expect(typeof recId).toBe("number");
      // 종료 점검 훅(stop-check의 scan)이 이 앞부분으로 작업 기록 id를 기억한다 — 이 세션이 만든 기록의 갱신도 작업 기록으로 센다
      expect(rec.result!.content[0].text).toStartWith(`{"id":${recId},"section":"task"`);
      // task 대상 reverse → 권장(level) 전용이라 isError로 거부
      send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nunchi_update", arguments: {
        id: recId, action: "reverse", evidence: "2026-07-09 x",
      }}});
      await proc.stdin.flush();
      const rev = await waitFor(3);
      expect(rev.result?.isError).toBe(true);
      expect(rev.result!.content[0].text).toContain("권장(강도) 전용");
      // 필드 길이 상한 — 상한 초과 기록은 거부 (훅 주입 크기를 기록 시점에 묶는다)
      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nunchi_record", arguments: {
        section: "env", area: "[a]", rule: "r", evidence: "2026-10-06 " + "x".repeat(200),
      }}});
      await proc.stdin.flush();
      const long = (await waitFor(4)) as { result?: { isError?: boolean }; error?: unknown };
      expect(long.result?.isError || long.error).toBeTruthy();
    } finally {
      proc.kill();
      await pump;
      await rmProject(dir); // mcp가 스폰한 memory server가 DB를 잠그므로 종료 후 삭제
    }
  },
  25000
);

test(
  "MCP v0.13: observe 기록 → promote 승격 → tree 조회 → link, 일반 항목 promote는 isError",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-mcp4-"));
    await assignFreePort(dir);
    const proc = Bun.spawn(["bun", SERVER], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    const reader = proc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const responses = new Map<number, { result?: { isError?: boolean; content: { text: string }[] } }>();
    const pump = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          try { const msg = JSON.parse(line); if (msg.id != null) responses.set(msg.id, msg); } catch { /* 불완전 */ }
        }
      }
    })().catch(() => {});
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + "\n");
    const waitFor = async (id: number) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const r = responses.get(id);
        if (r) return r;
        await new Promise((res) => setTimeout(res, 20));
      }
      throw new Error(`timeout waiting for id ${id}`);
    };
    const call = async (id: number, name: string, args: object) => {
      send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      await proc.stdin.flush();
      return waitFor(id);
    };
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" },
      }});
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await proc.stdin.flush();
      await waitFor(1);
      // 1) 관찰 기록
      const o = await call(2, "nunchi_record", {
        section: "observe", area: "[ship: 의심]", rule: "PR 과잉 의심", evidence: "2026-07-24 의심",
      });
      expect(o.result?.isError).toBeFalsy();
      const oId = JSON.parse(o.result!.content[0].text).id as number;
      // 2) 승격
      const pr = await call(3, "nunchi_update", {
        id: oId, action: "promote", section: "recommend",
        area: "[ship: 배포 절차]", rule: "PR 단계 생략 가능", evidence: "2026-07-24 반복 관찰",
      });
      expect(pr.result?.isError).toBeFalsy();
      const prId = JSON.parse(pr.result!.content[0].text).id as number;
      // 3) 트리 조회 — 승격 계보에 관찰 포함
      const tr = await call(4, "nunchi_list", { tree: prId });
      expect(tr.result?.isError).toBeFalsy();
      const tree = JSON.parse(tr.result!.content[0].text).tree;
      expect(tree.sources.map((e: { id: number }) => e.id)).toEqual([oId]);
      // 4) 자유 참조 링크
      const env = await call(5, "nunchi_record", {
        section: "env", area: "[윈도우: 인코딩]", rule: "BOM 주의", evidence: "2026-07-24 e",
      });
      const envId = JSON.parse(env.result!.content[0].text).id as number;
      const lk = await call(6, "nunchi_update", { id: prId, action: "link", refs: [envId] });
      expect(lk.result?.isError).toBeFalsy();
      // 5) 일반 항목 promote → isError
      const bad = await call(7, "nunchi_update", {
        id: prId, action: "promote", section: "prevent", area: "[x]", rule: "r", evidence: "e",
      });
      expect(bad.result?.isError).toBe(true);
      // 6) v0.13.5 권장(recommend) kind — method 기록·검색, method reverse 거부
      const m = await call(8, "nunchi_record", {
        section: "recommend", kind: "method", area: "[리뷰: 요청]", rule: "리뷰 요청 먼저", evidence: "2026-11-05 사용자가 좋다고 함",
      });
      expect(m.result?.isError).toBeFalsy();
      const mId = JSON.parse(m.result!.content[0].text).id as number;
      const sr = await call(9, "nunchi_search", { queries: ["리뷰 요청"] });
      expect(JSON.parse(sr.result!.content[0].text).rows[0]).toMatchObject({ id: mId, kind: "method" });
      const mr = await call(10, "nunchi_update", { id: mId, action: "reverse", evidence: "2026-11-05 x" });
      expect(mr.result?.isError).toBe(true);
      expect(mr.result!.content[0].text).toContain("방법 기록(method)은 edit·remove");
      // 신뢰도는 confirm으로만 오른다 — edit에 confidence를 넘겨도 바뀌지 않는다
      const ce = await call(12, "nunchi_update", { id: envId, action: "edit", confidence: 9, rule: "BOM 주의 (PowerShell 5.1)" });
      const after = JSON.parse((await call(13, "nunchi_list", { ids: [envId] })).result!.content[0].text).rows[0];
      expect([ce.result?.isError ?? false, after.confidence, after.rule]).toEqual([false, 1, "BOM 주의 (PowerShell 5.1)"]);
      // 7) 기록 응답의 유사 후보 → 흡수 승격 (스펙 2026-12-10-similar-candidates-lineage)
      const so = JSON.parse((await call(20, "nunchi_record", {
        section: "observe", area: "[환경: Bash 도구 heredoc 안 문자열]", rule: "백슬래시가 줄어드는 듯", evidence: "2026-12-10 의심",
      })).result!.content[0].text);
      expect(["similar" in so, "next" in so]).toEqual([false, false]); // 후보가 없으면 키 자체가 없다
      const seText = (await call(21, "nunchi_record", {
        section: "env", area: "[Bash 도구: heredoc 스크립트의 백슬래시]", rule: "Write 도구로 만든다", evidence: "2026-12-10 확인",
      })).result!.content[0].text;
      const se = JSON.parse(seText);
      expect(se.similar.map((e: { id: number }) => e.id)).toEqual([so.id]); // 기본 검색이 빼는 관찰도 후보에 나온다
      expect(["evidence" in se.similar[0], typeof se.next]).toEqual([false, "string"]);
      // 종료 점검 훅(stop-check의 scan)이 도구 결과에서 `"id":N,"section":"task"`를 찾는다 — 필드가 id, section 순으로 시작해야 한다
      expect(seText).toStartWith(`{"id":${se.id},"section":"env","similar":[{"id":${so.id},"section":"observe"`);
      const into = await call(22, "nunchi_update", { id: so.id, action: "promote", into: se.id });
      expect(JSON.parse(into.result!.content[0].text)).toEqual({ updated: true });
      const intoTree = JSON.parse((await call(23, "nunchi_list", { tree: se.id })).result!.content[0].text).tree;
      expect(intoTree.sources.map((e: { id: number }) => e.id)).toEqual([so.id]);
      // 관찰이 아닌 항목은 흡수할 수 없다
      expect((await call(24, "nunchi_update", { id: se.id, action: "promote", into: prId })).result?.isError).toBe(true);
      // 도구 스키마: section enum에 옛 이름(forgive·punish) 없음·recommend·prevent 있음, 설명에도 옛 이름이 남지 않는다
      send({ jsonrpc: "2.0", id: 11, method: "tools/list" });
      await proc.stdin.flush();
      const tl = JSON.stringify(await waitFor(11));
      expect(tl).toContain('"recommend"');
      expect(tl).toContain('"prevent"');
      expect(tl).not.toContain('"forgive"');
      expect(tl).not.toMatch(/punish|벌주는/);
    } finally {
      proc.kill();
      await pump;
      await rmProject(dir);
    }
  },
  25000
);

test(
  "MCP nunchi_topic: create → set 결과에 주제 블록, delivered 기록, list ids 조회",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-mcp5-"));
    await assignFreePort(dir);
    const proc = Bun.spawn(["bun", SERVER], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    const reader = proc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const responses = new Map<number, { result?: { isError?: boolean; content: { text: string }[] } }>();
    const pump = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          try { const msg = JSON.parse(line); if (msg.id != null) responses.set(msg.id, msg); } catch { /* 불완전 */ }
        }
      }
    })().catch(() => {});
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + "\n");
    const waitFor = async (id: number) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const r = responses.get(id);
        if (r) return r;
        await new Promise((res) => setTimeout(res, 20));
      }
      throw new Error(`timeout waiting for id ${id}`);
    };
    let n = 1;
    const call = async (name: string, args: object) => {
      const id = ++n;
      send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      await proc.stdin.flush();
      return waitFor(id);
    };
    const text = (r: { result?: { content: { text: string }[] } }) => r.result!.content[0].text;
    let mem: MemoryClient | null = null;
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" },
      }});
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await proc.stdin.flush();
      await waitFor(1);
      mkdirSync(join(dir, "src")); // 디스크에 없는 폴더는 첫 저장이 거부된다
      const cr = await call("nunchi_topic", { action: "create", name: "UI", description: "화면 작업", folders: ["src/"], session_id: "s1" });
      expect(cr.result?.isError).toBeFalsy();
      const topicId = JSON.parse(text(cr)).id as number;
      const rec = await call("nunchi_record", {
        section: "env", area: "[UI: 렌더링]", rule: "컴포넌트는 순수하게", evidence: "2026-11-06 확인",
      });
      const memId = JSON.parse(text(rec)).id as number;
      const lk = await call("nunchi_topic", { action: "link", name: "UI", memory_ids: [memId] });
      expect(JSON.parse(text(lk)).count).toBe(1);
      const ls = await call("nunchi_topic", { action: "list" });
      expect(JSON.parse(text(ls)).topics[0]).toMatchObject({ id: topicId, name: "UI", memberCount: 1 });
      // set은 등록된 세션만 — SessionStart 훅이 하는 등록을 대신한다 (MCP가 띄운 서버에 접속)
      const ghost = await call("nunchi_topic", { action: "set", session_id: "ghost", name: "UI" });
      expect(ghost.result?.isError).toBe(true);
      expect(text(ghost)).toContain("세션 없음");
      mem = await connectMemory(dir, { noSpawn: true });
      await mem.registerSession({ sessionId: "s1" });
      const docDir = resolveDocDir(dir, loadConfig(dir));
      const set = await call("nunchi_topic", { action: "set", session_id: "s1", name: "UI" });
      expect(set.result?.isError).toBeFalsy();
      expect(text(set)).toContain("현재 주제: UI");
      expect(text(set)).toContain("src/");
      expect(readDelivered(docDir, "s1")).toBe((await mem.sessionState("s1")).rev); // 전달한 rev 그대로
      // topic_id 경로
      const byId = await call("nunchi_topic", { action: "set", session_id: "s1", topic_id: topicId });
      expect(text(byId)).toContain("현재 주제: UI");
      const noId = await call("nunchi_topic", { action: "set", session_id: "s1", topic_id: 999 });
      expect(noId.result?.isError).toBe(true);
      expect(text(noId)).toContain("주제 없음: 999");
      // 세션 주제로 link 대상 해석 (topic_id·name 생략)
      const ulk = await call("nunchi_topic", { action: "unlink", session_id: "s1", memory_ids: [memId] });
      expect(JSON.parse(text(ulk)).count).toBe(1);
      const lst = await call("nunchi_list", { ids: [memId] });
      expect(JSON.parse(text(lst)).rows.length).toBe(1);
      // 없는 이름·세션 id 누락은 isError
      const miss = await call("nunchi_topic", { action: "set", session_id: "s1", name: "없는주제" });
      expect(miss.result?.isError).toBe(true);
      expect(text(miss)).toContain("주제 없음");
      expect((await call("nunchi_topic", { action: "set", name: "UI" })).result?.isError).toBe(true);
      // clear → TOPIC_CLEARED
      const clr = await call("nunchi_topic", { action: "clear", session_id: "s1" });
      expect(text(clr)).toContain("현재 주제 없음");
      const cleared = await mem.sessionState("s1");
      expect(cleared.topic).toBe(null);
      expect(readDelivered(docDir, "s1")).toBe(cleared.rev);
      // 세션 주제 대체 경로 — 주제가 없으면 sid가 아니라 세션 주제 없음으로 안내
      const lk2 = await call("nunchi_topic", { action: "link", session_id: "s1", memory_ids: [memId] });
      expect(lk2.result?.isError).toBe(true);
      expect(text(lk2)).toBe("세션에 주제가 없음");
      send({ jsonrpc: "2.0", id: 99, method: "tools/list" });
      await proc.stdin.flush();
      expect(JSON.stringify(await waitFor(99))).toContain('"nunchi_topic"');
    } finally {
      mem?.close();
      proc.kill();
      await pump;
      await rmProject(dir);
    }
  },
  30000
);

test(
  // 이슈 #1 회귀: memory server 재시작 후 죽은 캐시 소켓을 영구 재사용하던 문제.
  // 구코드는 재호출이 영구 timeout, 신규 코드는 connected 확인 → 재연결/재스폰으로 복구.
  "MCP: memory server 종료 후에도 도구 호출이 재연결로 복구된다",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-mcp3-"));
    await assignFreePort(dir);
    // 테스트가 memory server 수명을 직접 통제 — MCP는 떠 있는 이 서버에 붙어 캐시한다
    const srv = await connectMemory(dir);
    const proc = Bun.spawn(["bun", SERVER], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, NUNCHI_NO_WINDOW: "1" },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    const reader = proc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const responses = new Map<number, { result?: { isError?: boolean } }>();
    const pump = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          try { const m = JSON.parse(line); if (m.id != null) responses.set(m.id, m); } catch { /* 불완전 */ }
        }
      }
    })().catch(() => {});
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + "\n");
    const waitFor = async (id: number) => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const r = responses.get(id);
        if (r) return r;
        await new Promise((res) => setTimeout(res, 20));
      }
      throw new Error(`timeout waiting for id ${id}`);
    };
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" },
      }});
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      await proc.stdin.flush();
      await waitFor(1);
      // 1) 첫 호출 → MCP가 떠 있는 서버에 연결·캐시
      send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nunchi_list", arguments: {} }});
      await proc.stdin.flush();
      expect((await waitFor(2)).result?.isError).toBeFalsy();
      // 2) 서버 종료 → MCP의 캐시 소켓이 죽는다
      await srv.shutdown();
      // 3) 재호출 → 신규 코드는 재연결(+재스폰)으로 복구. connected 감지 타이밍 레이스 대비
      //    최대 3회 재시도 — 구코드는 몇 번을 해도 죽은 캐시라 영구 실패한다.
      let recovered = false;
      for (let id = 3; id <= 5 && !recovered; id++) {
        send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "nunchi_list", arguments: {} }});
        await proc.stdin.flush();
        recovered = !(await waitFor(id)).result?.isError;
      }
      expect(recovered).toBe(true);
    } finally {
      proc.kill();
      await pump;
      try { srv.close(); } catch { /* 이미 종료 */ }
      await rmProject(dir); // MCP가 재스폰한 서버가 DB를 잠그므로 rmProject가 정리
    }
  },
  40000
);

test(
  "MCP: initialize → tools/list에 도구 5종",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-mcp-"));
    const proc = Bun.spawn(["bun", SERVER], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-03-26", capabilities: {},
      clientInfo: { name: "test", version: "0" },
    }});
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    await proc.stdin.flush();

    const names: string[] = [];
    const reader = proc.stdout.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !names.length) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      for (const line of buf.split("\n")) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 2) names.push(...msg.result.tools.map((t: { name: string }) => t.name));
        } catch { /* 불완전한 줄 */ }
      }
    }
    proc.kill();
    expect(names.sort()).toEqual(["nunchi_list", "nunchi_record", "nunchi_search", "nunchi_topic", "nunchi_update"]);
    rmSync(dir, { recursive: true, force: true });
  },
  20000
);

test(
  "MCP: 클라이언트가 stdin을 닫으면 memory 소켓이 열려 있어도 종료 (고아 프로세스 방지)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-mcp-exit-"));
    await assignFreePort(dir);
    const proc = Bun.spawn(["bun", SERVER], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      stdin: "pipe", stdout: "pipe", stderr: "ignore",
    });
    const reader = proc.stdout.getReader();
    let buf = "";
    const until = async (s: string) => {
      while (!buf.includes(s)) buf += new TextDecoder().decode((await reader.read()).value);
    };
    const send = (msg: object) => proc.stdin.write(JSON.stringify(msg) + "\n");
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
        protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" },
      }});
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      // 도구 1회 호출 — memory server 소켓이 열린다 (이벤트 루프를 붙잡는 원인)
      send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nunchi_list", arguments: {} } });
      await proc.stdin.flush();
      await until('"id":2');
      proc.stdin.end();
      const exited = await Promise.race([
        proc.exited.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), 3000)),
      ]);
      expect(exited).toBe(true);
    } finally {
      proc.kill();
      await rmProject(dir);
    }
  },
  25000
);

// ── 주제 계층·태그·권장 질문 (0.15.0) ──
type Res = { result?: { isError?: boolean; content: { text: string }[] }; error?: unknown };
type Req = { id: number; method: string; params: any };
/** MCP 서버를 stdio로 띄워 fn을 실행한다. 서버가 보낸 요청(elicitation/create)은 onRequest가 답한다 —
 *  돌려준 값이 result가 되고({ error }면 오류 응답), undefined면 답하지 않는다(시간 초과 재현).
 *  mem은 MCP가 띄운 memory server에 붙은 클라이언트 */
async function withMcp(
  fn: (c: {
    dir: string; mem: MemoryClient; requests: Req[];
    call: (name: string, args: object) => Promise<Res>; text: (r: Res) => string; json: (r: Res) => any;
  }) => Promise<void>,
  o: { capabilities?: object; env?: Record<string, string>; onRequest?: (r: Req) => object | undefined } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), "nunchi-mcpt-"));
  await assignFreePort(dir);
  const proc = Bun.spawn(["bun", SERVER], {
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...o.env },
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  const reader = proc.stdout.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const responses = new Map<number, Res>();
  const requests: Req[] = [];
  const send = async (msg: object) => {
    proc.stdin.write(JSON.stringify(msg) + "\n");
    await proc.stdin.flush();
  };
  const pump = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value);
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; /* 불완전 */ }
        // 서버가 보낸 요청은 응답과 id 공간이 다르다 — method로 먼저 가른다
        if (msg.method) {
          if (msg.id == null) continue;
          requests.push(msg);
          const result = o.onRequest?.(msg);
          if (result) void send({ jsonrpc: "2.0", id: msg.id, ...("error" in result ? result : { result }) });
        } else if (msg.id != null) responses.set(msg.id, msg);
      }
    }
  })().catch(() => {});
  const waitFor = async (id: number) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const r = responses.get(id);
      if (r) return r;
      await new Promise((res) => setTimeout(res, 20));
    }
    throw new Error(`timeout waiting for id ${id}`);
  };
  let n = 1;
  const call = async (name: string, args: object) => {
    const id = ++n;
    await send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    return waitFor(id);
  };
  const text = (r: Res) => r.result!.content[0]!.text;
  let mem: MemoryClient | null = null;
  try {
    await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-06-18", capabilities: o.capabilities ?? {}, clientInfo: { name: "t", version: "0" },
    }});
    await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    await waitFor(1);
    await call("nunchi_list", {}); // MCP가 memory server를 띄우게 한다
    mem = await connectMemory(dir, { noSpawn: true });
    await fn({ dir, mem, requests, call, text, json: (r) => JSON.parse(text(r)) });
  } finally {
    mem?.close();
    proc.kill();
    await pump;
    await rmProject(dir);
  }
}

// ── 플러그인 설정 (userConfig) ──
const MANIFEST = JSON.parse(readFileSync(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8"));
/** Claude Code가 MCP 서버에 넘기는 값 — 훅과 달리 CLAUDE_PLUGIN_OPTION_*를 넘기지 않고, 매니페스트 env의 참조만 바꿔 넣는다.
 *  정하지 않은 항목은 매니페스트의 default, 그것도 없으면 빈 문자열이 된다 (2.1.187~2.1.357을 실행해 확인) */
const mcpEnv = (options: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries<string>(MANIFEST.mcpServers.nunchi.env ?? {}).map(([k, v]) =>
    [k, v.replace(/\$\{user_config\.(\w+)\}/g, (_, o) => options[o] ?? MANIFEST.userConfig[o].default ?? "")]));

test("플러그인 설정: 항목마다 MCP에 넘기고, 아무것도 정하지 않으면 기본값 그대로다", () => {
  expect(MANIFEST.mcpServers.nunchi.env).toEqual(Object.fromEntries(
    Object.keys(MANIFEST.userConfig).map((k) => [`CLAUDE_PLUGIN_OPTION_${k.toUpperCase()}`, `\${user_config.${k}}`])
  ));
  const env = mcpEnv({});
  Object.assign(process.env, env);
  try {
    expect(loadConfig(join(tmpdir(), "nunchi-no-project"))).toEqual(DEFAULTS);
  } finally {
    for (const k of Object.keys(env)) delete process.env[k];
  }
});

test("플러그인 설정: MCP가 훅과 같은 폴더의 DB를 쓰고, 정하지 않은 항목은 대시보드에 기본값으로 나온다", async () => {
  await withMcp(async ({ dir }) => {
    expect(existsSync(join(dir, ".claude", "custom", "memory.db"))).toBe(true);
    expect(existsSync(join(dir, ".claude", "nunchi"))).toBe(false); // 값을 못 받으면 여기에 따로 기록한다
    const raw = ioc(`http://127.0.0.1:${resolveMemoryPort(dir)}`, { reconnection: false });
    try {
      const { source } = await raw.timeout(5000).emitWithAck("cfg:get");
      expect(source).toMatchObject({ port: "project", path: "env", "auto-start": "default", "external-address": "default", "policy-priority": "default" });
    } finally {
      raw.close();
    }
  }, { env: mcpEnv({ path: ".claude/custom" }) }); // .claude 안에 둔다 — rmProject가 nunchi.json(포트)을 먼저 지우면 서버를 끄지 못한다
}, 25000);

test("nunchi_record: topics·없는 이름·new_topics", async () => {
  await withMcp(async ({ call, text, json }) => {
    await call("nunchi_topic", { action: "create", name: "배포 절차" });
    const rec = { section: "env", area: "[배포: 캐시]", rule: "캐시를 비운다", evidence: "2026-12-13 확인" };
    const miss = await call("nunchi_record", { ...rec, topics: ["배포"] });
    expect(miss.result?.isError).toBe(true);
    expect(text(miss)).toContain("없는 주제: 배포 (비슷한 주제: 배포 절차 · 전체 1개)");
    const hit = json(await call("nunchi_record", { ...rec, topics: ["배포 절차"] }));
    expect(Object.keys(hit)[0]).toBe("id");
    expect(hit.tagged).toEqual(["배포 절차"]);
    const made = json(await call("nunchi_record", { ...rec, rule: "새 규칙", topics: ["새것"], new_topics: true }));
    expect(made.tagged).toEqual(["새것"]);
    const names = json(await call("nunchi_topic", { action: "list" })).topics.map((t: any) => t.name);
    expect(names).toEqual(["배포 절차", "새것"]);
  });
}, 30000);

test("nunchi_record: 태그 없음 안내", async () => {
  await withMcp(async ({ mem, call, json }) => {
    await call("nunchi_topic", { action: "create", name: "UI" });
    await mem.registerSession({ sessionId: "s1" });
    await call("nunchi_topic", { action: "set", session_id: "s1", name: "UI" });
    const rec = { section: "env", area: "[UI: 렌더링]", rule: "순수하게", evidence: "2026-12-13 확인", session_id: "s1" };
    expect(json(await call("nunchi_record", rec)).note)
      .toBe("태그 없음 — 적용 중인 주제: UI. 맞는 것이 있으면 nunchi_topic(link)로 붙인다");
    const tagged = json(await call("nunchi_record", { ...rec, rule: "다른 규칙", topics: ["UI"] }));
    expect(tagged.note).toBeUndefined();
    expect(json(await call("nunchi_record", { ...rec, rule: "세 번째", session_id: "s2" })).note).toBeUndefined(); // 활성 주제 없음
  });
}, 30000);

test("nunchi_topic: create에 parent·folders가 오면 session_id 필수", async () => {
  await withMcp(async ({ dir, call, text, json }) => {
    mkdirSync(join(dir, "src"));
    await call("nunchi_topic", { action: "create", name: "상위", folders: ["src"], session_id: "s1" });
    for (const args of [{ name: "하위", parent: "상위" }, { name: "F", folders: ["src"] }]) {
      const r = await call("nunchi_topic", { action: "create", ...args });
      expect(r.result?.isError).toBe(true);
      expect(text(r)).toContain("session_id");
    }
    expect(text(await call("nunchi_topic", { action: "create", name: "X", parent: "없음", session_id: "s1" })))
      .toContain("상위 주제 없음: 없음");
    const sub = { action: "create", name: "하위", parent: "상위", folders: ["docs"], session_id: "s1" };
    const warn = await call("nunchi_topic", sub); // 디스크에 없고 상위 폴더 밖 — 첫 시도는 거부
    expect(warn.result?.isError).toBe(true);
    expect(text(warn)).toContain("폴더 어긋남");
    expect((await call("nunchi_topic", sub)).result?.isError).toBeFalsy();
    const list = json(await call("nunchi_topic", { action: "list" })).topics;
    expect(list[1]).toMatchObject({ name: "하위", parent: "상위", depth: 2, missing: ["docs"], outside: ["docs"] });
    expect(list[0]).toMatchObject({ name: "상위", parent: null, depth: 1, missing: [], outside: [] });
    expect("default" in list[0]).toBe(false);
    // 기본 주제는 대시보드에서만 지정한다 — list에는 default: true로 보인다
    const raw = ioc(`http://127.0.0.1:${resolveMemoryPort(dir)}`, { reconnection: false });
    try {
      await raw.timeout(5000).emitWithAck("ws:topic:update", { id: list[0].id, isDefault: true });
    } finally {
      raw.close();
    }
    expect(json(await call("nunchi_topic", { action: "list" })).topics[0].default).toBe(true);
  });
}, 30000);

test("nunchi_topic: set names·add, clear name, recommend", async () => {
  await withMcp(async ({ dir, mem, call, text }) => {
    for (const name of ["A", "B", "C"]) await call("nunchi_topic", { action: "create", name });
    await mem.registerSession({ sessionId: "s1" });
    const applied = async () => (await mem.sessionState("s1")).topics!.filter((t) => t.applied).map((t) => t.name);
    const set = await call("nunchi_topic", { action: "set", session_id: "s1", names: ["A", "B"] });
    expect(text(set)).toContain("적용 중인 주제 (넓은 것 → 좁은 것"); // 여러 주제 형식
    expect(text(set)).toContain("- A\n- B");
    expect(await applied()).toEqual(["A", "B"]);
    expect(readDelivered(resolveDocDir(dir, loadConfig(dir)), "s1")).toBe((await mem.sessionState("s1")).rev);
    await call("nunchi_topic", { action: "set", session_id: "s1", name: "C", add: true });
    expect(await applied()).toEqual(["A", "B", "C"]);
    await call("nunchi_topic", { action: "set", session_id: "s1", names: ["A"], add: true }); // 이미 적용된 것은 그대로
    expect(await applied()).toEqual(["A", "B", "C"]);
    await call("nunchi_topic", { action: "clear", session_id: "s1", name: "A" });
    expect(await applied()).toEqual(["B", "C"]);
    await call("nunchi_topic", { action: "set", session_id: "s1", recommend: false }); // 단독 — 주제는 그대로
    expect(await mem.sessionState("s1")).toMatchObject({ recommendOff: true });
    expect(await applied()).toEqual(["B", "C"]);
    await call("nunchi_topic", { action: "set", session_id: "s1", recommend: true });
    expect(await mem.sessionState("s1")).toMatchObject({ recommendOff: false });
    expect(await applied()).toEqual(["B", "C"]);
    const miss = await call("nunchi_topic", { action: "set", session_id: "s1", names: ["B", "없음"] });
    expect(miss.result?.isError).toBe(true);
    expect(text(miss)).toContain("주제 없음: 없음");
    expect(await applied()).toEqual(["B", "C"]);
    // clear는 recommend가 함께 와도 전부 해제한다
    expect(text(await call("nunchi_topic", { action: "clear", session_id: "s1", recommend: false }))).toContain("현재 주제 없음");
    expect(await applied()).toEqual([]);
    expect(await mem.sessionState("s1")).toMatchObject({ recommendOff: true });
  });
}, 30000);

test("set·clear 응답은 활성 주제 전체를 보인다 (하위 주제 하나로 교체·기본 주제가 있는 전부 해제)", async () => {
  await withMcp(async ({ dir, mem, call, text }) => {
    await mem.registerSession({ sessionId: "s1" });
    await call("nunchi_topic", { action: "create", name: "상위" });
    await call("nunchi_topic", { action: "create", name: "하위", parent: "상위", session_id: "s1" });
    // 주제 하나로 교체(구버전 서버도 받는 기존 호출)도 상속으로 활성인 상위를 함께 보인다
    expect(text(await call("nunchi_topic", { action: "set", session_id: "s1", name: "하위" }))).toContain("- 상위\n  - 하위");
    const raw = ioc(`http://127.0.0.1:${resolveMemoryPort(dir)}`, { reconnection: false });
    try {
      await raw.timeout(5000).emitWithAck("ws:topic:update", { id: (await mem.topicByName("상위"))!.id, isDefault: true });
    } finally {
      raw.close();
    }
    // 기본 주제는 clear로 빠지지 않는다 — 해제 뒤에도 기본 주제 블록이 남는다
    const clr = text(await call("nunchi_topic", { action: "clear", session_id: "s1" }));
    expect(clr).toContain("현재 주제: 상위 (기본)");
    expect(clr).not.toContain("현재 주제 없음");
  });
}, 30000);

test("nunchi_list·nunchi_search: topic 필터", async () => {
  await withMcp(async ({ call, text, json }) => {
    await call("nunchi_topic", { action: "create", name: "Z" });
    const rec = { section: "env", area: "[동물: 얼룩말]", evidence: "2026-12-13 확인" };
    const a = json(await call("nunchi_record", { ...rec, rule: "zebra alpha", topics: ["Z"] })).id;
    const b = json(await call("nunchi_record", { ...rec, rule: "zebra beta" })).id;
    expect(json(await call("nunchi_list", { topic: "Z" })).rows.map((r: any) => r.id)).toEqual([a]);
    expect(json(await call("nunchi_list", { topic: "Z", ids: [b] })).rows).toEqual([]);
    expect(json(await call("nunchi_list", {})).rows.map((r: any) => r.id).sort()).toEqual([a, b].sort());
    expect(json(await call("nunchi_search", { queries: ["zebra"], topic: "Z", limit: 5 })).rows.map((r: any) => r.id)).toEqual([a]);
    const miss = await call("nunchi_search", { queries: ["zebra"], topic: "없음" });
    expect(miss.result?.isError).toBe(true);
    expect(text(miss)).toContain("주제 없음: 없음");
    expect((await call("nunchi_list", { topic: "없음" })).result?.isError).toBe(true);
  });
}, 30000);

const FORM = { elicitation: { form: {} } };
type Call = (name: string, args: object) => Promise<Res>;
/** ask 공통 준비: 기존 주제 A(설명 있음)·B, 등록된 세션 s1 */
async function askSetup(mem: MemoryClient, call: Call) {
  await call("nunchi_topic", { action: "create", name: "A", description: "가 설명" });
  await call("nunchi_topic", { action: "create", name: "B" });
  await mem.registerSession({ sessionId: "s1" });
}
const appliedOf = async (mem: MemoryClient) =>
  (await mem.sessionState("s1")).topics!.filter((t) => t.applied).map((t) => t.name);
const ask = (call: Call, p: object = {}) =>
  call("nunchi_topic", { action: "ask", session_id: "s1", names: ["A"], proposals: [{ name: "새 주제", description: "새 설명" }], ...p });

test("ask: 수락 — 기존 주제 적용·새 주제 생성과 적용·묻지 않기", async () => {
  await withMcp(async ({ dir, mem, requests, call, text }) => {
    await askSetup(mem, call);
    // 새 주제 이름이 기존 주제(B)와 같으면 기존 주제로 옮긴다
    const r = await ask(call, { proposals: [{ name: "새 주제", description: "새 설명" }, { name: "B", description: "무시" }] });
    expect(r.result?.isError).toBeFalsy();
    expect(requests.map((q) => q.method)).toEqual(["elicitation/create"]);
    const props = requests[0]!.params.requestedSchema.properties;
    expect(Object.keys(props)).toEqual(["t1", "t2", "t3", "off"]);
    expect([props.t1.title, props.t2.title, props.t3.title]).toEqual(["A", "B", "새 주제: 새 주제"]); // 기존 주제가 먼저
    expect(props.t1).toEqual({ type: "boolean", title: "A", description: "가 설명", default: false });
    expect(props.off.type).toBe("boolean");
    expect(text(r)).toContain("- A — 가 설명\n- 새 주제 — 새 설명"); // 적용한 주제 전부
    expect(await appliedOf(mem)).toEqual(["A", "새 주제"]);
    expect((await mem.sessionState("s1")).recommendOff).toBe(true);
    expect((await mem.topics()).find((t) => t.name === "새 주제")?.description).toBe("새 설명");
    expect(readDelivered(resolveDocDir(dir, loadConfig(dir)), "s1")).toBe((await mem.sessionState("s1")).rev);
  }, { capabilities: FORM, onRequest: () => ({ action: "accept", content: { t1: true, t2: false, t3: true, off: true } }) });
}, 30000);

test("ask: 거절은 적용하지 않는다", async () => {
  const answers: object[] = [{ action: "decline" }, { action: "accept", content: { t1: false, t2: false, off: false } }];
  await withMcp(async ({ mem, call, text }) => {
    await askSetup(mem, call);
    expect(text(await ask(call))).toBe("사용자가 주제를 적용하지 않기로 했다");
    expect(text(await ask(call))).toBe("주제를 적용하지 않았다"); // 수락했지만 아무것도 고르지 않음
    expect(await appliedOf(mem)).toEqual([]);
    expect((await mem.topics()).map((t) => t.name)).toEqual(["A", "B"]); // 새 주제를 만들지 않았다
    expect((await mem.sessionState("s1")).recommendOff).toBe(false);
  }, { capabilities: FORM, onRequest: () => answers.shift() });
}, 30000);

test("ask: 취소는 적용하지 않고 선택지를 돌려준다", async () => {
  await withMcp(async ({ mem, call, text }) => {
    await askSetup(mem, call);
    const t = text(await ask(call));
    expect(t).toContain("1. A — 가 설명\n2. 새 주제: 새 주제 — 새 설명");
    expect(t).toContain("답을 받지 못했다 — 다시 묻지 않고 주제 없이 진행한다");
    expect(t).toContain("1번 기존 주제를 nunchi_topic(set)으로 적용하고 보고에 적는다");
    expect(await appliedOf(mem)).toEqual([]);
  }, { capabilities: FORM, onRequest: () => ({ action: "cancel" }) });
}, 30000);

test("ask: 시간 초과는 취소와 같다", async () => {
  await withMcp(async ({ mem, call, text, requests }) => {
    await askSetup(mem, call);
    const t = text(await ask(call));
    expect(requests.length).toBe(1);
    expect(t).toContain("답을 받지 못했다");
    expect(await appliedOf(mem)).toEqual([]);
  }, { capabilities: FORM, env: { NUNCHI_ASK_TIMEOUT_MS: "500" }, onRequest: () => undefined });
}, 30000);

test("ask: elicitation 미지원 클라이언트는 대체 지시", async () => {
  const check = async (mem: MemoryClient, call: Call, text: (r: Res) => string) => {
    await askSetup(mem, call);
    const t = text(await ask(call));
    expect(t).toContain("1. A — 가 설명\n2. 새 주제: 새 주제 — 새 설명");
    expect(t).toContain("직접 묻지 못했다 — 질문 도구(AskUserQuestion");
    expect(await appliedOf(mem)).toEqual([]);
  };
  await withMcp(async ({ mem, call, text, requests }) => {
    await check(mem, call, text);
    expect(requests).toEqual([]); // 선언이 없으면 묻지 않는다
  });
  // 선언은 했지만 요청이 오류로 끝나면 미지원과 같다
  await withMcp(async ({ mem, call, text }) => check(mem, call, text), {
    capabilities: FORM, onRequest: () => ({ error: { code: -32601, message: "not supported" } }),
  });
}, 40000);

test("ask: 선택지 구성 검사", async () => {
  await withMcp(async ({ mem, call, text, requests }) => {
    await askSetup(mem, call);
    const p = (name: string) => ({ name, description: "d" });
    const bad = async (args: object, msg: string) => {
      const r = await call("nunchi_topic", { action: "ask", session_id: "s1", ...args });
      expect(r.result?.isError).toBe(true);
      expect(text(r)).toContain(msg);
    };
    await bad({}, "1–3개");
    await bad({ names: ["A", "B"], proposals: [p("X"), p("Y")] }, "1–3개");
    await bad({ names: ["A", "B"] }, "proposals");
    await bad({ names: ["없음"], proposals: [p("X")] }, "주제 없음: 없음");
    await bad({ names: ["A"], proposals: [p("X")], session_id: "ghost" }, "세션 없음");
    expect((await call("nunchi_topic", { action: "ask", names: ["A"], proposals: [p("X")] })).result?.isError).toBe(true);
    expect(requests).toEqual([]);
  }, { capabilities: FORM, onRequest: () => ({ action: "cancel" }) });
}, 30000);

test("ask: 비슷한 새 이름 거부와 new_topics 통과", async () => {
  await withMcp(async ({ mem, call, text, requests }) => {
    await askSetup(mem, call);
    await call("nunchi_topic", { action: "create", name: "배포 절차" });
    const args = { names: [], proposals: [{ name: "배포", description: "d" }] };
    const r = await ask(call, args);
    expect(r.result?.isError).toBe(true);
    expect(text(r)).toBe("비슷한 기존 주제: 배포 절차 — names에 넣거나 new_topics: true로 다시 보낸다");
    expect(requests).toEqual([]);
    expect(text(await ask(call, { ...args, new_topics: true }))).toContain("답을 받지 못했다");
    expect(requests.length).toBe(1);
  }, { capabilities: FORM, onRequest: () => ({ action: "cancel" }) });
}, 30000);

test("ask: 권장이 꺼진 세션", async () => {
  await withMcp(async ({ mem, call, text, requests }) => {
    await askSetup(mem, call);
    await call("nunchi_topic", { action: "set", session_id: "s1", recommend: false });
    expect(text(await ask(call))).toBe("이 세션은 권장 질문이 꺼져 있다");
    expect(requests).toEqual([]);
    expect(await appliedOf(mem)).toEqual([]);
  }, { capabilities: FORM, onRequest: () => ({ action: "accept", content: { t1: true } }) });
}, 30000);
