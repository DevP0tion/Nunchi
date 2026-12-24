// nunchi memory-config.json 해석 — memory server(server.ts)와 클라이언트(client.ts) 공용.
// server.ts(진입 파일)에서 분리한 이유: client가 server.ts를 import하면 dist 번들(훅·MCP)에
// server.ts의 import.meta.main 블록이 함께 들어가고, 번들에서는 그 조건이 참이 되어
// 훅·MCP 프로세스 안에서 memory server가 기동된다 (stdout 오염, EADDRINUSE 시 exit).
// 그래서 이 파일은 socket.io·sqlite 없이 node 내장 모듈과 config만 쓴다.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { isPort, loadConfig, resolveDocDir } from "../hooks/config.ts";
import { DEFAULT_PROVIDER, PROVIDERS } from "./provider/index.ts";

export const DB_FILENAME = "memory.db";
export const MEMORY_CONFIG_FILENAME = "memory-config.json";
export const DEFAULT_PORT = 41720;

/** 메모리 서버 전용 설정 (memory-config.json) */
export interface MemoryConfig {
  version: number;
  /** path 폴더 안의 sqlite 파일명 */
  db: string;
  /** Socket.IO 포트. 플러그인 config의 port가 설정돼 있으면 그쪽이 우선 */
  port: number;
  /** false = 루프백(127.0.0.1), true = 외부 공개(0.0.0.0). 소켓·웹 대시보드 공용.
   *  구버전 문자열 값("127.0.0.1" 등)은 loadMemoryConfig가 불리언으로 정규화.
   *  외부 공개 시 token 설정을 권장 — 없으면 신뢰할 수 있는 네트워크에서만 열 것 */
  host: boolean;
  /** true면 이 포트의 HTTP GET에서 대시보드(memory/dashboard)를 정적 서빙 */
  web: boolean;
  /** 설정 시 모든 Socket.IO 접속에 핸드셰이크 토큰 요구 (대시보드·MCP 클라이언트 공통).
   *  null·빈 문자열이면 무인증(기존 동작) */
  token: string | null;
  /** 설정 시(예: "haiku") 보정 기록(mem:add/update)마다 modelProvider CLI로
   *  검색 키워드를 비동기 생성. null이면 비활성. 기동 시 1회 로드 — 변경은 서버 재시작 후 반영 */
  model: string | null;
  /** 키워드 보강에 쓸 CLI 공급자 — provider/index.ts의 PROVIDERS 키
   *  ("claude" | "codex" | "gemini"). 기본 "claude" */
  modelProvider: string;
  /** 대시보드 Settings 탭의 보안 키 해시("scrypt$salt$hash"). 있으면 설정 읽기·쓰기에 키가 필요하다.
   *  기동 때 고정하지 않고 요청마다 파일에서 다시 읽는다 — 키를 잊으면 이 키를 지우면 바로 풀린다 */
  settingsKey?: string | null;
}

export const MEMORY_CONFIG_DEFAULTS: MemoryConfig = {
  version: 1,
  db: DB_FILENAME,
  port: DEFAULT_PORT,
  host: false,
  web: false,
  token: null,
  model: null,
  modelProvider: DEFAULT_PROVIDER,
};

const LOOPBACKS = ["127.0.0.1", "localhost", "::1"];

/** memory-config.json 로드 — 없거나 손상이면 기본값과 병합 (키 단위) */
export function loadMemoryConfig(configPath: string): MemoryConfig {
  try {
    // trim(): UTF-8(BOM) 파일도 파싱되도록
    const raw = JSON.parse(readFileSync(configPath, "utf8").trim());
    const merged: MemoryConfig = { ...MEMORY_CONFIG_DEFAULTS, ...raw };
    // 구버전 host: string 정규화 — 루프백은 false, 그 외("0.0.0.0" 등)는 true
    if (typeof (merged.host as unknown) === "string")
      merged.host = !LOOPBACKS.includes(merged.host as unknown as string);
    merged.web = merged.web === true;
    merged.token =
      typeof merged.token === "string" && merged.token ? merged.token : null;
    // 파일에 직접 쓴 값도 CLI 인자로 넘어간다 — 대시보드에서 저장할 때와 같은 검사를 거친다
    if (!MEMORY_KEYS.model(merged.model)) {
      console.error(`[nunchi] ${configPath}: 쓸 수 없는 model 값이라 키워드 보강을 끈다 — ${JSON.stringify(merged.model)}`);
      merged.model = null;
    }
    return merged;
  } catch {
    return { ...MEMORY_CONFIG_DEFAULTS };
  }
}

// ── Settings 탭 보안 키 — 파일에는 해시만 둔다 ──
export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(secret, salt, 32).toString("hex")}`;
}

export function verifySecret(secret: unknown, stored: string): boolean {
  const [alg, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash || typeof secret !== "string") return false;
  const want = Buffer.from(hash, "hex");
  if (!want.length) return false;
  return timingSafeEqual(scryptSync(secret, Buffer.from(salt, "hex"), want.length), want);
}

/** 지금 파일의 보안 키 해시. 파일이 없으면 null(잠금 없음).
 *  파일이 손상돼 읽을 수 없으면 잠근 채로 둔다 — 어떤 키로도 열리지 않는 값을 돌려준다 */
export function readSettingsKey(configPath: string): string | null {
  if (!existsSync(configPath)) return null;
  try {
    const v = JSON.parse(readFileSync(configPath, "utf8").trim())?.settingsKey;
    return typeof v === "string" && v ? v : null;
  } catch {
    return "unreadable";
  }
}

/** 파일에 적힌 그대로의 객체 (없으면 빈 객체). 손상된 파일은 거부한다 — 호출자가 덮어쓰지 않게 */
export function readRawConfig(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) return {};
  let raw: unknown = null;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8").trim());
  } catch {
    /* 아래에서 거부 */
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${configPath}을(를) 해석할 수 없어 저장하지 않았다 — 파일을 직접 고친 뒤 다시 시도`);
  return raw as Record<string, unknown>;
}

/** 대시보드가 바꿀 수 있는 memory-config.json 키와 값 검사 (cfg:server). settingsKey는 cfg:key만 바꾼다.
 *  db는 폴더 밖을 가리키지 못하게 파일 이름만, model은 CLI 인자로 넘어가므로(Windows는 cmd /c) 셸 문자를 받지 않는다.
 *  model은 파일에서 읽을 때도 검사한다 (loadMemoryConfig) */
const MEMORY_KEYS: Record<string, (v: unknown) => boolean> = {
  db: (v) => typeof v === "string" && /^[\w.-]{1,100}$/.test(v) && !/^\.+$/.test(v),
  port: isPort,
  host: (v) => typeof v === "boolean",
  web: (v) => typeof v === "boolean",
  token: (v) => v === null || (typeof v === "string" && v.length >= 1 && v.length <= 256),
  model: (v) => v === null || (typeof v === "string" && /^[\w.:/[\]-]{1,100}$/.test(v)),
  modelProvider: (v) => typeof v === "string" && Object.hasOwn(PROVIDERS, v),
};

/** 모르는 키·잘못된 값이 하나라도 있으면 거부한다 */
export function checkMemoryPatch(patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(MEMORY_KEYS, k)) throw new Error(`바꿀 수 없는 설정: ${k}`);
    // token은 값을 오류에 싣지 않는다
    if (!MEMORY_KEYS[k](v)) throw new Error(`잘못된 값: ${k}${k === "token" ? "" : ` = ${JSON.stringify(v)}`}`);
  }
}

/** 보안 키를 설정(해시로 저장)하거나 해제(null)한다. 다른 키는 그대로 두고, 손상된 파일은 덮어쓰지 않는다 */
export function writeSettingsKey(configPath: string, next: string | null): void {
  const cfg = readRawConfig(configPath);
  if (next === null) delete cfg.settingsKey;
  else cfg.settingsKey = hashSecret(next);
  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n");
}

/** 클라이언트용: 접속 정보(포트·토큰) 조회 (파일 생성 없음) */
export function resolveMemoryConn(
  projectDir: string
): { port: number; token: string | null } {
  const cfg = loadConfig(projectDir);
  const mc = loadMemoryConfig(
    join(resolveDocDir(projectDir, cfg), MEMORY_CONFIG_FILENAME)
  );
  return { port: cfg.port ?? mc.port, token: mc.token };
}

/** 클라이언트용: 접속할 포트만 조회 (파일 생성 없음) */
export function resolveMemoryPort(projectDir: string): number {
  return resolveMemoryConn(projectDir).port;
}
