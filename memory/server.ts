#!/usr/bin/env bun
// nunchi memory server (Bun)
// rag db(sqlite)를 단일 프로세스가 소유하고 Socket.IO로 노출한다.
// 여러 MCP 서버가 동시에 떠도 sqlite에 직접 접근하지 않고 이 서버에
// 클라이언트(client.ts)로 접속하므로 동시 접근 문제가 없다.
// 단일 실행 보장: 포트 바인딩이 락 — 이미 떠 있으면 EADDRINUSE로 감지하고 종료(exit 0).
// memory-config.json: 메모리 서버 전용 설정 — 플러그인 config(nunchi.json/userConfig)와 별개.
//   플러그인 config는 "어디에"(path)만 정하고, 서버 동작 설정은 전부 이 파일이 담당한다.
import { Database } from "bun:sqlite";
import { createServer, type IncomingMessage } from "node:http";
import { Server } from "socket.io";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";
import {
  BUNDLED,
  PLUGIN_ROOT,
  DEFAULTS,
  EDITABLE_KEYS,
  SERVER_KEYS,
  VERSION,
  envConfig,
  loadConfig,
  patchProjectConfig,
  resolveDocDir,
  resolveDocPath,
} from "../hooks/config.ts";
import {
  createMemoryStore,
  importLegacyDoc,
  renderMemoryDoc,
  validKeywords,
  type MemoryEntry,
  type NewMemoryEntry,
} from "./store.ts";
import { createTopicStore, sessionLabel, type SessionRow } from "./topics.ts";
import { promptTokens } from "./tokens.ts";
import {
  SAFE_ID,
  readSessionState,
  removeSessionFiles,
  writeSessionState,
  type SessionStateFile,
  type TopicState,
} from "./session-state.ts";
import { DEFAULT_PROVIDER, PROVIDERS } from "./provider/index.ts";
import {
  MEMORY_CONFIG_DEFAULTS,
  MEMORY_CONFIG_FILENAME,
  checkMemoryPatch,
  loadMemoryConfig,
  readRawConfig,
  readSettingsKey,
  verifySecret,
  writeSettingsKey,
  type MemoryConfig,
} from "./memory-config.ts";
import { spawnServer } from "./spawn.ts";

// 기존 import 경로 호환 — client는 이 진입 파일이 아니라 memory-config.ts를 직접 import해야 한다
export * from "./memory-config.ts";

/** path 폴더를 만들고 memory-config.json을 초기화 (멱등). DB는 열지 않는다 —
 *  포트 락(단일 실행)을 딴 뒤에만 열어, EADDRINUSE로 곧 종료될 패자 프로세스가
 *  DB 파일을 잠깐이라도 잠그지 않게 한다 */
export function initMemory(projectDir: string): {
  dbPath: string;
  configPath: string;
  memoryConfig: MemoryConfig;
  port: number;
} {
  const cfg = loadConfig(projectDir);
  const dir = resolveDocDir(projectDir, cfg);
  mkdirSync(dir, { recursive: true });

  const configPath = join(dir, MEMORY_CONFIG_FILENAME);
  if (!existsSync(configPath)) {
    writeFileSync(configPath, JSON.stringify(MEMORY_CONFIG_DEFAULTS, null, 2) + "\n");
  }
  const memoryConfig = loadMemoryConfig(configPath);

  const dbPath = join(dir, memoryConfig.db);
  return { dbPath, configPath, memoryConfig, port: cfg.port ?? memoryConfig.port };
}

/** claude -p 출력에서 키워드 줄 추출 — 서론이 섞여도 마지막 비어있지 않은 줄을 취한다 */
export function pickKeywordsLine(raw: string): string {
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  return (lines.at(-1) ?? "").slice(0, 500);
}

/** 보강 CLI 스폰 — 프롬프트는 stdin, 응답은 stdout 파이프 */
export function spawnProvider(argv: string[], prompt: string) {
  const cmd = process.platform === "win32" ? ["cmd", "/c", ...argv] : argv;
  return Bun.spawn(cmd, {
    stdin: new TextEncoder().encode(prompt),
    stdout: "pipe",
    stderr: "ignore",
    // 서버 창 콘솔을 공유하면 자식 CLI(claude 등)가 창 제목을 덮어쓴다
    windowsHide: true,
  });
}

/** 시간 제한에 걸린 보강 CLI를 끝낸다. Windows에서 kill()은 cmd만 끝내고 실제 CLI는 stdout을 연 채 남으므로
 *  프로세스 트리째 끝낸다 — kill()을 먼저 부르면 트리를 찾지 못한다 */
export function killProvider(proc: ReturnType<typeof spawnProvider>): void {
  if (proc.exitCode !== null) return; // 끝난 프로세스의 pid는 다른 프로세스가 이어받았을 수 있다
  if (process.platform === "win32")
    Bun.spawn(["taskkill", "/PID", String(proc.pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore", windowsHide: true });
  else proc.kill();
}

/** 받아도 되는 요청인가 — 브라우저는 다른 사이트의 페이지에서도 이 포트로 요청을 보낼 수 있다.
 *  Origin이 없으면(훅·MCP 클라이언트) 받고, 있으면 이 서버의 주소일 때만 받는다. open: host를 외부에 열었는지 */
export function allowOrigin({ origin, host }: { origin?: string; host?: string }, port: number, open: boolean): boolean {
  if (origin === undefined) return true;
  // new URL: 브라우저처럼 기본 포트(80)를 뺀다
  if (["127.0.0.1", "localhost"].some((h) => origin === new URL(`http://${h}:${port}`).origin)) return true;
  // 루프백만 열 때는 Host와 비교하지 않는다 — DNS 리바인딩이면 공격자의 이름으로 둘이 같아진다.
  // shortcut: 외부에 열면 접속 이름을 미리 알 수 없어 리바인딩은 막지 못한다, 그때는 token을 함께 설정할 것
  return open && (origin === `http://${host}` || origin === `https://${host}`);
}

if (import.meta.main) {
  // 인자가 먼저다 — wt 탭의 환경 변수는 다른 프로젝트의 것일 수 있다 (spawn.ts). 나머지 둘은 직접 실행할 때 쓴다
  const projectDir = process.argv[2] || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const { dbPath, configPath, port, memoryConfig } = initMemory(projectDir);
  const pluginCfg = loadConfig(projectDir); // calibration.md 임포트 경로(path) 해석용
  // 보강 모델·공급자 — memory-config.json에서 기동 시 1회 로드. 변경은 memory server 재시작 후 반영
  const model = memoryConfig.model;
  const provider = PROVIDERS[memoryConfig.modelProvider] ?? PROVIDERS[DEFAULT_PROVIDER];
  if (!PROVIDERS[memoryConfig.modelProvider])
    console.error(
      `[nunchi] 알 수 없는 modelProvider "${memoryConfig.modelProvider}" — ${DEFAULT_PROVIDER}로 대체`
    );

  const ENRICH_TIMEOUT_MS = 60_000;
  let kwSeq = 0; // output: "file" 공급자의 임시 파일 이름 충돌 방지
  /** provider CLI로 검색 키워드 생성 (model 설정 시에만 호출됨). 실패 시 빈 문자열 */
  async function generateKeywords(label: string, body: string): Promise<string> {
    const prompt = [
      "다음 작업 기록을 나중에 검색할 때 쓸 키워드를 생성하라.",
      "원문에 없는 유의어·관련어 위주로 한국어/영어 키워드 10개 이내.",
      "쉼표로 구분된 한 줄만 출력하고 다른 텍스트는 출력하지 마라.",
      "",
      `key: ${label}`,
      `value: ${body}`,
    ].join("\n");
    const outFile = join(tmpdir(), `nunchi-kw-${process.pid}-${++kwSeq}.txt`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const proc = spawnProvider(provider.argv(model!, outFile), prompt); // CLI가 PATH에 없으면 던진다 (macOS·Linux)
      timer = setTimeout(() => killProvider(proc), ENRICH_TIMEOUT_MS);
      let text = await new Response(proc.stdout).text(); // stdout EOF = 프로세스 종료 대기
      if (provider.output === "file") text = readFileSync(outFile, "utf8");
      return pickKeywordsLine(text);
    } catch (e) {
      console.error(`[nunchi] keyword 보강 실패 (${label}): ${e}`);
      return "";
    } finally {
      clearTimeout(timer);
      if (provider.output === "file") rmSync(outFile, { force: true });
    }
  }
  // 기본 루프백 바인딩. 외부 서비스가 필요하면 memory-config.json의 host를 true로
  const httpServer = createServer();
  httpServer.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE") {
      console.log(`[nunchi] memory server가 이미 실행 중 (port ${port}) — 종료`);
      process.exit(0);
    }
    throw e;
  });
  // web: true — 이 포트의 HTTP GET에서 대시보드(memory/dashboard)를 정적 서빙.
  // io 생성 전에 등록해야 engine.io가 이 리스너를 캡처해 /socket.io 외 경로에만 위임한다
  if (memoryConfig.web) {
    const dashDir = join(PLUGIN_ROOT, "memory", "dashboard"); // 번들(dist)은 dashboard를 복사하지 않는다
    const MIME: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
    };
    httpServer.on("request", (req, res) => {
      if (req.url?.startsWith("/socket.io/")) return; // 등록 순서가 바뀌어도 io 응답과 충돌하지 않도록
      let file = "";
      try {
        const pathname = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
        file = resolve(dashDir, "." + (pathname === "/" ? "/index.html" : pathname));
      } catch {
        /* 잘못된 URL·인코딩 → 아래 404 */
      }
      // 경로 탈출 방지: 정규화 결과가 dashboard 루트 밖이면 거부 (host 공개 시 필수)
      if (!file.startsWith(dashDir + sep) || !existsSync(file)) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    });
  }

  // serveClient: false — 번들은 socket.io의 __dirname을 빌드 머신 절대 경로로 박아 client-dist를 못 찾는다.
  // 대시보드 클라이언트는 build.ts가 memory/dashboard에 복사한 socket.io.min.js를 위 정적 경로로 서빙
  const io = new Server(httpServer, { serveClient: false });
  // 출처 검사는 요청마다 한다 — allowRequest는 첫 핸드셰이크만 보는데, <script>(JSONP)나 DNS 리바인딩의 첫 GET에는
  // Origin이 없어 통과한다. 데이터를 싣는 POST·WebSocket에는 브라우저가 항상 Origin을 붙인다
  io.engine.use((req: IncomingMessage, _res: unknown, next: (e?: Error) => void) =>
    next(allowOrigin(req.headers, port, memoryConfig.host) ? undefined : new Error("다른 출처의 요청")));
  // token 설정 시 모든 접속에 핸드셰이크 토큰 요구 (대시보드·MCP 클라이언트 공통).
  // 구버전 external-address 클라이언트는 토큰을 못 보내므로, 그런 환경에선 token을 설정하지 말 것
  if (memoryConfig.token) {
    io.use((socket, next) =>
      socket.handshake.auth?.token === memoryConfig.token
        ? next()
        : next(new Error("unauthorized"))
    );
  }

  type Ack = (res: Record<string, unknown>) => void;
  // 작업 로그 — 서버 터미널 창에서 무슨 일이 오가는지 보이도록
  const ts = () => new Date().toTimeString().slice(0, 8);
  const summarize = (res: Record<string, unknown>): string => {
    if (Array.isArray(res.rows)) return `${res.rows.length}건`;
    if (res.count !== undefined) return `${res.count}건`;
    if ("tree" in res) return res.tree ? "1건" : "없음";
    if (res.id !== undefined) return `#${res.id}`;
    if (res.updated !== undefined) return `updated=${res.updated}`;
    if (res.removed !== undefined) return `removed=${res.removed}`;
    if ("doc" in res) return res.doc ? "렌더" : "없음";
    if ("stamp" in res) return String(res.stamp);
    if (res.locked) return "잠김";
    return "";
  };
  const handle = (ev: string, fn: () => Record<string, unknown>) => (ack: Ack) => {
    if (typeof ack !== "function") return;
    try {
      const res = fn();
      console.log(`[${ts()}] ${ev} ${summarize(res)}`.trimEnd());
      ack({ ok: true, ...res });
    } catch (e) {
      console.error(`[${ts()}] ${ev} 실패: ${e}`);
      ack({ ok: false, error: String(e) });
    }
  };

  // 포트 락(단일 실행)을 딴 뒤에만 DB를 연다 — EADDRINUSE 패자는 DB를 건드리지 않는다.
  // 콜백 본문은 동기 실행이므로 핸들러 등록 전에 connection 이벤트가 끼어들 수 없다
  httpServer.listen(port, memoryConfig.host ? "0.0.0.0" : "127.0.0.1", () => {
  const db = new Database(dbPath); // 파일이 없으면 생성 (createMemoryStore가 스키마 적용)
  const store = createMemoryStore(db);
  // 구버전 calibration.md — 기동 시 1회만 DB로 임포트한다 (이후는 mem:doc이 DB에서 렌더링)
  const imported = importLegacyDoc(store, resolveDocPath(projectDir, pluginCfg));
  if (imported !== null)
    console.log(`[nunchi] calibration.md 임포트: ${imported}건 → DB (원본은 .imported로 보존)`);
  const topics = createTopicStore(db, projectDir);
  // 상태 파일 위치 — initMemory와 같은 폴더 (훅이 소켓 없이 읽는다)
  const docDir = resolveDocDir(projectDir, pluginCfg);
  const sid = (v: unknown): string => {
    const id = String(v ?? "");
    if (!SAFE_ID.test(id)) throw new Error(`잘못된 sessionId: ${id}`);
    return id;
  };
  const topicState = (topicId: number | null): TopicState | null => {
    const t = topicId === null ? null : topics.get(topicId);
    return t ? { id: t.id, name: t.name, description: t.description, folders: t.folders, areas: topics.areas(t.id) } : null;
  };
  /** 활성 주제 (넓은 것 → 좁은 것) — 상태 파일·ws:session의 topics */
  const topicsState = (sessionId: string): TopicState[] =>
    topics.activeTopics(sessionId).map(({ id, depth, applied, isDefault }) =>
      ({ ...topicState(id)!, parentId: topics.get(id)!.parent_id, depth, applied, isDefault }));
  const withLabel = (s: SessionRow) => ({ ...s, label: sessionLabel(s) });
  /** 저장된 폴더 어긋남 — 저장하지 않는 계산값 (보드·주제 상세) */
  const withIssues = <T extends { parent_id: number | null; folders: string[] }>(t: T) => {
    const { missing, outside } = topics.folderIssues({ parentId: t.parent_id, folders: t.folders });
    return { ...t, missing, outside };
  };
  /** 상태 파일 삭제 실패는 로그만 — 세션 행 정리(만료·종료)는 계속한다 */
  const dropFiles = (id: string) => {
    try { removeSessionFiles(docDir, id); } catch (e) { console.error(`[nunchi] 세션 파일 삭제 실패 (${id}): ${e}`); }
  };
  // 폴더 어긋남 상태(스펙 4.3) — 키 `<범위>|<주제 키>`, 범위는 s:<sid> 또는 c:<socket.id>. 재시작하면 경고가 한 번 더 나올 뿐이다
  const folderGate = new Map<string, "warned" | "ignored">();
  const dropGate = (scope: string) => {
    for (const k of folderGate.keys()) if (k.startsWith(`${scope}|`)) folderGate.delete(k);
  };
  /** 만료 세션 정리 — 행과 상태 파일, 폴더 어긋남 상태 */
  const expire = () => topics.expireSessions().forEach((id) => { dropFiles(id); dropGate(`s:${id}`); });
  /** rev 비교용 — 주제 블록에 나오는 것만 본다(applied 제외). rev를 보는 훅은 주제 블록만 다시 내고 코어는 다시 싣지 않는다 */
  const revKey = (ts: TopicState[] | null) => JSON.stringify(ts && ts.map(({ applied, ...t }) => t));
  /** 세션별로 렌더링한 주제 상태가 파일과 다르면 파일을 다시 쓴다 — 훅은 rev만 비교하므로
   *  rev는 주입 내용(revKey)이 달라질 때만 올린다 */
  // shortcut: 변경마다 모든 세션 상태를 다시 계산, 세션이 수십 개를 넘으면 영향받은 세션만 동기화
  function syncSessionStates(): void {
    for (const row of topics.sessions()) {
      try {
        const want = { topic: topicState(row.topic_id), topics: topicsState(row.session_id) };
        const cur = readSessionState(docDir, row.session_id);
        if (!cur && !want.topics.length) continue;
        // 구버전 서버가 쓴 파일(topics 없음)의 주제 없음은 빈 배열과 같다 — 업그레이드 뒤 해제 알림이 다시 나가지 않게
        const curTopics = cur?.topics ?? (cur?.topic ? null : []);
        if (JSON.stringify([curTopics, cur?.topic]) === JSON.stringify([want.topics, want.topic])) continue;
        // 대표 주제나 applied만 바뀌면(주입 내용은 그대로) 파일만 고치고 rev는 그대로 둔다
        const same = revKey(curTopics) === revKey(want.topics);
        writeSessionState(docDir, row.session_id, { rev: same ? row.topic_rev : topics.bumpRev(row.session_id), ...want });
      } catch (e) {
        console.error(`[nunchi] 세션 상태 파일 쓰기 실패 (${row.session_id}): ${e}`);
      }
    }
  }
  /** 변경성 이벤트 뒤처리 — 상태 파일 동기화 + 대시보드에 갱신 알림 */
  const changed = () => {
    syncSessionStates();
    io.emit("ws:changed");
  };
  expire();
  syncSessionStates();

  /** mem:add/update 후 백그라운드 보강 — updated_at 가드로 낡은 키워드 폐기 */
  async function enrich(id: number): Promise<void> {
    const e = store.get(id);
    if (!e) return;
    const keywords = await generateKeywords(e.area, `${e.rule} / ${e.evidence}`);
    // 형식 검사 — CLI가 낸 오류 문구("Failed to authenticate …")를 키워드로 저장하지 않는다
    if (validKeywords(keywords)) {
      store.setKeywords(id, e.updated_at, keywords);
      console.log(`[${ts()}] enrich #${id} keywords: ${keywords}`);
    } else if (keywords) console.error(`[${ts()}] enrich #${id} 형식 불일치로 버림: ${keywords.slice(0, 80)}`);
  }

  // 보강 예약 — 같은 항목이 짧은 간격으로 다시 바뀌면 마지막 내용으로 한 번만 보강한다 (추가 직후 교정이 흔하다).
  // 서버가 그 전에 꺼지면 다음 기동의 키워드 복구가 채운다
  const ENRICH_DEBOUNCE_MS = 5 * 60_000;
  const enrichTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const cancelEnrich = (id: number) => { clearTimeout(enrichTimers.get(id)); enrichTimers.delete(id); };
  const scheduleEnrich = (id: number) => {
    cancelEnrich(id);
    enrichTimers.set(id, setTimeout(() => { enrichTimers.delete(id); void enrich(id); }, ENRICH_DEBOUNCE_MS));
  };
  /** 기록 모델이 낸 키워드 저장 (형식이 맞을 때만) — 저장했으면 보강 예약을 취소하고 true */
  const submitKeywords = (id: number, keywords: unknown): boolean => {
    const e = validKeywords(keywords) ? store.get(id) : null;
    if (!e) return false;
    store.setKeywords(id, e.updated_at, keywords as string);
    cancelEnrich(id);
    return true;
  };
  // 키워드 복구: 형식에 맞지 않는 키워드(보강 실패 문구 등)를 비우고, 비어 있는 항목을 하나씩 다시 보강한다
  const missing = store.repairKeywords();
  if (model && missing.length) {
    console.log(`[nunchi] 키워드 복구: ${missing.length}건 재보강`);
    void (async () => { for (const id of missing) await enrich(id); })();
  }

  /** 구 클라이언트 하위 호환: 섹션 구 이름 forgive → recommend (v0.13.5), punish → prevent */
  const sec = (s: unknown) => (s === "forgive" ? "recommend" : s === "punish" ? "prevent" : s);
  const kindOf = (k: unknown) => (k === "level" || k === "method" ? k : undefined);

  io.on("connection", (socket) => {
    // 핸드셰이크: 클라이언트가 접속 직후 이 서버의 소유 프로젝트를 확인한다
    // — 여러 프로젝트가 같은 포트를 쓸 때 다른 프로젝트의 db에 경고 없이 붙는 사고 방지
    socket.on("mem:info", (ack) =>
      // topicTags: 주제 태그·여러 주제 적용을 아는 서버 — client가 구버전 서버에 새 필드를 보내지 않게 한다
      handle("mem:info", () => ({ projectDir, dbPath, port, topicTags: true }))(ack)
    );
    // 보정 문서 — DB에서 렌더링 (external-address 구버전 클라이언트·내보내기 겸용)
    socket.on("mem:doc", (ack) =>
      handle("mem:doc", () => ({ doc: renderMemoryDoc(store, basename(projectDir)) }))(ack)
    );
    socket.on("mem:add", (p, ack) =>
      handle(`mem:add [${p.area}]`, () => {
        // 태그 이름은 기록 전에 검증한다 — 없는 이름이면 기억을 저장하지 않는다
        const session = p.sessionId ? sid(p.sessionId) : null;
        const names: string[] | null = Array.isArray(p.topics) ? [...new Set(p.topics.map((n: unknown) => String(n).trim()))] : null;
        for (const n of names ?? []) {
          if (!n) throw new Error("주제 이름이 비어 있다");
          topics.checkLen({ name: n });
        }
        const unknown = (names ?? []).filter((n) => !topics.byName(n));
        if (unknown.length && !p.newTopics) {
          const total = topics.list().length;
          const list = unknown.map((n) => `${n} (비슷한 주제: ${topics.similarNames(n).join(", ") || "없음"} · 전체 ${total}개)`);
          throw new Error(`없는 주제: ${list.join(", ")} — 맞는 이름으로 바꾸거나 new_topics: true로 다시 보내면 만든다`);
        }
        const id = store.add({
          section: sec(p.section), area: String(p.area), rule: String(p.rule),
          evidence: String(p.evidence),
          confidence: Number.isFinite(p.confidence) ? Number(p.confidence) : undefined,
          kind: kindOf(p.kind),
          parent: Number.isFinite(p.parent) ? Number(p.parent) : undefined,
        } as NewMemoryEntry & { parent?: number });
        // 지정한 주제에만 태그한다 — newTopics면 없는 이름을 이름만으로 만든다
        for (const n of names ?? []) topics.link(topics.byName(n)?.id ?? topics.create({ name: n }), [id]);
        changed();
        // 기록 모델이 낸 키워드가 있으면 그대로 쓴다. 없을 때만 CLI 보강 — 관찰은 자동 불러오기 제외라 보강하지 않는다
        if (!submitKeywords(id, p.keywords) && model && p.section !== "observe") scheduleEnrich(id);
        // 유사 후보 — 기록은 이미 끝났다. 후보 계산이 실패해도 기록 응답을 막지 않는다
        let similar: MemoryEntry[] = [];
        try {
          similar = store.similar(id);
        } catch (e) {
          console.error(`[${ts()}] similar #${id} 실패 — 기록은 유지`, e);
        }
        if (names) return { id, similar, tagged: names };
        // 태그를 생략했는데 활성 주제가 있으면 이름을 알려 붙일지 판단하게 한다
        const active = session ? topics.activeTopics(session).map((t) => topics.get(t.id)!.name) : [];
        return active.length ? { id, similar, active } : { id, similar };
      })(ack)
    );
    socket.on("mem:promote", (p, ack) =>
      handle(`mem:promote ${p.into != null ? `→ #${p.into}` : `[${p.area}]`}`, () => {
        const sources = (Array.isArray(p.sources) ? p.sources : []).map(Number);
        // into: 기존 항목으로 흡수 승격 — 새 행을 만들지 않는다
        if (p.into != null) {
          const updated = store.promoteInto(sources, Number(p.into));
          changed();
          return { id: Number(p.into), updated };
        }
        const id = store.promote(
          sources,
          {
            section: sec(p.section), area: String(p.area), rule: String(p.rule),
            evidence: String(p.evidence),
            confidence: Number.isFinite(p.confidence) ? Number(p.confidence) : undefined,
            kind: kindOf(p.kind),
          } as NewMemoryEntry
        );
        changed();
        if (model) scheduleEnrich(id);
        return { id };
      })(ack)
    );
    socket.on("mem:tree", (p, ack) =>
      handle(`mem:tree #${p.id}`, () => ({ tree: store.tree(Number(p.id)) }))(ack)
    );
    socket.on("mem:export", (ack) =>
      handle("mem:export", () => {
        const rows = store.exportEvents();
        return { count: rows.length, jsonl: rows.map((e) => JSON.stringify(e)).join("\n") };
      })(ack)
    );
    socket.on("mem:update", (p, ack) =>
      handle(`mem:update #${p.id}${p.confirm ? " confirm" : p.reverse ? " reverse" : Array.isArray(p.link) ? " link" : ""}`, () => {
        const id = Number(p.id);
        if (p.confirm) {
          const session = p.sessionId ? sid(p.sessionId) : null; // confirm 전에 검증 — 잘못된 id가 반쯤 적용된 상태를 남기지 않게
          const updated = store.confirm(id);
          if (updated && session) topics.confirmInTopic(session, id);
          changed();
          return { updated };
        }
        if (Array.isArray(p.link)) {
          const updated = store.link(id, p.link.map(Number));
          changed(); // 열려 있는 대시보드가 새 참조를 바로 그린다
          return { updated };
        }
        if (p.reverse) {
          // reverse는 store가 권장(level) 전용을 검증한다 (method·env·prevent·task 대상은 throw)
          if (p.evidence === undefined) throw new Error("reverse에는 evidence(새 사건 1줄)가 필요하다");
          const updated = store.reverse(id, String(p.evidence));
          // reverse는 evidence를 교체해 keywords가 비워지므로 edit 경로와 동일하게 재보강한다
          if (updated && model) scheduleEnrich(id);
          changed();
          return { updated };
        }
        const fields: Partial<NewMemoryEntry> = {};
        if (p.section !== undefined) fields.section = sec(p.section) as NewMemoryEntry["section"];
        if (kindOf(p.kind)) fields.kind = kindOf(p.kind);
        if (p.area !== undefined) fields.area = String(p.area);
        if (p.rule !== undefined) fields.rule = String(p.rule);
        if (p.evidence !== undefined) fields.evidence = String(p.evidence);
        if (p.confidence !== undefined) fields.confidence = Number(p.confidence);
        // 키워드만 고치는 호출은 저널에 빈 edit를 남기지 않는다 (형식이 틀리면 updated: false)
        if (p.keywords !== undefined && !Object.keys(fields).length) return { updated: submitKeywords(id, p.keywords) };
        const updated = store.update(id, fields);
        if (updated && !submitKeywords(id, p.keywords) && model &&
            (fields.area ?? fields.rule ?? fields.evidence) !== undefined)
          scheduleEnrich(id);
        changed();
        return { updated };
      })(ack)
    );
    socket.on("mem:remove", (p, ack) =>
      handle(`mem:remove #${p.id}`, () => {
        const removed = store.remove(Number(p.id));
        changed();
        return { removed };
      })(ack)
    );
    socket.on("mem:search", (p, ack) => {
      const queries = Array.isArray(p.queries) ? p.queries.map(String) : [];
      handle(`mem:search [${queries.join(" | ")}]`, () => {
        const base = {
          // 구 클라이언트의 단수 section 페이로드를 배열로 매핑 (하위 호환)
          sections: Array.isArray(p.sections) ? p.sections.map(sec) : p.section ? [sec(p.section)] : undefined,
          excludeCore: Boolean(p.excludeCore),
          strict: Boolean(p.strict),
        };
        const limit = Number(p.limit) || 3; // store.search 기본값과 같다
        // 주제: 태그 기억으로 먼저 limit까지 채우고, 남는 자리를 일반 검색으로 보충한다 (훅·MCP 공통 경로).
        // sessionId는 그 세션의 활성 주제 전체
        const ids = p.topicId != null ? topics.memberIds(Number(p.topicId))
          : p.sessionId ? topics.activeMemberIds(sid(p.sessionId)) : [];
        if (!ids.length) return { rows: store.search(queries, { ...base, limit }) };
        const own = store.search(queries, { ...base, limit, onlyIds: ids }).map((r) => ({ ...r, topic: true }));
        const rest = own.length < limit
          ? store.search(queries, { ...base, limit: limit - own.length, excludeIds: ids }) : [];
        return { rows: [...own, ...rest] };
      })(ack);
    });
    socket.on("mem:list", (p, ack) =>
      handle("mem:list", () => ({
        rows: store.list({
          section: sec(p?.section) as NewMemoryEntry["section"] | undefined,
          minConfidence: Number(p?.minConfidence) || undefined,
          withObserve: Boolean(p?.withObserve),
          ids: Array.isArray(p?.ids) ? p.ids.map(Number) : undefined,
        }),
      }))(ack)
    );
    socket.on("mem:core", (ack) => handle("mem:core", () => ({ rows: store.core() }))(ack));
    socket.on("mem:stamp", (ack) => handle("mem:stamp", () => ({ stamp: store.stamp() }))(ack));
    // ── 주제·작업공간·세션 (ws:*) ──
    // 페이로드 없는 이벤트는 (ack)만 받는다 — 어느 쪽이든 p는 객체로 정규화
    const ws = (ev: string, fn: (p: any) => Record<string, unknown>, mutate = false) =>
      socket.on(ev, (p, ack) => {
        if (typeof p === "function") [p, ack] = [{}, p];
        handle(ev, () => {
          const res = fn(p ?? {});
          if (mutate) changed();
          return res;
        })(ack);
      });
    const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined);
    const opt = (v: unknown) => (v == null ? undefined : String(v));
    const nums = (v: unknown) => (Array.isArray(v) ? v.map(Number) : []);
    // opt()와 달리 null을 살린다 — parentId null = 최상위, 생략 = 유지
    const parentOf = (v: unknown) => (v === undefined ? undefined : v === null ? null : Number(v));
    const flag = (v: unknown) => (v == null ? undefined : Boolean(v));
    const stateOf = (id: string): SessionStateFile & { memberIds: number[]; recommendOff?: boolean } => {
      const row = topics.session(id);
      // 행이 없는 세션은 기존 응답 그대로 — client가 { rev: 0, topic: null, memberIds: [] }를 약속한다
      if (!row) return { rev: 0, topic: null, memberIds: [] };
      return {
        rev: row.topic_rev,
        topic: topicState(row.topic_id),
        topics: topicsState(id),
        memberIds: topics.activeMemberIds(id),
        recommendOff: Boolean(row.recommend_off),
      };
    };
    socket.on("disconnect", () => dropGate(`c:${socket.id}`));
    /** 폴더 어긋남 관문 — 저장하는 그 주제의 첫 어긋남만 거부한다. 통과하면 저장 성공 뒤 부를 상태 확정 함수 */
    const gate = (p: any, key: string, t: { parentId: number | null; folders: string[] }) => {
      // MCP 소켓은 여러 세션이 함께 쓰므로 sessionId가 오면 세션 단위, 없으면(대시보드) 연결 단위
      const scope = p.sessionId != null ? `s:${sid(p.sessionId)}` : `c:${socket.id}`;
      const k = `${scope}|${key}`;
      const state = folderGate.get(k);
      const { missing, outside, against } = topics.folderIssues(t);
      const bad = missing.length > 0 || outside.length > 0;
      if (bad && !state) {
        folderGate.set(k, "warned");
        const detail = [
          missing.length ? `디스크에 없는 폴더: ${missing.join(", ")}` : "",
          outside.length ? `상위 주제 "${against}"의 폴더 밖: ${outside.join(", ")}` : "",
        ].filter(Boolean).join(" · ");
        throw new Error(`폴더 어긋남 — ${detail}. 다시 저장하면 그대로 저장한다`);
      }
      // 경고함 + 어긋남 = 무시함, 경고함 + 고침 = 없음, 무시함은 유지. 생성 중 이름 키는 id 키로 옮긴다
      return (id: number) => {
        folderGate.delete(k);
        if (bad || state === "ignored") folderGate.set(`${scope}|${id}`, "ignored");
      };
    };
    ws("ws:board", () => {
      expire(); // 조회 전에 만료 처리
      return {
        topics: topics.list().map(withIssues),
        sessions: topics.sessions().map((s) => ({
          ...withLabel(s),
          topics: topics.activeTopics(s.session_id).map(({ id, applied }) => ({ id, applied })),
        })),
      };
    });
    ws("ws:topic", (p) => {
      const id = Number(p.id);
      const t = topics.get(id);
      return {
        topic: t && withIssues(t),
        parent: t?.parent_id != null ? topics.get(t.parent_id) : null,
        children: t ? topics.children(id) : [],
        members: topics.members(id),
        // 적용 주제이거나 적용 주제의 상위인 세션 — 기본 주제라는 이유만으로 활성인 세션은 넣지 않는다
        sessions: topics.sessions()
          .filter((s) => topics.activeTopics(s.session_id).some((a) => a.applied && topics.chain(a.id).includes(id)))
          .map(withLabel),
      };
    });
    ws("ws:topic:create", (p) => {
      const t = {
        name: String(p.name ?? ""), description: opt(p.description), folders: strs(p.folders),
        parentId: parentOf(p.parentId), isDefault: flag(p.isDefault),
      };
      topics.checkLen(t);
      // 이름 키는 n: 접두사 — 숫자 이름이 id 키와 겹치지 않게
      const pass = gate(p, `n:${t.name.trim()}`, { parentId: t.parentId ?? null, folders: t.folders ?? [] });
      const id = topics.create(t);
      pass(id);
      return { id };
    }, true);
    ws("ws:topic:update", (p) => {
      const id = Number(p.id);
      const f = {
        name: opt(p.name), description: opt(p.description), folders: strs(p.folders),
        parentId: parentOf(p.parentId), isDefault: flag(p.isDefault),
      };
      topics.checkLen(f);
      const cur = topics.get(id);
      // 어긋남은 상위·폴더를 바꾸는 저장만 본다(스펙 4.3) — 생략한 쪽은 현재 값으로 계산
      const pass = cur && (f.folders || f.parentId !== undefined)
        ? gate(p, String(id), { parentId: f.parentId !== undefined ? f.parentId : cur.parent_id, folders: f.folders ?? cur.folders })
        : null;
      const updated = topics.update(id, f);
      if (updated) pass?.(id);
      return { updated };
    }, true);
    ws("ws:topic:remove", (p) => {
      const removed = topics.get(Number(p.id)) !== null;
      topics.remove(Number(p.id)); // 해제된 세션의 상태 파일은 changed()의 동기화가 갱신한다
      return { removed };
    }, true);
    ws("ws:memory:topics", (p) => ({ topicIds: topics.topicsOf(Number(p.id)) })); // Memory 탭의 주제 첨부 줄
    ws("ws:topic:link", (p) => ({ count: topics.link(Number(p.topicId), nums(p.memoryIds)) }), true);
    ws("ws:topic:unlink", (p) => ({ count: topics.unlink(Number(p.topicId), nums(p.memoryIds)) }), true);
    ws("ws:topic:rate", (p) => {
      const delta = Number(p.delta);
      if (delta !== 1 && delta !== -1) throw new Error(`잘못된 delta: ${p.delta} (1 또는 -1)`);
      return { confidence: topics.rate(Number(p.topicId), Number(p.memoryId), delta) };
    }, true);
    ws("ws:session:register", (p) => {
      const id = sid(p.sessionId);
      const prompt = p.prompt == null ? undefined : String(p.prompt);
      const created = topics.registerSession({
        sessionId: id,
        title: p.title == null ? null : String(p.title),
        cwd: p.cwd == null ? null : String(p.cwd),
        prompt,
      });
      // 첫 작업 요청의 권장 후보(스펙 4.5) — 플래그 없는 요청(구버전 훅)은 계산하지 않고 표시도 하지 않는다.
      // 설정은 요청마다 읽는다 — nunchi.json을 고치면 서버 재시작 없이 반영
      if (p.recommend !== true || !prompt?.trim() || !loadConfig(projectDir)["topic-recommend"]) return { created };
      const row = topics.session(id)!;
      if (row.recommend_off || !topics.markRecommended(id)) return { created };
      const active = topics.activeTopics(id);
      if (active.some((t) => t.applied)) return { created }; // 이미 적용한 주제가 있으면 표시만 켠다
      const tokens = promptTokens(prompt);
      const hitIds = store.search(tokens, { strict: true, limit: 5 }).map((r) => r.id);
      const found = topics.recommend({ tokens, cwd: row.cwd, hitIds, exclude: active.map((t) => t.id) });
      return { created, recommend: { topics: found.map(({ score: _, ...t }) => t) } };
    }, true);
    ws("ws:session:end", (p) => {
      const id = sid(p.sessionId);
      topics.endSession(id);
      dropFiles(id);
      dropGate(`s:${id}`);
      return {};
    }, true);
    ws("ws:session:set", (p) => {
      const id = sid(p.sessionId);
      // 종료·만료된 세션을 대시보드가 옮기면 행이 되살아나 유령 세션이 된다 — 등록된 세션만 받는다
      if (!topics.session(id)) throw new Error(`세션 없음: ${id} (종료·만료됐거나 등록 전)`);
      // topicIds(여러 개) 또는 topicId(하나, null = 전부 해제). 둘 다 없으면(recommendOff만) 주제는 건드리지 않는다
      const ids = Array.isArray(p.topicIds) ? nums(p.topicIds)
        : p.topicId !== undefined ? (p.topicId === null ? [] : [Number(p.topicId)]) : null;
      if (ids) topics.applyTopics(id, ids, p.add ? "add" : p.remove ? "remove" : "replace");
      if (p.recommendOff != null) topics.setRecommendOff(id, Boolean(p.recommendOff));
      syncSessionStates(); // 응답의 rev가 동기화 결과를 담도록 먼저 실행 (뒤의 changed()는 변화 없으면 no-op)
      const { rev, topic, topics: active, recommendOff } = stateOf(id);
      return { rev, topic, topics: active, recommendOff };
    }, true);
    ws("ws:session", (p) => stateOf(sid(p.sessionId)));
    // ── 플러그인 설정 (대시보드 Settings 탭) — 프로젝트 .claude/nunchi.json ──
    /** 지금 적용되는 값과 키마다 어디서 왔는지(project = nunchi.json, env = 플러그인 userConfig, default = 기본값) */
    const cfgState = () => {
      let file: Record<string, unknown> = {};
      try { file = JSON.parse(readFileSync(join(projectDir, ".claude", "nunchi.json"), "utf8").trim()) ?? {}; } catch { /* 없거나 손상 — 저장 때 cfg:set이 거부한다 */ }
      const config = loadConfig(projectDir);
      // 환경 변수가 있는지가 아니라 값으로 가린다 — MCP가 띄운 서버에는 정하지 않은 항목도 plugin.json의 default로 채워져 온다
      const source = Object.fromEntries(Object.entries(config).map(([k, v]) =>
        [k, Object.hasOwn(file, k) ? "project" : v === DEFAULTS[k as keyof typeof DEFAULTS] ? "default" : "env"]));
      // path·port는 실행 중인 서버가 실제로 쓰는 값을 함께 보낸다 (nunchi.json의 port가 없으면 memory-config.json의 port)
      // memory: 서버가 기동 때 읽은 memory-config.json (cfg:server로 바꾼다). token은 값을 보내지 않고 설정 여부만 — host 공개 시 노출 방지
      const memory = {
        file: configPath,
        db: memoryConfig.db,
        port: memoryConfig.port,
        host: memoryConfig.host,
        web: memoryConfig.web,
        token: Boolean(memoryConfig.token),
        model: memoryConfig.model,
        modelProvider: PROVIDERS[memoryConfig.modelProvider] ? memoryConfig.modelProvider : DEFAULT_PROVIDER, // 알 수 없는 값은 기동 때 기본값으로 대체됨
      };
      return { config, source, editable: Object.keys(EDITABLE_KEYS), running: { docDir, port }, memory, providers: Object.keys(PROVIDERS), keySet: readSettingsKey(configPath) !== null };
    };
    // 보안 키(memory-config.json의 settingsKey 해시)가 있으면 cfg:*는 p.secret이 맞을 때만 읽고 쓴다.
    // 요청마다 파일을 다시 읽는다 — 파일에서 지우면 재시작 없이 풀린다.
    // shortcut: 실패 횟수 제한 없음(scrypt 비용 수십 ms만 시도를 늦춘다), host 공개로 쓰면 token도 함께 설정할 것
    const unlocked = (p: any) => {
      const h = readSettingsKey(configPath);
      return h === null || verifySecret(p.secret, h);
    };
    const needKey = (p: any) => {
      if (!unlocked(p)) throw new Error("보안 키가 맞지 않습니다 — Settings 탭에서 키를 다시 입력하세요");
    };
    ws("cfg:get", (p) => (unlocked(p) ? cfgState() : { locked: true }));
    // value 생략·reset: true = 키를 지워 플러그인 설정·기본값으로 되돌린다
    ws("cfg:set", (p) => {
      needKey(p);
      patchProjectConfig(projectDir, String(p.key), p.reset ? undefined : p.value);
      return cfgState();
    });
    // 보안 키 설정·변경(next: 새 키)·해제(next: null) — 이미 있으면 지금 키(secret)가 맞아야 한다
    ws("cfg:key", (p) => {
      needKey(p);
      const next = p.next;
      if (next !== null && (typeof next !== "string" || next.length < 4 || next.length > 256))
        throw new Error("보안 키는 4–256자여야 합니다");
      writeSettingsKey(configPath, next);
      return cfgState();
    });
    // 서버가 기동 때 고정하는 값(nunchi.json의 path·port, memory-config.json) — 저장하고 곧바로 다시 시작한다.
    // 훅·MCP는 이 파일들을 호출마다 다시 읽는다. 서버가 옛 값으로 남으면 MCP가 새 포트에서 서버를 못 찾아
    // 하나 더 띄우고, 두 서버가 같은 DB를 잡는다.
    // nunchi: null = 키 삭제(플러그인 설정·기본값으로). memory: 보낸 키만 바꾼다 (token은 생략 = 유지, null = 해제)
    ws("cfg:server", (p) => {
      needKey(p);
      const nunchi: Record<string, unknown> = { ...p.nunchi };
      const memory: Record<string, unknown> = { ...p.memory };
      // 쓰기 전에 전부 검사한다 — 한쪽 파일만 바뀐 채 거부되지 않게
      for (const [k, v] of Object.entries(nunchi))
        if (!Object.hasOwn(SERVER_KEYS, k) || (v !== null && !SERVER_KEYS[k](v)))
          throw new Error(`잘못된 값: ${k} = ${JSON.stringify(v)}`);
      checkMemoryPatch(memory);
      const nextPath = typeof nunchi.path === "string" ? nunchi.path.trim()
        : nunchi.path === null ? envConfig().path ?? DEFAULTS.path
        : loadConfig(projectDir).path;
      const nextDir = resolveDocDir(projectDir, { ...pluginCfg, path: nextPath });
      mkdirSync(nextDir, { recursive: true }); // 만들 수 없는 폴더는 여기서 거부
      // 데이터 폴더를 옮기면 설정 파일도 새 폴더에 쓴다 — 거기에 없으면 지금 파일(web·token·보안 키)을 이어받는다.
      // 그러지 않으면 새 폴더의 기본값(web: false)으로 떠서 이 대시보드가 사라진다. 기억(DB)은 옮기지 않는다
      const target = join(nextDir, MEMORY_CONFIG_FILENAME);
      const raw = readRawConfig(existsSync(target) ? target : configPath); // 손상된 파일은 여기서 거부
      for (const [k, v] of Object.entries(nunchi)) patchProjectConfig(projectDir, k, v ?? undefined, SERVER_KEYS);
      writeFileSync(target, JSON.stringify({ ...raw, ...memory }, null, 2) + "\n");
      const next = loadMemoryConfig(target);
      // 응답이 나간 뒤에 후임을 띄우고 끝낸다 — 종료와 함께 포트가 풀리고, 후임은 뜨는 데 그보다 오래 걸린다
      setTimeout(() => {
        console.log(`[${ts()}] cfg:server — 설정 저장, 다시 시작`);
        db.close();
        io.close();
        spawnServer(projectDir);
        process.exit(0);
      }, 300);
      return { restart: true, port: loadConfig(projectDir).port ?? next.port, web: next.web };
    });
    socket.on("mem:shutdown", (ack) => {
      console.log(`[${ts()}] mem:shutdown — 종료`);
      if (typeof ack === "function") ack({ ok: true });
      // db를 먼저 닫는다 — 클라이언트가 disconnect를 볼 시점엔 DB 파일 잠금이 해제된 뒤다
      // (ack 직후 rmSync하는 테스트의 EBUSY 경쟁 방지)
      db.close();
      io.close();
      process.exit(0);
    });
  });

  // 기동 정보 — 창이 여럿 떠 있을 때 어느 버전·설치 경로·프로젝트의 서버인지 식별용 (token 값은 출력 금지)
  console.log(
    [
      `[nunchi] memory server v${VERSION} 시작 — pid ${process.pid}, bun ${Bun.version}, ${BUNDLED ? "번들" : "소스"} 실행`,
      `  프로젝트: ${projectDir}`,
      `  DB: ${dbPath}`,
      `  설정: ${configPath}`,
      `  주소: ${memoryConfig.host ? "0.0.0.0(외부 공개)" : "127.0.0.1(루프백)"}:${port}, 토큰 ${memoryConfig.token ? "사용" : "없음"}`,
      `  대시보드: ${memoryConfig.web ? `http://127.0.0.1:${port}` : `비활성 (${MEMORY_CONFIG_FILENAME}의 web: true로 활성화)`}`,
      `  키워드 보강: ${model ? `${model} (${PROVIDERS[memoryConfig.modelProvider] ? memoryConfig.modelProvider : DEFAULT_PROVIDER})` : "비활성"}`,
      `  실행 파일: ${process.argv[1]}`,
    ].join("\n")
  );

  // 'o' 키로 웹 대시보드 열기 — 터미널 탭·창에서 서버가 뜨는 환경(win32) 편의 기능.
  // detached 스폰(stdio ignore)에선 isTTY가 아니므로 자동으로 비활성화된다
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", (buf) => {
      const key = buf.toString();
      if (key === "\x03") process.exit(0); // raw mode에선 Ctrl+C 신호가 안 오므로 직접 종료
      if (key.toLowerCase() !== "o") return;
      if (!memoryConfig.web) {
        console.log(`[nunchi] 대시보드 비활성 — ${MEMORY_CONFIG_FILENAME}의 web을 true로 설정`);
        return;
      }
      const url = `http://127.0.0.1:${port}`;
      const argv =
        process.platform === "win32"
          ? ["cmd", "/c", "start", "", url]
          : [process.platform === "darwin" ? "open" : "xdg-open", url];
      Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
      console.log(`[${ts()}] 대시보드 열기: ${url}`);
    });
    console.log("[nunchi] o 키: 웹 대시보드 열기");
  }
  });
}
