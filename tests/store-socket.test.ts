// bun test tests/store-socket.test.ts
// mem:* 소켓 왕복 + mem:doc DB 렌더링 + noSpawn. 실제 서버를 스폰하는 통합 테스트.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assignFreePort, connectMemory } from "../memory/client.ts";
import { rmProject } from "./helpers.ts";

test(
  "mem:* 왕복 — add/search/core/stamp/update/remove, mem:doc 렌더링",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-cal-"));
    await assignFreePort(A);
    const mem = await connectMemory(A);
    try {
      expect(await mem.stamp()).toBe(null);
      expect(await mem.doc()).toBe(null); // 빈 DB — mem:doc도 null
      const id = await mem.add({
        section: "prevent", area: "[배포: CI]", rule: "배포 전 캐시 키 확인",
        evidence: "2026-06-12 배포 실패", confidence: 3,
      });
      const low = await mem.add({
        section: "recommend", area: "[테스트: 스크립트]", rule: "일회성 테스트 생략",
        evidence: "2026-06-20 과잉",
      });
      expect(await mem.stamp()).not.toBe(null);
      expect((await mem.core()).map((e) => e.id)).toEqual([id]);
      expect((await mem.search(["배포"], { excludeCore: true })).length).toBe(0);
      expect((await mem.search(["테스트 생략"])).map((e) => e.id)).toEqual([low]);
      expect((await mem.list({ section: "prevent" })).length).toBe(1);
      expect(await mem.doc()).toContain("### [배포: CI]"); // mem:doc이 DB에서 렌더링
      expect(await mem.update(low, { confirm: true })).toBe(true);
      expect((await mem.list({ minConfidence: 2 })).length).toBe(2);
      expect(await mem.remove(low)).toBe(true);
      expect((await mem.list({})).length).toBe(1);
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test(
  "기동 임포트: 기존 calibration.md가 DB로 이관되고 .imported로 리네임",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-imp2-"));
    await assignFreePort(A);
    const dir = join(A, ".claude", "nunchi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "calibration.md"), [
      "# 보정 — t", "", "## 벌주는 것 (반드시 한다)", "",
      "### [a]", "- 규칙: r", "- 근거: 2026-07-01 e", "- 신뢰도: 높음(3)", "",
    ].join("\n"));
    const mem = await connectMemory(A); // 스폰 시 서버가 임포트 수행
    try {
      expect((await mem.core()).length).toBe(1);
      expect(existsSync(join(dir, "calibration.md"))).toBe(false);
      expect(existsSync(join(dir, "calibration.md.imported"))).toBe(true);
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test(
  "mem:search sections 배열·단수 하위호환 + mem:update reverse 왕복",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-task-"));
    await assignFreePort(A);
    const mem = await connectMemory(A);
    try {
      const f = await mem.add({ section: "recommend", area: "[테스트: 생략]", rule: "테스트 생략 가능", evidence: "2026-06-20 무사고", confidence: 3 });
      const t = await mem.add({ section: "task", area: "[리팩토링: 스토어]", rule: "접근: 테스트 먼저", evidence: "2026-07-09 완료" });
      // sections 배열 필터 — task만
      expect((await mem.search(["테스트"], { sections: ["task"] })).map((e) => e.id)).toEqual([t]);
      // 단수 section 하위호환 (구 클라이언트 페이로드) — 서버가 [p.section]으로 매핑, 구 이름 forgive는 recommend로
      expect((await mem.search(["테스트"], { section: "forgive" } as never)).map((e) => e.id)).toEqual([f]);
      // reverse 왕복: 권장(level) → prevent·신뢰도1·근거 교체
      expect(await mem.update(f, { reverse: true, evidence: "2026-07-09 생략했다 사고" })).toBe(true);
      const rev = (await mem.list({ section: "prevent" }))[0];
      expect(rev.confidence).toBe(1);
      expect(rev.evidence).toBe("2026-07-09 생략했다 사고");
      // reverse에 evidence 누락 → 에러
      await expect(mem.update(t, { reverse: true } as never)).rejects.toThrow();
      // task 대상 reverse (evidence 있어도) → 권장(level) 전용이라 거부
      await expect(mem.update(t, { reverse: true, evidence: "2026-07-09 x" })).rejects.toThrow();
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test(
  "v0.13 왕복 — observe/promote/tree/link/export",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-ev-"));
    await assignFreePort(A);
    const mem = await connectMemory(A);
    try {
      const o1 = await mem.add({ section: "observe", area: "[ship: 의심]", rule: "PR 과잉 의심", evidence: "2026-07-20" });
      const o2 = await mem.add({ section: "observe", area: "[ship: 의심]", rule: "PR 과잉 재발", evidence: "2026-07-24" });
      // 관찰은 기본 불러오기·목록에서 제외
      expect((await mem.search(["의심"])).length).toBe(0);
      expect((await mem.list({})).length).toBe(0);
      expect((await mem.list({ section: "observe" })).length).toBe(2);
      const id = await mem.promote([o1, o2], {
        section: "recommend", area: "[ship: 배포 절차]", rule: "PR 단계 생략 가능", evidence: "2026-07-24 반복 관찰",
      });
      const t = (await mem.tree(id))!;
      expect(t.sources.map((e) => e.id).sort()).toEqual([o1, o2]);
      expect((await mem.tree(o1))!.promotedTo?.id).toBe(id);
      const env = await mem.add({ section: "env", area: "[윈도우: 인코딩]", rule: "BOM 주의", evidence: "2026-07-24 e" });
      expect(await mem.link(id, [env])).toBe(true);
      expect((await mem.tree(id))!.refs.map((e) => e.id)).toEqual([env]);
      // 기록 모델이 낸 키워드: 추가·수정 때 저장하고, 키워드만 고치면 저널에 남지 않는다. 문장은 버린다
      const hit = async (q: string) => (await mem.search([q])).map((e) => e.id);
      const k1 = await mem.add({ section: "env", area: "[a]", rule: "r", evidence: "e", keywords: "alphaword, beta, gamma" });
      expect(await hit("alphaword")).toEqual([k1]);
      expect(await mem.update(k1, { keywords: "deltaword, epsilon, zeta" })).toBe(true);
      expect(await mem.update(k1, { keywords: "이것은 키워드가 아니라 문장이다" })).toBe(false);
      expect([await hit("alphaword"), await hit("deltaword")]).toEqual([[], [k1]]);
      const ex = await mem.exportEvents();
      expect(ex.count).toBe(6); // observe×2 + promote + add + link + add(키워드)
      expect(ex.jsonl.split("\n").length).toBe(6);
      // 잘못된 promote는 소켓 에러로 전달
      await expect(mem.promote([o1], { section: "prevent", area: "[x]", rule: "r", evidence: "e" })).rejects.toThrow();
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test(
  "record: 유사 후보(관찰 포함) 반환, add 반환형 유지, promoteInto 왕복",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-sim-"));
    await assignFreePort(A);
    const mem = await connectMemory(A);
    try {
      const o = await mem.add({ section: "observe", area: "[환경: Bash 도구 heredoc 안 문자열]", rule: "r", evidence: "e" });
      expect(typeof o).toBe("number"); // add 반환형 유지
      const r = await mem.record({ section: "env", area: "[Bash 도구: heredoc 스크립트의 백슬래시]", rule: "r", evidence: "e" });
      expect(r.similar.map((e) => e.id)).toEqual([o]); // 기본 검색이 빼는 관찰도 후보에 나온다
      const none = await mem.record({ section: "env", area: "[배포: 무관한 영역]", rule: "r", evidence: "e" });
      expect(none.similar).toEqual([]);
      // 흡수 승격: 새 행 없이 관찰의 계보만 기존 항목에 건다
      expect(await mem.promoteInto([o], r.id)).toBe(true);
      expect((await mem.tree(r.id))!.sources.map((e) => e.id)).toEqual([o]);
      expect((await mem.tree(o))!.promotedTo?.id).toBe(r.id);
      expect((await mem.list({ withObserve: true })).length).toBe(3);
      await expect(mem.promoteInto([o], r.id)).rejects.toThrow(); // 이미 승격됨
      // 승격된 관찰은 다음 기록의 후보에서 빠지고, 승격 대상이 나온다
      const again = await mem.record({ section: "env", area: "[Bash 도구: heredoc 백슬래시 재발]", rule: "r", evidence: "e" });
      expect(again.similar.map((e) => e.id)).toEqual([r.id]);
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test("noSpawn: 서버 미기동이면 스폰하지 않고 즉시 실패", async () => {
  const A = mkdtempSync(join(tmpdir(), "nunchi-ns-"));
  await assignFreePort(A); // 빈 포트 배정 — 서버 없음
  await expect(connectMemory(A, { noSpawn: true })).rejects.toThrow("noSpawn");
  rmSync(A, { recursive: true, force: true });
});

test(
  "forgive 입력 하위 호환 + kind 왕복 (v0.13.5)",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-rec-"));
    await assignFreePort(A);
    const mem = await connectMemory(A);
    try {
      // 구 클라이언트의 forgive 입력 — add·search(sections)·list
      const f = await mem.add({ section: "forgive" as never, area: "[테스트: 생략]", rule: "테스트 생략 가능", evidence: "2026-06-20 무사고" });
      expect((await mem.list({}))[0]).toMatchObject({ id: f, section: "recommend", kind: "level" });
      expect((await mem.search(["테스트"], { sections: ["forgive" as never] })).map((e) => e.id)).toEqual([f]);
      expect((await mem.list({ section: "forgive" as never })).map((e) => e.id)).toEqual([f]);
      // kind 왕복: method 기록 → 검색 결과에 kind, update로 kind 변경
      const m = await mem.add({ section: "recommend", kind: "method", area: "[리뷰: 요청]", rule: "리뷰 요청 먼저", evidence: "2026-11-05 사용자가 좋다고 함" });
      expect((await mem.search(["리뷰 요청"]))[0]).toMatchObject({ id: m, kind: "method" });
      expect(await mem.update(m, { kind: "level" })).toBe(true);
      expect((await mem.search(["리뷰 요청"]))[0].kind).toBe("level");
      // update section forgive 입력도 recommend로
      const p = await mem.add({ section: "prevent", area: "[a: b]", rule: "r", evidence: "e" });
      expect(await mem.update(p, { section: "forgive" as never })).toBe(true);
      expect((await mem.list({ section: "recommend" })).map((e) => e.id)).toContain(p);
      // 구 클라이언트의 punish 입력 — add·search(sections·단수 section)·list·update 모두 prevent로
      const u = await mem.add({ section: "punish" as never, area: "[배포: 게이트]", rule: "배포 게이트 유지", evidence: "2026-12-15 사고" });
      expect((await mem.list({ section: "prevent" })).map((e) => e.id)).toEqual([u]);
      expect((await mem.list({ section: "punish" as never })).map((e) => e.id)).toEqual([u]);
      expect((await mem.search(["배포 게이트"], { sections: ["punish" as never] })).map((e) => e.id)).toEqual([u]);
      expect((await mem.search(["배포 게이트"], { section: "punish" } as never)).map((e) => e.id)).toEqual([u]);
      expect(await mem.update(p, { section: "punish" as never })).toBe(true);
      expect((await mem.list({ section: "prevent" })).map((e) => e.id).sort()).toEqual([p, u].sort());
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);
