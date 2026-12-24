// bun test tests/search.test.ts
// 키워드 보강 검증 (CLI 실행·종료·실패). 검색 경로(FTS/LIKE 폴백)는 store.test.ts가 담당.
import { expect, test } from "bun:test";
import { dlopen, FFIType } from "bun:ffi";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assignFreePort, connectMemory } from "../memory/client.ts";
import { PROVIDERS } from "../memory/provider/index.ts";
import { killProvider, pickKeywordsLine, spawnProvider } from "../memory/server.ts";
import { createMemoryStore } from "../memory/store.ts";
import { rmProject } from "./helpers.ts";

// 콘솔 창 제목 읽기·쓰기 (kernel32). 콘솔 없는 프로세스면 GetConsoleTitleW가 0 → null
const k32 =
  process.platform === "win32"
    ? dlopen("kernel32.dll", {
        GetConsoleTitleW: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
        SetConsoleTitleW: { args: [FFIType.ptr], returns: FFIType.bool },
      }).symbols
    : null;
const getTitle = () => {
  const buf = new Uint16Array(1024);
  const n = k32!.GetConsoleTitleW(buf, buf.length);
  return n ? String.fromCharCode(...buf.subarray(0, n)) : null;
};

test.skipIf(!k32 || getTitle() === null)(
  "spawnProvider: 보강 CLI가 memory server 창 제목을 바꾸지 못한다 (Windows)",
  async () => {
    const before = getTitle()!;
    try {
      // claude CLI가 공유 콘솔 제목을 "claude"로 덮던 결함 — API 호출 없는 title 명령으로 재현
      expect(await spawnProvider(["title", "nunchi-title-changed"], "").exited).toBe(0);
      expect(getTitle()).toBe(before);
    } finally {
      k32!.SetConsoleTitleW(Buffer.from(before + "\0", "utf16le"));
    }
  }
);

// Codex에서도 nunchi의 훅과 MCP가 동작하므로, 보강 호출이 이들을 다시 실행하면 거기서 남긴 기록이 또 보강을 부른다
test("codex 공급자: 보강 호출은 플러그인을 끄고 실행한다", () => {
  expect(PROVIDERS.codex!.argv("m", "out.txt").join(" ")).toMatch(/^codex exec .*--disable plugins .*-$/);
});

test("spawnProvider: 프롬프트는 stdin으로, 응답은 stdout 파이프로", async () => {
  const proc = spawnProvider([process.platform === "win32" ? "sort" : "cat"], "nunchi-ok\n");
  expect((await new Response(proc.stdout).text()).trim()).toBe("nunchi-ok");
});

test.skipIf(process.platform !== "win32")(
  "killProvider: cmd가 띄운 CLI까지 끝내 stdout이 바로 닫힌다 (Windows)",
  async () => {
    const proc = spawnProvider(["ping", "-n", "30", "127.0.0.1"], "");
    const out = proc.stdout.getReader();
    await out.read(); // ping이 떴다
    killProvider(proc);
    while (!(await out.read()).done) {} // cmd만 끝나면 ping이 스스로 끝날 때까지(약 30초) 닫히지 않는다
  },
  10000
);

test(
  "보강 CLI를 띄우지 못해도 memory server는 계속 응답한다",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-nocli-"));
    await assignFreePort(A);
    const dir = join(A, ".claude", "nunchi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "memory-config.json"), JSON.stringify({ version: 1, model: "haiku" }));
    const db = new Database(join(dir, "memory.db"));
    createMemoryStore(db).add({ section: "env", area: "[a]", rule: "r", evidence: "e" }); // 키워드가 비어 있어 기동 때 보강한다
    db.close(true); // true가 없으면 저장소의 prepared statement가 가비지 컬렉션될 때까지 파일이 열려 있어 폴더를 지우지 못한다 (EBUSY)
    // 실행 파일이 없는 PATH — claude도(macOS·Linux) cmd도(Windows) 찾지 못해 Bun.spawn이 예외를 던진다
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
    const server = Bun.spawn([process.execPath, join(import.meta.dir, "..", "memory", "server.ts")], {
      env: { ...env, PATH: A, CLAUDE_PROJECT_DIR: A }, stdout: "pipe", stderr: "pipe", windowsHide: true,
    });
    try {
      await server.stdout.getReader().read(); // 첫 로그는 포트를 연 뒤에 나온다
      const mem = await connectMemory(A, { noSpawn: true });
      expect((await mem.list()).length).toBe(1);
      await mem.shutdown();
      expect(await new Response(server.stderr).text()).toContain("보강 실패"); // 보강을 실제로 시도했다
    } finally {
      server.kill();
      await rmProject(A);
    }
  },
  20000
);

test("pickKeywordsLine: 서론이 섞여도 마지막 비어있지 않은 줄", () => {
  expect(pickKeywordsLine("다음은 키워드입니다.\n\nkw1, kw2, kw3\n")).toBe("kw1, kw2, kw3");
  expect(pickKeywordsLine("")).toBe("");
});
