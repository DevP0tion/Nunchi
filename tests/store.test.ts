// bun test tests/store.test.ts
// 보정 저장소 로직 검증 (소켓 계층 제외) — search.test.ts와 같은 패턴.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createMemoryStore, validKeywords, isCore, parseLegacyDoc, rebuildDerived, renderMemoryDoc, importLegacyDoc } from "../memory/store.ts";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const makeStore = () => createMemoryStore(new Database(":memory:"));

test("add/get: 항목 추가와 조회, 기본 신뢰도 1", () => {
  const s = makeStore();
  const id = s.add({ section: "prevent", area: "[배포: CI 캐시]", rule: "lockfile 변경 시 캐시 키 확인", evidence: "2026-06-12 캐시 미스매치로 배포 2회 실패" });
  const e = s.get(id);
  expect(e?.section).toBe("prevent");
  expect(e?.confidence).toBe(1);
  expect(s.get(9999)).toBe(null);
});

test("confirm: 신뢰도 +1, 없는 id는 false", () => {
  const s = makeStore();
  const id = s.add({ section: "recommend", area: "[테스트: 스크립트]", rule: "일회성 스크립트 테스트 생략 가능", evidence: "2026-06-20 테스트가 본체보다 오래 걸림" });
  expect(s.confirm(id)).toBe(true);
  expect(s.get(id)?.confidence).toBe(2);
  expect(s.confirm(9999)).toBe(false);
});

test("update: 부분 갱신 — 반전(섹션 이동+신뢰도 리셋+근거 교체)", () => {
  const s = makeStore();
  const id = s.add({ section: "recommend", area: "[테스트: 생략]", rule: "테스트 생략 가능", evidence: "2026-06-20 무사고", confidence: 3 });
  expect(s.update(id, { section: "prevent", confidence: 1, evidence: "2026-07-06 생략했다가 회귀 발생" })).toBe(true);
  const e = s.get(id)!;
  expect(e.section).toBe("prevent");
  expect(e.confidence).toBe(1);
  expect(e.rule).toBe("테스트 생략 가능"); // 미지정 필드는 보존
  expect(s.update(9999, { rule: "x" })).toBe(false);
});

test("reverse: 권장(level) 전용 — prevent 이동·신뢰도1·근거 교체, 그 외 섹션은 throw", () => {
  const s = makeStore();
  const f = s.add({ section: "recommend", area: "[테스트: 생략]", rule: "테스트 생략 가능", evidence: "2026-06-20 무사고", confidence: 3 });
  expect(s.reverse(f, "2026-07-09 생략했다가 회귀")).toBe(true);
  const e = s.get(f)!;
  expect(e.section).toBe("prevent");
  expect(e.confidence).toBe(1);
  expect(e.evidence).toBe("2026-07-09 생략했다가 회귀");
  expect(e.rule).toBe("테스트 생략 가능"); // 미지정 필드 보존
  expect(s.reverse(9999, "x")).toBe(false); // 없는 id
  // 권장(level) 아닌 대상은 규약 위반 → throw (env/prevent도 함께 막는다)
  const p = s.add({ section: "prevent", area: "[a]", rule: "r", evidence: "e" });
  const v = s.add({ section: "env", area: "[b]", rule: "r", evidence: "e" });
  const t = s.add({ section: "task", area: "[c]", rule: "접근: x", evidence: "2026-07-09" });
  expect(() => s.reverse(p, "x")).toThrow();
  expect(() => s.reverse(v, "x")).toThrow();
  expect(() => s.reverse(t, "x")).toThrow();
});

test("remove/list/core/stamp", () => {
  const s = makeStore();
  expect(s.stamp()).toBe(null);
  const a = s.add({ section: "prevent", area: "[a]", rule: "r1", evidence: "e1", confidence: 3 });
  const b = s.add({ section: "prevent", area: "[b]", rule: "r2", evidence: "e2" });
  const c = s.add({ section: "env", area: "[c]", rule: "r3", evidence: "e3" });
  expect(s.stamp()).not.toBe(null);
  expect(s.list({}).length).toBe(3);
  expect(s.list({ section: "prevent" }).length).toBe(2);
  expect(s.list({ minConfidence: 3 }).map((e) => e.id)).toEqual([a]);
  expect(s.core().map((e) => e.id)).toEqual([a]); // prevent AND confidence>=3
  expect(s.remove(c)).toBe(true);
  expect(s.list({}).length).toBe(2);
  expect(s.remove(c)).toBe(false);
  void b;
});

test("search: 다중 쿼리 OR-병합, 중복 제거, limit", () => {
  const s = makeStore();
  const a = s.add({ section: "prevent", area: "[배포: CI]", rule: "배포 전 캐시 키 확인", evidence: "2026-06-12 배포 실패" });
  const b = s.add({ section: "recommend", area: "[테스트: 스크립트]", rule: "일회성 스크립트 테스트 생략", evidence: "2026-06-20 과잉" });
  s.add({ section: "env", area: "[윈도우: 인코딩]", rule: "BOM 주의", evidence: "2026-06-25 파싱 실패" });
  // "배포"(2글자→LIKE), "테스트 생략"(FTS) 두 쿼리가 서로 다른 항목을 찾음
  const rows = s.search(["배포", "테스트 생략"], { limit: 5 });
  expect(rows.map((r) => r.id).sort()).toEqual([a, b].sort());
  // 같은 항목을 두 쿼리가 맞혀도 1건
  expect(s.search(["배포", "캐시"], { limit: 5 }).length).toBe(1);
  expect(s.search(["배포", "테스트 생략"], { limit: 1 }).length).toBe(1);
});

test("search: sections 배열 필터와 excludeCore", () => {
  const s = makeStore();
  const core = s.add({ section: "prevent", area: "[배포: 게이트]", rule: "배포 게이트 유지", evidence: "e", confidence: 3 });
  const low = s.add({ section: "prevent", area: "[배포: 로그]", rule: "배포 로그 확인", evidence: "e" });
  const task = s.add({ section: "task", area: "[배포: 릴리스]", rule: "접근: 배포 절차", evidence: "2026-07-09 완료" });
  expect(s.search(["배포"], { limit: 9 }).length).toBe(3);
  // excludeCore는 prevent 코어만 제외 — task는 영향 없음
  expect(s.search(["배포"], { limit: 9, excludeCore: true }).map((r) => r.id).sort()).toEqual([low, task].sort());
  // 단일 섹션 배열
  expect(s.search(["배포"], { limit: 9, sections: ["task"] }).map((r) => r.id)).toEqual([task]);
  // 다중 섹션 배열 — task 제외 (보정 불러오기 쿼터 경로)
  expect(s.search(["배포"], { limit: 9, sections: ["prevent", "recommend", "env"] }).map((r) => r.id).sort()).toEqual([core, low].sort());
  expect(s.search(["배포"], { limit: 9, sections: ["env"] }).length).toBe(0);
});

test("search: 빈 쿼리·특수문자는 안전하게 처리", () => {
  const s = makeStore();
  s.add({ section: "env", area: '[fts: "인용"]', rule: 'query "quoted" AND OR', evidence: "e" });
  expect(s.search([], { limit: 5 })).toEqual([]);
  expect(s.search(["", "  "], { limit: 5 })).toEqual([]);
  expect(s.search(['"quoted"'], { limit: 5 }).length).toBe(1);
});

test("search: keywords 컬럼도 검색 대상", () => {
  const s = makeStore();
  const id = s.add({ section: "recommend", area: "[테스트: 헬퍼]", rule: "내부 헬퍼 방어 생략", evidence: "e" });
  const e = s.get(id)!;
  s.setKeywords(id, e.updated_at, "defensive, guard, 방어코드");
  expect(s.search(["defensive"], { limit: 5 }).map((r) => r.id)).toEqual([id]);
});

test("repairKeywords: 문장형 키워드는 비우고, 키워드 없는 항목 id를 돌려준다 (관찰 제외)", () => {
  const s = makeStore();
  const add = (section: "env" | "observe", kw: string) => {
    const id = s.add({ section, area: "[a]", rule: "r", evidence: "e" });
    s.setKeywords(id, s.get(id)!.updated_at, kw);
    return id;
  };
  const bad = add("env", "Failed to authenticate: OAuth session expired and could not be refreshed");
  const good = add("env", "defensive, guard, 방어코드");
  const empty = add("env", "");
  add("observe", "");
  expect(validKeywords("키워드입니다, 다음과 같이 아주 길게 풀어 쓴 문장, c")).toBe(false);
  expect(s.repairKeywords()).toEqual([bad, empty]);
  expect(s.search(["session"], { limit: 5 })).toEqual([]); // 오류 문구로는 더 이상 걸리지 않는다
  expect(s.search(["guard"], { limit: 5 }).map((r) => r.id)).toEqual([good]);
});

test("search: 다단어 쿼리는 단어로 나눠 찾고, 많이 걸린 항목이 먼저", () => {
  const s = makeStore();
  const btn = s.add({ section: "task", area: "[UI: 버튼 추가]", rule: "접근: 화면 변경은 스크린샷 확인", evidence: "2026-09-25 완료" });
  const other = s.add({ section: "task", area: "[빌드: 캐시]", rule: "접근: 화면 캐시 비우기", evidence: "2026-09-26 완료" });
  // 모델이 실제로 만드는 다단어 구문 — 구문 통째로는 어느 항목에도 없다
  expect(s.search(["UI 버튼 추가 소규모 화면 변경"], { limit: 5 }).map((r) => r.id)).toEqual([btn, other]);
});

test("search: 한국어 어절 끝 조사를 떼고 찾는다", () => {
  const s = makeStore();
  const id = s.add({ section: "env", area: "[UI: 드롭다운]", rule: "드롭다운 키보드 탐색은 수동 확인", evidence: "2026-09-30 누락" });
  expect(s.search(["드롭다운이"], { limit: 5 }).map((r) => r.id)).toEqual([id]);
  expect(s.search(["키보드로"], { limit: 5 }).map((r) => r.id)).toEqual([id]);
  expect(s.search(["탐색에서"], { limit: 5 }).map((r) => r.id)).toEqual([id]);
});

test("search strict(훅 자동 주입): 2자 ASCII 무시, 2자 단어 하나만 걸린 항목 제외", () => {
  const s = makeStore();
  const p = s.add({ section: "env", area: "[프롬프트: 길이]", rule: "prompt 길이는 8천자 상한", evidence: "2026-09-30 잘림" });
  const d = s.add({ section: "env", area: "[UI: 드롭다운]", rule: "드롭다운 키보드 탐색 문제는 수동 확인", evidence: "2026-09-30 누락" });
  // 비엄격(nunchi_search): "PR"이 prompt 속 부분 문자열로 걸린다
  expect(s.search(["PR"], { limit: 5 }).map((r) => r.id)).toEqual([p]);
  expect(s.search(["PR"], { limit: 5, strict: true })).toEqual([]);
  // 흔한 2자 단어 하나만 걸리면 제외 — 3자 이상 단어 하나 또는 단어 둘이 걸려야 포함
  expect(s.search(["문제", "고쳐줘"], { limit: 5, strict: true })).toEqual([]);
  expect(s.search(["키보드", "고쳐줘"], { limit: 5, strict: true }).map((r) => r.id)).toEqual([d]);
  expect(s.search(["탐색", "문제"], { limit: 5, strict: true }).map((r) => r.id)).toEqual([d]);
  // 2글자 영문은 단어 경계로만 일치 (대소문자 무관) — "ui"가 "[UI: …]"에는 걸리고 build·guide 속에는 안 걸린다
  const g = s.add({ section: "env", area: "[빌드: 안내]", rule: "build guide는 릴리스 전에 갱신", evidence: "2026-09-30 누락" });
  expect(s.search(["ui"], { limit: 5, strict: true }).map((r) => r.id)).toEqual([d]);
  expect(s.search(["ui"], { limit: 5 }).map((r) => r.id).sort()).toEqual([d, g].sort());
  // 3글자 영문은 area에 단어 경계로 걸릴 때만 세고, 보조 단어다 — 혼자서는 항목을 올리지 못한다 (git은 항목 절반에 걸린다)
  const m = s.add({ section: "env", area: "[git: 훅]", rule: "푸시 전에 확인", evidence: "2026-09-30 e" });
  s.add({ section: "env", area: "[검토: 통과]", rule: "legit한 것만 푸시", evidence: "2026-09-30 e" });
  s.add({ section: "env", area: "[배포: 순서]", rule: "git 태그 뒤에 푸시", evidence: "2026-09-30 e" }); // 본문의 git은 세지 않는다
  expect(s.search(["git"], { limit: 5, strict: true })).toEqual([]);
  expect(s.search(["git", "푸시"], { limit: 5, strict: true }).map((r) => r.id)).toEqual([m]);
});

test("update: 작업 기록의 rule이 바뀌면 신뢰도 1로 (같은 값 재전송·다른 섹션·다른 필드는 유지), replay 동등", () => {
  const db = new Database(":memory:");
  const s = createMemoryStore(db);
  const t = s.add({ section: "task", area: "[릴리스: 배포]", rule: "접근: A", evidence: "e", confidence: 4 });
  const e = s.add({ section: "env", area: "[윈도우]", rule: "r", evidence: "e", confidence: 4 });
  s.update(t, { rule: "접근: A", evidence: "e2", area: "[릴리스: 배포 절차]" }); // 대시보드식 전체 재전송 — rule 값은 그대로
  expect(s.get(t)!.confidence).toBe(4);
  s.update(e, { rule: "r2" });
  expect(s.get(e)!.confidence).toBe(4);
  s.update(t, { rule: "접근: B", confidence: 9 });
  expect(s.get(t)!.confidence).toBe(1);
  const before = db.query(`SELECT id, rule, confidence FROM memory ORDER BY id`).all();
  rebuildDerived(db);
  expect(db.query(`SELECT id, rule, confidence FROM memory ORDER BY id`).all()).toEqual(before);
});

test("search strict: 작업 기록은 area에 걸린 단어가 있어야 한다 (본문에만 걸리면 제외)", () => {
  const s = makeStore();
  const t = s.add({ section: "task", area: "[릴리스: 버전 배포]", rule: "접근: 플러그인 캐시를 비우고 테스트를 돌린다", evidence: "2026-09-30 완료" });
  const e = s.add({ section: "env", area: "[윈도우: 캐시]", rule: "플러그인 캐시는 수동 삭제", evidence: "2026-09-30 잠김" });
  expect(s.search(["플러그인"], { limit: 5, strict: true }).map((r) => r.id)).toEqual([e]); // 보정 항목은 본문 일치로 충분
  expect(s.search(["릴리스", "플러그인"], { limit: 5, strict: true }).map((r) => r.id)).toEqual([t, e]);
  expect(s.search(["플러그인"], { limit: 5 }).map((r) => r.id).sort()).toEqual([t, e].sort()); // nunchi_search는 그대로
});

const SAMPLE_DOC = `# 보정 — my-project

## 벌주는 것 (반드시 한다)

### [배포: CI 캐시]
- 규칙: lockfile 변경 시 CI 캐시 키를 반드시 확인한다
- 근거: 2026-06-12 캐시 미스매치로 배포 2회 실패
- 신뢰도: 높음(3)

## 용서하는 것 (생략 가능)

### [테스트: 내부 스크립트]
- 규칙: scripts/ 하위 일회성 스크립트는 테스트 생략 가능
- 근거: 2026-06-20 테스트 작성이 스크립트 본체보다 오래 걸렸음
- 신뢰도: 중간(2)

### [불량: 필드 누락]
- 규칙: 근거가 없는 항목

## 환경 특이사항

### [윈도우: 인코딩]
- 규칙: UTF-8 BOM 파일 파싱에 주의한다
- 근거: 2026-06-25 nunchi.json BOM으로 파싱 실패
- 신뢰도: 낮음(1)
`;

test("parseLegacyDoc: 3섹션·신뢰도 숫자 추출·불량 항목 skip", () => {
  const { entries, skipped } = parseLegacyDoc(SAMPLE_DOC);
  expect(entries.length).toBe(3);
  expect(skipped).toBe(1);
  expect(entries[0]).toEqual({
    section: "prevent", area: "[배포: CI 캐시]",
    rule: "lockfile 변경 시 CI 캐시 키를 반드시 확인한다",
    evidence: "2026-06-12 캐시 미스매치로 배포 2회 실패", confidence: 3,
  });
  expect(entries[1].section).toBe("recommend");
  expect(entries[1].confidence).toBe(2);
  expect(entries[2].section).toBe("env");
  expect(entries[2].confidence).toBe(1);
});

test("parseLegacyDoc: 빈 문서는 0건", () => {
  expect(parseLegacyDoc("")).toEqual({ entries: [], skipped: 0 });
});

test("renderMemoryDoc: 3섹션 재구성, 빈 DB는 null", () => {
  const s = makeStore();
  expect(renderMemoryDoc(s, "my-project")).toBe(null);
  for (const e of parseLegacyDoc(SAMPLE_DOC).entries) s.add(e);
  const doc = renderMemoryDoc(s, "my-project")!;
  expect(doc).toContain("# 보정 — my-project");
  expect(doc).toContain("## 재발 방지 (반드시 한다)"); // 옛 제목('벌주는 것')으로 읽고 새 제목으로 쓴다
  expect(doc).toContain("### [배포: CI 캐시]");
  expect(doc).toContain("- 신뢰도: 높음(3)");
  expect(doc).toContain("- 신뢰도: 중간(2)");
  expect(doc).toContain("- 신뢰도: 낮음(1)");
  // 렌더 → 파싱 왕복 보존
  expect(parseLegacyDoc(doc).entries.length).toBe(3);
});

test("renderMemoryDoc: task 섹션도 렌더링", () => {
  const s = makeStore();
  s.add({ section: "task", area: "[리팩토링: 스토어]", rule: "접근: 테스트 먼저 / 주의: CHECK 재구축", evidence: "2026-07-09 완료", confidence: 2 });
  const doc = renderMemoryDoc(s, "my-project")!;
  expect(doc).toContain("## 작업 기록");
  expect(doc).toContain("### [리팩토링: 스토어]");
  expect(doc).toContain("- 규칙: 접근: 테스트 먼저 / 주의: CHECK 재구축");
});

test("v0.9.0 마이그레이션: 구 KV memory 제거 + calibration → memory 이관 (id 보존)", () => {
  const db = new Database(":memory:");
  // 0.8.x 스키마 재현 — 구 KV memory 테이블 + FTS + 트리거
  db.run(`CREATE TABLE memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE,
    value TEXT NOT NULL, keywords TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.run(`CREATE VIRTUAL TABLE memory_fts USING fts5(
    key, value, keywords, content='memory', content_rowid='id', tokenize='trigram')`);
  db.run(`CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory BEGIN
    INSERT INTO memory_fts(rowid, key, value, keywords)
    VALUES (new.id, new.key, new.value, new.keywords); END`);
  db.run(`INSERT INTO memory (key, value) VALUES ('test:roundtrip', 'v')`);
  // 0.8.x calibration 테이블 + 데이터
  db.run(`CREATE TABLE calibration (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL CHECK (section IN ('punish','forgive','env')),
    area TEXT NOT NULL, rule TEXT NOT NULL, evidence TEXT NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, keywords TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')))`);
  db.run(`CREATE VIRTUAL TABLE calibration_fts USING fts5(
    area, rule, evidence, keywords, content='calibration', content_rowid='id', tokenize='trigram')`);
  db.run(`INSERT INTO calibration (id, section, area, rule, evidence, confidence)
    VALUES (7, 'punish', '[배포: CI]', '캐시 키 확인', '2026-06-12 실패', 3)`);

  const s = createMemoryStore(db);
  expect(s.get(7)?.area).toBe("[배포: CI]"); // id 보존 이관
  expect(s.list({}).length).toBe(1); // 구 KV 행은 이관 대상 아님
  expect(s.search(["캐시 키 확인"], { limit: 5 }).map((e) => e.id)).toEqual([7]); // FTS 재구축
  const leftovers = db
    .query(`SELECT name FROM sqlite_master WHERE name IN ('calibration', 'calibration_fts')`)
    .all();
  expect(leftovers).toEqual([]);
  expect(db.query(`SELECT 1 AS x FROM pragma_table_info('memory') WHERE name = 'key'`).get()).toBe(null);
  // 재실행은 no-op (멱등)
  expect(createMemoryStore(db).list({}).length).toBe(1);
});

test("task 마이그레이션: 구 CHECK(3종) DB → task INSERT 성공, id·keywords·updated_at 보존, 멱등", () => {
  const db = new Database(":memory:");
  // task 이전 스키마 재현 — CHECK가 3종뿐인 memory 테이블 + FTS + 트리거
  db.run(`CREATE TABLE memory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    section TEXT NOT NULL CHECK (section IN ('punish','forgive','env')),
    area TEXT NOT NULL, rule TEXT NOT NULL, evidence TEXT NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, keywords TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')))`);
  db.run(`CREATE VIRTUAL TABLE memory_fts USING fts5(
    area, rule, evidence, keywords, content='memory', content_rowid='id', tokenize='trigram')`);
  db.run(`CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory BEGIN
    INSERT INTO memory_fts(rowid, area, rule, evidence, keywords)
    VALUES (new.id, new.area, new.rule, new.evidence, new.keywords); END`);
  db.run(`INSERT INTO memory (id, section, area, rule, evidence, confidence, keywords, updated_at)
    VALUES (5, 'punish', '[배포: CI]', '캐시 키 확인', '2026-06-12 실패', 3, 'cache 캐시', '2026-06-12 10:00:00.000')`);

  const s = createMemoryStore(db);
  // 기존 행 보존: keywords·updated_at (재구축이 SELECT로 그대로 이관)
  const kept = db.query(`SELECT keywords, updated_at FROM memory WHERE id = 5`).get() as {
    keywords: string; updated_at: string;
  };
  expect(kept.keywords).toBe("cache 캐시");
  expect(kept.updated_at).toBe("2026-06-12 10:00:00.000");
  expect(s.get(5)?.area).toBe("[배포: CI]"); // id 보존
  // task INSERT 성공 — 구 CHECK 그대로였다면 제약 위반으로 throw
  const t = s.add({ section: "task", area: "[리팩토링: 스토어]", rule: "접근: 테스트 먼저", evidence: "2026-07-09 완료" });
  expect(s.get(t)?.section).toBe("task");
  // FTS 재구축 — 기존 행도 task 행도 검색된다
  expect(s.search(["캐시 키 확인"], { limit: 5 }).map((e) => e.id)).toEqual([5]);
  expect(s.search(["테스트 먼저"], { limit: 5 }).map((e) => e.id)).toEqual([t]);
  // 멱등: 재적용해도 재구축 블록이 건너뛰어 updated_at·행수 불변
  expect(createMemoryStore(db).list({}).length).toBe(2);
  expect((db.query(`SELECT updated_at FROM memory WHERE id = 5`).get() as { updated_at: string }).updated_at)
    .toBe("2026-06-12 10:00:00.000");
});

test("importLegacyDoc: 1회 임포트 + .imported 리네임, 재실행은 no-op", () => {
  const dir = mkdtempSync(join(tmpdir(), "nunchi-imp-"));
  const docPath = join(dir, "calibration.md");
  writeFileSync(docPath, SAMPLE_DOC);
  const s = makeStore();
  expect(importLegacyDoc(s, docPath)).toBe(3);
  expect(existsSync(docPath)).toBe(false);
  expect(readFileSync(docPath + ".imported", "utf8")).toBe(SAMPLE_DOC);
  expect(s.list({}).length).toBe(3);
  // DB에 데이터가 있으면 임포트하지 않는다 (파일이 다시 생겨도)
  writeFileSync(docPath, SAMPLE_DOC);
  expect(importLegacyDoc(s, docPath)).toBe(null);
  rmSync(dir, { recursive: true, force: true });
});

// ---- v0.13.5 권장(recommend) kind 규칙 ----
const base = { area: "[a: b]", rule: "r", evidence: "e" };

test("add: recommend kind 기본 level, 비recommend의 kind는 NULL", () => {
  const s = makeStore();
  expect(s.get(s.add({ section: "recommend", ...base }))?.kind).toBe("level");
  expect(s.get(s.add({ section: "recommend", kind: "method", ...base }))?.kind).toBe("method");
  expect(s.get(s.add({ section: "prevent", kind: "method", ...base }))?.kind).toBe(null);
});

test("update: kind 미지정 시 현재 kind 유지 (대시보드 재저장)", () => {
  const s = makeStore();
  const id = s.add({ section: "recommend", kind: "method", ...base, confidence: 3 });
  expect(s.update(id, { section: "recommend", area: "[a: c]", confidence: 3 })).toBe(true);
  expect(s.get(id)).toMatchObject({ kind: "method", confidence: 3, area: "[a: c]" });
});

test("update: kind 변경 시 신뢰도 1, recommend 밖으로 나가면 kind NULL, 들어오면 level", () => {
  const s = makeStore();
  const id = s.add({ section: "recommend", kind: "level", ...base, confidence: 5 });
  s.update(id, { kind: "method" });
  expect(s.get(id)).toMatchObject({ kind: "method", confidence: 1 });
  s.update(id, { section: "prevent" });
  expect(s.get(id)!.kind).toBe(null);
  s.update(id, { section: "recommend" });
  expect(s.get(id)!.kind).toBe("level");
  const p = s.add({ section: "prevent", ...base });
  s.update(p, { kind: "method" }); // recommend 아님 → 무시
  expect(s.get(p)!.kind).toBe(null);
});

test("update: kind 변경은 replay로 재현된다", () => {
  const db = new Database(":memory:");
  const s = createMemoryStore(db);
  const id = s.add({ section: "recommend", ...base, confidence: 4 });
  s.update(id, { kind: "method" });
  const before = JSON.stringify(s.get(id));
  rebuildDerived(db);
  expect(JSON.stringify(s.get(id))).toBe(before);
});

test("reverse: level만 허용, method·prevent 거부", () => {
  const s = makeStore();
  const lv = s.add({ section: "recommend", kind: "level", ...base, confidence: 3 });
  expect(s.reverse(lv, "2026-11-05 사고")).toBe(true);
  expect(s.get(lv)).toMatchObject({ section: "prevent", kind: null, confidence: 1 });
  const m = s.add({ section: "recommend", kind: "method", ...base });
  expect(() => s.reverse(m, "x")).toThrow("방법 기록(method)은 edit·remove");
  const p = s.add({ section: "prevent", ...base });
  expect(() => s.reverse(p, "x")).toThrow("reverse는 권장(강도) 전용");
});

test("core: prevent 3+와 method 3+ 포함, level 3+ 미포함", () => {
  const s = makeStore();
  const p = s.add({ section: "prevent", ...base, confidence: 3 });
  const m = s.add({ section: "recommend", kind: "method", ...base, confidence: 3 });
  s.add({ section: "recommend", kind: "level", ...base, confidence: 5 });
  s.add({ section: "recommend", kind: "method", ...base, confidence: 2 });
  expect(s.core().map((e) => e.id).sort()).toEqual([p, m].sort());
  expect(isCore({ section: "recommend", kind: "method", confidence: 3 })).toBe(true);
  expect(isCore({ section: "recommend", kind: "level", confidence: 9 })).toBe(false);
});

test("search excludeCore: method 3+ 제외 (FTS·LIKE)", () => {
  const s = makeStore();
  const m = s.add({ section: "recommend", kind: "method", area: "[배포: 리뷰]", rule: "배포 전 리뷰 요청", evidence: "e", confidence: 3 });
  const lv = s.add({ section: "recommend", kind: "level", area: "[배포: 문서]", rule: "배포 전 리뷰 생략", evidence: "e", confidence: 3 });
  for (const q of ["리뷰", "배포 전 리뷰"]) { // 2글자(LIKE)·3글자 이상(FTS)
    const rows = s.search([q], { limit: 9, excludeCore: true });
    expect(rows.map((r) => r.id)).toEqual([lv]);
    expect(rows[0].kind).toBe("level");
  }
  expect(s.search(["배포 전 리뷰"], { limit: 9 }).find((r) => r.id === m)?.kind).toBe("method");
});

test("parseLegacyDoc: '용서'·'권장' 제목 모두 recommend", () => {
  const doc = (h: string) => `## ${h}\n\n### [a: b]\n- 규칙: r\n- 근거: e\n- 신뢰도: 낮음(1)\n`;
  expect(parseLegacyDoc(doc("용서하는 것 (생략 가능)")).entries[0].section).toBe("recommend");
  expect(parseLegacyDoc(doc("권장 (이렇게 한다)")).entries[0].section).toBe("recommend");
});

test("parseLegacyDoc: '벌주는 것'·'재발 방지' 제목 모두 prevent", () => {
  const doc = (h: string) => `## ${h}\n\n### [a: b]\n- 규칙: r\n- 근거: e\n- 신뢰도: 낮음(1)\n`;
  expect(parseLegacyDoc(doc("벌주는 것 (반드시 한다)")).entries[0].section).toBe("prevent");
  expect(parseLegacyDoc(doc("재발 방지 (반드시 한다)")).entries[0].section).toBe("prevent");
});

test("renderMemoryDoc: recommend 섹션 제목 '권장 (이렇게 한다)'", () => {
  const s = makeStore();
  s.add({ section: "recommend", ...base });
  expect(renderMemoryDoc(s, "p")).toContain("## 권장 (이렇게 한다)");
});

// ---- 기록 시 유사 후보 (스펙 2026-12-10-similar-candidates-lineage §4.1) ----
test("similar: area 단어 2개 이상 일치 — 관찰 포함, 1개 일치·자기 자신·승격된 관찰 제외", () => {
  const s = makeStore();
  const obs = s.add({ section: "observe", area: "[환경: Bash 도구 heredoc 안 python 문자열]", rule: "r", evidence: "e" });
  const one = s.add({ section: "env", area: "[Windows: 한글 파일 PowerShell 도구 수정]", rule: "r", evidence: "e" }); // '도구' 1개만 겹침
  const neu = s.add({ section: "env", area: "[Bash 도구: heredoc으로 쓴 스크립트의 백슬래시]", rule: "r", evidence: "e" });
  expect(s.similar(neu).map((e) => e.id)).toEqual([obs]);
  expect(s.similar(one)).toEqual([]);
  expect(s.similar(9999)).toEqual([]);
  // 조사만 다른 같은 단어(스크립트·스크립트의)는 한 번만 센다 — 한 단어로 2개를 채우지 못한다
  const dup = s.add({ section: "env", area: "[배포: 스크립트 스크립트의 권한]", rule: "r", evidence: "e" });
  expect(s.similar(dup)).toEqual([]);
  // 승격된 관찰은 후보에서 빠진다 (승격 대상이 대신 후보가 된다 — 여기선 area가 달라 안 걸린다)
  const o2 = s.add({ section: "observe", area: "[환경: Bash 도구 heredoc 줄바꿈]", rule: "r", evidence: "e" });
  expect(s.similar(neu).map((e) => e.id).sort()).toEqual([obs, o2].sort());
  s.promote([o2], { section: "env", area: "[배포: 무관한 영역]", rule: "r", evidence: "e" });
  expect(s.similar(neu).map((e) => e.id)).toEqual([obs]);
});

test("similar: 2~3글자 영문은 단어 경계로만, 일치 수 많은 순, 최대 3건", () => {
  const s = makeStore();
  const a = s.add({ section: "task", area: "[릴리스: dev main 브랜치 동기화]", rule: "r", evidence: "e" });
  // dev는 단어 경계라 불일치, main(4글자)은 부분 일치 → 1개뿐이라 후보 아님
  s.add({ section: "env", area: "[개발환경: devtools mainframe 설정]", rule: "r", evidence: "e" });
  const three = s.add({ section: "env", area: "[브랜치: dev main 동기화 충돌]", rule: "r", evidence: "e" });
  const two = s.add({ section: "env", area: "[브랜치: dev 에서 main 머지]", rule: "r", evidence: "e" });
  expect(s.similar(a).map((e) => e.id)).toEqual([three, two]);
  for (let i = 0; i < 4; i++) s.add({ section: "env", area: `[브랜치: dev main 건 ${i}]`, rule: "r", evidence: "e" });
  expect(s.similar(a).length).toBe(3);
  expect(s.similar(a)[0].id).toBe(three); // 일치 수가 가장 많은 항목이 먼저
});
