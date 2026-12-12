// bun test tests/web.test.ts
// 웹 대시보드: 설정 정규화 + 토큰 인증 + 정적 서빙
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io as ioc } from "socket.io-client";
import { loadMemoryConfig, resolveMemoryPort } from "../memory/server.ts";
import { assignFreePort, connectMemory } from "../memory/client.ts";
import { rmProject } from "./helpers.ts";

const D = mkdtempSync(join(tmpdir(), "nunchi-webcfg-"));
/** 임시 memory-config.json을 쓰고 경로 반환 */
const cfgFile = (obj: unknown): string => {
  const p = join(D, "memory-config.json");
  writeFileSync(p, JSON.stringify(obj));
  return p;
};

test("loadMemoryConfig: 구버전 host 문자열 정규화 + web/token 기본값", () => {
  // 구버전 문자열 host — 루프백은 false, 그 외는 true
  expect(loadMemoryConfig(cfgFile({ host: "127.0.0.1" })).host).toBe(false);
  expect(loadMemoryConfig(cfgFile({ host: "localhost" })).host).toBe(false);
  expect(loadMemoryConfig(cfgFile({ host: "::1" })).host).toBe(false);
  expect(loadMemoryConfig(cfgFile({ host: "0.0.0.0" })).host).toBe(true);
  // 불리언은 그대로
  expect(loadMemoryConfig(cfgFile({ host: true })).host).toBe(true);
  expect(loadMemoryConfig(cfgFile({ host: false })).host).toBe(false);
  // 기본값
  const def = loadMemoryConfig(cfgFile({}));
  expect(def.host).toBe(false);
  expect(def.web).toBe(false);
  expect(def.token).toBe(null);
  // 빈 문자열 token은 무인증(null) 취급
  expect(loadMemoryConfig(cfgFile({ token: "" })).token).toBe(null);
  expect(loadMemoryConfig(cfgFile({ token: "s3cret" })).token).toBe("s3cret");
});

test(
  "token: 클라이언트는 config 토큰으로 접속, 무토큰 원시 접속은 거부",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-tok-"));
    await assignFreePort(A);
    const dir = join(A, ".claude", "nunchi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "memory-config.json"),
      JSON.stringify({ version: 1, token: "s3cret" })
    );
    const mem = await connectMemory(A); // client가 config에서 토큰을 읽어 전달 — 성공해야 함
    try {
      expect(await mem.stamp()).toBe(null); // 인증 통과 후 정상 왕복
      // 토큰 없는 원시 소켓은 미들웨어가 거부
      const err = await new Promise<unknown>((resolve) => {
        const bad = ioc(`http://127.0.0.1:${resolveMemoryPort(A)}`, {
          reconnection: false,
        });
        bad.once("connect", () => { bad.close(); resolve(null); });
        bad.once("connect_error", (e) => { bad.close(); resolve(e); });
      });
      expect(String(err)).toContain("unauthorized");
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test(
  "web: true — 대시보드 정적 서빙, 경로 탈출 차단",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-webui-"));
    await assignFreePort(A);
    const dir = join(A, ".claude", "nunchi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "memory-config.json"),
      JSON.stringify({ version: 1, web: true })
    );
    const mem = await connectMemory(A);
    try {
      const base = `http://127.0.0.1:${resolveMemoryPort(A)}`;
      const home = await fetch(`${base}/`);
      expect(home.status).toBe(200);
      expect(home.headers.get("content-type")).toContain("text/html");
      expect(await home.text()).toContain("nunchi memory");
      const css = await fetch(`${base}/style.css`);
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toContain("text/css");
      // 경로 탈출 (%2F = 인코딩된 '/' — fetch가 정규화하지 못하는 형태) → 404
      expect((await fetch(`${base}/..%2Fserver.ts`)).status).toBe(404);
      expect((await fetch(`${base}/no-such.css`)).status).toBe(404);
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test(
  "대시보드: Memory·WorkSpace 탭 마크업과 ws:board 사용",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-webtab-"));
    await assignFreePort(A);
    const dir = join(A, ".claude", "nunchi");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "memory-config.json"), JSON.stringify({ version: 1, web: true }));
    const mem = await connectMemory(A);
    try {
      const html = await (await fetch(`http://127.0.0.1:${resolveMemoryPort(A)}/`)).text();
      for (const s of ['role="tablist"', ">Memory<", ">WorkSpace<", "ws:board", "ws:session:set", "ws:topic:rate", "ws:topic:link", "자세히 보기"]) {
        expect(html).toContain(s);
      }
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

test("대시보드 정적 파일: 권장(recommend) 섹션·kind 선택란·코어 판정 (v0.13.5)", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  const html = dash("index.html");
  const css = dash("style.css");
  expect(html).not.toContain("forgive");
  expect(html).toContain('data-sec="recommend"');
  expect(html).toContain('id="f-kind"');
  expect(html).toMatch(/const isCore = \(e\) =>[^\n]*e\.kind === "method"/);
  expect(css).toContain("--sec-recommend");
  // #editor label의 display:flex가 UA [hidden]을 이기므로 명시 규칙이 있어야 kind 선택란이 숨겨진다
  expect(css).toMatch(/#editor label\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
  // kind 선택란은 1행(구분·영역·신뢰도) 뒤에 둬야 영역 입력이 90px 칸으로 밀리지 않는다
  expect(html.indexOf('id="f-kind-label"')).toBeGreaterThan(html.indexOf('id="f-confidence"'));
  expect(css).not.toContain("forgive");
});

test("대시보드 정적 파일: 주제 상세 오류 표시·검색 순번 가드·접근성", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  const html = dash("index.html");
  expect(html).toContain('id="dt-error"');
  for (const id of ["dt-folder-form", "dt-folders", "dt-rows", "dt-search-form", "dt-results"])
    expect(html).toContain(`$("${id}").addEventListener("${id.endsWith("form") ? "submit" : "click"}", dtAct(`);
  expect(html).toContain('latestOnly("mem:search")');
  expect(html).toContain('aria-label="#${m.id} 주제 신뢰도 올리기"');
  expect(html).toContain("Number.isNaN(min)");
  expect(html).toContain("isChipDrag(ev)");
  // 탭 h1 아래 카드 제목은 h2 (h3로 건너뛰지 않는다)
  expect(html).not.toMatch(/<h3><button class="tcard-open"/);
  expect(dash("style.css")).toContain(".tcard h2 {");
});

test("대시보드 정적 파일: hidden 전역 규칙·브라우저 기본 알림창 미사용", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  // 화면 전환은 거의 전부 hidden 속성 — display를 지정한 요소(flex·grid)도 숨겨지려면 전역 규칙이 필요하다
  expect(dash("style.css")).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
  // 삭제 확인·오류는 페이지 안 대화상자와 알림 줄로 표시한다 (confirm·alert는 화면 흐름을 끊는다)
  expect(dash("index.html")).not.toMatch(/\b(confirm|alert)\(/);
});
