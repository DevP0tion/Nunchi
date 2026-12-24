// nunchi config loader (Bun/TypeScript)
// 우선순위: 프로젝트 .claude/nunchi.json > plugin userConfig(CLAUDE_PLUGIN_OPTION_*) > DEFAULTS
// userConfig는 plugin.json에 선언한다. Claude Code는 그 값을 훅에만 환경 변수로 넘기므로,
// 항목을 더하면 plugin.json의 mcpServers.nunchi.env에도 적는다 — 빠지면 훅과 MCP가 서로 다른 서버·DB를 쓴다.
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, isAbsolute, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

// zero-dependency 실행을 위한 최소 ambient 선언.
// 에디터에서 타입을 제대로 보려면 `bun add -d @types/bun` 후 이 블록을 제거해도 된다.
declare global {
  var Bun: {
    version: string;
    stdin: { text(): Promise<string> };
    spawn(cmd: string[], opts?: Record<string, unknown>): {
      unref(): void;
      kill(): void;
      stdout: ReadableStream<Uint8Array>;
    };
  };
}

/** dist 번들로 실행 중인지 — build.ts가 define으로 "1"을 박는다 (소스 실행에서는 undefined) */
export const BUNDLED = process.env.NUNCHI_BUNDLED === "1";
/** 플러그인 루트. 번들에서는 import.meta.url이 이 모듈이 아니라 번들 파일(dist/<폴더>/<진입점>.js)을 가리킨다 */
export const PLUGIN_ROOT = fileURLToPath(new URL(BUNDLED ? "../../" : "../", import.meta.url));
/** 플러그인 버전 — MCP serverInfo·memory server 기동 정보 공용. .claude-plugin/plugin.json version과 함께 범프 */
export const VERSION = "0.16.0-d3";

export interface NunchiConfig {
  /** true면 memory server(server.ts) 자동 시작 — SessionStart와, 서버가 없는데 MCP 도구를 부를 때 */
  "auto-start": boolean;
  /** 보정 DB(memory.db)가 저장될 폴더 (프로젝트 루트 기준 상대 또는 절대) */
  path: string;
  /** memory server(Socket.IO) 포트. 미설정(null) 시 memory-config.json의 port(기본 41720) 사용 */
  port: number | null;
  /** 설정 시 로컬 서버 대신 이 주소의 외부 memory server에 연결 (예: "http://192.168.0.10:41720").
   *  스킴 생략 시 http:// 로 간주. 로컬 스폰·프로젝트 핸드셰이크는 생략된다 */
  "external-address": string | null;
  /** ponytail(고정 강도 정책) 활성 시 보정 DB와 충돌하면 어느 쪽을 우선할지.
   *  null = 미결정 — SessionStart가 첫 충돌 시 사용자에게 질문하라는 지시를 주입한다 */
  "policy-priority": "nunchi" | "ponytail" | null;
  /** 종료 점검: 서브에이전트에 작업을 이만큼 맡기면 편집 10회와 같게 보고 점검한다. 0 = 서브에이전트 호출을 작업으로 보지 않는다 */
  "check-agent-calls": number;
  /** 커밋·푸시를 작업 신호로 본다 — 직후에 기록을 안내하고, 기록 없이 응답이 끝나면 점검한다.
   *  false면 안내하지 않고 커밋·푸시만으로는 점검하지 않는다 (편집 횟수·턴 수 기준은 그대로) */
  "check-on-commit": boolean;
  /** 종료 점검: true면 점검 결과를 글로 답하게 한다. 기본(false)은 기록·갱신 도구만 호출하고 글은 쓰지 말라고 지시한다 */
  "check-output": boolean;
  /** 세션의 첫 작업 요청에 맞는 주제를 권장하고 사용자에게 묻는다. false면 서버가 후보를 계산하지 않는다 */
  "topic-recommend": boolean;
}

export const DEFAULTS: NunchiConfig = {
  "check-agent-calls": 4,
  "check-on-commit": true,
  "check-output": false,
  "topic-recommend": true,
  "auto-start": true,
  path: ".claude/nunchi",
  port: null,
  "external-address": null,
  "policy-priority": null,
};

/** path 폴더 안의 구버전 문서 파일명 (임포트 원본 — 고정) */
export const DOC_FILENAME = "calibration.md";

/** Claude Code hook이 stdin으로 전달하는 JSON의 사용 필드 */
export interface HookInput {
  session_id?: string;
  cwd?: string;
  source?: string;
  hook_event_name?: string;
  stop_hook_active?: boolean;
  /** 공통 필드: 이 세션의 transcript(jsonl) 경로 — Stop 점검이 세션별 기록 여부를 판정 */
  transcript_path?: string;
  /** UserPromptSubmit: 사용자 프롬프트 (일부 버전은 user_input) */
  prompt?: string;
  user_input?: string;
  /** SessionStart/UserPromptSubmit: 사용자가 붙인 세션 제목 (대시보드 라벨) */
  session_title?: string;
  /** SubagentStart/Pre·PostToolUse: 서브에이전트 식별 */
  agent_id?: string;
  agent_type?: string;
  /** Pre/PostToolUse */
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

export async function readStdinJson(): Promise<HookInput> {
  try {
    const raw = await Bun.stdin.text();
    return raw ? (JSON.parse(raw) as HookInput) : {};
  } catch {
    return {};
  }
}

/** 훅 공통 프로젝트 루트. Claude Code는 모든 훅 명령에 CLAUDE_PROJECT_DIR을 넘긴다. Codex는 넘기지 않으므로
 *  stdin의 cwd를 쓴다 — PLUGIN_ROOT는 다른 harness(VS Code 등)도 넘기므로 이 사본이 Codex용 배포본인지도 본다.
 *  도구 이벤트의 cwd는 그 도구를 실행한 폴더라서, 세션 폴더에서 실행되는 훅 프로세스의 작업 폴더를 대신 쓴다.
 *  Claude Code도 Codex도 아니면 다른 harness가 ~/.claude의 플러그인 훅을 빌려 실행한 것이므로, 보정 DB가 외부
 *  모델 요청에 실리지 않도록 아무것도 출력하지 않고 종료한다 */
export function hookProjectDir(input: HookInput): string {
  const codex = process.env.PLUGIN_ROOT && existsSync(join(PLUGIN_ROOT, ".codex-plugin"));
  const dir = process.env.CLAUDE_PROJECT_DIR || (codex && (input.tool_name ? process.cwd() : input.cwd));
  if (!dir) process.exit(0);
  return dir;
}

/** 커밋·푸시 명령인가 — git의 하위 명령이 commit·push일 때만 (git log --grep commit 같은 인자는 세지 않는다) */
export function isCommit(tool: unknown, toolInput: Record<string, unknown> | undefined): boolean {
  return /^(Bash|PowerShell)$/.test(String(tool)) && /\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:commit|push)\b/.test(String(toolInput?.command ?? ""));
}

function readJson(p: string): Partial<NunchiConfig> {
  try {
    // trim(): Windows 에디터가 만든 UTF-8(BOM) 파일도 파싱되도록 (BOM은 JS 공백)
    if (existsSync(p)) return JSON.parse(readFileSync(p, "utf8").trim());
  } catch {
    /* 손상된 config는 무시하고 다음 계층으로 */
  }
  return {};
}

/** plugin.json userConfig → CLAUDE_PLUGIN_OPTION_<KEY_대문자> 환경 변수 */
export function envConfig(): Partial<NunchiConfig> {
  const cfg: Partial<NunchiConfig> = {};
  const autoStart = process.env.CLAUDE_PLUGIN_OPTION_AUTO_START;
  if (autoStart !== undefined) cfg["auto-start"] = autoStart !== "false";
  const path = process.env.CLAUDE_PLUGIN_OPTION_PATH;
  if (path) cfg.path = path;
  const port = parseInt(process.env.CLAUDE_PLUGIN_OPTION_PORT ?? "", 10);
  if (Number.isFinite(port)) cfg.port = port;
  const external = process.env.CLAUDE_PLUGIN_OPTION_EXTERNAL_ADDRESS;
  if (external) cfg["external-address"] = external;
  const priority = normalizePriority(process.env.CLAUDE_PLUGIN_OPTION_POLICY_PRIORITY);
  if (priority) cfg["policy-priority"] = priority;
  return cfg;
}

export function loadConfig(projectDir: string): NunchiConfig {
  const projectCfg = readJson(join(projectDir, ".claude", "nunchi.json"));
  const merged = { ...DEFAULTS, ...envConfig(), ...projectCfg };

  // 타입 방어: 잘못된 값은 기본값으로 강제
  return {
    "auto-start": merged["auto-start"] !== false, // 명시적 false만 꺼짐
    path:
      typeof merged.path === "string" && merged.path.trim()
        ? merged.path.trim()
        : DEFAULTS.path,
    port: Number.isFinite(merged.port as number) ? (merged.port as number) : null,
    "external-address":
      typeof merged["external-address"] === "string" && merged["external-address"].trim()
        ? merged["external-address"].trim()
        : null,
    "policy-priority": normalizePriority(merged["policy-priority"]),
    "check-agent-calls":
      Number.isInteger(merged["check-agent-calls"]) && (merged["check-agent-calls"] as number) >= 0
        ? (merged["check-agent-calls"] as number)
        : DEFAULTS["check-agent-calls"],
    "check-on-commit": merged["check-on-commit"] !== false, // 명시적 false만 꺼짐
    "check-output": merged["check-output"] === true, // 명시적 true만 켜짐
    "topic-recommend": merged["topic-recommend"] !== false, // 명시적 false만 꺼짐
  };
}

/** 대시보드 설정 화면에서 바꾸는 즉시 저장하는 키와 값 검사 (cfg:set) — 훅·MCP가 호출마다 다시 읽는 값만.
 *  path·port는 실행 중인 서버가 기동 때 고정하므로 여기서 바꾸면 훅과 서버가 서로 다른 폴더·포트를
 *  보게 된다 — SERVER_KEYS로 따로 두고, 저장과 서버 다시 시작을 한 번에 한다 (cfg:server) */
const isBool = (v: unknown) => typeof v === "boolean";
const isText = (max: number) => (v: unknown) => typeof v === "string" && !!v.trim() && v.length <= max;
export const isPort = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 65535;
export const EDITABLE_KEYS: Record<string, (v: unknown) => boolean> = {
  "auto-start": isBool,
  "check-agent-calls": (v) => Number.isInteger(v) && (v as number) >= 0,
  "check-on-commit": isBool,
  "check-output": isBool,
  "topic-recommend": isBool,
  "policy-priority": (v) => v === "nunchi" || v === "ponytail",
  "external-address": isText(300), // 서버는 읽지 않는다 — 훅·MCP가 다음 연결부터 그 주소로 간다
};
export const SERVER_KEYS: Record<string, (v: unknown) => boolean> = {
  path: isText(500),
  port: isPort,
};

/** 프로젝트 .claude/nunchi.json의 키 하나를 쓰거나(value) 지운다(undefined — 플러그인 설정·기본값으로 돌아간다).
 *  다른 키는 그대로 둔다. 파일이 있는데 해석되지 않으면 덮어쓰지 않고 거부한다 */
export function patchProjectConfig(
  projectDir: string,
  key: string,
  value: unknown,
  keys: Record<string, (v: unknown) => boolean> = EDITABLE_KEYS
): void {
  // hasOwn: "constructor" 같은 상속 속성이 검사 함수로 통하지 않게
  const check = Object.hasOwn(keys, key) ? keys[key] : undefined;
  if (!check) throw new Error(`바꿀 수 없는 설정: ${key}`);
  if (value !== undefined && !check(value)) throw new Error(`잘못된 값: ${key} = ${JSON.stringify(value)}`);
  const p = join(projectDir, ".claude", "nunchi.json");
  let raw: unknown = {};
  if (existsSync(p)) {
    try {
      raw = JSON.parse(readFileSync(p, "utf8").trim());
    } catch {
      raw = null;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error(`${p}을(를) 해석할 수 없어 저장하지 않았다 — 파일을 직접 고친 뒤 다시 시도`);
  }
  const cfg = raw as Record<string, unknown>;
  if (value === undefined) delete cfg[key];
  else cfg[key] = value;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
}

/** policy-priority 값 정규화 — 구버전 값 "calibration"은 "nunchi"로 읽는다 */
function normalizePriority(v: unknown): "nunchi" | "ponytail" | null {
  if (v === "nunchi" || v === "ponytail") return v;
  if (v === "calibration") return "nunchi"; // 0.10.x 이하에서 저장된 값 호환
  return null;
}

/** enabledPlugins에서 ponytail 활성 여부.
 *  user settings < 프로젝트 settings < 프로젝트 settings.local 순으로 나중에 정의된 값이 이긴다.
 *  키는 "<plugin>@<marketplace>" 형태이고 marketplace 이름은 사용자마다 다를 수 있어 prefix로 매칭한다 */
export function isPonytailEnabled(projectDir: string): boolean {
  let enabled = false;
  for (const p of [
    join(homedir(), ".claude", "settings.json"),
    join(projectDir, ".claude", "settings.json"),
    join(projectDir, ".claude", "settings.local.json"),
  ]) {
    const plugins = (readJson(p) as { enabledPlugins?: Record<string, boolean> })
      .enabledPlugins;
    for (const [key, value] of Object.entries(plugins ?? {})) {
      if (key.startsWith("ponytail@") && typeof value === "boolean") enabled = value;
    }
  }
  return enabled;
}

/** 보정 데이터 폴더 절대 경로 */
export function resolveDocDir(projectDir: string, cfg: NunchiConfig): string {
  return isAbsolute(cfg.path) ? cfg.path : join(projectDir, cfg.path);
}

/** 구버전 calibration.md 절대 경로 (폴더 + 고정 파일명) */
export function resolveDocPath(projectDir: string, cfg: NunchiConfig): string {
  return join(resolveDocDir(projectDir, cfg), DOC_FILENAME);
}

/** 훅 3종(session-start/user-prompt-submit/subagent-start)이 공유하는 항목 렌더링 */
export interface MemoryEntryLite {
  id: number;
  section: string;
  area: string;
  rule: string;
  evidence: string;
  confidence: number;
  /** recommend 전용 — level=강도 권고, method=방법 기록 */
  kind?: string | null;
}

export const SECTION_LABEL: Record<string, string> = {
  prevent: "재발 방지",
  recommend: "권장",
  env: "환경 특이사항",
  task: "작업 기록",
};

const label = (r: MemoryEntryLite): string =>
  r.section === "recommend"
    ? `권장·${r.kind === "method" ? "방법" : "강도"}`
    : SECTION_LABEL[r.section] ?? r.section;

// 작업 기록의 신뢰도는 재확인 횟수다 — 숫자 대신 얼마나 믿고 따를지가 읽히게 쓴다.
// 그 밖의 섹션은 "신뢰도 3+ = 코어" 의미와 묶여 있어 숫자를 그대로 둔다
const trust = (r: MemoryEntryLite): string =>
  r.section !== "task" ? `신뢰도${r.confidence}` : r.confidence <= 1 ? "미검증" : `재확인 ${r.confidence - 1}회`;

export function formatMemoryEntries(rows: MemoryEntryLite[]): string {
  return rows
    .map(
      (r) =>
        `- (#${r.id}) [${label(r)}·${trust(r)}] ${r.area}: ${r.rule} (근거: ${r.evidence})`
    )
    .join("\n");
}
