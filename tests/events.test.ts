// bun test tests/events.test.ts
// v0.13 이벤트 저널: 스키마·부트스트랩·이벤트 기록·replay·관찰 레인·승격·참조
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { applyMemorySchema, createMemoryStore, rebuildDerived } from "../memory/store.ts";

const make = () => {
  const db = new Database(":memory:");
  return { db, s: createMemoryStore(db) };
};
const evs = (db: Database) =>
  db.prepare(`SELECT type, entry_id, parent_id, payload FROM events ORDER BY seq`).all() as
  { type: string; entry_id: number; parent_id: number | null; payload: string }[];

test("0.12 DB 마이그레이션: observe CHECK·promoted_to·refs 컬럼 + add 이벤트 부트스트랩", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL CHECK (section IN ('punish','forgive','env','task')),
    area TEXT NOT NULL, rule TEXT NOT NULL, evidence TEXT NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, keywords TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')))`);
  db.run(`INSERT INTO memory (section, area, rule, evidence, confidence) VALUES ('punish','[a]','r','e',3)`);
  const s = createMemoryStore(db);
  expect(s.get(1)!.confidence).toBe(3); // 기존 행 보존
  const rows = evs(db);
  expect(rows.length).toBe(1); // 부트스트랩: 기존 행 → add 이벤트
  expect(rows[0].type).toBe("add");
  expect(JSON.parse(rows[0].payload).confidence).toBe(3);
});

test("부트스트랩 멱등: events가 있으면 재기동 시 중복 생성하지 않는다", () => {
  const { db, s } = make();
  s.add({ section: "prevent", area: "[a]", rule: "r", evidence: "e" });
  applyMemorySchema(db); // 재기동 시뮬레이션
  expect(evs(db).length).toBe(1);
});

test("이벤트 기록: add/edit/confirm/reverse/remove가 events에 남는다", () => {
  const { db, s } = make();
  const f = s.add({ section: "recommend", area: "[a]", rule: "r", evidence: "e" });
  s.update(f, { rule: "r2" });
  s.confirm(f);
  s.reverse(f, "2026-07-24 사고");
  const p = s.add({ section: "prevent", area: "[b]", rule: "r", evidence: "e" });
  s.remove(p);
  expect(evs(db).map((e) => e.type)).toEqual(["add", "edit", "confirm", "reverse", "add", "remove"]);
  expect(JSON.parse(evs(db)[1].payload)).toEqual({ rule: "r2" }); // edit payload는 바뀐 필드만
  expect(JSON.parse(evs(db)[3].payload)).toEqual({ evidence: "2026-07-24 사고" });
});

test("observe 기록: 이벤트 타입 observe + parent_id 계보", () => {
  const { db, s } = make();
  const a = s.add({ section: "prevent", area: "[a]", rule: "r", evidence: "e" });
  const o = s.add({ section: "observe", area: "[a: 의심]", rule: "r", evidence: "e", parent: a });
  const rows = evs(db);
  expect(rows[1].type).toBe("observe");
  expect(rows[1].parent_id).toBe(a);
  expect(() => s.add({ section: "observe", area: "[x]", rule: "r", evidence: "e", parent: 9999 })).toThrow();
  void o;
});

test("replay 재구축: 파생 상태 드리프트를 events에서 완전 복원", () => {
  const { db, s } = make();
  const f = s.add({ section: "recommend", area: "[a]", rule: "r", evidence: "e" });
  s.confirm(f);
  s.update(f, { rule: "r2" });
  const x = s.add({ section: "task", area: "[t]", rule: "r", evidence: "e" });
  s.remove(x);
  const before = JSON.stringify(s.list({}));
  db.run(`DELETE FROM memory WHERE id = ?`, [f]); // 파생 드리프트 시뮬레이션
  rebuildDerived(db);
  expect(JSON.stringify(s.list({}))).toBe(before);
  expect(s.get(f)!.confidence).toBe(2);
  expect(s.get(f)!.rule).toBe("r2");
});

test("기동 드리프트 검사: applied_seq 불일치 시 자동 재구축", () => {
  const { db, s } = make();
  const id = s.add({ section: "prevent", area: "[a]", rule: "r", evidence: "e" });
  // 외부 도구가 이벤트만 추가(파생 미반영)한 상황
  db.run(`INSERT INTO events (type, entry_id, payload) VALUES ('confirm', ?, '{}')`, [id]);
  applyMemorySchema(db);
  expect(s.get(id)!.confidence).toBe(2);
});

test("replay는 keywords(파생 보강)를 보존한다", () => {
  const { db, s } = make();
  const id = s.add({ section: "env", area: "[a]", rule: "r", evidence: "e" });
  const ts = (db.query(`SELECT updated_at FROM memory WHERE id = ?`).get(id) as { updated_at: string }).updated_at;
  s.setKeywords(id, ts, "동의어, synonym");
  rebuildDerived(db);
  expect((db.query(`SELECT keywords FROM memory WHERE id = ?`).get(id) as { keywords: string }).keywords)
    .toBe("동의어, synonym");
});

test("관찰 레인: 기본 불러오기(search/list)·코어에서 제외, 명시 요청 시 조회", () => {
  const { s } = make();
  const o = s.add({ section: "observe", area: "[검증: 과잉 의심]", rule: "검증 과잉이었을 수도", evidence: "2026-07-24 의심", confidence: 3 });
  s.add({ section: "prevent", area: "[검증: 확정]", rule: "검증 생략 금지", evidence: "2026-07-24", confidence: 3 });
  expect(s.search(["검증"]).map((e) => e.section)).not.toContain("observe");
  expect(s.search(["검증"], { sections: ["observe"] }).map((e) => e.id)).toEqual([o]);
  expect(s.list({}).map((e) => e.section)).not.toContain("observe");
  expect(s.list({ section: "observe" }).length).toBe(1);
  expect(s.list({ withObserve: true }).length).toBe(2);
  expect(s.core().map((e) => e.section)).not.toContain("observe"); // core는 prevent·권장(방법) 전용 — 확인용
});

test("이벤트 ts는 행 updated_at과 동일 (replay 동등성의 전제)", () => {
  const { db, s } = make();
  const id = s.add({ section: "env", area: "[a]", rule: "r", evidence: "e" });
  const row = db.query(`SELECT updated_at FROM memory WHERE id = ?`).get(id) as { updated_at: string };
  const ev = db.query(`SELECT ts FROM events WHERE entry_id = ?`).get(id) as { ts: string };
  expect(ev.ts).toBe(row.updated_at);
});

test("promote: 관찰 → 항목 승격, 계보 보존, 잘못된 대상 거부", () => {
  const { s } = make();
  const o1 = s.add({ section: "observe", area: "[ship: 과잉 의심]", rule: "PR 과잉?", evidence: "2026-07-20" });
  const o2 = s.add({ section: "observe", area: "[ship: 과잉 의심]", rule: "PR 과잉 재발", evidence: "2026-07-24" });
  const id = s.promote([o1, o2], { section: "recommend", area: "[ship: 배포 절차]", rule: "PR 단계 생략 가능", evidence: "2026-07-24 반복 관찰" });
  expect(s.tree(id)!.sources.map((e) => e.id).sort()).toEqual([o1, o2]);
  expect(s.tree(o1)!.promotedTo?.id).toBe(id);
  expect(() => s.promote([o1], { section: "prevent", area: "[x]", rule: "r", evidence: "e" })).toThrow(); // 이미 승격됨
  const p = s.add({ section: "prevent", area: "[y]", rule: "r", evidence: "e" });
  expect(() => s.promote([p], { section: "prevent", area: "[x]", rule: "r", evidence: "e" })).toThrow(); // 관찰 아님
  const o3 = s.add({ section: "observe", area: "[z]", rule: "r", evidence: "e" });
  expect(() => s.promote([o3], { section: "observe", area: "[x]", rule: "r", evidence: "e" })).toThrow(); // observe로 승격 불가
  expect(() => s.promote([], { section: "prevent", area: "[x]", rule: "r", evidence: "e" })).toThrow(); // 빈 sources
});

test("tree: 도메인 형제·자유 참조·canonical 부모", () => {
  const { s } = make();
  const a = s.add({ section: "recommend", area: "[ship: 배포 절차]", rule: "r", evidence: "e" });
  const b = s.add({ section: "prevent", area: "[ship: 테스트 게이트]", rule: "r", evidence: "e" });
  const c = s.add({ section: "env", area: "[윈도우: 인코딩]", rule: "r", evidence: "e" });
  const o = s.add({ section: "observe", area: "[ship: 의심]", rule: "r", evidence: "e", parent: a });
  const t = s.tree(a)!;
  expect(t.domain).toBe("ship");
  expect(t.siblings.map((e) => e.id)).toEqual([b]); // observe·타 도메인 제외
  expect(s.tree(o)!.parent?.id).toBe(a);
  expect(s.link(a, [c])).toBe(true);
  expect(s.tree(a)!.refs.map((e) => e.id)).toEqual([c]);
  expect(s.tree(c)!.backrefs.map((e) => e.id)).toEqual([a]); // 역참조 — c를 가리키는 항목
  expect(s.tree(a)!.backrefs).toEqual([]);
  expect("refs" in s.tree(c)!.backrefs[0]).toBe(false);      // 내부 컬럼은 내보내지 않는다
  expect(s.link(a, [c, c])).toBe(true); // 중복은 병합
  expect(s.tree(a)!.refs.length).toBe(1);
  expect(() => s.link(a, [9999])).toThrow(); // 없는 참조 대상
  expect(() => s.link(a, [a])).toThrow();    // 자기 참조만 남으면 거부
  expect(s.tree(9999)).toBe(null);
});

test("replay: promote/link 이벤트 재현 + exportEvents 전량 반환", () => {
  const { db, s } = make();
  const o = s.add({ section: "observe", area: "[a: 의심]", rule: "r", evidence: "e" });
  const pr = s.promote([o], { section: "prevent", area: "[a: 확정]", rule: "r", evidence: "2026-07-24", confidence: 3 });
  const f = s.add({ section: "recommend", area: "[b]", rule: "r", evidence: "e" });
  s.link(f, [pr]);
  const before = JSON.stringify(s.list({ withObserve: true }));
  rebuildDerived(db);
  expect(JSON.stringify(s.list({ withObserve: true }))).toBe(before);
  expect(s.tree(o)!.promotedTo?.id).toBe(pr);
  expect(s.tree(f)!.refs.map((e) => e.id)).toEqual([pr]);
  expect(s.core().map((e) => e.id)).toEqual([pr]);
  expect(s.exportEvents().map((e) => e.type)).toEqual(["observe", "promote", "add", "link"]);
});

// ---- 흡수 승격 (스펙 2026-12-10-similar-candidates-lineage §4.3) ----
test("promoteInto: 관찰을 기존 항목으로 흡수 — 새 행 없음, 대상 불변, 계보 보존, 잘못된 대상 거부", () => {
  const { s } = make();
  const o1 = s.add({ section: "observe", area: "[환경: heredoc 의심]", rule: "r", evidence: "e" });
  const o2 = s.add({ section: "observe", area: "[환경: heredoc 재발]", rule: "r", evidence: "e" });
  const t = s.add({ section: "env", area: "[환경: heredoc 백슬래시]", rule: "r", evidence: "2026-12-08" });
  const before = s.get(t)!;
  const count = s.list({ withObserve: true }).length;
  expect(s.promoteInto([o1, o2], t)).toBe(true);
  expect(s.list({ withObserve: true }).length).toBe(count); // 새 행 없음
  expect(s.get(t)).toEqual(before);                          // 내용·신뢰도·updated_at 불변
  expect(s.tree(t)!.sources.map((e) => e.id).sort()).toEqual([o1, o2]);
  expect(s.tree(o1)!.promotedTo?.id).toBe(t);
  expect(() => s.promoteInto([o1], t)).toThrow();    // 이미 승격됨
  expect(() => s.promoteInto([], t)).toThrow();      // 출처 없음
  const o3 = s.add({ section: "observe", area: "[x]", rule: "r", evidence: "e" });
  const o4 = s.add({ section: "observe", area: "[y]", rule: "r", evidence: "e" });
  const t2 = s.add({ section: "prevent", area: "[z]", rule: "r", evidence: "e" });
  expect(() => s.promoteInto([o3], 9999)).toThrow(); // 대상 없음
  expect(() => s.promoteInto([o3], o4)).toThrow();   // 대상이 관찰
  expect(() => s.promoteInto([t2], t)).toThrow();    // 출처가 관찰 아님
  expect(() => s.promoteInto([9999], t)).toThrow();  // 출처 없음(id)
  expect(s.tree(o3)!.promotedTo).toBe(null);         // 거부된 호출은 아무것도 남기지 않는다
});

test("replay: 흡수 승격 이벤트 — INSERT 없이 promoted_to만, 전 행 동일", () => {
  const { db, s } = make();
  const t = s.add({ section: "env", area: "[a: 확정]", rule: "r", evidence: "e" });
  const o = s.add({ section: "observe", area: "[a: 의심]", rule: "r", evidence: "e" });
  s.promoteInto([o], t);
  s.confirm(t);
  const snap = () => JSON.stringify(db.query(
    `SELECT id, section, area, rule, evidence, confidence, kind, promoted_to, refs, updated_at FROM memory ORDER BY id`).all());
  const before = snap();
  rebuildDerived(db);
  expect(snap()).toBe(before);
  expect(s.tree(o)!.promotedTo?.id).toBe(t);
  const ev = s.exportEvents().find((e) => e.type === "promote")!;
  expect(ev.entry_id).toBe(t);
  expect(JSON.parse(ev.payload)).toEqual({ sources: [o], into: true });
  expect(s.exportEvents().map((e) => e.type)).toEqual(["add", "observe", "promote", "confirm"]);
});

// ---- v0.13.5 forgive → recommend(권장) 이관 ----
const kw = (db: Database, id: number) =>
  (db.query(`SELECT keywords FROM memory WHERE id = ?`).get(id) as { keywords: string }).keywords;

test("0.12 DB + forgive 행 이관: recommend/level, id·keywords 보존", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL CHECK (section IN ('punish','forgive','env','task')),
    area TEXT NOT NULL, rule TEXT NOT NULL, evidence TEXT NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, keywords TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')))`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, keywords) VALUES (7,'forgive','[a]','r','e','k')`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence) VALUES (8,'punish','[b]','r','e')`);
  const s = createMemoryStore(db);
  expect(s.get(7)).toMatchObject({ section: "recommend", kind: "level" });
  expect(s.get(8)!.kind).toBe(null);
  expect(kw(db, 7)).toBe("k");
  expect(JSON.parse(evs(db)[0].payload)).toMatchObject({ section: "recommend", kind: "level" });
});

test("현행 DB(observe 있음) + forgive 행 이관: promoted_to·refs 보존", () => {
  const db = new Database(":memory:");
  db.run(`CREATE TABLE memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL CHECK (section IN ('punish','forgive','env','task','observe')),
    area TEXT NOT NULL, rule TEXT NOT NULL, evidence TEXT NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, keywords TEXT NOT NULL DEFAULT '',
    promoted_to INTEGER, refs TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')))`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, keywords, refs) VALUES (3,'forgive','[a]','r','e','k','[4]')`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, promoted_to) VALUES (4,'observe','[a]','r','e',3)`);
  const s = createMemoryStore(db);
  expect(s.get(3)).toMatchObject({ section: "recommend", kind: "level" });
  expect(kw(db, 3)).toBe("k");
  expect(s.tree(3)!.refs.map((e) => e.id)).toEqual([4]);
  expect(s.tree(4)!.promotedTo?.id).toBe(3);
});

test("replay: 옛 forgive 이벤트 정규화 — add는 recommend/level, forgive→punish(옛 이름) edit는 prevent·kind NULL", () => {
  const { db, s } = make();
  db.run(`INSERT INTO events (type, entry_id, payload) VALUES
    ('add', 1, '{"section":"forgive","area":"[a]","rule":"r","evidence":"e","confidence":1}'),
    ('add', 2, '{"section":"forgive","area":"[b]","rule":"r","evidence":"e","confidence":1}'),
    ('edit', 2, '{"section":"punish"}')`);
  rebuildDerived(db);
  expect(s.get(1)).toMatchObject({ section: "recommend", kind: "level" });
  expect(s.get(2)).toMatchObject({ section: "prevent", kind: null });
});

test("reverse replay는 kind를 NULL로", () => {
  const { db, s } = make();
  db.run(`INSERT INTO events (type, entry_id, payload) VALUES
    ('add', 1, '{"section":"forgive","area":"[a]","rule":"r","evidence":"e","confidence":2}'),
    ('reverse', 1, '{"evidence":"2026-11-05 사고"}')`);
  rebuildDerived(db);
  expect(s.get(1)).toMatchObject({ section: "prevent", kind: null, confidence: 1 });
});

test("exportEvents: 옛 forgive payload를 recommend/level로 내보낸다, 원본 events 행은 그대로", () => {
  const { db, s } = make();
  db.run(`INSERT INTO events (type, entry_id, payload) VALUES
    ('add', 1, '{"section":"forgive","area":"[a]","rule":"r","evidence":"e","confidence":1}')`);
  expect(JSON.parse(s.exportEvents()[0].payload)).toMatchObject({ section: "recommend", kind: "level" });
  expect((db.query(`SELECT payload FROM events WHERE seq = 1`).get() as { payload: string }).payload)
    .toContain("forgive");
});

// ---- punish → prevent(재발 방지) 이관 ----
// 0.15.0의 memory 테이블 DDL — 이관 전 DB를 그대로 만든다 (고치지 않는다)
const DDL_015 = `CREATE TABLE memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section TEXT NOT NULL CHECK (section IN ('punish','recommend','env','task','observe')),
  area TEXT NOT NULL, rule TEXT NOT NULL, evidence TEXT NOT NULL,
  confidence INTEGER NOT NULL DEFAULT 1,
  kind TEXT CHECK (kind IS NULL OR kind IN ('level','method')),
  keywords TEXT NOT NULL DEFAULT '', promoted_to INTEGER, refs TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')))`;

test("0.15 DB + punish 행 이관: prevent, id·keywords·refs·promoted_to·주제 태그 보존, 코어 유지", () => {
  const db = new Database(":memory:");
  db.run(DDL_015);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, confidence, keywords, refs)
    VALUES (3,'punish','[배포: 게이트]','r','e',3,'k1, k2, k3','[5]')`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, promoted_to) VALUES (4,'observe','[a]','r','e',3)`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, kind) VALUES (5,'recommend','[b]','r','e','method')`);
  db.run(`CREATE TABLE topics (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT '')`);
  db.run(`CREATE TABLE topic_members (topic_id INTEGER NOT NULL, memory_id INTEGER NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (topic_id, memory_id))`);
  db.run(`INSERT INTO topics (id, name) VALUES (1, '배포')`);
  db.run(`INSERT INTO topic_members (topic_id, memory_id, confidence) VALUES (1, 3, 2)`);
  const s = createMemoryStore(db);
  expect(s.get(3)).toMatchObject({ section: "prevent", kind: null, confidence: 3 });
  expect(s.get(5)).toMatchObject({ section: "recommend", kind: "method" });
  expect(kw(db, 3)).toBe("k1, k2, k3");
  expect(s.tree(3)!.refs.map((e) => e.id)).toEqual([5]);
  expect(s.tree(4)!.promotedTo?.id).toBe(3);
  expect(s.core().map((e) => e.id)).toEqual([3]);
  expect(db.query(`SELECT confidence FROM topic_members WHERE topic_id = 1 AND memory_id = 3`).get())
    .toEqual({ confidence: 2 });
  // 새 CHECK: prevent는 들어가고 punish는 막힌다
  expect(s.get(s.add({ section: "prevent", area: "[c]", rule: "r", evidence: "e" }))?.section).toBe("prevent");
  expect(() => db.run(`INSERT INTO memory (section, area, rule, evidence) VALUES ('punish','[d]','r','e')`)).toThrow();
  // 재실행은 no-op (멱등)
  expect(createMemoryStore(db).list({ section: "prevent" }).map((e) => e.id)).toEqual([3, 6]);
});

test("0.15 DB 이관: 옛 punish 이벤트가 남아 있어도 replay가 CHECK에 걸리지 않는다", () => {
  const db = new Database(":memory:");
  db.run(DDL_015);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence) VALUES (1,'punish','[a]','r','e')`);
  const s = createMemoryStore(db); // 부트스트랩: 이관된 행 → add 이벤트
  db.run(`UPDATE events SET payload = replace(payload, '"prevent"', '"punish"')`); // 0.15가 남긴 저널 재현
  rebuildDerived(db);
  expect(s.get(1)!.section).toBe("prevent");
});

test("replay: 옛 punish 이벤트 정규화 — add·promote·edit·reverse 모두 prevent", () => {
  const { db, s } = make();
  db.run(`INSERT INTO events (type, entry_id, payload) VALUES
    ('add', 1, '{"section":"punish","area":"[a]","rule":"r","evidence":"e","confidence":3}'),
    ('add', 2, '{"section":"env","area":"[b]","rule":"r","evidence":"e","confidence":1}'),
    ('edit', 2, '{"section":"punish"}'),
    ('add', 3, '{"section":"recommend","kind":"level","area":"[c]","rule":"r","evidence":"e","confidence":2}'),
    ('reverse', 3, '{"evidence":"2026-12-15 사고"}'),
    ('observe', 4, '{"section":"observe","area":"[d]","rule":"r","evidence":"e","confidence":1}'),
    ('promote', 5, '{"section":"punish","area":"[d: 확정]","rule":"r","evidence":"e","confidence":1,"sources":[4]}')`);
  rebuildDerived(db);
  expect([1, 2, 3, 5].map((id) => s.get(id)!.section)).toEqual(["prevent", "prevent", "prevent", "prevent"]);
  expect(s.get(3)).toMatchObject({ kind: null, confidence: 1, evidence: "2026-12-15 사고" });
  expect(s.tree(4)!.promotedTo?.id).toBe(5);
  expect(s.core().map((e) => e.id)).toEqual([1]);
});

test("exportEvents: 옛 punish payload를 prevent로 내보낸다, 원본 events 행은 그대로", () => {
  const { db, s } = make();
  db.run(`INSERT INTO events (type, entry_id, payload) VALUES
    ('add', 1, '{"section":"punish","area":"[a]","rule":"r","evidence":"e","confidence":1}')`);
  expect(JSON.parse(s.exportEvents()[0].payload)).toMatchObject({ section: "prevent" });
  expect((db.query(`SELECT payload FROM events WHERE seq = 1`).get() as { payload: string }).payload)
    .toContain("punish");
});