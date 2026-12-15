// bun test tests/topic-format.test.ts
// 주제 블록 렌더링·작업공간 판정(hooks/topic.ts)과 세션 상태 파일(memory/session-state.ts) 단위 테스트.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatMemoryEntries, type MemoryEntryLite } from "../hooks/config.ts";
import {
  TOPIC_CLEARED,
  fitTopicBlock,
  formatCoreBlock,
  formatTopicBlock,
  formatTopicList,
  formatTopicsBlock,
  inWorkspace,
  sessionIdLine,
} from "../hooks/topic.ts";
import {
  readDelivered,
  readSessionState,
  removeSessionFiles,
  sessionsDir,
  writeDelivered,
  writeSessionState,
  type TopicState,
} from "../memory/session-state.ts";

const WIN = process.platform === "win32";
const P = WIN ? "C:/p" : "/p";

test("inWorkspace: 상대·절대·끝 슬래시·역슬래시", () => {
  for (const f of ["memory/dashboard/", "memory/dashboard", "memory\\dashboard", `${P}/memory/dashboard`]) {
    expect(inWorkspace(P, [f], `${P}/memory/dashboard/index.html`)).toBe(true);
    expect(inWorkspace(P, [f], "memory/dashboard/index.html")).toBe(true);
    expect(inWorkspace(P, [f], `${P}/memory/dashboard2/x`)).toBe(false);
    expect(inWorkspace(P, [f], `${P}/memory/dash`)).toBe(false);
  }
  expect(inWorkspace(P, ["memory/dashboard"], `${P}/memory/dashboard`)).toBe(true); // 폴더 자체
  expect(inWorkspace(P, ["a", "memory/dashboard"], `${P}/memory/dashboard/x.ts`)).toBe(true); // 여러 폴더 중 하나
  expect(inWorkspace(P, [], `${P}/아무데나/x.ts`)).toBe(true); // 폴더 없음 → 항상 안
});

test.skipIf(!WIN)("inWorkspace: win32 대소문자", () => {
  expect(inWorkspace(P, ["memory/dashboard"], `${P}/MEMORY/Dashboard/a.ts`)).toBe(true);
});

const topic: TopicState = {
  id: 7,
  name: "대시보드 접근성",
  description: "대비·포커스 개선",
  folders: ["memory/dashboard", "docs"],
  areas: [
    { id: 41, area: "접근성 대비" },
    { id: 57, area: "토큰 우선 CSS" },
  ],
};

test("formatTopicBlock: 형식", () => {
  const b = formatTopicBlock(topic);
  expect(b).toContain("[nunchi] 현재 주제: 대시보드 접근성 — 대비·포커스 개선");
  expect(b).toContain("참조 폴더: memory/dashboard, docs");
  expect(b).toContain("- #41 접근성 대비");
  expect(b).toContain("- #57 토큰 우선 CSS");
  expect(b).toContain("nunchi_list(ids)");
  expect(b).not.toContain("주제 정보가 갱신됨");
  expect(formatTopicBlock(topic, true).split("\n")[0]).toBe("[nunchi] 주제 정보가 갱신됨");
  expect(formatTopicBlock(topic, true)).toContain("현재 주제: 대시보드 접근성");
});

test("fitTopicBlock: 영역 줄을 줄여 예산에 맞추고 외 N개 표시", () => {
  const areas = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, area: `[영역-${i}: ${"가".repeat(90)}]` }));
  const big = { ...topic, areas };
  expect(formatTopicBlock(big).length).toBeGreaterThan(2400);
  const b = fitTopicBlock(big, 1000);
  expect(b.length).toBeLessThanOrEqual(1000);
  expect(b).toContain("- #1 [영역-0:");
  expect(b).toMatch(/- 외 \d+개$/); // 줄 중간에서 잘리지 않고 마지막 줄이 생략 표시
  expect(fitTopicBlock(big, 100000)).toBe(formatTopicBlock(big)); // 넉넉하면 그대로
  // 영역을 다 빼도 넘치면 영역 0개 블록 (최종 슬라이스는 호출자 몫)
  expect(fitTopicBlock(big, 10)).toContain("- 외 30개");
});

test("formatTopicBlock: 폴더·영역이 비면", () => {
  const b = formatTopicBlock({ ...topic, folders: [], areas: [] });
  expect(b).not.toContain("작업공간"); // 스펙 4.7 — (지정 없음) 줄도 없앤다
  expect(b).not.toContain("주제 핵심 영역");
  expect(b).not.toContain("- #");
});

const MULTI_HEAD = "[nunchi] 적용 중인 주제 (넓은 것 → 좁은 것. 규칙이 충돌하면 좁은 주제를 따른다):";
const AREA_HEAD = "주제 핵심 영역(주제 신뢰도순, 전문은 nunchi_list(ids)로 조회):";
/** 상태 파일 topics 배열의 항목 */
const st = (t: Partial<TopicState> & { id: number; name: string }): TopicState => ({
  description: "", folders: [], areas: [], parentId: null, depth: 1, applied: true, isDefault: false, ...t,
});

test("회귀: 단일 주제·상위 없음은 폴더 줄과 핵심 영역 제목 줄만 다르다", () => {
  // 0.14.0 출력 (기본 주제가 없는 프로젝트, 주제 하나·상위 없음)
  const old = [
    "[nunchi] 현재 주제: 대시보드 접근성 — 대비·포커스 개선",
    "작업공간: memory/dashboard, docs — 이 폴더들 안에서 작업한다",
    "주제 핵심 영역(주제 신뢰도 3+, 전문은 nunchi_list(ids)로 조회):",
    "- #41 접근성 대비",
    "- #57 토큰 우선 CSS",
  ];
  const want = [old[0], "참조 폴더: memory/dashboard, docs", AREA_HEAD, ...old.slice(3)].join("\n");
  const one = { ...topic, parentId: null, depth: 1, applied: true, isDefault: false };
  expect(formatTopicsBlock([one])).toBe(want);
  expect(formatTopicsBlock([topic])).toBe(want); // 구버전 서버가 쓴 topic (parentId 없음)
  expect(formatTopicsBlock([one], true)).toBe(`[nunchi] 주제 정보가 갱신됨\n${want}`);
  expect(formatTopicsBlock([one], false, 100)).toBe(fitTopicBlock(one, 100)); // 예산도 기존처럼 영역 줄만 줄인다
  expect(formatTopicsBlock([])).toBe(TOPIC_CLEARED);
});

test("여러 주제 형식", () => {
  const p = st({ id: 1, name: "Nunchi 전반", description: "전반 설명", isDefault: true, applied: false, areas: [{ id: 3, area: "[릴리스: 순서]" }] });
  const r = st({ id: 2, name: "릴리스" });
  const c = st({
    id: 5, name: "대시보드", description: "대시 설명", folders: ["memory/dashboard/"], parentId: 1, depth: 2,
    areas: [{ id: 41, area: "접근성 대비" }],
  });
  // 입력은 깊이순(p, r, c) — 출력은 상위 바로 뒤에 하위, 깊이만큼 들여쓴다
  expect(formatTopicsBlock([p, r, c])).toBe([
    MULTI_HEAD,
    "- Nunchi 전반 (기본) — 전반 설명",
    "  - 대시보드 — 대시 설명 · 참조 폴더: memory/dashboard/",
    "- 릴리스",
    AREA_HEAD,
    "- #41 접근성 대비 (대시보드)",
    "- #3 [릴리스: 순서] (Nunchi 전반)",
  ].join("\n"));
  expect(formatTopicsBlock([p, r, c], true).split("\n")[0]).toBe("[nunchi] 주제 정보가 갱신됨");
  expect(formatTopicsBlock([{ ...p, areas: [] }, r])).not.toContain("주제 핵심 영역");
});

test("여러 주제의 핵심 영역은 합쳐서 30개·좁은 주제 우선·중복 한 줄", () => {
  const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => ({ id: a + i, area: `영역${a + i}` }));
  const p = st({ id: 1, name: "넓음", areas: range(1, 25) });
  const c = st({ id: 2, name: "좁음", parentId: 1, depth: 2, areas: range(16, 40) });
  const b = formatTopicsBlock([p, c]).split("\n");
  const lines = b.filter((l) => l.startsWith("- #"));
  expect(lines.length).toBe(30);
  // 좁은 주제 것부터 — 겹친 16–25는 좁은 주제의 한 줄만
  expect(lines.slice(0, 25)).toEqual(range(16, 40).map((a) => `- #${a.id} ${a.area} (좁음)`));
  expect(lines.slice(25)).toEqual(range(1, 5).map((a) => `- #${a.id} ${a.area} (넓음)`));
  expect(b.at(-1)).toBe("- 외 10개");
});

test("기본 주제 표시 (기본)", () => {
  const d = { ...topic, parentId: null, depth: 1, applied: false, isDefault: true };
  const first = "[nunchi] 현재 주제: 대시보드 접근성 (기본) — 대비·포커스 개선";
  expect(formatTopicsBlock([d]).split("\n")[0]).toBe(first);
  expect(formatTopicBlock(d).split("\n")[0]).toBe(first);
  expect(formatTopicsBlock([{ ...d, isDefault: false }])).not.toContain("(기본)");
});

test("예산 초과 시 줄이는 순서: 넓은 주제의 핵심 영역 → 설명 → 참조 폴더, 주제 이름 줄은 남는다", () => {
  const areas = (from: number) => Array.from({ length: 5 }, (_, i) => ({ id: from + i, area: `[영역 ${from + i}: ${"가".repeat(30)}]` }));
  const p = st({ id: 1, name: "넓음", description: "넓은 설명 ".repeat(5).trim(), folders: ["p/폴더"], areas: areas(1) });
  const c = st({
    id: 2, name: "좁음", description: "좁은 설명 ".repeat(5).trim(), folders: ["c/폴더"], parentId: 1, depth: 2, areas: areas(11),
  });
  const full = formatTopicsBlock([p, c]);
  const minimal = [MULTI_HEAD, "- 넓음", "  - 좁음", AREA_HEAD, "- 외 10개"].join("\n");
  expect(formatTopicsBlock([p, c], false, full.length)).toBe(full);
  expect(formatTopicsBlock([p, c], false, 0)).toBe(minimal); // 다 줄여도 넘치면 그대로 — 최종 자르기는 호출자 몫
  for (let budget = full.length; budget >= 0; budget--) {
    const b = formatTopicsBlock([p, c], false, budget);
    const has = (s: string) => b.includes(s);
    const narrow = (b.match(/\(좁음\)$/gm) ?? []).length;
    const broad = (b.match(/\(넓음\)$/gm) ?? []).length;
    if (budget >= minimal.length) expect(b.length).toBeLessThanOrEqual(budget);
    expect(has("\n- 넓음") && has("\n  - 좁음")).toBe(true);
    if (broad) expect(narrow).toBe(5); // 넓은 주제의 영역이 먼저 빠진다
    if (narrow + broad < 10) expect(has(`- 외 ${10 - narrow - broad}개`)).toBe(true);
    if (!has("넓은 설명")) expect(narrow + broad).toBe(0); // 설명은 영역을 다 뺀 뒤
    if (!has("좁은 설명")) expect(has("넓은 설명")).toBe(false); // 설명도 넓은 주제 것부터
    if (!has("p/폴더")) expect(has("좁은 설명")).toBe(false); // 참조 폴더는 설명을 다 뺀 뒤
    if (!has("c/폴더")) expect(has("p/폴더")).toBe(false);
  }
});

test("폴더 없는 주제는 폴더 줄이 없다", () => {
  const one = formatTopicsBlock([{ ...topic, folders: [], parentId: null, depth: 1, applied: true }]);
  expect(one).not.toContain("참조 폴더");
  expect(one).not.toContain("작업공간");
  expect(formatTopicsBlock([st({ id: 1, name: "상위" }), st({ id: 2, name: "하위", parentId: 1, depth: 2 })]))
    .toBe([MULTI_HEAD, "- 상위", "  - 하위"].join("\n"));
});

test("formatTopicList: 20개 상한 + 규약 1줄(비어도 규약은 출력)", () => {
  const many = Array.from({ length: 25 }, (_, i) => ({ name: `t${i}`, description: `d${i}` }));
  const l = formatTopicList(many);
  expect(l).toContain("- t0 — d0");
  expect(l).toContain("- t19 — d19");
  expect(l).not.toContain("t20");
  expect(l).toContain("- 외 5개");
  expect(l).toContain("nunchi_topic(set)");
  expect(formatTopicList(many, 3)).toContain("- 외 22개");
  expect(formatTopicList(many.slice(0, 2))).not.toContain("외 ");
  // 설명이 비면 구분자 없이 이름만
  expect(formatTopicList([{ name: "빈설명", description: "" }]).split("\n")[1]).toBe("- 빈설명");
  const empty = formatTopicList([]);
  expect(empty).toContain("nunchi_topic(set)");
  expect(empty).not.toContain("- ");
});

test("sessionIdLine·TOPIC_CLEARED 문구", () => {
  expect(sessionIdLine("abc-1")).toBe(
    "[nunchi] 이 세션 id: abc-1 — nunchi_topic·nunchi_record·nunchi_update·nunchi_search 호출 시 session_id로 넘긴다"
  );
  expect(TOPIC_CLEARED).toBe("[nunchi] 현재 주제 없음 — 이전에 주입된 주제 블록은 무효");
});

const e = (id: number, area: string, rule: string): MemoryEntryLite => ({
  id, section: "prevent", area, rule, evidence: "근거", confidence: 3,
});
const CORE_HEAD = "[확정 규칙 — '재발 방지'·'권장(방법)' 신뢰도 높음(3+). 항상 지킨다]";

test("formatCoreBlock: 소속은 전문, 비소속은 #id · area", () => {
  const core = [e(1, "[A: 소속]", "소속 규칙 본문"), e(2, "[B: 밖]", "비소속 규칙 본문")];
  const scoped = formatCoreBlock(core, [1]);
  expect(scoped).toContain("소속 규칙 본문");
  expect(scoped).not.toContain("비소속 규칙 본문");
  expect(scoped).toContain("#2 · [B: 밖]");
  expect(scoped).toContain("[확정 규칙 — 주제 밖, 전문은 nunchi_list(ids)로 조회. 항상 지킨다]");
  const all = formatCoreBlock(core, null);
  expect(all).toContain("소속 규칙 본문");
  expect(all).toContain("비소속 규칙 본문");
  // 주제 없음 = 기존 훅 출력과 동일
  expect(all).toBe(`${CORE_HEAD}\n${formatMemoryEntries(core)}`);
  // 빈 쪽 블록 생략, core가 비면 ""
  expect(formatCoreBlock(core, [1, 2])).not.toContain("주제 밖");
  expect(formatCoreBlock(core, [])).not.toContain(CORE_HEAD);
  expect(formatCoreBlock([], [1])).toBe("");
  expect(formatCoreBlock([], null)).toBe("");
});

test("상태 파일: 쓰기·읽기·깨진 파일 null·delivered 에이전트별·세션 파일 삭제", () => {
  const d = mkdtempSync(join(tmpdir(), "nunchi-ss-"));
  try {
    expect(readSessionState(d, "s1")).toBeNull();
    expect(readDelivered(d, "s1")).toBe(0);
    const s = { rev: 4, topic };
    writeSessionState(d, "s1", s);
    expect(readSessionState(d, "s1")).toEqual(s);
    writeSessionState(d, "s1", { rev: 5, topic: null });
    expect(readSessionState(d, "s1")).toEqual({ rev: 5, topic: null });
    writeDelivered(d, "s1", null, 3);
    writeDelivered(d, "s1", "a1", 5);
    expect(readDelivered(d, "s1")).toBe(3);
    expect(readDelivered(d, "s1", null)).toBe(3);
    expect(readDelivered(d, "s1", "a1")).toBe(5);
    expect(readDelivered(d, "s1", "a2")).toBe(0);
    writeSessionState(d, "s2", s);
    writeFileSync(join(sessionsDir(d), "s1.json"), "{");
    expect(readSessionState(d, "s1")).toBeNull();
    removeSessionFiles(d, "s1");
    expect(existsSync(join(sessionsDir(d), "s1.json"))).toBe(false);
    expect(readDelivered(d, "s1")).toBe(0);
    expect(readDelivered(d, "s1", "a1")).toBe(0);
    expect(readSessionState(d, "s2")).toEqual(s); // 다른 세션은 유지
    removeSessionFiles(d, "없는세션"); // 없어도 조용히
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("sid·agentId 경로 탈출 거부", () => {
  const d = mkdtempSync(join(tmpdir(), "nunchi-ss-"));
  try {
    writeSessionState(d, "../x", { rev: 1, topic: null });
    writeDelivered(d, "s1", "../y", 2);
    // 거부된 쓰기는 아무것도 만들지 않는다 — 통과했다면 writeAtomic이 sessions 폴더부터 만들었을 것
    expect(existsSync(sessionsDir(d))).toBe(false);
    expect(existsSync(join(d, "x.json"))).toBe(false);
    expect(readDelivered(d, "s1", "../y")).toBe(0);
    expect(readSessionState(d, "../x")).toBeNull();
    removeSessionFiles(d, "../x"); // 무시
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
