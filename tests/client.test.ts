// bun test tests/client.test.ts
// 핸드셰이크(프로젝트 소유 검증)와 포트 재할당, 서버 스폰 검증. 실제 서버를 스폰하는 통합 테스트.
import { expect, spyOn, test } from "bun:test";
import * as childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "socket.io";
import {
  assignFreePort,
  connectMemory,
  ProjectMismatchError,
  sameProject,
  type MemoryClient,
} from "../memory/client.ts";
import { rmProject } from "./helpers.ts";

const cleanup = async (...dirs: string[]) => {
  for (const d of dirs) await rmProject(d);
};

test("assignFreePort: 기존 nunchi.json 키를 보존하며 port만 기록", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nunchi-c-"));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", "nunchi.json"), JSON.stringify({ path: "docs" }));
  const port = await assignFreePort(dir);
  expect(port).toBeGreaterThan(0);
  const cfg = JSON.parse(readFileSync(join(dir, ".claude", "nunchi.json"), "utf8"));
  expect(cfg).toEqual({ path: "docs", port });
  await cleanup(dir);
});

test("sameProject: Windows는 대소문자 무시", () => {
  expect(sameProject("C:\\proj", "C:\\proj")).toBe(true);
  if (process.platform === "win32") {
    expect(sameProject("C:\\Proj", "c:\\proj")).toBe(true);
  }
  expect(sameProject("C:\\proj-a", "C:\\proj-b")).toBe(false);
});

// 여러 세션이 함께 시작하면 Windows Terminal은 새 탭에 다른 호출의 환경 변수를 넣는다.
// 탭·창을 열지 않고 그 안에서 돌 명령만, 다른 프로젝트의 환경 변수로 실행해 재현한다
test.each([
  // [경로, 폴더 이름, NUNCHI_NO_WINDOW, 폴더 경로 끝에 붙일 문자]
  ["detached", "nunchi bg ", "1", ""],
  ["wt 탭", "nunchi 탭 ", "", ""],
  ["wt 탭, 끝이 \\", "nunchi 탭 ", "", "\\"], // 이름에 공백이 든 네트워크 공유의 최상위 폴더(\\NAS\Team Files\)를 대신한다
  ["cmd start 창", "nunchi; 창 ", "", "\\"], // ';'가 있으면 wt를 쓰지 않는다. "\"로 끝나는 경로는 드라이브 루트(D:\)를 대신한다
].filter(([via]) => via === "detached" || process.platform === "win32"))(
  "spawnServer (%s): 다른 프로젝트의 CLAUDE_PROJECT_DIR로 실행돼도 넘긴 프로젝트의 서버가 뜬다",
  async (_via, prefix, noWindow, tail) => {
    const other = mkdtempSync(join(tmpdir(), "nunchi-other-"));
    const dir = mkdtempSync(join(tmpdir(), prefix));
    await assignFreePort(other);
    await assignFreePort(dir);
    const spawn = childProcess.spawn;
    const terminal = spyOn(childProcess, "spawn").mockImplementation(((cmd: string, args: string[], opts: object) => {
      const o = { ...opts, env: { ...process.env, CLAUDE_PROJECT_DIR: other }, detached: false, windowsHide: true };
      if (cmd !== "wt") return spawn(cmd, args.map((a) => a.replace('" bun "', '" /b bun "')), o); // /b: 새 창 없이
      // wt는 명령을 한 줄로 다시 잇는다 — 공백이 든 인자만 따옴표로 감싼다
      const line = args.slice(args.indexOf("bun") + 1).map((a) => (a.includes(" ") ? `"${a}"` : a));
      return spawn("bun", line, { ...o, windowsVerbatimArguments: true });
    }) as never);
    process.env.NUNCHI_NO_WINDOW = noWindow;
    try {
      const mem = await connectMemory(dir + tail); // 접속할 때 mem:info로 서버의 프로젝트를 확인한다
      await mem.shutdown();
    } finally {
      process.env.NUNCHI_NO_WINDOW = "1";
      terminal.mockRestore();
      await cleanup(other, dir);
    }
  },
  20000
);

test(
  // v0.8.0부터 mem:doc은 파일을 직접 읽지 않고 DB에서 렌더링한다
  "mem:doc: DB의 보정 항목을 렌더링 (없으면 null)",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-d-"));
    await assignFreePort(A);
    const a = await connectMemory(A);
    try {
      expect(await a.doc()).toBe(null);
      await a.add({
        section: "prevent", area: "[테스트: mem:doc]", rule: "규칙",
        evidence: "2026-07-06 근거", confidence: 3,
      });
      expect(await a.doc()).toContain("### [테스트: mem:doc]");
    } finally {
      await a.shutdown();
      await cleanup(A);
    }
  },
  20000
);

test(
  "핸드셰이크: 같은 포트의 타 프로젝트 서버 — noSpawn은 거부, force는 공유, 스폰 경로는 새 포트 자동 할당",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-a-"));
    const B = mkdtempSync(join(tmpdir(), "nunchi-b-"));
    // A와 B가 같은 포트를 쓰도록 구성 — 포트 충돌 상황 재현 (nunchi.json 없는 프로젝트가 모두 41720을 쓰는 상황)
    const port = await assignFreePort(A);
    mkdirSync(join(B, ".claude"), { recursive: true });
    writeFileSync(join(B, ".claude", "nunchi.json"), JSON.stringify({ port }));

    const a = await connectMemory(A); // 서버 스폰 + 자기 프로젝트 검증 통과
    let b2: MemoryClient | null = null;
    try {
      const id = await a.add({
        section: "prevent", area: "[from-A]", rule: "r", evidence: "2026-07-07 e",
      });
      // 훅의 빠른 경로(noSpawn)는 A 소유 서버를 거부만 한다 — 설정 파일을 건드리지 않음
      await expect(connectMemory(B, { noSpawn: true })).rejects.toBeInstanceOf(ProjectMismatchError);
      // 강제 연결은 허용되고 A의 db를 공유한다
      const b = await connectMemory(B, { force: true });
      expect((await b.list({})).map((e) => e.id)).toEqual([id]);
      b.close();
      // 스폰 경로(SessionStart·MCP): 빈 포트를 B의 nunchi.json에 기록하고 B 소유 서버를 띄운다
      b2 = await connectMemory(B);
      expect(JSON.parse(readFileSync(join(B, ".claude", "nunchi.json"), "utf8")).port).not.toBe(port);
      expect(await b2.list({})).toEqual([]); // A의 db가 아닌 B 자신의 db
      // external-address: 스킴 생략 주소로 접속, 핸드셰이크 생략 (타 프로젝트 서버라도 연결)
      writeFileSync(
        join(B, ".claude", "nunchi.json"),
        JSON.stringify({ "external-address": `127.0.0.1:${port}` })
      );
      const ext = await connectMemory(B);
      expect((await ext.list({})).map((e) => e.id)).toEqual([id]);
      ext.close();
    } finally {
      await a.shutdown();
      await b2?.shutdown();
      await cleanup(A, B);
    }
  },
  30000
);

test(
  "구버전 서버: 새 필드 호출은 보내지 않고 실패한다",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-oldtag-"));
    const port = await assignFreePort(dir);
    // 0.14.0처럼 mem:info에 topicTags가 없는 가짜 서버 — 받은 이벤트를 기록하고 무엇이든 ok로 답한다
    const seen: string[] = [];
    const old = new Server(port);
    old.on("connection", (sock) =>
      sock.onAny((ev: string, ...args: unknown[]) => {
        seen.push(ev);
        const ack = args[args.length - 1] as (r: object) => void;
        ack(ev === "mem:info" ? { ok: true, projectDir: dir } : { ok: true, id: 1, similar: [], rev: 1, topic: null });
      })
    );
    const OLD = "memory server가 구버전이다 — 서버를 종료한 뒤 다시 시작한다";
    try {
      const mem = await connectMemory(dir); // 접속 때의 프로젝트 확인은 통과한다
      await expect(mem.setSessionTopics("s1", { topicIds: [1], add: true })).rejects.toThrow(OLD);
      await expect(mem.record({ section: "env", area: "[a]", rule: "r", evidence: "e", topics: ["A"] })).rejects.toThrow(OLD);
      await expect(mem.createTopic({ name: "B", parentId: 1 })).rejects.toThrow(OLD);
      expect(seen.filter((e) => e === "mem:info").length).toBe(2); // 접속 확인 1번 + 새 필드 첫 호출 때 1번 (기억한다)
      expect(seen).not.toContain("ws:session:set");
      expect(seen).not.toContain("mem:add");
      expect(seen).not.toContain("ws:topic:create");
      // 새 필드를 쓰지 않는 호출은 그대로 보낸다
      await mem.setSessionTopic("s1", 1);
      expect((await mem.record({ section: "env", area: "[a]", rule: "r", evidence: "e" })).id).toBe(1);
      await mem.createTopic({ name: "C" });
      expect(seen).toEqual(expect.arrayContaining(["ws:session:set", "mem:add", "ws:topic:create"]));
      mem.close();
      // force 연결은 접속 확인을 건너뛰어도 같은 판정을 거친다
      const forced = await connectMemory(dir, { force: true });
      await expect(forced.setSessionTopics("s1", { recommendOff: true })).rejects.toThrow(OLD);
      forced.close();
    } finally {
      old.close();
      await cleanup(dir);
    }
  },
  20000
);

test(
  "핸드셰이크: 소유를 알 수 없는 구버전 서버는 자동 재할당하지 않는다 (같은 db 이중 소유 방지)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nunchi-old-"));
    const port = await assignFreePort(dir);
    const old = new Server(port); // mem:info 핸들러가 없는 서버 = 구버전 memory server
    try {
      await expect(connectMemory(dir)).rejects.toBeInstanceOf(ProjectMismatchError);
      expect(JSON.parse(readFileSync(join(dir, ".claude", "nunchi.json"), "utf8")).port).toBe(port);
    } finally {
      old.close();
      await cleanup(dir);
    }
  },
  20000
);
