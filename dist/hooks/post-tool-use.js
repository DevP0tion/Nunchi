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
var BUNDLED = true, PLUGIN_ROOT, VERSION = "0.16.0-d4", DEFAULTS, DOC_FILENAME = "calibration.md", isBool = (v) => typeof v === "boolean", isText = (max) => (v) => typeof v === "string" && !!v.trim() && v.length <= max, isPort = (v) => Number.isInteger(v) && v >= 1 && v <= 65535, EDITABLE_KEYS, SERVER_KEYS, SECTION_LABEL, label = (r) => r.section === "recommend" ? `\uAD8C\uC7A5\xB7${r.kind === "method" ? "\uBC29\uBC95" : "\uAC15\uB3C4"}` : SECTION_LABEL[r.section] ?? r.section, trust = (r) => r.section !== "task" ? `\uC2E0\uB8B0\uB3C4${r.confidence}` : r.confidence <= 1 ? "\uBBF8\uAC80\uC99D" : `\uC7AC\uD655\uC778 ${r.confidence - 1}\uD68C`;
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

// hooks/post-tool-use.ts
init_config();
import { mkdirSync as mkdirSync3, writeFileSync as writeFileSync3 } from "fs";
import { join as join3 } from "path";
import { tmpdir } from "os";

// hooks/topic.ts
init_config();

// memory/session-state.ts
import { mkdirSync as mkdirSync2, readFileSync as readFileSync2, readdirSync, renameSync, rmSync, writeFileSync as writeFileSync2 } from "fs";
import { dirname as dirname2, join as join2 } from "path";
var TOPIC_AREA_MAX = 30;
function sessionsDir(docDir) {
  return join2(docDir, "sessions");
}
var SAFE_ID = /^[A-Za-z0-9_-]+$/;
function deliveredName(sid, agentId) {
  if (!SAFE_ID.test(sid))
    return null;
  if (!agentId)
    return `${sid}.delivered`;
  return SAFE_ID.test(agentId) ? `${sid}.${agentId}.delivered` : null;
}
function writeAtomic(path, data) {
  mkdirSync2(dirname2(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync2(tmp, data);
  renameSync(tmp, path);
}
function writeSessionState(docDir, sid, s) {
  if (!SAFE_ID.test(sid))
    return;
  writeAtomic(join2(sessionsDir(docDir), `${sid}.json`), JSON.stringify(s));
}
function readSessionState(docDir, sid) {
  if (!SAFE_ID.test(sid))
    return null;
  try {
    const s = JSON.parse(readFileSync2(join2(sessionsDir(docDir), `${sid}.json`), "utf8"));
    return s && typeof s.rev === "number" ? s : null;
  } catch {
    return null;
  }
}
function readDelivered(docDir, sid, agentId) {
  const name = deliveredName(sid, agentId);
  if (!name)
    return 0;
  try {
    const n = parseInt(readFileSync2(join2(sessionsDir(docDir), name), "utf8"), 10);
    return Number.isNaN(n) ? 0 : n;
  } catch {
    return 0;
  }
}
function writeDelivered(docDir, sid, agentId, rev) {
  const name = deliveredName(sid, agentId);
  if (name)
    writeAtomic(join2(sessionsDir(docDir), name), String(rev));
}
function readInjected(docDir, sid) {
  if (!SAFE_ID.test(sid))
    return {};
  try {
    const m = JSON.parse(readFileSync2(join2(sessionsDir(docDir), `${sid}.injected`), "utf8"));
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
}
function writeInjected(docDir, sid, m) {
  if (SAFE_ID.test(sid))
    writeAtomic(join2(sessionsDir(docDir), `${sid}.injected`), JSON.stringify(m));
}
function clearInjected(docDir, sid) {
  if (SAFE_ID.test(sid))
    rmSync(join2(sessionsDir(docDir), `${sid}.injected`), { force: true });
}
function removeSessionFiles(docDir, sid) {
  if (!SAFE_ID.test(sid))
    return;
  const dir = sessionsDir(docDir);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names)
    if (n.startsWith(`${sid}.`))
      rmSync(join2(dir, n), { force: true });
}

// memory/paths.ts
import { isAbsolute as isAbsolute2, resolve } from "path";
function norm(projectDir, p) {
  const slashed = p.replace(/\\/g, "/");
  const abs = isAbsolute2(slashed) ? resolve(slashed) : resolve(projectDir, slashed);
  const out = abs.replace(/\\/g, "/");
  return process.platform === "win32" ? out.toLowerCase() : out;
}
function inWorkspace(projectDir, folders, filePath) {
  if (!folders.length)
    return true;
  const file = norm(projectDir, filePath);
  return folders.some((f) => {
    const folder = norm(projectDir, f);
    return file === folder || file.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
  });
}

// hooks/topic.ts
var CORE_HEADING = "[\uD655\uC815 \uADDC\uCE59 \u2014 '\uC7AC\uBC1C \uBC29\uC9C0'\xB7'\uAD8C\uC7A5(\uBC29\uBC95)' \uC2E0\uB8B0\uB3C4 \uB192\uC74C(3+). \uD56D\uC0C1 \uC9C0\uD0A8\uB2E4]";
var CORE_OUTSIDE_HEADING = "[\uD655\uC815 \uADDC\uCE59 \u2014 \uC8FC\uC81C \uBC16, \uC804\uBB38\uC740 nunchi_list(ids)\uB85C \uC870\uD68C. \uD56D\uC0C1 \uC9C0\uD0A8\uB2E4]";
var TOPIC_LIST_MAX = 20;
var TOPIC_CLEARED = "[nunchi] \uD604\uC7AC \uC8FC\uC81C \uC5C6\uC74C \u2014 \uC774\uC804\uC5D0 \uC8FC\uC785\uB41C \uC8FC\uC81C \uBE14\uB85D\uC740 \uBB34\uD6A8";
var RECOMMEND_OFF = "[nunchi] \uAD8C\uC7A5 \uC9C8\uBB38 \uAEBC\uC9D0 \u2014 \uC8FC\uC81C\uAC00 \uBC14\uB00C\uC5B4\uB3C4 \uB2E4\uC2DC \uBB3B\uC9C0 \uC54A\uB294\uB2E4";
var UNATTENDED = "\uC0AC\uC6A9\uC790\uAC00 \uC9C0\uCF1C\uBCF4\uC9C0 \uC54A\uB294 \uC2E4\uD589\uC774\uBA74 ask\uB97C \uBD80\uB974\uC9C0 \uC54A\uACE0 1\uBC88 \uAE30\uC874 \uC8FC\uC81C\uB97C nunchi_topic(set)\uC73C\uB85C \uC801\uC6A9\uD55C \uB4A4 \uBCF4\uACE0\uC5D0 \uC801\uB294\uB2E4. \uAE30\uC874 \uD6C4\uBCF4\uAC00 \uC5C6\uC73C\uBA74 \uC8FC\uC81C \uC5C6\uC774 \uC9C4\uD589\uD55C\uB2E4.";
function sessionIdLine(sid) {
  return `[nunchi] \uC774 \uC138\uC158 id: ${sid} \u2014 nunchi_topic\xB7nunchi_record\xB7nunchi_update\xB7nunchi_search \uD638\uCD9C \uC2DC session_id\uB85C \uB118\uAE34\uB2E4`;
}
function formatTopicList(topics, max = TOPIC_LIST_MAX) {
  const lines = [];
  if (topics.length) {
    lines.push("[nunchi] \uC8FC\uC81C \uBAA9\uB85D:");
    const shown = topics.slice(0, max);
    for (const t of shown)
      lines.push(t.description ? `- ${t.name} \u2014 ${t.description}` : `- ${t.name}`);
    if (topics.length > shown.length)
      lines.push(`- \uC678 ${topics.length - shown.length}\uAC1C \u2014 \uC804\uCCB4\uB294 nunchi_topic(list)`);
  }
  lines.push("[nunchi] \uC8FC\uC81C\uB294 \uAD8C\uC7A5 \uBE14\uB85D\uC774 \uB098\uC624\uBA74 nunchi_topic(ask)\uB85C \uC0AC\uC6A9\uC790\uC5D0\uAC8C \uBB3C\uC5B4 \uC801\uC6A9\uD55C\uB2E4. \uC791\uC5C5 \uC8FC\uC81C\uAC00 \uD06C\uAC8C \uBC14\uB00C\uBA74 nunchi_topic(list)\uC5D0\uC11C \uD6C4\uBCF4\uB97C \uACE8\uB77C \uAC19\uC740 \uBC29\uC2DD\uC73C\uB85C \uB2E4\uC2DC \uBB3B\uB294\uB2E4. \uC0AC\uC6A9\uC790\uAC00 \uACE0\uB974\uAC70\uB098 \uC694\uCCAD\uD558\uC9C0 \uC54A\uC740 \uC8FC\uC81C\uB294 \uC2A4\uC2A4\uB85C \uC801\uC6A9\uD558\uC9C0 \uC54A\uB294\uB2E4(\uC0AC\uC6A9\uC790\uAC00 \uC9C0\uCF1C\uBCF4\uC9C0 \uC54A\uB294 \uC2E4\uD589\uC5D0\uC11C \uAD8C\uC7A5 1\uBC88\uC744 \uC801\uC6A9\uD558\uB294 \uAC83\uC740 \uC608\uC678). \uC0AC\uC6A9\uC790\uAC00 \uC8FC\uC81C \uBCC0\uACBD\uC744 \uC694\uCCAD\uD558\uBA74(`/nunchi:topic`, \uC790\uC5F0\uC5B4) nunchi_topic(set)\uC73C\uB85C \uB530\uB978\uB2E4. \uAE30\uB85D\uD560 \uB54C \uB9DE\uB294 \uC8FC\uC81C\uB97C nunchi_record\uC758 topics\uB85C \uD0DC\uADF8\uD55C\uB2E4.");
  return lines.join(`
`);
}
function formatRecommendBlock(sid, topics) {
  const n = topics.length;
  const lines = n ? [
    `[nunchi] \uAD8C\uC7A5 \uC8FC\uC81C (\uAE30\uC874 ${n}\uAC1C):`,
    ...topics.map((t, i) => `${i + 1}. ${t.name}${t.description ? ` \u2014 ${t.description}` : ""} (\uADFC\uAC70: ${t.reasons.join(", ")})`)
  ] : ["[nunchi] \uAD8C\uC7A5 \uC8FC\uC81C: \uB9DE\uB294 \uAE30\uC874 \uC8FC\uC81C\uAC00 \uC5C6\uB2E4"];
  const args = [`session_id: "${sid}"`, ...n ? ["names: [\uC704 \uC8FC\uC81C \uC774\uB984]"] : [], ...n < 3 ? ["proposals: [{name, description}]"] : []];
  lines.push(`\uC791\uC5C5\uC744 \uC2DC\uC791\uD558\uAE30 \uC804\uC5D0 nunchi_topic(action: "ask", ${args.join(", ")})\uB97C \uD638\uCD9C\uD55C\uB2E4.${n < 3 ? "" : " proposals \uC5C6\uC774 \uD638\uCD9C\uD55C\uB2E4."}`);
  if (n < 3)
    lines.push(`proposals\uC5D0\uB294 \uC774 \uC694\uCCAD\uC5D0 \uB9DE\uB294 \uC0C8 \uC8FC\uC81C\uB97C ${["1\u20133", "1\u20132", "1"][n]}\uAC1C \uB123\uB294\uB2E4(\uAE30\uC874 \uC8FC\uC81C\uC640 \uACB9\uCE58\uC9C0 \uC54A\uAC8C).`);
  lines.push("\uB3C4\uAD6C\uAC00 \uC0AC\uC6A9\uC790\uC5D0\uAC8C \uC9C1\uC811 \uBB3B\uACE0 \uACE0\uB978 \uC8FC\uC81C\uB97C \uC801\uC6A9\uD55C\uB2E4. \uADF8 \uB4A4\uC758 \uCC98\uB9AC\uB294 \uB3C4\uAD6C \uC751\uB2F5\uC744 \uB530\uB978\uB2E4.", UNATTENDED, "\uC774\uD6C4 \uC791\uC5C5 \uC8FC\uC81C\uAC00 \uD06C\uAC8C \uBC14\uB00C\uBA74 nunchi_topic(list)\uC5D0\uC11C \uD6C4\uBCF4\uB97C \uACE8\uB77C \uAC19\uC740 \uBC29\uC2DD\uC73C\uB85C \uB2E4\uC2DC \uD638\uCD9C\uD55C\uB2E4.");
  return lines.join(`
`);
}
var CHANGED_LINE = "[nunchi] \uC8FC\uC81C \uC815\uBCF4\uAC00 \uAC31\uC2E0\uB428";
var AREA_HEADING = "\uC8FC\uC81C \uD575\uC2EC \uC601\uC5ED(\uC8FC\uC81C \uC2E0\uB8B0\uB3C4\uC21C, \uC804\uBB38\uC740 nunchi_list(ids)\uB85C \uC870\uD68C):";
var MULTI_HEADING = "[nunchi] \uC801\uC6A9 \uC911\uC778 \uC8FC\uC81C (\uB113\uC740 \uAC83 \u2192 \uC881\uC740 \uAC83. \uADDC\uCE59\uC774 \uCDA9\uB3CC\uD558\uBA74 \uC881\uC740 \uC8FC\uC81C\uB97C \uB530\uB978\uB2E4):";
var nameOf = (t) => `${t.name}${t.isDefault ? " (\uAE30\uBCF8)" : ""}`;
function formatTopicBlock(t, changed = false, maxAreas = Infinity) {
  const lines = [];
  if (changed)
    lines.push(CHANGED_LINE);
  lines.push(`[nunchi] \uD604\uC7AC \uC8FC\uC81C: ${nameOf(t)}${t.description ? ` \u2014 ${t.description}` : ""}`);
  if (t.folders.length)
    lines.push(`\uCC38\uC870 \uD3F4\uB354: ${t.folders.join(", ")}`);
  if (t.areas.length) {
    lines.push(AREA_HEADING);
    const shown = t.areas.slice(0, maxAreas);
    for (const a of shown)
      lines.push(`- #${a.id} ${a.area}`);
    if (t.areas.length > shown.length)
      lines.push(`- \uC678 ${t.areas.length - shown.length}\uAC1C`);
  }
  return lines.join(`
`);
}
function fitTopicBlock(t, budget, changed = false) {
  let n = t.areas.length;
  let block = formatTopicBlock(t, changed, n);
  while (n > 0 && block.length > budget)
    block = formatTopicBlock(t, changed, --n);
  return block;
}
function formatTopicsBlock(topics, changed = false, budget = Infinity) {
  if (!topics.length)
    return TOPIC_CLEARED;
  if (topics.length === 1 && topics[0].parentId == null)
    return fitTopicBlock(topics[0], budget, changed);
  const ids = new Set(topics.map((t) => t.id));
  const tree = [];
  const visit = (pid) => topics.filter((t) => (t.parentId != null && ids.has(t.parentId) ? t.parentId : null) === pid).forEach((t) => {
    tree.push(t);
    visit(t.id);
  });
  visit(null);
  const seen = new Set;
  const areas = [];
  for (const t of [...topics].sort((a, b) => (b.depth ?? 1) - (a.depth ?? 1)))
    for (const a of t.areas)
      if (!seen.has(a.id)) {
        seen.add(a.id);
        areas.push(`- #${a.id} ${a.area} (${t.name})`);
      }
  const broad = topics.map((t) => t.id);
  const render = (n, noDesc, noFolders) => {
    const cut = (k) => new Set(broad.slice(0, k));
    const [d, f] = [cut(noDesc), cut(noFolders)];
    const lines = changed ? [CHANGED_LINE, MULTI_HEADING] : [MULTI_HEADING];
    for (const t of tree) {
      const desc = t.description && !d.has(t.id) ? ` \u2014 ${t.description}` : "";
      const folders = t.folders.length && !f.has(t.id) ? ` \xB7 \uCC38\uC870 \uD3F4\uB354: ${t.folders.join(", ")}` : "";
      lines.push(`${"  ".repeat(Math.max(0, (t.depth ?? 1) - 1))}- ${nameOf(t)}${desc}${folders}`);
    }
    if (areas.length) {
      lines.push(AREA_HEADING, ...areas.slice(0, n));
      if (areas.length > n)
        lines.push(`- \uC678 ${areas.length - n}\uAC1C`);
    }
    return lines.join(`
`);
  };
  let [n, d, f] = [Math.min(areas.length, TOPIC_AREA_MAX), 0, 0];
  let block = render(n, d, f);
  while (block.length > budget && n > 0)
    block = render(--n, d, f);
  while (block.length > budget && d < broad.length)
    block = render(n, ++d, f);
  while (block.length > budget && f < broad.length)
    block = render(n, d, ++f);
  return block;
}
function formatCoreBlock(core, memberIds) {
  if (!core.length)
    return "";
  if (memberIds === null)
    return `${CORE_HEADING}
${formatMemoryEntries(core)}`;
  const ids = new Set(memberIds);
  const inside = core.filter((r) => ids.has(r.id));
  const outside = core.filter((r) => !ids.has(r.id));
  const blocks = [];
  if (inside.length)
    blocks.push(`${CORE_HEADING}
${formatMemoryEntries(inside)}`);
  if (outside.length)
    blocks.push(`${CORE_OUTSIDE_HEADING}
${outside.map((r) => `- #${r.id} \xB7 ${r.area}`).join(`
`)}`);
  return blocks.join(`

`);
}

// hooks/post-tool-use.ts
var COMMIT_NOTICE = [
  "[nunchi] \uCEE4\uBC0B\xB7\uD478\uC2DC \uBA85\uB839\uC774 \uC2E4\uD589\uB428 \u2014 \uC774 \uD504\uB85C\uC81D\uD2B8\uB294 \uC791\uC5C5\uC744 \uB9C8\uBB34\uB9AC\uD558\uB294 \uC751\uB2F5 \uC548\uC5D0\uC11C \uAE30\uB85D\uAE4C\uC9C0 \uB0A8\uAE34\uB2E4. " + "\uD560 \uC77C\uC774 \uB0A8\uC558\uC73C\uBA74 \uADF8 \uC77C\uC744 \uB9C8\uCE5C \uB4A4, \uB9C8\uC9C0\uB9C9 \uB2F5\uC744 \uC4F0\uAE30 \uC804\uC5D0 \uC544\uB798\uC5D0\uC11C \uD574\uB2F9\uD558\uB294 \uAC83\uB9CC \uD55C\uB2E4 (\uC774\uBBF8 \uD55C \uAC83\uC740 \uBC18\uBCF5\uD558\uC9C0 \uC54A\uB294\uB2E4).",
  "- \uC644\uACB0\uB41C \uC791\uC5C5(\uC55E \uC751\uB2F5\uC5D0\uC11C \uB05D\uB0B8 \uAC83 \uD3EC\uD568, \uB2E8\uC21C \uCEE4\uBC0B\xB7\uD478\uC2DC\uB294 \uC81C\uC678): nunchi_search\uB85C \uC720\uC0AC task \uD56D\uBAA9\uC744 \uCC3E\uC544 nunchi_update(edit \uC808\uCC28 \uAD50\uC815 / confirm \uC7AC\uD655\uC778), \uC5C6\uC73C\uBA74 nunchi_record(section: task)",
  "- \uD310\uB2E8\uC774 \uC2E4\uC81C \uACB0\uACFC\uC640 \uC5B4\uAE0B\uB09C \uC77C\xB7\uC0AC\uC6A9\uC790\uAC00 \uC88B\uB2E4\uACE0 \uD55C \uBC29\uC2DD\xB7\uD658\uACBD \uD2B9\uC774\uC0AC\uD56D: nunchi_record(\uC2E0\uADDC) \uB610\uB294 nunchi_update(confirm). \uC758\uC2EC\uB9CC \uB4E4\uC5C8\uC73C\uBA74 nunchi_record(section: observe)",
  "- \uC790\uB3D9 \uC8FC\uC785\uB41C \uBCF4\uC815 \uD56D\uBAA9 \uC911 \uC2E4\uC81C\uB85C \uC801\uC6A9\uD55C \uAC83: nunchi_update(confirm\xB7edit\xB7reverse)"
].join(`
`);
var input = await readStdinJson();
var projectDir = hookProjectDir(input);
var sid = input.session_id;
if (!sid)
  process.exit(0);
var out = [];
try {
  const cfg = loadConfig(projectDir);
  if (cfg["check-on-commit"] && !input.agent_id && isCommit(input.tool_name, input.tool_input)) {
    try {
      const dir = join3(tmpdir(), "nunchi");
      mkdirSync3(dir, { recursive: true });
      writeFileSync3(join3(dir, `${sid.replace(/[^\w-]/g, "")}.noticed`), "", { flag: "wx" });
      out.push(COMMIT_NOTICE);
    } catch {}
  }
  const docDir = resolveDocDir(projectDir, cfg);
  const state = readSessionState(docDir, sid);
  const act = input.tool_input?.action;
  if (state && input.agent_id && String(input.tool_name ?? "").endsWith("nunchi_topic") && (act === undefined || act === "set" || act === "clear")) {
    writeDelivered(docDir, sid, input.agent_id, state.rev);
    writeDelivered(docDir, sid, null, 0);
    process.exit(0);
  }
  if (state && state.rev !== readDelivered(docDir, sid, input.agent_id)) {
    out.push(formatTopicsBlock(state.topics ?? (state.topic ? [state.topic] : []), true).slice(0, 8000));
    writeDelivered(docDir, sid, input.agent_id, state.rev);
  }
} catch {}
if (out.length)
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: out.join(`

`) } }));
process.exit(0);
