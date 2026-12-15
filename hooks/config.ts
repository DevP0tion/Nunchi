// nunchi config loader (Bun/TypeScript)
// 우선순위: 프로젝트 .claude/nunchi.json > plugin userConfig(CLAUDE_PLUGIN_OPTION_*) > DEFAULTS
// userConfig는 plugin.json에 선언되고 Claude Code가 환경 변수로 주입한다.
import { readFileSync, existsSync } from "node:fs";
import { join, isAbsolute } from "node:path";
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
export const VERSION = "0.15.0";

export interface NunchiConfig {
  /** true면 SessionStart 시 memory server(server.ts) 자동 시작 */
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
  /** 세션의 첫 작업 요청에 맞는 주제를 권장하고 사용자에게 묻는다. false면 서버가 후보를 계산하지 않는다 */
  "topic-recommend": boolean;
}

export const DEFAULTS: NunchiConfig = {
  "check-agent-calls": 4,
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

/** 훅 공통 프로젝트 루트. Claude Code는 모든 훅 명령에 CLAUDE_PROJECT_DIR을 넘긴다 — 없으면
 *  다른 harness가 ~/.claude의 플러그인 훅을 빌려 실행한 것이므로, 보정 DB가 외부 모델 요청에
 *  실리지 않도록 아무것도 출력하지 않고 종료한다 */
export function hookProjectDir(): string {
  const dir = process.env.CLAUDE_PROJECT_DIR;
  if (!dir) process.exit(0);
  return dir;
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
function envConfig(): Partial<NunchiConfig> {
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
    "topic-recommend": merged["topic-recommend"] !== false, // 명시적 false만 꺼짐
  };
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
