// bun test tests/topics.test.ts
// 주제·작업공간·세션 저장소 검증 (소켓 계층 제외) — store.test.ts와 같은 패턴.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore, rebuildDerived } from "../memory/store.ts";
import { TOPIC_DEPTH_MAX, createTopicStore, sessionLabel } from "../memory/topics.ts";
import { promptTokens } from "../memory/tokens.ts";

const setup = () => {
  const db = new Database(":memory:");
  const mem = createMemoryStore(db);
  const topics = createTopicStore(db);
  return { db, mem, topics };
};
const add = (mem: ReturnType<typeof createMemoryStore>, over: Partial<Parameters<ReturnType<typeof createMemoryStore>["add"]>[0]> = {}) =>
  mem.add({ section: "env", area: "[환경: 테스트]", rule: "규칙", evidence: "근거", ...over });

test("create: 빈 이름·중복 이름 throw", () => {
  const { topics } = setup();
  expect(() => topics.create({ name: "  " })).toThrow();
  topics.create({ name: "대시보드" });
  expect(() => topics.create({ name: "대시보드" })).toThrow("이미 있는 주제 이름: 대시보드");
  const other = topics.create({ name: "기타" });
  expect(() => topics.update(other, { name: " 대시보드 " })).toThrow("이미 있는 주제 이름: 대시보드");
  expect(() => topics.update(other, { name: "  " })).toThrow("주제 이름이 비어 있다");
  expect(topics.get(other)?.name).toBe("기타"); // 실패한 이름 변경은 반영되지 않는다
});

test("create/update: 이름 60·설명 200·폴더 200자 상한", () => {
  const { topics } = setup();
  expect(() => topics.create({ name: "가".repeat(61) })).toThrow("60자");
  expect(() => topics.create({ name: "A", description: "d".repeat(201) })).toThrow("200자");
  expect(() => topics.create({ name: "A", folders: ["f".repeat(201)] })).toThrow("200자");
  const t = topics.create({ name: "가".repeat(60), description: "d".repeat(200), folders: ["f".repeat(200)] });
  expect(() => topics.update(t, { name: "가".repeat(61) })).toThrow("60자");
  expect(() => topics.update(t, { folders: ["f".repeat(201)] })).toThrow("200자");
  expect(topics.update(t, {})).toBe(true); // 안 보낸 필드는 상한 검사도 없다
});

test("setFolders: 공백 제거 저장, 빈 경로 무시", () => {
  const { topics } = setup();
  const t = topics.create({ name: "F", folders: ["  a/b  ", " ", "c"] });
  expect(topics.get(t)?.folders).toEqual(["a/b", "c"]);
});

test("create/get/update/list: 폴더는 입력 순서, update는 폴더 전체 교체", () => {
  const { topics } = setup();
  const t = topics.create({ name: " UI ", description: "d", folders: ["b/x", "a/y"] });
  expect(topics.get(t)?.name).toBe("UI");
  expect(topics.get(t)?.folders).toEqual(["b/x", "a/y"]);
  expect(topics.byName("UI")?.id).toBe(t);
  expect(topics.update(t, { folders: ["c"] })).toBe(true);
  expect(topics.get(t)?.folders).toEqual(["c"]);
  expect(topics.update(999, { name: "x" })).toBe(false);
  expect(topics.list()[0]?.memberCount).toBe(0);
});

test("link: 초기 주제 신뢰도 = 전체 신뢰도, 중복 무시", () => {
  const { mem, topics } = setup();
  const m = add(mem, { confidence: 3 });
  const t = topics.create({ name: "A" });
  expect(topics.link(t, [m])).toBe(1);
  expect(topics.members(t)[0]?.topic_confidence).toBe(3);
  expect(topics.link(t, [m])).toBe(0);
  expect(topics.topicsOf(m)).toEqual([t]);
  expect(() => topics.link(999, [m])).toThrow();
  expect(() => topics.link(t, [999])).toThrow();
});

test("rate: 하한 1", () => {
  const { mem, topics } = setup();
  const m = add(mem);
  const other = add(mem);
  const t = topics.create({ name: "A" });
  topics.link(t, [m]);
  expect(topics.rate(t, m, -1)).toBe(1);
  expect(topics.rate(t, m, 1)).toBe(2);
  expect(topics.rate(t, other, 1)).toBe(null);
});

test("areas: 태그된 기억 전부(주제 신뢰도순)·observe 제외·코어 제외·30개 상한", () => {
  const { mem, topics } = setup();
  const t = topics.create({ name: "A" });
  const core = add(mem, { section: "prevent", area: "코어", confidence: 3 });
  const one = add(mem, { area: "영역1", confidence: 1 });
  const three = add(mem, { area: "영역3", confidence: 3 });
  const two = add(mem, { area: "영역2", confidence: 2 });
  const obs = add(mem, { section: "observe", area: "관찰영역", confidence: 3 });
  topics.link(t, [core, one, three, two, obs]); // 초기 주제 신뢰도 = 전체 신뢰도 (1·3·2)
  expect(topics.areas(t).map((a) => a.area)).toEqual(["영역3", "영역2", "영역1"]);
  const many = Array.from({ length: 35 }, (_, i) => add(mem, { area: `영역${i}`, confidence: 3 }));
  topics.link(t, many);
  expect(topics.areas(t)).toHaveLength(30);
});

test("remove(기억): 소속 행 정리", () => {
  const { mem, topics } = setup();
  const m = add(mem);
  const t = topics.create({ name: "A" });
  topics.link(t, [m]);
  mem.remove(m);
  expect(topics.memberIds(t)).not.toContain(m);
});

test("rebuildDerived: replay가 지운 기억의 소속 행 정리", () => {
  const { db, mem, topics } = setup();
  const m = add(mem);
  const keep = add(mem);
  const t = topics.create({ name: "A" });
  topics.link(t, [m, keep]);
  // 저널에는 remove가 있는데 소속 행은 남은 드리프트 상태 (기억 행·소속 행 정리 없이 이벤트만 추가)
  db.run(`INSERT INTO events (type, entry_id, payload, ts) VALUES ('remove', ?, '{}', datetime('now'))`, [m]);
  rebuildDerived(db);
  expect(topics.memberIds(t)).toEqual([keep]);
});

test("replay 후 소속·주제 신뢰도 보존", () => {
  const { db, mem, topics } = setup();
  const m = add(mem);
  const t = topics.create({ name: "A" });
  topics.link(t, [m]);
  topics.rate(t, m, 1);
  const before = topics.members(t).map((x) => [x.id, x.topic_confidence]);
  rebuildDerived(db);
  expect(topics.members(t).map((x) => [x.id, x.topic_confidence])).toEqual(before);
  expect(before).toEqual([[m, 2]]);
});

test("remove(주제): 기억 보존·세션 해제", () => {
  const { mem, topics } = setup();
  const m = add(mem);
  const t = topics.create({ name: "A", folders: ["f"] });
  topics.link(t, [m]);
  topics.registerSession({ sessionId: "s1", prompt: "hi" });
  topics.setSessionTopic("s1", t);
  const rev = topics.session("s1")!.topic_rev;
  expect(topics.remove(t)).toEqual(["s1"]);
  expect(topics.session("s1")?.topic_id).toBe(null);
  expect(topics.session("s1")?.topic_rev).toBe(rev + 1);
  expect(mem.get(m)).not.toBe(null);
  expect(topics.get(t)).toBe(null);
  expect(topics.memberIds(t)).toEqual([]);
});

test("registerSession: first_prompt는 처음 값 유지, title은 갱신 / sessionLabel 폴백", () => {
  const { topics } = setup();
  topics.registerSession({ sessionId: "abcd1234", prompt: "첫 프롬프트" });
  topics.registerSession({ sessionId: "abcd1234", prompt: "두번째" });
  expect(topics.session("abcd1234")?.first_prompt).toBe("첫 프롬프트");
  expect(sessionLabel(topics.session("abcd1234")!)).toBe("첫 프롬프트 · abcd");
  topics.registerSession({ sessionId: "abcd1234", title: "이름" });
  topics.registerSession({ sessionId: "abcd1234" });
  expect(topics.session("abcd1234")?.title).toBe("이름");
  expect(sessionLabel(topics.session("abcd1234")!)).toBe("이름");
  expect(() => topics.setSessionTopic("abcd1234", 999)).toThrow();
});

test("setSessionTopic: 행 없으면 생성, bumpRev, endSession", () => {
  const { topics } = setup();
  const t = topics.create({ name: "A" });
  topics.setSessionTopic("new", t);
  expect(topics.session("new")?.topic_id).toBe(t);
  expect(topics.bumpRev("new")).toBe(1);
  expect(topics.sessions().map((s) => s.session_id)).toEqual(["new"]);
  topics.endSession("new");
  expect(topics.session("new")).toBe(null);
});

test("expireSessions: 24시간 초과만 삭제", () => {
  const { db, topics } = setup();
  topics.registerSession({ sessionId: "old" });
  topics.registerSession({ sessionId: "recent" });
  const set = (id: string, h: number) =>
    db.run(`UPDATE sessions SET last_seen = strftime('%Y-%m-%d %H:%M:%f','now','-${h} hours') WHERE session_id = ?`, [id]);
  set("old", 25);
  set("recent", 23);
  expect(topics.expireSessions()).toEqual(["old"]);
  expect(topics.session("recent")).not.toBe(null);
  // now 인자: 2시간 뒤 기준이면 23시간 전 세션도 만료
  expect(topics.expireSessions(new Date(Date.now() + 2 * 3600_000))).toEqual(["recent"]);
  expect(topics.sessions()).toEqual([]);
});

test("confirmInTopic: 소속만 +1", () => {
  const { mem, topics } = setup();
  const a = add(mem);
  const b = add(mem);
  const t = topics.create({ name: "A" });
  topics.link(t, [a]);
  topics.setSessionTopic("s", t);
  expect(topics.confirmInTopic("s", a)).toBe(true);
  expect(topics.members(t)[0]?.topic_confidence).toBe(2);
  expect(topics.confirmInTopic("s", b)).toBe(false);
  expect(topics.confirmInTopic("none", a)).toBe(false);
});

test("마이그레이션: 0.14.0 DB의 sessions.topic_id가 적용 주제로 옮겨진다", () => {
  const db = new Database(":memory:");
  // 0.14.0 스키마를 손으로 만든다 (parent_id·is_default·session_topics·recommend_* 없음)
  db.run(`CREATE TABLE topics (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`);
  db.run(`CREATE TABLE sessions (session_id TEXT PRIMARY KEY, title TEXT, first_prompt TEXT NOT NULL DEFAULT '', cwd TEXT,
    topic_id INTEGER, topic_rev INTEGER NOT NULL DEFAULT 0, last_seen TEXT NOT NULL)`);
  db.run(`INSERT INTO topics (id, name) VALUES (7, 'A')`);
  db.run(`INSERT INTO sessions (session_id, topic_id, topic_rev, last_seen) VALUES ('s1', 7, 3, '2026-12-01 00:00:00.000')`);
  db.run(`INSERT INTO sessions (session_id, last_seen) VALUES ('s2', '2026-12-01 00:00:00.000')`);
  for (let i = 0; i < 2; i++) {
    createTopicStore(db);
    expect(db.query(`SELECT session_id, topic_id, at FROM session_topics`).all())
      .toEqual([{ session_id: "s1", topic_id: 7, at: "2026-12-01 00:00:00.000" }]);
    expect(db.query(`SELECT count(*) AS n FROM sessions WHERE topic_id IS NOT NULL`).get()).toEqual({ n: 0 });
    expect(db.query(`SELECT topic_rev, recommend_off, recommended FROM sessions WHERE session_id = 's1'`).get())
      .toEqual({ topic_rev: 3, recommend_off: 0, recommended: 0 });
    expect(db.query(`SELECT parent_id, is_default FROM topics WHERE id = 7`).get()).toEqual({ parent_id: null, is_default: 0 });
  }
  expect(createTopicStore(db).session("s1")?.topic_id).toBe(7); // 대표 주제 계산값
});

test("활성 주제: 상속·정렬·대표 주제", () => {
  const { topics } = setup();
  const a = topics.create({ name: "A" });
  const b = topics.create({ name: "B", parentId: a });
  const c = topics.create({ name: "C" });
  topics.applyTopics("s", [b, c], "replace");
  expect(topics.activeTopics("s")).toEqual([
    { id: a, applied: false, depth: 1, isDefault: false },
    { id: c, applied: true, depth: 1, isDefault: false },
    { id: b, applied: true, depth: 2, isDefault: false },
  ]);
  expect(topics.primaryTopic("s")).toBe(b);
  expect(topics.session("s")?.topic_id).toBe(b);
  expect(topics.sessions()[0]?.topic_id).toBe(b);
  // 깊이가 같으면 가장 최근에 적용된 것
  const d = topics.create({ name: "D" });
  topics.applyTopics("s2", [d], "replace");
  topics.applyTopics("s2", [c], "add");
  expect(topics.primaryTopic("s2")).toBe(c);
});

test("적용: replace·add·remove", () => {
  const { topics } = setup();
  const [a, b, c] = ["A", "B", "C"].map((name) => topics.create({ name }));
  const applied = () => topics.activeTopics("s").filter((t) => t.applied).map((t) => t.id);
  topics.applyTopics("s", [a, b], "replace");
  expect(applied()).toEqual([a, b]);
  topics.applyTopics("s", [c], "add");
  expect(applied()).toEqual([a, b, c]);
  topics.applyTopics("s", [a], "remove");
  expect(applied()).toEqual([b, c]);
  topics.applyTopics("s", [c], "replace");
  expect(applied()).toEqual([c]);
  expect(() => topics.applyTopics("s", [999], "add")).toThrow("주제 #999 없음");
  expect(applied()).toEqual([c]);
  topics.setSessionTopic("s", null);
  expect(applied()).toEqual([]);
  expect(topics.session("s")?.topic_id).toBe(null);
});

test("confirmInTopic: 태그가 붙은 활성 주제 전부 +1", () => {
  const { mem, topics } = setup();
  const m = add(mem);
  const a = topics.create({ name: "A" });
  const b = topics.create({ name: "B", parentId: a });
  const other = topics.create({ name: "O" });
  topics.link(a, [m]);
  topics.link(b, [m]);
  topics.link(other, [m]);
  topics.applyTopics("s", [b], "replace");
  expect(topics.confirmInTopic("s", m)).toBe(true);
  const conf = (t: number) => topics.members(t)[0]?.topic_confidence;
  expect([conf(a), conf(b), conf(other)]).toEqual([2, 2, 1]);
});

test("세션 종료·만료가 session_topics를 지운다", () => {
  const { db, topics } = setup();
  const t = topics.create({ name: "A" });
  topics.setSessionTopic("end", t);
  topics.setSessionTopic("old", t);
  topics.endSession("end");
  db.run(`UPDATE sessions SET last_seen = strftime('%Y-%m-%d %H:%M:%f','now','-25 hours') WHERE session_id = 'old'`);
  expect(topics.expireSessions()).toEqual(["old"]);
  expect(db.query(`SELECT count(*) AS n FROM session_topics`).get()).toEqual({ n: 0 });
});

test("기본 주제: 적용 없이 활성", () => {
  const { db, mem, topics } = setup();
  const m = add(mem);
  const p = topics.create({ name: "P" });
  const d = topics.create({ name: "D", parentId: p, isDefault: true });
  topics.link(d, [m]);
  topics.registerSession({ sessionId: "s" });
  const defaultOnly = () => {
    expect(topics.activeTopics("s")).toEqual([
      { id: p, applied: false, depth: 1, isDefault: false },
      { id: d, applied: false, depth: 2, isDefault: true },
    ]);
    expect(topics.primaryTopic("s")).toBe(null);
    expect(topics.session("s")?.topic_id).toBe(null);
    expect(db.query(`SELECT count(*) AS n FROM session_topics`).get()).toEqual({ n: 0 });
  };
  defaultOnly();
  expect(topics.activeMemberIds("s")).toEqual([m]);
  topics.applyTopics("s", [], "replace");
  defaultOnly();
  topics.applyTopics("s", [d], "add");
  expect(topics.activeTopics("s")[1]).toEqual({ id: d, applied: true, depth: 2, isDefault: true });
  expect(topics.primaryTopic("s")).toBe(d);
});

test("권장 표시: markRecommended는 처음만 true, setRecommendOff 켜고 끄기", () => {
  const { topics } = setup();
  topics.registerSession({ sessionId: "s" });
  expect(topics.markRecommended("s")).toBe(true);
  expect(topics.markRecommended("s")).toBe(false);
  topics.setRecommendOff("s", true);
  expect(topics.session("s")).toMatchObject({ recommended: 1, recommend_off: 1 });
  topics.setRecommendOff("s", false);
  expect(topics.session("s")?.recommend_off).toBe(0);
});

test("계층: 순환 거부", () => {
  const { topics } = setup();
  const a = topics.create({ name: "A" });
  const b = topics.create({ name: "B", parentId: a });
  const c = topics.create({ name: "C", parentId: b });
  for (const p of [a, b, c]) expect(() => topics.update(a, { parentId: p })).toThrow("순환");
  expect(() => topics.create({ name: "D", parentId: 999 })).toThrow("상위 주제 #999 없음");
  expect(topics.get(a)?.parent_id).toBe(null); // 거부된 변경은 반영되지 않는다
  expect(topics.chain(c)).toEqual([a, b, c]);
  expect(topics.children(a).map((t) => t.id)).toEqual([b]);
});

test("계층: 깊이 6단계 거부", () => {
  const { topics } = setup();
  let p = topics.create({ name: "L1" });
  for (let i = 2; i <= TOPIC_DEPTH_MAX; i++) p = topics.create({ name: `L${i}`, parentId: p });
  expect(() => topics.create({ name: "L6", parentId: p })).toThrow(`${TOPIC_DEPTH_MAX}단계`);
  // 하위 사슬 포함 이동: X › Y(2단계)를 4단계 주제 밑으로 옮기면 Y가 6단계가 된다
  const x = topics.create({ name: "X" });
  topics.create({ name: "Y", parentId: x });
  const l4 = topics.chain(p)[3]!;
  expect(() => topics.update(x, { parentId: l4 })).toThrow(`${TOPIC_DEPTH_MAX}단계`);
  expect(topics.update(x, { parentId: topics.chain(p)[2]! })).toBe(true); // 3단계 밑이면 Y가 5단계
  expect(topics.update(x, { parentId: null })).toBe(true);
  expect(topics.get(x)?.parent_id).toBe(null);
});

test("계층: 상위 삭제 시 하위 재연결·기억 보존", () => {
  const { mem, topics } = setup();
  const m = add(mem);
  const a = topics.create({ name: "A" });
  const b = topics.create({ name: "B", parentId: a });
  const c = topics.create({ name: "C", parentId: b });
  topics.link(b, [m]);
  topics.link(c, [m]);
  topics.remove(b);
  expect(topics.get(c)?.parent_id).toBe(a);
  expect(topics.memberIds(b)).toEqual([]);
  expect(topics.memberIds(c)).toEqual([m]);
  expect(mem.get(m)).not.toBe(null);
  topics.remove(a); // 상위가 없던 주제를 지우면 하위는 최상위가 된다
  expect(topics.get(c)?.parent_id).toBe(null);
});

test("계층: list 순서와 depth", () => {
  const { topics } = setup();
  const z = topics.create({ name: "Z" });
  const a = topics.create({ name: "A" });
  topics.create({ name: "Zb", parentId: z });
  topics.create({ name: "Za", parentId: z });
  topics.create({ name: "Aa", parentId: a });
  expect(topics.list().map((t) => [t.name, t.depth, t.parent_id])).toEqual([
    ["A", 1, null], ["Aa", 2, a], ["Z", 1, null], ["Za", 2, z], ["Zb", 2, z],
  ]);
});

test("기본 주제: 하나만 유지·삭제하면 없음", () => {
  const { topics } = setup();
  const a = topics.create({ name: "A", isDefault: true });
  expect(topics.defaultTopic()).toBe(a);
  const b = topics.create({ name: "B" });
  topics.update(b, { isDefault: true });
  expect(topics.defaultTopic()).toBe(b);
  expect(topics.get(a)?.is_default).toBe(0);
  topics.update(b, { description: "설명" }); // isDefault 생략은 유지
  expect(topics.get(b)?.is_default).toBe(1);
  topics.remove(b);
  expect(topics.defaultTopic()).toBe(null);
  topics.update(a, { isDefault: true });
  topics.update(a, { isDefault: false });
  expect(topics.defaultTopic()).toBe(null);
});

test("폴더 어긋남 계산: missing·outside", () => {
  const dir = mkdtempSync(join(tmpdir(), "nunchi-folders-"));
  try {
    for (const f of ["a/b", "c"]) mkdirSync(join(dir, f), { recursive: true });
    const topics = createTopicStore(new Database(":memory:"), dir);
    const g = topics.create({ name: "G", folders: ["a"] });
    const p = topics.create({ name: "P", parentId: g }); // 폴더 없는 중간 주제는 건너뛰고 조부모와 비교한다
    expect(topics.folderIssues({ parentId: p, folders: ["a/b", "c", "zzz"] }))
      .toEqual({ missing: ["zzz"], outside: ["c", "zzz"], against: "G" });
    expect(topics.folderIssues({ parentId: g, folders: [`${dir}/a/b/`] }))
      .toEqual({ missing: [], outside: [], against: "G" }); // 절대 경로·끝 슬래시
    expect(topics.folderIssues({ parentId: null, folders: ["c", "zzz"] }))
      .toEqual({ missing: ["zzz"], outside: [], against: null });
    const q = topics.create({ name: "Q" }); // 폴더 있는 상위가 없으면 outside는 비어 있다
    expect(topics.folderIssues({ parentId: q, folders: ["c"] })).toEqual({ missing: [], outside: [], against: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

type Topics = ReturnType<typeof createTopicStore>;
const rec = (topics: Topics, prompt: string, o: Partial<Parameters<Topics["recommend"]>[0]> = {}) =>
  topics.recommend({ tokens: promptTokens(prompt), cwd: null, hitIds: [], ...o }).map((c) => [c.name, c.score, c.reasons]);

test("권장: 신호별 점수와 임계값", () => {
  const dir = mkdtempSync(join(tmpdir(), "nunchi-rec-"));
  try {
    mkdirSync(join(dir, "web"));
    const db = new Database(":memory:");
    const mem = createMemoryStore(db);
    const topics = createTopicStore(db, dir);
    topics.create({ name: "대시보드" }); // 이름 3
    topics.create({ name: "화면 구성", description: "대시보드 레이아웃" }); // 이름 3 + 설명 1
    topics.create({ name: "기타", description: "대시보드 화면" }); // 설명 1뿐 — 2 미만이라 버린다
    const rel = topics.create({ name: "릴리스" });
    topics.create({ name: "웹", folders: ["web"] });
    const [m1, m2] = [add(mem), add(mem)];
    topics.link(rel, [m1, m2]);
    expect(rec(topics, "대시보드 화면 고쳐줘")).toEqual([
      ["화면 구성", 4, ["이름 일치", "설명 일치"]],
      ["대시보드", 3, ["이름 일치"]],
    ]);
    expect(rec(topics, "zzzz", { hitIds: [m1, m2], cwd: join(dir, "web", "a.ts") })).toEqual([
      ["릴리스", 4, ["관련 기억 2건"]],
      ["웹", 2, ["참조 폴더"]],
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("권장: 상위·하위 중 하위만", () => {
  const { topics } = setup();
  const a = topics.create({ name: "대시보드" });
  topics.create({ name: "대시보드 차트", parentId: a });
  expect(rec(topics, "대시보드 차트 색")).toEqual([["대시보드 차트", 3, ["이름 일치"]]]);
});

test("권장: 최대 3개", () => {
  const { topics } = setup();
  for (const name of ["알파 테스트", "알파 배포", "알파 빌드", "알파 문서"]) topics.create({ name });
  expect(rec(topics, "알파 작업").map(([n]) => n)).toEqual(["알파 문서", "알파 배포", "알파 빌드"]); // 같은 점수는 이름순
});

test("권장: exclude의 주제는 빠진다", () => {
  const { topics } = setup();
  const a = topics.create({ name: "대시보드" });
  topics.create({ name: "대시보드 차트" });
  expect(rec(topics, "대시보드", { exclude: [a] }).map(([n]) => n)).toEqual(["대시보드 차트"]);
});

test("비슷한 이름", () => {
  const { topics } = setup();
  for (const name of ["대시보드 디자인", "릴리스 절차", "UI", "기타"]) topics.create({ name });
  expect(topics.similarNames("대시보드")).toEqual(["대시보드 디자인"]); // 포함 관계
  expect(topics.similarNames("배포 절차를")).toEqual(["릴리스 절차"]); // 어절 일치(조사를 뗀다)
  expect(topics.similarNames("릴리스절차")).toEqual(["릴리스 절차"]); // 공백 무시
  expect(topics.similarNames("ui")).toEqual(["UI"]); // 대소문자 무시
  expect(topics.similarNames("무관")).toEqual([]);
  for (let i = 1; i <= 6; i++) topics.create({ name: `묶음${i}` });
  expect(topics.similarNames("묶음")).toHaveLength(5);
  expect(topics.similarNames("묶음", 2)).toEqual(["묶음1", "묶음2"]);
});

test("store.search onlyIds/excludeIds, list ids", () => {
  const { mem } = setup();
  const a = add(mem, { rule: "캐시 키 확인" });
  const b = add(mem, { rule: "캐시 무효화", section: "observe" });
  expect(mem.search(["캐시"], { sections: ["env", "observe"] }).map((e) => e.id).sort()).toEqual([a, b]);
  expect(mem.search(["캐시"], { onlyIds: [a], sections: ["env", "observe"] }).map((e) => e.id)).toEqual([a]);
  expect(mem.search(["캐시"], { excludeIds: [a], sections: ["env", "observe"] }).map((e) => e.id)).toEqual([b]);
  expect(mem.list({ ids: [b] }).map((e) => e.id)).toEqual([b]);
  expect(mem.list({ ids: [] })).toEqual([]);
});
