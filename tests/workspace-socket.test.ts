// bun test tests/workspace-socket.test.ts
// ws:* 소켓 API + 세션 상태 파일 동기화 + mem:* 주제 확장. 실제 서버를 스폰하는 통합 테스트.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io as ioc, type Socket } from "socket.io-client";
import { loadConfig, resolveDocDir } from "../hooks/config.ts";
import { assignFreePort, connectMemory, type MemoryClient } from "../memory/client.ts";
import { resolveMemoryPort } from "../memory/memory-config.ts";
import { readSessionState, sessionsDir } from "../memory/session-state.ts";
import { rmProject, setTopic } from "./helpers.ts";

type Raw = Socket & { call(ev: string, p?: unknown): Promise<any> };

/** 서버를 띄우고 mem(클라이언트)·raw(대시보드용 원시 소켓)·docDir를 넘긴 뒤 정리한다 */
async function withServer(fn: (c: { A: string; mem: MemoryClient; raw: Raw; docDir: string }) => Promise<void>) {
  const A = mkdtempSync(join(tmpdir(), "nunchi-ws-"));
  await assignFreePort(A);
  const mem = await connectMemory(A);
  const raw = ioc(`http://127.0.0.1:${resolveMemoryPort(A)}`, { reconnection: false }) as Raw;
  // 응답이 없으면 5초 뒤 reject — 테스트가 30초 타임아웃까지 매달리지 않게 (대시보드 req와 같은 방식)
  raw.call = (ev, p) => (p === undefined ? raw.timeout(5000).emitWithAck(ev) : raw.timeout(5000).emitWithAck(ev, p));
  await new Promise<void>((res) => raw.once("connect", () => res()));
  try {
    await fn({ A, mem, raw, docDir: resolveDocDir(A, loadConfig(A)) });
  } finally {
    raw.close();
    await mem.shutdown();
    await rmProject(A);
  }
}
const env = (rule: string, confidence = 1) =>
  ({ section: "env", area: "[환경: 테스트]", rule, evidence: "근거", confidence }) as const;

test("주제 생성·소속·세션 설정 → 상태 파일 rev 1, areas 포함", async () => {
  await withServer(async ({ A, mem, docDir }) => {
    mkdirSync(join(A, "src")); // 디스크에 없는 폴더는 첫 저장이 거부된다
    const m = await mem.add(env("캐시 키 확인", 3));
    const t = await mem.createTopic({ name: "배포", folders: ["src"] });
    expect(await mem.linkTopic(t, [m])).toBe(1);
    const st = await setTopic(mem, "s1", t);
    expect(st.rev).toBe(1);
    expect(st.topic?.areas[0]?.id).toBe(m);
    const file = readSessionState(docDir, "s1");
    expect(file?.rev).toBe(1);
    expect(file?.topic?.areas[0]?.id).toBe(m);
    expect(file?.topic?.folders).toEqual(["src"]);
    const q = await mem.sessionState("s1");
    expect(q.memberIds).toEqual([m]);
    expect((await mem.topics()).map((x) => x.name)).toEqual(["배포"]);
    expect((await mem.topicByName(" 배포 "))?.id).toBe(t);
    expect(await mem.topicByName("없음")).toBe(null);
    expect(await mem.sessionState("none")).toEqual({ rev: 0, topic: null, memberIds: [] });
  });
}, 30000);

test("내용이 그대로면 rev 유지, 바뀌면 증가", async () => {
  await withServer(async ({ A, mem, raw, docDir }) => {
    mkdirSync(join(A, "x/y"), { recursive: true }); // 디스크에 없는 폴더는 첫 저장이 거부된다
    const t = await mem.createTopic({ name: "A" });
    await setTopic(mem, "s1", t);
    expect((await setTopic(mem, "s1", t)).rev).toBe(1);
    expect(readSessionState(docDir, "s1")?.rev).toBe(1);
    expect((await raw.call("ws:topic:update", { id: t, folders: ["x/y"] })).updated).toBe(true);
    expect(readSessionState(docDir, "s1")).toMatchObject({ rev: 2, topic: { folders: ["x/y"] } });
    expect((await mem.sessionState("s1")).rev).toBe(2);
  });
}, 30000);

test("rev 불변: 같은 활성 집합", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const a = await mem.createTopic({ name: "A" });
    const b = await mem.createTopic({ name: "B" });
    const other = await mem.createTopic({ name: "무관" });
    await mem.registerSession({ sessionId: "s1" });
    const set = (topicIds: number[]) => raw.call("ws:session:set", { sessionId: "s1", topicIds });
    expect(await set([a, b])).toMatchObject({ rev: 1, topic: { id: b } }); // 깊이가 같으면 늦게 적용한 것이 대표
    // 적용 순서만 바꿨다 — 활성 집합이 같으니 rev는 그대로, 대표 주제만 파일에 고친다
    expect(await set([b, a])).toMatchObject({ rev: 1, topic: { id: a } });
    expect(readSessionState(docDir, "s1")).toMatchObject({ rev: 1, topic: { id: a } });
    await raw.call("ws:topic:update", { id: other, description: "고침" }); // 활성이 아닌 주제
    expect(readSessionState(docDir, "s1")?.rev).toBe(1);
    expect((await raw.call("ws:session", { sessionId: "s1" })).rev).toBe(1);
  });
}, 30000);

test("rev 불변: 상속으로 활성인 상위를 직접 적용", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const a = (await raw.call("ws:topic:create", { name: "A" })).id;
    const b = (await raw.call("ws:topic:create", { name: "B", parentId: a })).id;
    await mem.registerSession({ sessionId: "s1" });
    expect(await raw.call("ws:session:set", { sessionId: "s1", topicIds: [b] })).toMatchObject({ rev: 1 });
    // A는 이미 상속으로 활성 — 주입 내용이 같으니 rev는 그대로, 파일의 applied만 고친다
    expect(await raw.call("ws:session:set", { sessionId: "s1", topicIds: [a], add: true })).toMatchObject({ rev: 1 });
    expect(readSessionState(docDir, "s1")).toMatchObject({
      rev: 1, topic: { id: b }, topics: [{ id: a, applied: true }, { id: b, applied: true }],
    });
  });
}, 30000);

test("rev 불변: 기본 주제만 활성인 세션이 그 기본 주제를 직접 적용", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const d = await mem.createTopic({ name: "기본" });
    await mem.registerSession({ sessionId: "s1" });
    await raw.call("ws:topic:update", { id: d, isDefault: true });
    expect(readSessionState(docDir, "s1")).toMatchObject({ rev: 1, topics: [{ id: d, applied: false }] });
    // 주제 블록이 그대로다 — 알림을 다시 내지 않는다(실패 기준 8). 코어 축소는 다음 SessionStart·SubagentStart가 반영한다
    expect(await raw.call("ws:session:set", { sessionId: "s1", topicIds: [d] })).toMatchObject({ rev: 1, topic: { id: d } });
    expect(readSessionState(docDir, "s1")).toMatchObject({ rev: 1, topics: [{ id: d, applied: true, isDefault: true }] });
    expect(await raw.call("ws:session:set", { sessionId: "s1", topicId: null })).toMatchObject({ rev: 1, topic: null });
    expect(readSessionState(docDir, "s1")).toMatchObject({ rev: 1, topics: [{ id: d, applied: false }] });
  });
}, 30000);

test("상태 파일: topics 배열과 대표 topic", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const m = await mem.add(env("규칙"));
    const p = (await raw.call("ws:topic:create", { name: "상위" })).id;
    const c = (await raw.call("ws:topic:create", { name: "하위", parentId: p })).id;
    await mem.linkTopic(c, [m]);
    await setTopic(mem, "s1", c);
    const file = readSessionState(docDir, "s1")!;
    const base = { description: "", folders: [] };
    const areas = [{ id: m, area: "[환경: 테스트]" }];
    expect(file.topics).toEqual([
      { id: p, name: "상위", ...base, areas: [], parentId: null, depth: 1, applied: false, isDefault: false },
      { id: c, name: "하위", ...base, areas, parentId: p, depth: 2, applied: true, isDefault: false },
    ]);
    expect(file.topic).toEqual({ id: c, name: "하위", ...base, areas }); // 대표 주제는 기존 필드만 (구버전 훅 호환)
    expect(await raw.call("ws:session", { sessionId: "s1" }))
      .toMatchObject({ rev: file.rev, topic: file.topic, topics: file.topics, memberIds: [m], recommendOff: false });
    // 상위를 떼면(null = 최상위) 활성 집합이 바뀌어 rev가 오른다
    expect((await raw.call("ws:topic:update", { id: c, parentId: null })).updated).toBe(true);
    expect(readSessionState(docDir, "s1"))
      .toMatchObject({ rev: file.rev + 1, topics: [{ id: c, parentId: null, depth: 1, applied: true }] });
  });
}, 30000);

test("기본 주제: 지정하면 주제 없는 세션의 상태 파일에 topics가 생기고 rev가 한 번 오른다", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const d = await mem.createTopic({ name: "기본" });
    await mem.registerSession({ sessionId: "s1" });
    expect(readSessionState(docDir, "s1")).toBe(null); // 활성 주제가 없으면 파일도 없다
    await raw.call("ws:topic:update", { id: d, isDefault: true });
    expect(readSessionState(docDir, "s1"))
      .toEqual({ rev: 1, topic: null, topics: [expect.objectContaining({ id: d, applied: false, isDefault: true })] });
    await raw.call("ws:topic:update", { id: d, isDefault: true }); // 같은 지정을 다시 저장
    expect(readSessionState(docDir, "s1")?.rev).toBe(1);
    await raw.call("ws:topic:update", { id: d, isDefault: false });
    expect(readSessionState(docDir, "s1")).toEqual({ rev: 2, topic: null, topics: [] });
    expect((await raw.call("ws:board")).topics[0]).toMatchObject({ id: d, is_default: 0 });
  });
}, 30000);

test("폴더 어긋남: 첫 시도 거부 → 재시도 저장 → 그 주제는 이후 바로 저장", async () => {
  await withServer(async ({ raw }) => {
    const p = { name: "A", folders: ["없는폴더"], sessionId: "s1" };
    const first = await raw.call("ws:topic:create", p);
    expect(first.ok).toBe(false);
    expect(first.error).toContain("폴더 어긋남 — 디스크에 없는 폴더: 없는폴더");
    expect(first.error).toContain("다시 저장하면 그대로 저장한다");
    expect((await raw.call("ws:board")).topics).toEqual([]);
    const { id } = await raw.call("ws:topic:create", p); // 같은 주제를 다시 저장 = 무시
    expect(id).toBeNumber();
    // 이름 키의 상태가 id 키로 옮겨졌다 — 그 주제의 이후 어긋남은 묻지 않는다
    expect((await raw.call("ws:topic:update", { id, folders: ["또없음"], sessionId: "s1" })).updated).toBe(true);
    expect((await raw.call("ws:board")).topics[0]).toMatchObject({ folders: ["또없음"], missing: ["또없음"] });
  });
}, 30000);

test("폴더 어긋남: 다른 주제는 다시 경고", async () => {
  await withServer(async ({ A, raw }) => {
    mkdirSync(join(A, "src"));
    mkdirSync(join(A, "docs"));
    const up = (await raw.call("ws:topic:create", { name: "상위", folders: ["src"], sessionId: "s1" })).id;
    await raw.call("ws:topic:create", { name: "A", folders: ["없는폴더"], sessionId: "s1" });
    expect((await raw.call("ws:topic:create", { name: "A", folders: ["없는폴더"], sessionId: "s1" })).ok).toBe(true);
    const child = { name: "하위", parentId: up, folders: ["docs"], sessionId: "s1" };
    const r = await raw.call("ws:topic:create", child); // A를 무시했어도 다른 주제의 첫 어긋남은 경고
    expect(r.ok).toBe(false);
    expect(r.error).toContain(`상위 주제 "상위"의 폴더 밖: docs`);
    expect((await raw.call("ws:topic:create", child)).ok).toBe(true);
    // 상태는 (세션, 주제)별 — 다른 세션은 같은 주제라도 다시 경고
    const b = (await raw.call("ws:board")).topics.find((t: any) => t.name === "A").id;
    expect((await raw.call("ws:topic:update", { id: b, folders: ["없음2"], sessionId: "s2" })).ok).toBe(false);
  });
}, 30000);

test("폴더 어긋남: 고쳐서 저장하면 다음 어긋남에 다시 경고", async () => {
  await withServer(async ({ A, raw }) => {
    mkdirSync(join(A, "src"));
    const { id } = await raw.call("ws:topic:create", { name: "A", sessionId: "s1" });
    const save = (folders: string[]) => raw.call("ws:topic:update", { id, folders, sessionId: "s1" });
    expect((await save(["없는폴더"])).ok).toBe(false);
    expect((await save(["src"])).updated).toBe(true); // 고쳐서 저장 → 상태를 지운다
    expect((await save(["없는폴더"])).ok).toBe(false);
    expect((await save(["없는폴더"])).updated).toBe(true);
    // 이름·설명만 고치는 저장은 폴더를 다시 보지 않는다
    expect((await raw.call("ws:topic:update", { id, description: "설명", sessionId: "s3" })).updated).toBe(true);
  });
}, 30000);

test("폴더 어긋남: sessionId 없는 요청은 소켓 연결 단위", async () => {
  await withServer(async ({ A, raw }) => {
    expect((await raw.call("ws:topic:create", { name: "A", folders: ["없는폴더"] })).ok).toBe(false);
    const { id } = await raw.call("ws:topic:create", { name: "A", folders: ["없는폴더"] });
    expect((await raw.call("ws:topic:update", { id, folders: ["없음2"] })).updated).toBe(true);
    // 페이지를 새로 연 대시보드 = 새 연결 — 처음부터 다시 경고
    const raw2 = ioc(`http://127.0.0.1:${resolveMemoryPort(A)}`, { reconnection: false });
    try {
      await new Promise<void>((res) => raw2.once("connect", () => res()));
      expect((await raw2.timeout(5000).emitWithAck("ws:topic:update", { id, folders: ["없음3"] })).ok).toBe(false);
    } finally {
      raw2.close();
    }
  });
}, 30000);

test("세션 적용: 교체·add·remove·recommendOff", async () => {
  await withServer(async ({ mem, raw }) => {
    const [a, b, c] = [await mem.createTopic({ name: "A" }), await mem.createTopic({ name: "B" }), await mem.createTopic({ name: "C" })];
    await mem.registerSession({ sessionId: "s1" });
    const set = (p: object) => raw.call("ws:session:set", { sessionId: "s1", ...p });
    const applied = (r: any) => r.topics.filter((t: any) => t.applied).map((t: any) => t.id);
    const r1 = await set({ topicIds: [a, b] });
    expect(Object.keys(r1).sort()).toEqual(["ok", "recommendOff", "rev", "topic", "topics"]);
    expect(applied(r1)).toEqual([a, b]);
    expect(applied(await set({ topicIds: [c], add: true }))).toEqual([a, b, c]);
    expect(applied(await set({ topicIds: [a], remove: true }))).toEqual([b, c]);
    const off = await set({ recommendOff: true }); // 권장만 끈다 — 주제는 그대로
    expect(off.recommendOff).toBe(true);
    expect(applied(off)).toEqual([b, c]);
    expect((await raw.call("ws:board")).sessions[0].recommend_off).toBe(1);
    expect(applied(await set({ topicId: a }))).toEqual([a]); // 기존 topicId 교체
    expect(applied(await set({ topicId: b, add: true }))).toEqual([a, b]);
    expect((await set({ topicId: null })).topics).toEqual([]);
    expect((await set({ recommendOff: false })).recommendOff).toBe(false);
    expect((await set({ topicIds: [999] })).error).toContain("주제 #999 없음");
  });
}, 30000);

test("보드: parent_id·depth·missing·outside와 세션의 topics", async () => {
  await withServer(async ({ A, mem, raw }) => {
    mkdirSync(join(A, "src/a"), { recursive: true });
    mkdirSync(join(A, "docs"));
    const up = (await raw.call("ws:topic:create", { name: "상위", folders: ["src"] })).id;
    const child = (await raw.call("ws:topic:create", { name: "하위", parentId: up, folders: ["src/a"] })).id;
    // 상위의 폴더를 바꿔 하위가 밖이 돼도 상위의 저장은 막지 않는다 — 하위의 어긋남은 outside로 보인다
    expect((await raw.call("ws:topic:update", { id: up, folders: ["docs"] })).updated).toBe(true);
    await mem.registerSession({ sessionId: "s1" });
    await raw.call("ws:session:set", { sessionId: "s1", topicIds: [child] });
    const board = await raw.call("ws:board");
    expect(board.topics).toEqual([
      expect.objectContaining({ id: up, parent_id: null, depth: 1, is_default: 0, missing: [], outside: [] }),
      expect.objectContaining({ id: child, parent_id: up, depth: 2, missing: [], outside: ["src/a"] }),
    ]);
    expect(board.sessions[0]).toMatchObject({
      session_id: "s1", topic_id: child, recommend_off: 0,
      topics: [{ id: up, applied: false }, { id: child, applied: true }],
    });
    const parent = await raw.call("ws:topic", { id: up });
    expect(parent.topic).toMatchObject({ id: up, is_default: 0, missing: [], outside: [] });
    expect(parent.parent).toBe(null);
    expect(parent.children.map((t: any) => t.id)).toEqual([child]);
    expect(parent.sessions.map((s: any) => s.session_id)).toEqual(["s1"]); // 적용 주제의 상위
    const sub = await raw.call("ws:topic", { id: child });
    expect(sub.parent).toMatchObject({ id: up, name: "상위" });
    expect(sub.topic.outside).toEqual(["src/a"]);
    expect((await raw.call("ws:topic", { id: 999 })).topic).toBe(null);
  });
}, 30000);

test("대시보드 칩 옮기기: 적용 주제 − 원래 카드 + 대상을 한 번에 교체, 보드에 적용 주제가 모두 applied", async () => {
  await withServer(async ({ mem, raw }) => {
    const [a, b, c] = [await mem.createTopic({ name: "A" }), await mem.createTopic({ name: "B" }), await mem.createTopic({ name: "C" })];
    await mem.registerSession({ sessionId: "s1" });
    const set = (p: object) => raw.call("ws:session:set", { sessionId: "s1", ...p });
    const onBoard = async () => (await raw.call("ws:board")).sessions[0].topics;
    await set({ topicIds: [a, b] });
    expect(await onBoard()).toEqual([{ id: a, applied: true }, { id: b, applied: true }]); // 두 카드에 칩
    await set({ topicIds: [a, c] }); // B 카드의 칩을 C 카드로 — [a, b] − b + c
    expect(await onBoard()).toEqual([{ id: a, applied: true }, { id: c, applied: true }]);
    await set({ topicIds: [b], add: true }); // 추가로 적용
    expect(await onBoard()).toEqual([{ id: a, applied: true }, { id: b, applied: true }, { id: c, applied: true }]);
    await set({ topicIds: [a], remove: true }); // 이 주제 빼기
    expect(await onBoard()).toEqual([{ id: b, applied: true }, { id: c, applied: true }]);
    await set({ topicId: null }); // "주제 없음" 카드로
    expect(await onBoard()).toEqual([]);
  });
}, 30000);

test("대시보드 상위 주제 변경: sessionId 없이 parentId만 — 어긋남 거부 뒤 같은 요청을 다시 보내면 저장", async () => {
  await withServer(async ({ A, raw }) => {
    mkdirSync(join(A, "src"));
    mkdirSync(join(A, "docs"));
    const up = (await raw.call("ws:topic:create", { name: "상위", folders: ["src"] })).id;
    const child = (await raw.call("ws:topic:create", { name: "하위", folders: ["docs"] })).id;
    const p = { id: child, parentId: up };
    const first = await raw.call("ws:topic:update", p);
    expect(first.ok).toBe(false);
    expect(first.error).toStartWith(`Error: 폴더 어긋남 — 상위 주제 "상위"의 폴더 밖: docs`); // 화면은 "Error: "를 떼고 startsWith로 가른다
    expect((await raw.call("ws:board")).topics.find((t: any) => t.id === child).parent_id).toBe(null);
    expect((await raw.call("ws:topic:update", p)).updated).toBe(true);
    expect((await raw.call("ws:board")).topics.find((t: any) => t.id === child)).toMatchObject({ parent_id: up, depth: 2, outside: ["docs"] });
  });
}, 30000);

test("기본 주제: 소켓으로 지정·교체, 보드의 is_default, topicId: null로 해제해도 활성", async () => {
  await withServer(async ({ mem, raw }) => {
    const a = (await raw.call("ws:topic:create", { name: "A", isDefault: true })).id;
    const b = (await raw.call("ws:topic:create", { name: "B" })).id;
    const flags = async () => (await raw.call("ws:board")).topics.map((t: any) => [t.id, t.is_default]);
    expect(await flags()).toEqual([[a, 1], [b, 0]]);
    await raw.call("ws:topic:update", { id: b, isDefault: true }); // 교체 — 앞의 것이 풀린다
    expect(await flags()).toEqual([[a, 0], [b, 1]]);
    await raw.call("ws:topic:update", { id: b, name: "B2" }); // isDefault 생략 = 유지
    expect(await flags()).toEqual([[a, 0], [b, 1]]);
    await mem.registerSession({ sessionId: "s1" });
    await raw.call("ws:session:set", { sessionId: "s1", topicId: a });
    const cleared = await raw.call("ws:session:set", { sessionId: "s1", topicId: null });
    expect(cleared.topic).toBe(null);
    expect(cleared.topics).toEqual([expect.objectContaining({ id: b, applied: false, isDefault: true })]);
    // 기본 주제라는 이유만으로 활성인 세션은 그 주제의 세션 목록에 넣지 않는다
    expect((await raw.call("ws:topic", { id: b })).sessions).toEqual([]);
    expect((await raw.call("ws:board")).sessions[0].topics).toEqual([{ id: b, applied: false }]);
  });
}, 30000);

test("사용 중 주제 삭제 → 세션 해제, 상태 파일 topic null, rev 증가", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const t = await mem.createTopic({ name: "A" });
    await setTopic(mem, "s1", t);
    const before = readSessionState(docDir, "s1")!.rev;
    expect((await raw.call("ws:topic:remove", { id: t })).removed).toBe(true);
    const after = readSessionState(docDir, "s1");
    expect(after?.topic).toBe(null);
    expect(after!.rev).toBeGreaterThan(before);
    expect((await mem.sessionState("s1")).topic).toBe(null);
    expect((await raw.call("ws:topic:remove", { id: t })).removed).toBe(false);
  });
}, 30000);

test("중복 이름 생성 → ok:false(한국어 메시지), 서버 계속 응답", async () => {
  await withServer(async ({ raw }) => {
    expect((await raw.call("ws:topic:create", { name: "A" })).ok).toBe(true);
    const dup = await raw.call("ws:topic:create", { name: "A" });
    expect(dup.ok).toBe(false);
    expect(dup.error).toContain("이미 있는 주제 이름: A");
    const board = await raw.call("ws:board");
    expect(board.ok).toBe(true);
    expect(board.topics.length).toBe(1);
  });
}, 30000);

test("mem:search topicId: 소속 먼저 채우고 일반으로 보충, topic 표시", async () => {
  await withServer(async ({ mem }) => {
    const a = await mem.add(env("zebra alpha"));
    const b = await mem.add(env("zebra beta"));
    const c = await mem.add(env("zebra gamma"));
    const t = await mem.createTopic({ name: "Z" });
    await mem.linkTopic(t, [b]);
    const rows = await mem.search(["zebra"], { topicId: t, limit: 2 });
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ id: b, topic: true });
    expect(rows[1]!.topic).toBeUndefined();
    expect([a, c]).toContain(rows[1]!.id);
    // sessionId로도 같은 경로 (MCP용)
    await setTopic(mem, "s1", t);
    const viaSession = await mem.search(["zebra"], { sessionId: "s1", limit: 2 });
    expect(viaSession[0]).toMatchObject({ id: b, topic: true });
    // 주제 없는 세션·topicId 미지정은 기존 동작
    expect((await mem.search(["zebra"], { sessionId: "nope", limit: 3 })).every((r) => !r.topic)).toBe(true);
    // list ids
    expect((await mem.list({ ids: [a, c] })).map((e) => e.id).sort()).toEqual([a, c].sort());
  });
}, 30000);

test("mem:add sessionId → 태그 없이 기록(응답 active에 세션 주제 이름) / topics로 태그 / confirm sessionId → 전체·주제 신뢰도 +1", async () => {
  await withServer(async ({ mem, raw }) => {
    const t = await mem.createTopic({ name: "A" });
    await setTopic(mem, "s1", t);
    const plain = await raw.call("mem:add", { ...env("태그 없이"), sessionId: "s1" });
    expect(plain.active).toEqual(["A"]);
    expect(plain.tagged).toBeUndefined();
    expect((await raw.call("ws:topic", { id: t })).members).toEqual([]); // 자동 소속은 없다
    const rec = await raw.call("mem:add", { ...env("자동 소속"), sessionId: "s1", topics: ["A"] });
    expect(Object.keys(rec)).toEqual(["ok", "id", "similar", "tagged"]); // 새 필드는 id·similar 뒤
    expect(rec.tagged).toEqual(["A"]);
    const m = rec.id as number;
    const members = (await raw.call("ws:topic", { id: t })).members;
    expect(members.map((x: any) => x.id)).toEqual([m]);
    expect(members[0].topic_confidence).toBe(1);
    expect(await mem.update(m, { confirm: true, sessionId: "s1" })).toBe(true);
    expect((await mem.list({ ids: [m] }))[0]!.confidence).toBe(2);
    expect((await raw.call("ws:topic", { id: t })).members[0].topic_confidence).toBe(2);
    // 세션 없는 confirm은 전체 신뢰도만
    await mem.update(m, { confirm: true });
    expect((await mem.list({ ids: [m] }))[0]!.confidence).toBe(3);
    expect((await raw.call("ws:topic", { id: t })).members[0].topic_confidence).toBe(2);
  });
}, 30000);

test("기록: 없는 주제 이름은 거부하고 기억을 저장하지 않는다", async () => {
  await withServer(async ({ mem, raw }) => {
    await mem.createTopic({ name: "배포 절차" });
    await mem.createTopic({ name: "릴리스" });
    const before = (await mem.list()).length;
    const r = await raw.call("mem:add", { ...env("규칙"), topics: ["배포", "릴리스"] });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("없는 주제: 배포 (비슷한 주제: 배포 절차 · 전체 2개)");
    expect(r.error).toContain("new_topics: true로 다시 보내면 만든다");
    expect(r.error).not.toContain("없는 주제: 릴리스");
    expect((await mem.list()).length).toBe(before);
    // 빈 이름·60자 초과도 기록 전에 거부한다
    expect((await raw.call("mem:add", { ...env("규칙"), topics: [" "], newTopics: true })).ok).toBe(false);
    expect((await raw.call("mem:add", { ...env("규칙"), topics: ["가".repeat(61)], newTopics: true })).ok).toBe(false);
    expect((await mem.list()).length).toBe(before);
    expect((await mem.topics()).length).toBe(2);
  });
}, 30000);

test("기록: newTopics로 주제 생성", async () => {
  await withServer(async ({ mem, raw }) => {
    const a = await mem.createTopic({ name: "A" });
    const r = await raw.call("mem:add", { ...env("규칙"), topics: ["새 주제", "A"], newTopics: true });
    expect(r.tagged).toEqual(["새 주제", "A"]);
    const made = (await mem.topics()).find((t) => t.name === "새 주제")!;
    expect(made).toMatchObject({ description: "", folders: [], parent_id: null });
    for (const id of [made.id, a]) expect((await raw.call("ws:topic", { id })).members.map((m: any) => m.id)).toEqual([r.id]);
  });
}, 30000);

test("검색: 활성 주제 전체의 태그 기억을 먼저 채운다", async () => {
  await withServer(async ({ mem, raw }) => {
    const up = await mem.createTopic({ name: "상위" });
    const child = (await raw.call("ws:topic:create", { name: "하위", parentId: up })).id;
    const def = (await raw.call("ws:topic:create", { name: "기본", isDefault: true })).id;
    const [a, b, c, d] = [
      await mem.add(env("zebra one")), await mem.add(env("zebra two")),
      await mem.add(env("zebra three")), await mem.add(env("zebra four")),
    ];
    await mem.linkTopic(up, [a]);
    await mem.linkTopic(child, [b]);
    await mem.linkTopic(def, [c]);
    await setTopic(mem, "s1", child);
    const rows = await mem.search(["zebra"], { sessionId: "s1", limit: 4 });
    expect(rows.slice(0, 3).every((r) => r.topic)).toBe(true); // 적용·상위·기본 주제의 태그 기억
    expect(rows.slice(0, 3).map((r) => r.id).sort()).toEqual([a, b, c].sort());
    expect(rows[3]).toMatchObject({ id: d });
    expect(rows[3]!.topic).toBeUndefined();
  });
}, 30000);

const reg = (raw: Raw, sessionId: string, prompt: string, flag: object = { recommend: true }) =>
  raw.call("ws:session:register", { sessionId, prompt, cwd: null, ...flag });
const recommendedOf = async (raw: Raw, sessionId: string) =>
  (await raw.call("ws:board")).sessions.find((s: any) => s.session_id === sessionId).recommended;

test("권장: 첫 요청에만 후보를 싣는다", async () => {
  await withServer(async ({ mem, raw }) => {
    const dash = await mem.createTopic({ name: "대시보드", description: "화면" });
    const rel = await mem.createTopic({ name: "릴리스" });
    await mem.createTopic({ name: "무관" });
    await mem.linkTopic(rel, [await mem.add(env("zebra giraffe 규칙"))]);
    const first = await reg(raw, "s1", "대시보드 zebra giraffe 작업");
    expect(first.recommend).toEqual({
      topics: [
        { id: dash, name: "대시보드", description: "화면", reasons: ["이름 일치"] },
        { id: rel, name: "릴리스", description: "", reasons: ["관련 기억 1건"] },
      ],
    });
    expect(await recommendedOf(raw, "s1")).toBe(1);
    expect((await reg(raw, "s1", "대시보드 다시")).recommend).toBeUndefined(); // 두 번째 요청·재개
  });
}, 30000);

test("권장: 적용 주제가 있으면 싣지 않는다", async () => {
  await withServer(async ({ mem, raw }) => {
    const t = await mem.createTopic({ name: "대시보드" });
    await setTopic(mem, "s1", t);
    expect((await reg(raw, "s1", "대시보드 작업")).recommend).toBeUndefined();
    expect(await recommendedOf(raw, "s1")).toBe(1); // 표시만 켠다
    await raw.call("ws:session:set", { sessionId: "s1", topicId: null });
    expect((await reg(raw, "s1", "대시보드 작업")).recommend).toBeUndefined();
  });
}, 30000);

test("권장: recommend_off·topic-recommend false", async () => {
  await withServer(async ({ A, mem, raw }) => {
    expect(loadConfig(A)["topic-recommend"]).toBe(true); // 기본값
    await mem.createTopic({ name: "대시보드" });
    await mem.registerSession({ sessionId: "s1" });
    await raw.call("ws:session:set", { sessionId: "s1", recommendOff: true });
    expect((await reg(raw, "s1", "대시보드 작업")).recommend).toBeUndefined();
    expect(await recommendedOf(raw, "s1")).toBe(0); // 꺼져 있으면 계산도 표시도 하지 않는다
    const cfgPath = join(A, ".claude", "nunchi.json");
    writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(readFileSync(cfgPath, "utf8")), "topic-recommend": false }));
    expect(loadConfig(A)["topic-recommend"]).toBe(false);
    expect((await reg(raw, "s2", "대시보드 작업")).recommend).toBeUndefined();
    expect(await recommendedOf(raw, "s2")).toBe(0);
  });
}, 30000);

test("권장: 플래그 없는 등록은 recommended를 켜지 않는다", async () => {
  await withServer(async ({ mem, raw }) => {
    await mem.createTopic({ name: "대시보드" });
    expect((await reg(raw, "s1", "대시보드 작업", {})).recommend).toBeUndefined(); // 구버전 훅
    expect(await recommendedOf(raw, "s1")).toBe(0);
    expect((await reg(raw, "s1", "")).recommend).toBeUndefined(); // 빈 프롬프트
    expect(await recommendedOf(raw, "s1")).toBe(0);
    expect((await reg(raw, "s1", "대시보드 작업")).recommend?.topics.length).toBe(1);
  });
}, 30000);

test("권장: 후보 0개면 topics가 빈 배열", async () => {
  await withServer(async ({ mem, raw }) => {
    await mem.createTopic({ name: "대시보드" });
    expect((await reg(raw, "s1", "릴리스 노트 작성")).recommend).toEqual({ topics: [] });
  });
}, 30000);

test("권장: 기본 주제만 활성인 세션에도 싣고, 후보에 기본 주제와 그 상위는 없다", async () => {
  await withServer(async ({ mem, raw }) => {
    const up = await mem.createTopic({ name: "대시보드" });
    await raw.call("ws:topic:create", { name: "대시보드 색상", parentId: up, isDefault: true });
    const other = await mem.createTopic({ name: "대시보드 버튼" });
    const r = await reg(raw, "s1", "대시보드 버튼 색상 수정");
    expect(r.recommend.topics.map((t: any) => t.id)).toEqual([other]);
  });
}, 30000);

test("mem:info: topicTags", async () => {
  await withServer(async ({ raw }) => {
    expect((await raw.call("mem:info")).topicTags).toBe(true);
  });
}, 30000);

test("ws:memory:topics: 기억이 속한 주제 id", async () => {
  await withServer(async ({ mem, raw }) => {
    const m = await mem.add(env("규칙"));
    const [a, b] = [await mem.createTopic({ name: "A" }), await mem.createTopic({ name: "B" })];
    expect((await raw.call("ws:memory:topics", { id: m })).topicIds).toEqual([]);
    await raw.call("ws:topic:link", { topicId: a, memoryIds: [m] });
    await raw.call("ws:topic:link", { topicId: b, memoryIds: [m] });
    expect((await raw.call("ws:memory:topics", { id: m })).topicIds.sort()).toEqual([a, b].sort());
    await raw.call("ws:topic:unlink", { topicId: a, memoryIds: [m] });
    expect((await raw.call("ws:memory:topics", { id: m })).topicIds).toEqual([b]);
  });
}, 30000);

test("ws:topic:rate / unlink → 상태 파일 areas 갱신", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const m = await mem.add(env("규칙"));
    const t = await mem.createTopic({ name: "A" });
    await mem.linkTopic(t, [m]);
    await setTopic(mem, "s1", t);
    expect(readSessionState(docDir, "s1")?.topic?.areas.map((a) => a.id)).toEqual([m]); // 태그하면 주제 신뢰도와 무관하게 바로 들어온다
    await raw.call("ws:topic:rate", { topicId: t, memoryId: m, delta: 1 });
    expect((await raw.call("ws:topic:rate", { topicId: t, memoryId: m, delta: 1 })).confidence).toBe(3);
    expect(readSessionState(docDir, "s1")?.topic?.areas.map((a) => a.id)).toEqual([m]);
    expect((await raw.call("ws:topic:unlink", { topicId: t, memoryIds: [m] })).count).toBe(1);
    expect(readSessionState(docDir, "s1")?.topic?.areas).toEqual([]);
  });
}, 30000);

test("mem:remove → 상태 파일 areas에서 제거", async () => {
  await withServer(async ({ mem, docDir }) => {
    const m = await mem.add(env("사라질 규칙", 3));
    const t = await mem.createTopic({ name: "A" });
    await mem.linkTopic(t, [m]);
    await setTopic(mem, "s1", t);
    expect(readSessionState(docDir, "s1")?.topic?.areas.length).toBe(1);
    expect(await mem.remove(m)).toBe(true);
    expect(readSessionState(docDir, "s1")?.topic?.areas).toEqual([]);
  });
}, 30000);

test("ws:session:end → 행·파일 삭제 / ws:board 라벨", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const t = await mem.createTopic({ name: "A" });
    await mem.registerSession({ sessionId: "s1", title: null, cwd: "/p", prompt: "첫 프롬프트" });
    await setTopic(mem, "s1", t);
    expect(existsSync(join(sessionsDir(docDir), "s1.json"))).toBe(true);
    const board = await raw.call("ws:board");
    expect(board.sessions[0]).toMatchObject({ session_id: "s1", topic_id: t, label: "첫 프롬프트 · s1" });
    expect((await raw.call("ws:topic", { id: t })).sessions.length).toBe(1);
    await mem.endSession("s1");
    expect((await raw.call("ws:board")).sessions).toEqual([]);
    expect(existsSync(join(sessionsDir(docDir), "s1.json"))).toBe(false);
  });
}, 30000);

test("ws:session:set: 등록 안 된·종료된 세션은 거부하고 행을 만들지 않는다", async () => {
  await withServer(async ({ mem, raw, docDir }) => {
    const t = await mem.createTopic({ name: "A" });
    const r = await raw.call("ws:session:set", { sessionId: "ghost", topicId: t });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("세션 없음: ghost");
    await setTopic(mem, "s1", t);
    await mem.endSession("s1");
    expect((await raw.call("ws:session:set", { sessionId: "s1", topicId: null })).ok).toBe(false);
    expect((await raw.call("ws:board")).sessions).toEqual([]);
    expect(existsSync(join(sessionsDir(docDir), "s1.json"))).toBe(false);
  });
}, 30000);

test("ws:topic:create/update: 이름 60·설명 200·폴더 200자 상한", async () => {
  await withServer(async ({ raw }) => {
    expect((await raw.call("ws:topic:create", { name: "가".repeat(61) })).error).toContain("60자");
    expect((await raw.call("ws:topic:create", { name: "A", description: "d".repeat(201) })).error).toContain("200자");
    expect((await raw.call("ws:topic:create", { name: "A", folders: ["f".repeat(201)] })).error).toContain("200자");
    const { id } = await raw.call("ws:topic:create", { name: "A" });
    expect((await raw.call("ws:topic:update", { id, name: "가".repeat(61) })).ok).toBe(false);
    expect((await raw.call("ws:board")).topics.map((x: any) => x.name)).toEqual(["A"]);
  });
}, 30000);

test("만료 세션: 서버 기동 시 행과 상태 파일 삭제", async () => {
  const A = mkdtempSync(join(tmpdir(), "nunchi-ws-"));
  await assignFreePort(A);
  const docDir = resolveDocDir(A, loadConfig(A));
  let mem = await connectMemory(A);
  try {
    const t = await mem.createTopic({ name: "A" });
    await setTopic(mem, "old", t);
    await setTopic(mem, "recent", t);
    await mem.shutdown(); // 서버가 db를 닫은 뒤 응답한다 — 직접 열어 last_seen을 25시간 전으로
    const db = new Database(join(docDir, "memory.db"));
    db.run(`UPDATE sessions SET last_seen = strftime('%Y-%m-%d %H:%M:%f','now','-25 hours') WHERE session_id = 'old'`);
    db.close();
    mem = await connectMemory(A); // 새 서버의 기동 시 expire()
    expect(existsSync(join(sessionsDir(docDir), "old.json"))).toBe(false);
    expect(existsSync(join(sessionsDir(docDir), "recent.json"))).toBe(true);
    expect((await mem.sessionState("old")).topic).toBe(null);
    expect((await mem.sessionState("recent")).topic?.id).toBe(t);
  } finally {
    await mem.shutdown();
    await rmProject(A);
  }
}, 30000);

test("ws:changed broadcast / 잘못된 sessionId 거부", async () => {
  await withServer(async ({ raw }) => {
    const changed = new Promise<void>((res) => raw.once("ws:changed", () => res()));
    await raw.call("ws:topic:create", { name: "A" });
    await changed;
    const bad = await raw.call("ws:session:set", { sessionId: "../x", topicId: null });
    expect(bad.ok).toBe(false);
    expect((await raw.call("ws:board")).ok).toBe(true);
  });
}, 30000);

test("link·흡수 승격도 ws:changed를 방송한다 (대시보드 관계 줄 갱신)", async () => {
  await withServer(async ({ mem, raw }) => {
    let n = 0;
    raw.on("ws:changed", () => n++);
    // 같은 소켓의 메시지는 순서가 지켜진다 — 왕복 한 번이면 그 전의 방송은 모두 도착해 있다
    const settled = async () => { await raw.call("ws:board"); return n; };
    const a = await mem.add(env("규칙 A"));
    const b = await mem.add(env("규칙 B"));
    const o = await mem.add({ section: "observe", area: "[환경: 의심]", rule: "r", evidence: "e" });
    const before = await settled();
    expect(await mem.link(a, [b])).toBe(true);
    const afterLink = await settled();
    expect(afterLink).toBe(before + 1);
    expect(await mem.promoteInto([o], a)).toBe(true);
    expect(await settled()).toBe(afterLink + 1);
  });
}, 30000);

test("mem:update confirm: 잘못된 sessionId는 confirm 적용 전에 거부 (반쯤 적용 금지)", async () => {
  await withServer(async ({ mem, raw }) => {
    const m = await mem.add(env("규칙"));
    const bad = await raw.call("mem:update", { id: m, confirm: true, sessionId: "../x" });
    expect(bad.ok).toBe(false);
    expect((await mem.list({ ids: [m] }))[0]!.confidence).toBe(1);
  });
}, 30000);

test("ws:topic:create/update: null·undefined 필드는 문자열 \"null\"이 되지 않는다", async () => {
  await withServer(async ({ raw }) => {
    const { id } = await raw.call("ws:topic:create", { name: "A", description: null });
    const t = (await raw.call("ws:board")).topics.find((x: any) => x.id === id);
    expect(t.description).toBe("");
    expect((await raw.call("ws:topic:update", { id, name: null, description: "설명" })).updated).toBe(true);
    const u = (await raw.call("ws:board")).topics.find((x: any) => x.id === id);
    expect(u).toMatchObject({ name: "A", description: "설명" });
  });
}, 30000);

test("ws:topic:rate: 1·-1 외의 delta는 거부", async () => {
  await withServer(async ({ mem, raw }) => {
    const m = await mem.add(env("규칙"));
    const t = await mem.createTopic({ name: "A" });
    await mem.linkTopic(t, [m]);
    for (const delta of [0, 2, "x", undefined]) {
      const r = await raw.call("ws:topic:rate", { topicId: t, memoryId: m, delta });
      expect(r.ok).toBe(false);
    }
    expect((await raw.call("ws:topic:rate", { topicId: t, memoryId: m, delta: 1 })).confidence).toBe(2);
    expect((await raw.call("ws:topic:rate", { topicId: t, memoryId: m, delta: -1 })).confidence).toBe(1);
  });
}, 30000);

test("cfg:get·cfg:set — 바꾼 키만 nunchi.json에 쓰고 다른 키는 보존, 잘못된 키·값·손상 파일은 거부", async () => {
  await withServer(async ({ A, raw }) => {
    const file = join(A, ".claude", "nunchi.json");
    const read = () => JSON.parse(readFileSync(file, "utf8"));
    const before = await raw.call("cfg:get");
    expect(before.ok).toBe(true);
    expect(before.config["check-agent-calls"]).toBe(4);
    expect(before.source["check-agent-calls"]).toBe("default");
    expect(before.source.port).toBe("project"); // assignFreePort가 쓴 키
    expect(before.running.port).toBe(read().port);
    // memory-config.json 기본값 (initMemory가 만든 파일)
    expect(before.memory).toMatchObject({ db: "memory.db", host: false, web: false, token: false, model: null, modelProvider: "claude" });

    const set = await raw.call("cfg:set", { key: "check-agent-calls", value: 0 });
    expect(set.ok).toBe(true);
    expect(set.config["check-agent-calls"]).toBe(0);
    expect(set.source["check-agent-calls"]).toBe("project");
    expect(read()).toEqual({ port: before.running.port, "check-agent-calls": 0 });

    expect((await raw.call("cfg:set", { key: "policy-priority", value: "ponytail" })).config["policy-priority"]).toBe("ponytail");
    const reset = await raw.call("cfg:set", { key: "policy-priority", reset: true });
    expect(reset.config["policy-priority"]).toBe(null);
    expect(Object.hasOwn(read(), "policy-priority")).toBe(false);

    // 실행 중인 서버가 고정한 키, 타입이 틀린 값은 거부 — 파일은 그대로
    for (const bad of [
      { key: "port", value: 1 },
      { key: "path", value: "elsewhere" },
      { key: "check-agent-calls", value: -1 },
      { key: "check-agent-calls", value: null },
      { key: "check-output", value: "true" },
      { key: "policy-priority", value: "calibration" },
    ]) {
      const r = await raw.call("cfg:set", bad);
      expect(r.ok).toBe(false);
    }
    expect(read()).toEqual({ port: before.running.port, "check-agent-calls": 0 });

    // 해석되지 않는 파일은 덮어쓰지 않는다
    writeFileSync(file, "{ broken");
    expect((await raw.call("cfg:set", { key: "check-output", value: true })).ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("{ broken");
  });
});

test("cfg:server — 검사에 걸리면 아무것도 쓰지 않고, 통과하면 두 파일을 쓰고 서버가 새 설정으로 다시 뜬다", async () => {
  const A = mkdtempSync(join(tmpdir(), "nunchi-ws-"));
  await assignFreePort(A);
  let mem = await connectMemory(A);
  const open = async () => {
    const s = ioc(`http://127.0.0.1:${resolveMemoryPort(A)}`, { reconnection: false }) as Raw;
    s.call = (ev, p) => (p === undefined ? s.timeout(5000).emitWithAck(ev) : s.timeout(5000).emitWithAck(ev, p));
    await new Promise<void>((res, rej) => { s.once("connect", () => res()); s.once("connect_error", rej); });
    return s;
  };
  /** 서버가 끝났다가(disconnect) 다시 뜰 때까지 — noSpawn이라 스스로 다시 뜬 서버에만 붙는다 */
  const reborn = async (old: Raw) => {
    await new Promise<void>((res) => (old.disconnected ? res() : old.once("disconnect", () => res())));
    for (let i = 0; i < 60; i++) {
      try { return await connectMemory(A, { noSpawn: true }); } catch { await new Promise((r) => setTimeout(r, 250)); }
    }
    throw new Error("서버가 다시 뜨지 않았다");
  };
  let raw = await open();
  try {
    const nunchi = join(A, ".claude", "nunchi.json");
    const docDir = resolveDocDir(A, loadConfig(A));
    const memCfg = join(docDir, "memory-config.json");
    const port = resolveMemoryPort(A);
    const before = [readFileSync(nunchi, "utf8"), readFileSync(memCfg, "utf8")];
    expect((await raw.call("cfg:get")).providers).toEqual(["claude", "codex", "gemini"]);

    // 잘못된 키·값은 통째로 거부 — 함께 보낸 멀쩡한 값도 쓰지 않는다
    for (const bad of [
      { nunchi: { port: 0 } },
      { nunchi: { path: "  " } },
      { nunchi: { "auto-start": false } }, // cfg:set의 키
      { memory: { db: "../escape.db" } },
      { memory: { db: ".." } },
      { memory: { model: "haiku & calc" } }, // CLI 인자로 넘어가는 값
      { memory: { modelProvider: "nope" } },
      { memory: { modelProvider: "constructor" } },
      { memory: { host: "true" } },
      { memory: { token: "" } },
      { memory: { settingsKey: "x" } }, // 보안 키는 cfg:key로만
      { nunchi: { port: 1 }, memory: { web: "yes" } },
    ]) expect((await raw.call("cfg:server", bad)).ok).toBe(false);
    expect([readFileSync(nunchi, "utf8"), readFileSync(memCfg, "utf8")]).toEqual(before);

    // 포트는 그대로 두고 memory-config.json만 — 같은 포트에서 다시 뜬다. 보내지 않은 키는 그대로
    const r1 = await raw.call("cfg:server", { memory: { model: "haiku", modelProvider: "codex", token: "s3cret" } });
    expect(r1).toMatchObject({ ok: true, restart: true, port, web: false });
    expect(JSON.parse(readFileSync(memCfg, "utf8"))).toMatchObject({ db: "memory.db", model: "haiku", modelProvider: "codex", token: "s3cret" });
    expect(readFileSync(nunchi, "utf8")).toBe(before[0]);
    mem = await reborn(raw); // 새 토큰으로 붙는다 (resolveMemoryConn이 파일에서 읽는다)
    const tokened = ioc(`http://127.0.0.1:${port}`, { reconnection: false, auth: { token: "s3cret" } }) as Raw;
    tokened.call = (ev, p) => tokened.timeout(5000).emitWithAck(ev, p ?? {});
    await new Promise<void>((res, rej) => { tokened.once("connect", () => res()); tokened.once("connect_error", rej); });
    const g1 = await tokened.call("cfg:get");
    expect(g1.memory).toMatchObject({ model: "haiku", modelProvider: "codex", token: true });
    expect(JSON.stringify(g1)).not.toContain("s3cret");

    // 폴더·포트를 옮기고 토큰을 없앤다 — 새 폴더에 설정 파일이 없으면 지금 파일을 이어받는다
    const next = createServer().listen(0, "127.0.0.1");
    await new Promise((res) => next.once("listening", res));
    const newPort = (next.address() as { port: number }).port;
    await new Promise((res) => next.close(res));
    await mem.add(env("옛 폴더의 기억"));
    const r2 = await tokened.call("cfg:server", { nunchi: { path: "data/mem", port: newPort }, memory: { token: null, web: true } });
    expect(r2).toMatchObject({ ok: true, restart: true, port: newPort, web: true });
    expect(JSON.parse(readFileSync(nunchi, "utf8"))).toEqual({ port: newPort, path: "data/mem" });
    expect(JSON.parse(readFileSync(join(A, "data", "mem", "memory-config.json"), "utf8")))
      .toMatchObject({ model: "haiku", modelProvider: "codex", token: null, web: true });
    mem = await reborn(tokened);
    raw.close();
    raw = await open();
    const g2 = await raw.call("cfg:get");
    expect(g2.running).toEqual({ docDir: join(A, "data", "mem"), port: newPort });
    expect(await mem.list()).toEqual([]); // 기억은 옮기지 않는다 — 새 폴더의 DB
    expect((await fetch(`http://127.0.0.1:${newPort}/`)).status).toBe(200); // web: true로 대시보드가 뜬다

    // nunchi의 null = 키 삭제
    expect((await raw.call("cfg:server", { nunchi: { path: null } })).ok).toBe(true);
    expect(JSON.parse(readFileSync(nunchi, "utf8"))).toEqual({ port: newPort });
    mem = await reborn(raw);
  } finally {
    raw.close();
    await mem.shutdown();
    await rmProject(A);
  }
}, 60000);

test("cfg:key — 보안 키를 설정하면 cfg:get·cfg:set은 맞는 키로만 열리고, 파일에는 해시만 남는다", async () => {
  await withServer(async ({ A, raw, docDir }) => {
    const nunchi = join(A, ".claude", "nunchi.json");
    const memCfg = join(docDir, "memory-config.json");
    const before = readFileSync(nunchi, "utf8");
    expect((await raw.call("cfg:get")).keySet).toBe(false);

    // 짧은 키·형식이 틀린 next는 거부
    expect((await raw.call("cfg:key", { next: "abc" })).ok).toBe(false);
    expect((await raw.call("cfg:key", {})).ok).toBe(false);

    const set = await raw.call("cfg:key", { next: "open sesame" });
    expect(set.ok).toBe(true);
    expect(set.keySet).toBe(true);
    expect(JSON.stringify(set)).not.toContain("scrypt$"); // 응답에 해시가 실리지 않는다
    const file =JSON.parse(readFileSync(memCfg, "utf8"));
    expect(file.settingsKey).toStartWith("scrypt$");
    expect(readFileSync(memCfg, "utf8")).not.toContain("open sesame");
    expect(file.db).toBe("memory.db"); // 다른 키 보존

    // 키 없음·틀린 키: 읽기는 locked만, 쓰기는 거부 (파일 그대로)
    for (const secret of [undefined, "wrong key"]) {
      const g = await raw.call("cfg:get", { secret });
      expect(g).toEqual({ ok: true, locked: true });
      expect((await raw.call("cfg:set", { key: "check-output", value: true, secret })).ok).toBe(false);
      expect((await raw.call("cfg:key", { next: null, secret })).ok).toBe(false);
    }
    expect(readFileSync(nunchi, "utf8")).toBe(before);

    // 맞는 키: 읽기·쓰기·변경
    const ok = await raw.call("cfg:get", { secret: "open sesame" });
    expect(ok.config["check-output"]).toBe(false);
    expect((await raw.call("cfg:set", { key: "check-output", value: true, secret: "open sesame" })).ok).toBe(true);
    expect((await raw.call("cfg:key", { next: "second key", secret: "open sesame" })).ok).toBe(true);
    expect((await raw.call("cfg:get", { secret: "open sesame" })).locked).toBe(true);
    expect((await raw.call("cfg:get", { secret: "second key" })).locked).toBeUndefined();

    // 해제는 지금 키로 — 그 뒤엔 키 없이 열린다
    const off = await raw.call("cfg:key", { next: null, secret: "second key" });
    expect(off.keySet).toBe(false);
    expect(Object.hasOwn(JSON.parse(readFileSync(memCfg, "utf8")), "settingsKey")).toBe(false);
    expect((await raw.call("cfg:get")).locked).toBeUndefined();

    // 키를 잊었을 때: 파일에서 settingsKey를 지우면 재시작 없이 풀린다. 손상된 파일은 잠근 채로 둔다
    await raw.call("cfg:key", { next: "forgotten" });
    writeFileSync(memCfg, JSON.stringify({ ...file, settingsKey: undefined }));
    expect((await raw.call("cfg:get")).locked).toBeUndefined();
    writeFileSync(memCfg, "{ broken");
    expect((await raw.call("cfg:get")).locked).toBe(true);
  });
});
