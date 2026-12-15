// nunchi memory client — MCP 서버에서 import해 쓰는 Socket.IO 클라이언트.
// 서버가 안 떠 있으면 스폰 후 재접속한다. 여러 MCP가 동시에 스폰해도
// 서버 쪽 포트 락(EADDRINUSE 즉시 종료)으로 하나만 살아남으므로 안전하다.
import { io, type Socket } from "socket.io-client";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { resolveMemoryConn } from "./memory-config.ts";
import { BUNDLED, PLUGIN_ROOT, loadConfig } from "../hooks/config.ts";
import type { MemoryEntry, MemorySection, MemoryTree, NewMemoryEntry } from "./store.ts";
import type { Topic, TopicSummary } from "./topics.ts";
import type { SessionStateFile } from "./session-state.ts";

const SERVER_PATH = join(PLUGIN_ROOT, BUNDLED ? "dist/memory/server.js" : "memory/server.ts");

/** 포트의 서버가 이 프로젝트 소유로 확인되지 않을 때. 다른 프로젝트 소유가 확인되면 스폰 경로가
 *  새 포트를 자동 할당하므로, 이 에러는 구버전 서버(소유 불명)·noSpawn 경로에서만 소비자에게 닿는다 */
export class ProjectMismatchError extends Error {
  constructor(
    readonly port: number,
    readonly expectedDir: string,
    /** null = 구버전 서버라 mem:info 미지원 (식별 불가) */
    readonly serverDir: string | null
  ) {
    super(
      [
        `[nunchi] port ${port}의 memory server는 이 프로젝트 소유가 아님`,
        `(서버: ${serverDir ?? "식별 불가 — 구버전 서버"}, 기대: ${expectedDir}).`,
        `사용자에게 알릴 것: 제목이 "Nunchi [...]"인 해당 memory server 탭(또는 창)을 닫고 세션을 다시 시작하거나,`,
        `이 프로젝트 .claude/nunchi.json의 "port"에 다른 포트 번호를 지정하면 다음 세션부터 해결된다.`,
      ].join(" ")
    );
    this.name = "ProjectMismatchError";
  }
}

/** 경로 비교 — Windows는 대소문자 무시 */
export function sameProject(a: string, b: string): boolean {
  const [x, y] = [resolve(a), resolve(b)];
  return process.platform === "win32"
    ? x.toLowerCase() === y.toLowerCase()
    : x === y;
}

/** 서버의 소유 프로젝트 조회 — 구버전 서버(mem:info 미지원)면 null */
async function serverProjectDir(s: Socket): Promise<string | null> {
  try {
    const res = await s.timeout(2000).emitWithAck("mem:info");
    return res.ok && typeof res.projectDir === "string" ? res.projectDir : null;
  } catch {
    return null;
  }
}

/** OS가 주는 빈 임시 포트를 받아 프로젝트 .claude/nunchi.json의 port에 기록.
 *  nunchi.json은 plugin userConfig(환경 변수)보다 우선하므로 다음 연결부터 즉시 반영된다. */
export async function assignFreePort(
  projectDir: string = process.env.CLAUDE_PROJECT_DIR || process.cwd()
): Promise<number> {
  // ponytail: listen(0) 후 close — close~스폰 사이에 포트를 뺏길 수 있으나 확률 무시 가능
  const port = await new Promise<number>((res, rej) => {
    const srv = createServer();
    srv.once("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const p = (srv.address() as { port: number }).port;
      srv.close(() => res(p));
    });
  });
  const cfgPath = join(projectDir, ".claude", "nunchi.json");
  let cfg: Record<string, unknown> = {};
  try {
    if (existsSync(cfgPath)) cfg = JSON.parse(readFileSync(cfgPath, "utf8").trim());
  } catch {
    /* 손상된 config는 port만 담아 새로 쓴다 */
  }
  cfg.port = port;
  mkdirSync(dirname(cfgPath), { recursive: true });
  writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
  return port;
}

export interface MemoryClient {
  /** 서버 프로젝트의 보정 문서 전문 (없으면 null). 구버전 서버는 timeout 에러 */
  doc(): Promise<string | null>;
  /** parent: 관찰(observe) 기록 시 승격 계보의 canonical 부모 항목 id */
  /** keywords: 기록 모델이 낸 검색 키워드 (쉼표 구분) — 형식이 맞으면 서버가 CLI 보강 대신 쓴다 */
  add(e: NewMemoryEntry & { parent?: number; sessionId?: string; keywords?: string }): Promise<number>;
  /** add와 같되 유사한 기존 항목(관찰 포함, 최대 3건)을 함께 돌려준다 — area 단어 2개 이상 일치.
   *  topics: 태그할 주제 이름(없는 이름이면 거부, newTopics면 만든다). tagged: 붙인 주제, active: 태그를 생략했을 때 세션의 활성 주제 */
  record(
    e: NewMemoryEntry & { parent?: number; sessionId?: string; keywords?: string; topics?: string[]; newTopics?: boolean }
  ): Promise<{ id: number; similar: MemoryEntry[]; tagged?: string[]; active?: string[] }>;
  update(
    id: number,
    fields: Partial<NewMemoryEntry> & { confirm?: boolean; reverse?: boolean; sessionId?: string; keywords?: string }
  ): Promise<boolean>;
  remove(id: number): Promise<boolean>;
  /** 관찰들 → 보정 항목 승격 (출처 계보 보존) */
  promote(sources: number[], e: NewMemoryEntry): Promise<number>;
  /** 관찰들을 기존 항목으로 흡수 승격 — 새 항목을 만들지 않고 계보만 건다 (mem:promote의 into) */
  promoteInto(sources: number[], target: number): Promise<boolean>;
  /** 자유 참조 링크 병합 (mem:update의 link 플래그) */
  link(id: number, refs: number[]): Promise<boolean>;
  /** 항목의 관계 트리 — 승격 계보·도메인 형제·자유 참조 */
  tree(id: number): Promise<MemoryTree | null>;
  /** canonical 저널(events) 전량 JSONL */
  exportEvents(): Promise<{ count: number; jsonl: string }>;
  search(
    queries: string[],
    opts?: {
      sections?: MemorySection[]; limit?: number; excludeCore?: boolean; strict?: boolean;
      /** 주제 소속으로 먼저 채우고 일반 검색으로 보충 (소속 행은 topic: true). sessionId는 그 세션의 주제 */
      topicId?: number; sessionId?: string;
    }
  ): Promise<(MemoryEntry & { topic?: boolean })[]>;
  list(opts?: { section?: MemorySection; minConfidence?: number; withObserve?: boolean; ids?: number[] }): Promise<MemoryEntry[]>;
  /** 상시 주입 코어: 벌주는 것·권장(방법) 신뢰도 높음(3+) */
  core(): Promise<MemoryEntry[]>;
  /** 마지막 기록 시각 — Stop hook 점검용 */
  stamp(): Promise<string | null>;
  /** 주제 목록 (ws:board) — missing·outside: 저장된 폴더 어긋남 (구버전 서버는 없음) */
  topics(): Promise<(TopicSummary & { missing?: string[]; outside?: string[] })[]>;
  /** 주제에 태그된 기억 id (ws:topic) — MCP의 topic 필터가 mem:list의 ids로 쓴다 */
  topicMemberIds(topicId: number): Promise<number[]>;
  /** sessionId: 폴더 어긋남 경고의 단위 (없으면 소켓 연결 단위) */
  createTopic(t: { name: string; description?: string; folders?: string[]; parentId?: number | null; sessionId?: string }): Promise<number>;
  /** 추가된 소속 건수 */
  linkTopic(topicId: number, memoryIds: number[]): Promise<number>;
  unlinkTopic(topicId: number, memoryIds: number[]): Promise<number>;
  topicByName(name: string): Promise<Topic | null>;
  /** recommend: 첫 작업 요청의 권장 후보를 요청한다 — 조건을 채우면 응답에 recommend(0–3개)가 실린다 */
  registerSession(p: {
    sessionId: string; title?: string | null; cwd?: string | null; prompt?: string; recommend?: boolean;
  }): Promise<{ created: boolean; recommend?: { topics: { id: number; name: string; description: string; reasons: string[] }[] } }>;
  endSession(sessionId: string): Promise<void>;
  setSessionTopic(sessionId: string, topicId: number | null): Promise<SessionStateFile>;
  /** 여러 주제 적용 — topicIds 교체(add: 더하기, remove: 빼기), recommendOff: 세션 권장 질문 끄기(단독 가능) */
  setSessionTopics(
    sessionId: string,
    p: { topicIds?: number[]; add?: boolean; remove?: boolean; recommendOff?: boolean }
  ): Promise<SessionStateFile & { recommendOff: boolean }>;
  /** 세션 행이 없으면 { rev: 0, topic: null, memberIds: [] } */
  sessionState(sessionId: string): Promise<SessionStateFile & { memberIds: number[]; recommendOff?: boolean }>;
  /** 서버 프로세스 종료 (모든 클라이언트에 영향) */
  shutdown(): Promise<void>;
  close(): void;
  /** 소켓 생존 여부 — 캐시된 클라이언트의 죽은 소켓 재사용을 막으려 호출 전 확인 */
  readonly connected: boolean;
}

function tryConnect(
  url: string,
  timeoutMs: number,
  token: string | null
): Promise<Socket | null> {
  return new Promise((resolve) => {
    const s = io(url, {
      reconnection: false,
      timeout: timeoutMs,
      auth: token ? { token } : {},
    });
    s.once("connect", () => resolve(s));
    s.once("connect_error", () => {
      s.close();
      resolve(null);
    });
  });
}

export async function connectMemory(
  projectDir: string = process.env.CLAUDE_PROJECT_DIR || process.cwd(),
  opts: { force?: boolean; noSpawn?: boolean; reassigned?: boolean } = {}
): Promise<MemoryClient> {
  const cfg = loadConfig(projectDir);
  // 토큰은 로컬 memory-config.json에서 읽는다 — 외부 서버가 토큰을 요구하는 경우에도
  // 같은 값을 로컬 config에 넣어두면 전달된다
  const { port, token } = resolveMemoryConn(projectDir);
  let socket: Socket | null;

  const external = cfg["external-address"];
  if (external) {
    // 외부 서버: 스폰 없음. 명시적으로 지정한 공유 서버이므로 프로젝트 핸드셰이크도 생략
    const url = external.includes("://") ? external : `http://${external}`;
    socket = await tryConnect(url, 3000, token);
    if (!socket) {
      throw new Error(`[nunchi] external memory server 접속 실패 (${url})`);
    }
  } else {
    const url = `http://127.0.0.1:${port}`;
    // auto-start와 무관하게: 포트에 서버가 실행 중이면 그대로 연결.
    // 2초: 테스트 전체 실행 부하 시 루프백 핸드셰이크가 1초를 넘는다 — noSpawn은 stamp=null 오탐,
    // 스폰 경로는 떠 있는 서버를 놓치고 중복 스폰(낙오 프로세스가 나중에 빈 포트 차지)하던 문제
    socket = await tryConnect(url, 2000, token);

    if (!socket) {
      // 훅의 빠른 경로: 스폰 대기 없이 즉시 실패 (매 메시지 훅이 세션을 막지 않도록)
      if (opts.noSpawn) {
        throw new Error(`[nunchi] memory server 미기동 (port ${port}) — noSpawn 모드`);
      }
      // 서버 미기동 → 스폰은 auto-start=true일 때만
      if (!cfg["auto-start"]) {
        throw new Error(
          `[nunchi] memory server 미기동 (port ${port}) — auto-start가 꺼져 있어 스폰하지 않음`
        );
      }
      // 스폰 후 재시도 (동시 스폰 경쟁은 서버 포트 락이 정리)
      // NUNCHI_NO_WINDOW=1: 창 없이 detached 스폰 — 테스트 전체 실행이 창 수십 개를 띄우지 않도록
      if (process.platform === "win32" && process.env.NUNCHI_NO_WINDOW !== "1") {
        // 터미널에서 실행 — 서버 생존이 눈에 보이고, 탭(창)을 닫으면 종료된다.
        // (백그라운드 detached는 세션 종료 후 orphan으로 남아 memory.db를 잠그는 문제가 있었다)
        const title = `Nunchi [${basename(projectDir)}]`;
        const env = { ...process.env, CLAUDE_PROJECT_DIR: projectDir };
        // wt는 ';'를 명령 구분자로 해석한다 — 인자에 섞여 있으면 cmd start로 폴백
        if (Bun.which("wt") && !`${title}${projectDir}${SERVER_PATH}`.includes(";")) {
          // Windows Terminal: 이름이 'nunchi'인 창에 탭으로 모은다 (창이 없으면 그 이름으로 생성).
          // -d: 떠 있는 터미널이 호출자 env를 넘겨받지 못해도 서버의 cwd 폴백이 이 프로젝트를 가리키도록
          spawn(
            "wt",
            ["-w", "nunchi", "nt", "--title", title, "--suppressApplicationTitle", "-d", projectDir, "bun", SERVER_PATH],
            { env, detached: true, stdio: "ignore" }
          ).unref();
        } else {
          // cmd /s /c: 바깥 따옴표 한 겹을 벗기고 안쪽을 보존. start의 첫 따옴표 인자는 창 제목.
          spawn("cmd", ["/d", "/s", "/c", `"start "${title}" bun "${SERVER_PATH}""`], {
            env,
            detached: true,
            stdio: "ignore",
            windowsVerbatimArguments: true,
          }).unref();
        }
      } else {
        // 비Windows: 범용적인 '새 터미널 창' 실행 방법이 없어 기존 detached 백그라운드 유지
        // detached: 부모(단명 클라이언트) 종료 시 자식이 함께 죽지 않도록
        spawn("bun", [SERVER_PATH], {
          env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
          detached: true,
          stdio: "ignore",
        }).unref();
      }
      for (let i = 0; i < 20 && !socket; i++) {
        await new Promise((r) => setTimeout(r, 250));
        socket = await tryConnect(url, 1000, token);
      }
      if (!socket) throw new Error(`[nunchi] memory server 접속 실패 (port ${port})`);
    }

    // 핸드셰이크: 서버가 이 프로젝트 소유인지 확인 — 직접 스폰한 경우도 검증
    // (스폰 경쟁에서 다른 프로젝트의 서버가 포트를 선점했을 수 있다)
    if (!opts.force) {
      const dir = await serverProjectDir(socket);
      if (dir === null || !sameProject(dir, projectDir)) {
        socket.close();
        // 스폰 경로(SessionStart·MCP)에서 다른 프로젝트 소유가 확인되면 빈 포트를 이 프로젝트에
        // 기록하고 자기 서버를 띄운다 — nunchi.json 없는 프로젝트는 모두 기본 포트를 쓰므로 흔한 충돌.
        // 소유 불명(구버전 서버)은 같은 프로젝트일 수 있어 재할당하지 않는다 (같은 db 이중 소유 방지)
        if (dir !== null && !opts.noSpawn && !opts.reassigned) {
          await assignFreePort(projectDir);
          return connectMemory(projectDir, { ...opts, reassigned: true });
        }
        throw new ProjectMismatchError(port, projectDir, dir);
      }
    }
  }

  const s = socket;
  const req = async (ev: string, payload?: unknown, ms = 5000) => {
    const res = payload === undefined
      ? await s.timeout(ms).emitWithAck(ev)
      : await s.timeout(ms).emitWithAck(ev, payload);
    if (!res.ok) throw new Error(res.error);
    return res;
  };
  // 훅이 매 메시지 호출하는 경로 — 서버가 느려도 세션을 오래 붙잡지 않도록 1.5초
  const ws = (ev: string, payload?: unknown) => req(ev, payload, 1500);
  // 구버전 서버 판정(스펙 7절) — 새 필드를 처음 쓰는 호출 때 mem:info를 한 번 물어 기억한다.
  // 접속 때의 프로젝트 확인은 force·external-address에서 건너뛰므로 거기에 기대지 않는다
  let topicTags: boolean | null = null;
  const requireTopicTags = async () => {
    if (topicTags === null) {
      try {
        const r = await s.timeout(2000).emitWithAck("mem:info");
        topicTags = r?.ok === true && r.topicTags === true;
      } catch {
        /* 응답이 없으면 이번 호출만 구버전으로 본다 — 일시적 지연을 판정으로 남기지 않는다 */
      }
    }
    if (!topicTags) throw new Error("memory server가 구버전이다 — 서버를 종료한 뒤 다시 시작한다");
  };

  return {
    doc: async () => (await req("mem:doc")).doc ?? null,
    add: async (e) => (await req("mem:add", e)).id,
    record: async (e) => {
      if (e.topics !== undefined || e.newTopics !== undefined) await requireTopicTags();
      const r = await req("mem:add", e);
      // ?? [] — similar를 모르는 구버전 서버. tagged·active는 온 것만 싣는다
      return { id: r.id, similar: r.similar ?? [], ...(r.tagged && { tagged: r.tagged }), ...(r.active && { active: r.active }) };
    },
    update: async (id, fields) => (await req("mem:update", { id, ...fields })).updated,
    remove: async (id) => (await req("mem:remove", { id })).removed,
    promote: async (sources, e) => (await req("mem:promote", { ...e, sources })).id,
    promoteInto: async (sources, target) => (await req("mem:promote", { sources, into: target })).updated,
    link: async (id, refs) => (await req("mem:update", { id, link: refs })).updated,
    tree: async (id) => (await req("mem:tree", { id })).tree ?? null,
    exportEvents: async () => {
      const r = await req("mem:export");
      return { count: r.count ?? 0, jsonl: r.jsonl ?? "" };
    },
    search: async (queries, opts = {}) => (await req("mem:search", { queries, ...opts })).rows,
    list: async (opts = {}) => (await req("mem:list", opts)).rows,
    core: async () => (await req("mem:core")).rows,
    stamp: async () => (await req("mem:stamp")).stamp ?? null,
    topics: async () => (await ws("ws:board")).topics,
    topicMemberIds: async (topicId) => ((await ws("ws:topic", { id: topicId })).members as { id: number }[]).map((m) => m.id),
    createTopic: async (t) => {
      if (t.parentId != null) await requireTopicTags();
      return (await ws("ws:topic:create", t)).id;
    },
    linkTopic: async (topicId, memoryIds) => (await ws("ws:topic:link", { topicId, memoryIds })).count,
    unlinkTopic: async (topicId, memoryIds) => (await ws("ws:topic:unlink", { topicId, memoryIds })).count,
    topicByName: async (name) =>
      ((await ws("ws:board")).topics as TopicSummary[]).find((t) => t.name === name.trim()) ?? null,
    registerSession: async (p) => {
      const r = await ws("ws:session:register", p);
      return { created: Boolean(r.created), ...(r.recommend && { recommend: r.recommend }) };
    },
    endSession: async (sessionId) => void (await ws("ws:session:end", { sessionId })),
    setSessionTopic: async (sessionId, topicId) => {
      const { rev, topic, topics } = await ws("ws:session:set", { sessionId, topicId });
      return { rev, topic, topics };
    },
    setSessionTopics: async (sessionId, p) => {
      await requireTopicTags(); // 0.14.0 서버는 topicIds를 모른 채 주제를 전부 해제한다
      const { rev, topic, topics, recommendOff } = await ws("ws:session:set", { sessionId, ...p });
      return { rev, topic, topics, recommendOff };
    },
    sessionState: async (sessionId) => {
      const { rev, topic, topics, memberIds, recommendOff } = await ws("ws:session", { sessionId });
      return { rev, topic, topics, memberIds, recommendOff };
    },
    shutdown: async () => {
      // ack는 서버가 파일 핸들을 놓기 전에 도착할 수 있다 — disconnect까지 기다려야
      // 호출자가 곧바로 DB 디렉터리를 지워도 안전하다 (서버는 db.close 후 접속을 끊는다)
      const gone = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 2000);
        s.once("disconnect", () => {
          clearTimeout(t);
          resolve();
        });
      });
      try {
        await req("mem:shutdown");
      } catch {
        /* 서버가 ack 전에 종료되면 연결이 끊긴다 — 그게 곧 성공 */
      }
      await gone;
      s.close();
    },
    close: () => s.close(),
    get connected() {
      return s.connected;
    },
  };
}
