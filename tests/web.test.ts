// bun test tests/web.test.ts
// 웹 대시보드: 설정 정규화 + 토큰 인증 + 출처 검사 + 정적 서빙
import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io as ioc } from "socket.io-client";
import { allowOrigin, loadMemoryConfig, resolveMemoryPort } from "../memory/server.ts";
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

test("loadMemoryConfig: 셸 문자가 든 model은 버리고 로그를 남긴다 (Windows에서 cmd /c의 인자가 된다)", () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const model of [null, "haiku", "claude-haiku-4-5-20251001", "opus[1m]", "us.anthropic.claude-haiku-4-5-v1:0"])
      expect(loadMemoryConfig(cfgFile({ model })).model).toBe(model);
    expect(log).not.toHaveBeenCalled();
    const bad = ["x&calc", "x|calc", "x>f", "%PATH%", "x y", "x\ncalc", 5];
    for (const model of bad) expect(loadMemoryConfig(cfgFile({ model, port: 5000 }))).toMatchObject({ model: null, port: 5000 });
    expect(log).toHaveBeenCalledTimes(bad.length);
  } finally {
    log.mockRestore();
  }
});

test("allowOrigin: Origin이 없거나 이 서버의 주소일 때만, Host와는 외부에 연 경우에만 비교한다", () => {
  const at = (origin: string | undefined, host: string, open = false, port = 41720) => allowOrigin({ origin, host }, port, open);
  expect(at(undefined, "127.0.0.1:41720")).toBe(true); // 훅·MCP 클라이언트
  expect(at("http://127.0.0.1:41720", "127.0.0.1:41720")).toBe(true);
  expect(at("http://localhost:41720", "localhost:41720")).toBe(true);
  expect(at("http://127.0.0.1", "127.0.0.1", false, 80)).toBe(true); // 브라우저는 기본 포트를 뺀다
  for (const other of ["https://other-site.example", "http://localhost:3000", "null", ""])
    for (const open of [false, true]) expect(at(other, "127.0.0.1:41720", open)).toBe(false);
  // DNS 리바인딩: 공격자의 이름으로 Origin과 Host가 같다
  expect(at("http://rebind.example:41720", "rebind.example:41720")).toBe(false);
  // 외부에 열면 접속한 주소의 대시보드를 받는다 (https는 앞단 프록시)
  expect(at("http://192.168.0.10:41720", "192.168.0.10:41720", true)).toBe(true);
  expect(at("https://nunchi.example", "nunchi.example", true)).toBe(true);
});

test(
  "출처 검사: 다른 출처의 페이지는 거부, Origin 없는 접속과 대시보드 자신은 허용",
  async () => {
    const A = mkdtempSync(join(tmpdir(), "nunchi-origin-"));
    const base = `http://127.0.0.1:${await assignFreePort(A)}`;
    const mem = await connectMemory(A); // 훅·MCP 클라이언트 — Origin을 보내지 않는다
    try {
      expect(await mem.stamp()).toBe(null);
      const connects = (origin: string, transport: string) =>
        new Promise<boolean>((resolve) => {
          const s = ioc(base, { reconnection: false, transports: [transport], extraHeaders: { origin } });
          s.once("connect", () => { s.close(); resolve(true); });
          s.once("connect_error", () => { s.close(); resolve(false); });
        });
      for (const transport of ["websocket", "polling"]) {
        expect(await connects(base, transport)).toBe(true);
        expect(await connects("https://other-site.example", transport)).toBe(false);
      }
      // <script>(JSONP)와 DNS 리바인딩은 Origin 없는 GET으로 세션을 연다 — 그 뒤 데이터를 싣는 POST도 검사해야 막힌다
      const post = async (origin: string) => {
        const url = `${base}/socket.io/?EIO=4&transport=polling&j=0`;
        const sid = /sid\\":\\"([^\\]+)/.exec(await (await fetch(url)).text())![1];
        return (await fetch(`${url}&sid=${sid}`, { method: "POST", headers: { origin }, body: "d=40" })).status;
      };
      expect(await post(base)).toBe(200);
      expect(await post("https://other-site.example")).toBe(400);
    } finally {
      await mem.shutdown();
      await rmProject(A);
    }
  },
  20000
);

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
      // 대시보드 Settings 탭의 cfg:get은 토큰을 설정 여부로만 보낸다 — 값이 응답에 실리지 않는다
      const ok = ioc(`http://127.0.0.1:${resolveMemoryPort(A)}`, { reconnection: false, auth: { token: "s3cret" } });
      try {
        const r = await ok.timeout(5000).emitWithAck("cfg:get");
        expect(r.ok).toBe(true);
        expect(r.memory.token).toBe(true);
        expect(r.memory.file).toEndWith("memory-config.json");
        expect(JSON.stringify(r)).not.toContain("s3cret");
      } finally {
        ok.close();
      }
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

test("대시보드 정적 파일: 인라인 스크립트가 문법 오류 없이 해석된다", () => {
  const html = readFileSync(join(import.meta.dir, "..", "memory", "dashboard", "index.html"), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeString();
  expect(() => new Function(script!)).not.toThrow(); // 실행하지 않고 해석만 — 오타 하나가 대시보드 전체를 멈춘다
});

test("대시보드 정적 파일: 주제 계층·세션 칩·기본 주제·폴더 어긋남 (계획 5부)", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  const html = dash("index.html");
  const css = dash("style.css");
  // 폴더는 참조 — "작업공간 폴더" 표기는 남지 않는다
  expect(html).toContain("참조 폴더");
  expect(html).not.toContain("작업공간 폴더");
  // 보드: 상위 이름 경로는 제목(h2) 위, 기본·어긋남은 글자로
  expect(html).toContain('<p class="tpath">');
  expect(html).toContain('.join(" › ")');
  expect(html).toContain('<span class="tag">기본</span>');
  expect(html).toContain('id="dt-tag" class="tag" hidden>기본</span>');
  for (const s of ["없는 폴더", "상위 폴더 밖"]) expect(html).toContain(`${"${ic(\"alert\")}"}${s}`);
  expect(css).toMatch(/\.tag\b/);
  expect(css).toContain(".flag {");
  // 세션 칩: 적용 주제의 카드마다 — 같은 세션의 칩이 여러 카드에 있어도 data-key가 겹치지 않는다
  expect(html).toContain("x.id === tid && x.applied");
  expect(html).toContain('data-key="s:${esc(s.session_id)}:${tid ?? ""}"');
  expect(html).toContain('.tcard[data-tid="${keep.tid}"] .agent[data-sid="${CSS.escape(keep.sid)}"]');
  // 상위 주제 선택·기본 주제 확인란 (상세·새 주제 대화상자)
  for (const id of ["dt-parent", "td-parent", "dt-default", "td-default", "dt-children"]) expect(html).toContain(`id="${id}"`);
  expect(html.match(/기본 주제 — 모든 세션에 항상 반영/g)?.length).toBe(2);
  expect(html).not.toContain("모든 세션에 항상 적용");
  expect(html).toContain("`지금 기본 주제: ${other.name} — 저장하면 바뀐다`");
  // 상세는 바꾸는 즉시 저장 — 상세의 저장은 모두 saveTopic을 거친다 (거부된 요청을 "그대로 저장"이 다시 보내도록)
  expect(html).toContain("saveTopic({ parentId: v })");
  // 방향키는 누를 때마다 change가 난다 — 키보드로 바꾼 값은 Enter·포커스 이동 때만 저장한다
  expect(html).toContain('$("dt-parent").addEventListener("change", () => { if (!parentByKey) saveParent(); })');
  expect(html).toContain('$("dt-parent").addEventListener("blur", () => { if (parentByKey) saveParent(); })');
  expect(html).toContain('saveTopic({ isDefault: $("dt-default").checked })');
  expect(html).toContain("const setFolders = (folders) => saveTopic({ folders });");
  expect(html.match(/req\("ws:topic:update"/g)?.length).toBe(1); // sendTopic 안의 한 곳뿐
  expect(html).toContain('parentId: tidOf($("td-parent").value)');
  expect(html).toContain('isDefault: $("td-default").checked');
  // 폴더 어긋남 경고 → 서버 문구 그대로 + "그대로 저장"이 거부된 요청을 바꾸지 않고 다시 보낸다
  expect(html).toContain('id="dt-retry" hidden>그대로 저장</button>');
  expect(html).toContain('startsWith("폴더 어긋남")');
  expect(html).toContain("catch (e) { e.again = p; throw e; }");
  expect(html).toContain("await sendTopic(p);");
});

test("대시보드 정적 파일: 세션 주제 변경은 요청 한 번 — 이동 폼·드래그 (계획 5부)", () => {
  const html = readFileSync(join(import.meta.dir, "..", "memory", "dashboard", "index.html"), "utf8");
  for (const s of [">옮기기<", ">추가로 적용<", ">이 주제 빼기<", '"권장 질문 켜기" : "권장 질문 끄기"', ">취소<"])
    expect(html).toContain(s);
  // 옮기기 = 적용 주제 − 원래 카드 + 대상 (교체 한 번), 추가·빼기·전부 해제·권장만
  expect(html).toContain("topicIds: [...cur.filter((x) => x !== from), to]");
  expect(html).toContain("topicIds: [to], add: true");
  expect(html).toContain("topicIds: [from], remove: true");
  expect(html).toContain("{ sessionId: sid, topicId: null }");
  expect(html).toContain("{ sessionId: sid, recommendOff: !s.recommend_off }");
  // 예전 방식(대표 주제 하나로 교체)은 남지 않는다
  expect(html).not.toMatch(/topicId: tid\b/);
  expect(html).not.toContain("s.topic_id");
  // 드래그는 원래 카드의 주제를 별도 MIME으로 싣는다
  expect(html).toContain("ev.dataTransfer.setData(FROM_MIME,");
  expect(html).toContain("moveSession(ev.dataTransfer.getData(SID_MIME), tidOf(ev.dataTransfer.getData(FROM_MIME)), cardTid(card))");
});

test("대시보드 정적 파일: Memory 탭 관계 줄 — 계보·참조·역참조", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  const html = dash("index.html");
  expect(html).toContain('req("mem:tree"');
  for (const label of ["부모", "출처 관찰", "승격됨", "참조", "참조됨"]) expect(html).toContain(label);
  expect(html).toContain('data-act="rel-open"');
  expect(html).toContain('aria-label="#${e.id} 항목 열기"');
  // 필터에 가려진 항목의 칩 — "초기화"와 같은 길로 필터를 푼 뒤 연다
  expect(html).toContain("if (!rowCache.some((r) => r.id === id)) await resetFilters();");
  expect(html).toContain('$("btn-refresh").onclick = resetFilters;');
  expect(dash("style.css")).toContain(".mr-lbl");
});

test("대시보드 정적 파일: Memory 탭 주제 필터 (계획 5부)", () => {
  const html = readFileSync(join(import.meta.dir, "..", "memory", "dashboard", "index.html"), "utf8");
  expect(html).toMatch(/<label>주제 <select id="flt-topic"[^>]*><option value="">전체<\/option><\/select><\/label>/);
  expect(html).toMatch(/function applyFilters[\s\S]*?\(!tagged \|\| tagged\.has\(e\.id\)\)/);
  expect(html).toContain("tagged = new Set(r.members.map((m) => m.id))");
  expect(html).toContain('$("flt-topic").value !== ""'); // filtersActive
});

test("대시보드 정적 파일: Settings 탭 — 동작 설정은 즉시 저장, 서버가 고정하는 값은 저장하고 다시 시작", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  const html = dash("index.html");
  expect(html).toContain('id="tabbtn-settings" aria-controls="tab-settings"');
  expect(html).toContain('<section id="tab-settings" role="tabpanel" aria-labelledby="tabbtn-settings" hidden>');
  // 즉시 저장 칸(SETTINGS)은 서버의 EDITABLE_KEYS와 같은 키
  const [instant, server] = html.split("const SERVER = {");
  for (const k of ["check-on-commit", "check-agent-calls", "check-output", "auto-start", "topic-recommend", "policy-priority", "external-address"])
    expect(instant).toContain(`key: "${k}"`);
  // 서버가 기동 때 고정하는 값(SERVER)은 한 폼에서 cfg:server로 — 저장하면 서버가 다시 시작한다
  for (const k of ["path", "port"]) expect(instant).not.toContain(`key: "${k}"`);
  for (const k of ["path", "port", "db", "host", "web", "token", "model", "modelProvider"]) expect(server).toContain(`key: "${k}"`);
  for (const id of ["st-error", "st-ro-dir", "st-ro-port", "st-srv-form", "st-srv-nunchi", "st-srv-memory", "st-srv-submit", "st-srv-error", "st-mem-file"])
    expect(html).toContain(`id="${id}"`);
  expect(html).toContain('req("cfg:server", p)');
  expect(html).toContain("if (srvValue(el) === el.dataset.init) continue;"); // 바꾼 칸만 보낸다
  // 접속 토큰은 값을 받지도 채우지도 않는다 — 비밀번호 칸, 설정 여부만 표시
  expect(html).toContain('el.value = el.type === "password" ? "" : v ?? ""');
  expect(html).toContain('r.memory.token ? "설정됨 — 바꾸려면 새 토큰" : "없음"');
  // 보안 키: 잠금 폼·설정 폼, cfg:* 요청마다 secret을 싣고 키는 sessionStorage에만 둔다
  for (const id of ["st-lock", "st-lock-input", "st-body", "st-key-form", "st-key-new", "st-key-confirm", "st-key-remove"])
    expect(html).toContain(`id="${id}"`);
  expect(html).toContain('req("cfg:get", { secret })');
  expect(html).toContain('req("cfg:set", { ...p, secret })');
  expect(html).toContain('req("cfg:key", { secret, next })');
  expect(html).toContain("sessionStorage.setItem(SECRET_KEY, s)");
  expect(html).not.toContain("localStorage.setItem(SECRET_KEY");
  expect(dash("style.css")).toContain(".st-row {");
});

test("대시보드 정적 파일: hidden 전역 규칙·브라우저 기본 알림창 미사용", () => {
  const dash = (f: string) => readFileSync(join(import.meta.dir, "..", "memory", "dashboard", f), "utf8");
  // 화면 전환은 거의 전부 hidden 속성 — display를 지정한 요소(flex·grid)도 숨겨지려면 전역 규칙이 필요하다
  expect(dash("style.css")).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
  // 삭제 확인·오류는 페이지 안 대화상자와 알림 줄로 표시한다 (confirm·alert는 화면 흐름을 끊는다)
  expect(dash("index.html")).not.toMatch(/\b(confirm|alert)\(/);
});
