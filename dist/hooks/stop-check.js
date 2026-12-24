#!/usr/bin/env bun
// @bun
var __create = Object.create;
var __getProtoOf = Object.getPrototypeOf;
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toESMCache_node;
var __toESMCache_esm;
var __toESM = (mod, isNodeMode, target) => {
  var canCache = mod != null && typeof mod === "object";
  if (canCache) {
    var cache = isNodeMode ? __toESMCache_node ??= new WeakMap : __toESMCache_esm ??= new WeakMap;
    var cached = cache.get(mod);
    if (cached)
      return cached;
  }
  target = mod != null ? __create(__getProtoOf(mod)) : {};
  const to = isNodeMode || !mod || !mod.__esModule || !__hasOwnProp.call(mod, "default") ? __defProp(target, "default", { value: mod, enumerable: true }) : target;
  if (mod && typeof mod === "object" || typeof mod === "function") {
    for (let key of __getOwnPropNames(mod))
      if (!__hasOwnProp.call(to, key))
        __defProp(to, key, {
          get: __accessProp.bind(mod, key),
          enumerable: true
        });
  }
  if (canCache)
    cache.set(mod, to);
  return to;
};
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};
var __esm = (fn, res, err) => () => {
  if (fn)
    try {
      res = fn(fn = 0);
    } catch (e) {
      err = [e];
    }
  if (err)
    throw err[0];
  return res;
};
var __require = import.meta.require;

// hooks/config.ts
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "fs";
import { join, isAbsolute, dirname } from "path";
import { homedir } from "os";
import { fileURLToPath } from "url";
async function readStdinJson() {
  try {
    const raw = await Bun.stdin.text();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
function hookProjectDir(input) {
  const codex = process.env.PLUGIN_ROOT && existsSync(join(PLUGIN_ROOT, ".codex-plugin"));
  const dir = process.env.CLAUDE_PROJECT_DIR || codex && (input.tool_name ? process.cwd() : input.cwd);
  if (!dir)
    process.exit(0);
  return dir;
}
function isCommit(tool, toolInput) {
  return /^(Bash|PowerShell)$/.test(String(tool)) && /\bgit\s+(?:-\S+\s+(?:\S+\s+)?)*(?:commit|push)\b/.test(String(toolInput?.command ?? ""));
}
function readJson(p) {
  try {
    if (existsSync(p))
      return JSON.parse(readFileSync(p, "utf8").trim());
  } catch {}
  return {};
}
function envConfig() {
  const cfg = {};
  const autoStart = process.env.CLAUDE_PLUGIN_OPTION_AUTO_START;
  if (autoStart !== undefined)
    cfg["auto-start"] = autoStart !== "false";
  const path = process.env.CLAUDE_PLUGIN_OPTION_PATH;
  if (path)
    cfg.path = path;
  const port = parseInt(process.env.CLAUDE_PLUGIN_OPTION_PORT ?? "", 10);
  if (Number.isFinite(port))
    cfg.port = port;
  const external = process.env.CLAUDE_PLUGIN_OPTION_EXTERNAL_ADDRESS;
  if (external)
    cfg["external-address"] = external;
  const priority = normalizePriority(process.env.CLAUDE_PLUGIN_OPTION_POLICY_PRIORITY);
  if (priority)
    cfg["policy-priority"] = priority;
  return cfg;
}
function loadConfig(projectDir) {
  const projectCfg = readJson(join(projectDir, ".claude", "nunchi.json"));
  const merged = { ...DEFAULTS, ...envConfig(), ...projectCfg };
  return {
    "auto-start": merged["auto-start"] !== false,
    path: typeof merged.path === "string" && merged.path.trim() ? merged.path.trim() : DEFAULTS.path,
    port: Number.isFinite(merged.port) ? merged.port : null,
    "external-address": typeof merged["external-address"] === "string" && merged["external-address"].trim() ? merged["external-address"].trim() : null,
    "policy-priority": normalizePriority(merged["policy-priority"]),
    "check-agent-calls": Number.isInteger(merged["check-agent-calls"]) && merged["check-agent-calls"] >= 0 ? merged["check-agent-calls"] : DEFAULTS["check-agent-calls"],
    "check-on-commit": merged["check-on-commit"] !== false,
    "check-output": merged["check-output"] === true,
    "topic-recommend": merged["topic-recommend"] !== false
  };
}
function patchProjectConfig(projectDir, key, value, keys = EDITABLE_KEYS) {
  const check = Object.hasOwn(keys, key) ? keys[key] : undefined;
  if (!check)
    throw new Error(`\uBC14\uAFC0 \uC218 \uC5C6\uB294 \uC124\uC815: ${key}`);
  if (value !== undefined && !check(value))
    throw new Error(`\uC798\uBABB\uB41C \uAC12: ${key} = ${JSON.stringify(value)}`);
  const p = join(projectDir, ".claude", "nunchi.json");
  let raw = {};
  if (existsSync(p)) {
    try {
      raw = JSON.parse(readFileSync(p, "utf8").trim());
    } catch {
      raw = null;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error(`${p}\uC744(\uB97C) \uD574\uC11D\uD560 \uC218 \uC5C6\uC5B4 \uC800\uC7A5\uD558\uC9C0 \uC54A\uC558\uB2E4 \u2014 \uD30C\uC77C\uC744 \uC9C1\uC811 \uACE0\uCE5C \uB4A4 \uB2E4\uC2DC \uC2DC\uB3C4`);
  }
  const cfg = raw;
  if (value === undefined)
    delete cfg[key];
  else
    cfg[key] = value;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(cfg, null, 2) + `
`);
}
function normalizePriority(v) {
  if (v === "nunchi" || v === "ponytail")
    return v;
  if (v === "calibration")
    return "nunchi";
  return null;
}
function isPonytailEnabled(projectDir) {
  let enabled = false;
  for (const p of [
    join(homedir(), ".claude", "settings.json"),
    join(projectDir, ".claude", "settings.json"),
    join(projectDir, ".claude", "settings.local.json")
  ]) {
    const plugins = readJson(p).enabledPlugins;
    for (const [key, value] of Object.entries(plugins ?? {})) {
      if (key.startsWith("ponytail@") && typeof value === "boolean")
        enabled = value;
    }
  }
  return enabled;
}
function resolveDocDir(projectDir, cfg) {
  return isAbsolute(cfg.path) ? cfg.path : join(projectDir, cfg.path);
}
function resolveDocPath(projectDir, cfg) {
  return join(resolveDocDir(projectDir, cfg), DOC_FILENAME);
}
function formatMemoryEntries(rows) {
  return rows.map((r) => `- (#${r.id}) [${label(r)}\xB7${trust(r)}] ${r.area}: ${r.rule} (\uADFC\uAC70: ${r.evidence})`).join(`
`);
}
var BUNDLED = true, PLUGIN_ROOT, VERSION = "0.16.0-d2", DEFAULTS, DOC_FILENAME = "calibration.md", isBool = (v) => typeof v === "boolean", isText = (max) => (v) => typeof v === "string" && !!v.trim() && v.length <= max, isPort = (v) => Number.isInteger(v) && v >= 1 && v <= 65535, EDITABLE_KEYS, SERVER_KEYS, SECTION_LABEL, label = (r) => r.section === "recommend" ? `\uAD8C\uC7A5\xB7${r.kind === "method" ? "\uBC29\uBC95" : "\uAC15\uB3C4"}` : SECTION_LABEL[r.section] ?? r.section, trust = (r) => r.section !== "task" ? `\uC2E0\uB8B0\uB3C4${r.confidence}` : r.confidence <= 1 ? "\uBBF8\uAC80\uC99D" : `\uC7AC\uD655\uC778 ${r.confidence - 1}\uD68C`;
var init_config = __esm(() => {
  PLUGIN_ROOT = fileURLToPath(new URL(BUNDLED ? "../../" : "../", import.meta.url));
  DEFAULTS = {
    "check-agent-calls": 4,
    "check-on-commit": true,
    "check-output": false,
    "topic-recommend": true,
    "auto-start": true,
    path: ".claude/nunchi",
    port: null,
    "external-address": null,
    "policy-priority": null
  };
  EDITABLE_KEYS = {
    "auto-start": isBool,
    "check-agent-calls": (v) => Number.isInteger(v) && v >= 0,
    "check-on-commit": isBool,
    "check-output": isBool,
    "topic-recommend": isBool,
    "policy-priority": (v) => v === "nunchi" || v === "ponytail",
    "external-address": isText(300)
  };
  SERVER_KEYS = {
    path: isText(500),
    port: isPort
  };
  SECTION_LABEL = {
    prevent: "\uC7AC\uBC1C \uBC29\uC9C0",
    recommend: "\uAD8C\uC7A5",
    env: "\uD658\uACBD \uD2B9\uC774\uC0AC\uD56D",
    task: "\uC791\uC5C5 \uAE30\uB85D"
  };
});

// hooks/stop-check.ts
init_config();
import { closeSync, fstatSync, mkdirSync as mkdirSync2, openSync, readdirSync, readFileSync as readFileSync2, readSync, rmSync, statSync, writeFileSync as writeFileSync2 } from "fs";
import { join as join2 } from "path";
import { tmpdir } from "os";
var input = await readStdinJson();
var projectDir = hookProjectDir(input);
var CHECK_EVERY = Math.max(2, parseInt(process.env.NUNCHI_CHECK_EVERY || "10", 10) || 10);
var EDIT_THRESHOLD = 10;
var cfg = loadConfig(projectDir);
var AGENT_CALLS = cfg["check-agent-calls"];
var AGENT_EDITS = AGENT_CALLS ? EDIT_THRESHOLD / AGENT_CALLS : 0;
var STATE_TTL_MS = 7 * 86400000;
var sessionId = String(input.session_id || "unknown").replace(/[^\w-]/g, "");
var stateDir = join2(tmpdir(), "nunchi");
var statePath = join2(stateDir, `${sessionId}.json`);
var interval = () => ({ count: 0, edits: 0, commit: false, agents: 0, taskRec: false, calRec: false, injected: {}, updated: [] });
var state = { ...interval(), offset: 0, taskIds: [] };
try {
  state = { ...state, ...JSON.parse(readFileSync2(statePath, "utf8")) };
} catch {}
var save = () => {
  try {
    mkdirSync2(stateDir, { recursive: true });
    writeFileSync2(statePath, JSON.stringify(state));
  } catch {}
};
try {
  rmSync(join2(stateDir, `${sessionId}.noticed`), { force: true });
} catch {}
if (input.stop_hook_active) {
  try {
    state.offset = statSync(String(input.transcript_path)).size;
    save();
  } catch {}
  process.exit(0);
}
function scan(text) {
  for (const line of text.split(`
`)) {
    if (!line.includes('"tool_use"') && !line.includes("nunchi") && !line.includes("section\\\":\\\"task"))
      continue;
    let j;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const a = j.attachment;
    if (a?.type === "hook_additional_context" && a.hookEvent === "UserPromptSubmit") {
      const c = Array.isArray(a.content) ? a.content.join(`
`) : String(a.content ?? "");
      if (c.includes("[nunchi]"))
        for (const m of c.matchAll(/\(#(\d+)\) \[([^\u00B7\]]+)/g)) {
          if (m[2] === "\uC791\uC5C5 \uAE30\uB85D")
            state.taskIds.push(+m[1]);
          else
            state.injected[m[1]] = m[2];
        }
    }
    const content = j.message?.content;
    if (!Array.isArray(content))
      continue;
    for (const c of content) {
      if (j.type === "user" && c.type === "tool_result")
        for (const m of JSON.stringify(c.content ?? "").matchAll(/\\"id\\":(\d+),\\"section\\":\\"task\\"/g))
          state.taskIds.push(+m[1]);
      if (j.type !== "assistant" || c.type !== "tool_use")
        continue;
      const name = String(c.name);
      const inp = c.input ?? {};
      if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name))
        state.edits++;
      else if (isCommit(name, inp))
        state.commit = true;
      else if (/^(Agent|Task)$/.test(name) && !/^(Explore|Plan|claude-code-guide|web-fetch)$/.test(String(inp.subagent_type ?? "")))
        state.agents++;
      else if (/nunchi_record$/.test(name)) {
        if (inp.section === "task")
          state.taskRec = true;
        else
          state.calRec = true;
      } else if (/nunchi_update$/.test(name)) {
        const id = Number(inp.id);
        if (state.taskIds.includes(id))
          state.taskRec = true;
        else
          state.calRec = true;
        state.updated.push(id);
      }
    }
  }
  state.taskIds = [...new Set(state.taskIds)];
}
function readNew(path, from) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size < from)
      from = 0;
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    const end = buf.lastIndexOf(10) + 1;
    scan(buf.subarray(0, end).toString("utf8"));
    return from + end;
  } finally {
    closeSync(fd);
  }
}
try {
  state.offset = readNew(String(input.transcript_path), state.offset);
} catch {}
state.count += 1;
var commit = cfg["check-on-commit"] && state.commit;
var work = commit || state.edits + state.agents * AGENT_EDITS >= EDIT_THRESHOLD;
var pending = Object.keys(state.injected).filter((id) => !state.updated.includes(+id));
var recheck = pending.length > 0 && !state.calRec;
var periodic = state.count >= CHECK_EVERY;
var block = work && (!state.taskRec || recheck) || periodic && !state.taskRec && !state.calRec;
var reason = "";
if (block) {
  const trigger = commit ? "\uCEE4\uBC0B\xB7\uD478\uC2DC \uB4A4" : work ? `\uD3B8\uC9D1 ${state.edits}\uD68C` + (state.agents ? `\xB7\uC11C\uBE0C\uC5D0\uC774\uC804\uD2B8 ${state.agents}\uD68C` : "") : `${CHECK_EVERY}\uD134`;
  const ask = [];
  if (!state.calRec)
    ask.push(`(A) \uC774\uBC88 \uAD6C\uAC04\uC5D0 \uC5D0\uC774\uC804\uD2B8\uC758 \uD310\uB2E8\uC774 \uC2E4\uC81C \uACB0\uACFC\uC640 \uC5B4\uAE0B\uB09C \uACBD\uC6B0\uAC00 \uC788\uC5C8\uB294\uAC00? (1) \uACFC\uC789 \uB300\uC751 (2) \uACFC\uC18C \uB300\uC751 (3) \uD658\uACBD \uD2B9\uC774\uC0AC\uD56D (4) \uD310\uB2E8\uBCF4\uB2E4 \uACB0\uACFC\uAC00 \uC88B\uC558\uB358 \uC811\uADFC\xB7\uC0AC\uC6A9\uC790\uAC00 \uC88B\uB2E4\uACE0 \uD55C \uBC29\uC2DD(\u2192 \uAD8C\uC7A5\xB7method) \u2014 ` + `\uC788\uC5C8\uB2E4\uBA74 nunchi_record(\uC2E0\uADDC) \uB610\uB294 nunchi_update(action: confirm \uC7AC\uD655\uC778 / '\uAD8C\uC7A5(\uAC15\uB3C4)'\uC744 \uB530\uB974\uB2E4 \uC0AC\uACE0 \u2192 reverse, '\uAD8C\uC7A5(\uBC29\uBC95)'\uC774 \uD2C0\uB838\uC73C\uBA74 edit\xB7remove).`);
  if (!state.taskRec)
    ask.push(`(B) \uC774\uBC88 \uAD6C\uAC04\uC5D0 \uC644\uACB0\uB41C \uC791\uC5C5(\uC0B0\uCD9C\uBB3C\uC774 \uB0A8\uB294 \uC694\uCCAD \uB2E8\uC704)\uC774 \uC788\uB294\uAC00? \u2014 ` + `\uC788\uB2E4\uBA74 \uC720\uC0AC task \uD56D\uBAA9\uC744 \uAC80\uC0C9\uD574 nunchi_update(edit \uC808\uCC28 \uAD50\uC815 / confirm \uC7AC\uD655\uC778), \uC5C6\uC73C\uBA74 nunchi_record(section: task)\uB85C \uAE30\uB85D.`);
  if (!state.calRec)
    ask.push(`(C) \uAC80\uC99D\uB418\uC9C0\uB294 \uC54A\uC558\uC9C0\uB9CC \uACFC\uC789/\uACFC\uC18C\uAC00 \uC758\uC2EC\uB41C \uC21C\uAC04\uC774 \uC788\uC5C8\uB294\uAC00? \u2014 ` + `\uC788\uB2E4\uBA74 nunchi_record(section: observe)\uB85C \uAD00\uCC30\uB9CC \uB0A8\uAE38 \uAC83 (\uC790\uB3D9 \uBD88\uB7EC\uC624\uAE30 \uC81C\uC678 \u2014 \uBD80\uB2F4 \uC5C6\uC74C, \uBC18\uBCF5\uB418\uBA74 promote\uB85C \uC2B9\uACA9).`);
  if (pending.length)
    ask.push(`(D) \uC774\uBC88 \uAD6C\uAC04\uC5D0 \uC790\uB3D9 \uC8FC\uC785\uB41C \uD56D\uBAA9: ${pending.map((id) => `#${id}(${state.injected[id]})`).join(", ")} \u2014 ` + `\uC2E4\uC81C\uB85C \uC801\uC6A9\uD55C \uD56D\uBAA9\uB9CC: \uADF8\uB300\uB85C \uC720\uD6A8\uD588\uC73C\uBA74 nunchi_update(confirm), \uC5B4\uAE0B\uB0AC\uC73C\uBA74 edit(\uBC29\uBC95) \uB610\uB294 reverse(\uAD8C\uC7A5 \uAC15\uB3C4). \uC801\uC6A9\uD558\uC9C0 \uC54A\uC740 \uD56D\uBAA9\uC740 \uD310\uB2E8\uD558\uC9C0 \uB9D0 \uAC83.`);
  const end = cfg["check-output"] ? `\uD574\uB2F9\uD558\uB294 \uAC83\uC774 \uC5C6\uC73C\uBA74 "\uBCF4\uC815\xB7\uC791\uC5C5 \uD2B9\uC774\uC0AC\uD56D \uC5C6\uC74C" \uD55C \uC904\uB9CC \uB2F5\uD558\uACE0 \uC885\uB8CC\uD560 \uAC83.` : `\uC810\uAC80 \uACB0\uACFC\uB294 \uAE00\uB85C \uB2F5\uD558\uC9C0 \uC54A\uB294\uB2E4 \u2014 \uD574\uB2F9\uD558\uB294 \uAC83\uC774 \uC788\uC73C\uBA74 \uAE30\uB85D\xB7\uAC31\uC2E0 \uB3C4\uAD6C\uB9CC \uD638\uCD9C\uD558\uACE0, \uC5C6\uC73C\uBA74 \uC544\uBB34\uAC83\uB3C4 \uC4F0\uC9C0 \uC54A\uACE0 \uC885\uB8CC\uD560 \uAC83.`;
  reason = `[nunchi] \uC810\uAC80(${trigger}): ${ask.join(" ")} ${end}`;
}
if (block || periodic || state.taskRec && !recheck)
  state = { ...state, ...interval() };
if (periodic) {
  try {
    for (const f of readdirSync(stateDir)) {
      const p = join2(stateDir, f);
      if (Date.now() - statSync(p).mtimeMs > STATE_TTL_MS)
        rmSync(p, { force: true });
    }
  } catch {}
}
save();
if (block)
  process.stdout.write(JSON.stringify({ decision: "block", reason }));
process.exit(0);
