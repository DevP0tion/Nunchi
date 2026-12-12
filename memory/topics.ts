// nunchi 주제·작업공간·세션 저장소 (Bun)
// events 저널 밖의 조직 정보 — replay(rebuildDerived)는 이 테이블을 건드리지 않는다.
// FK·CASCADE를 쓰지 않는다: replay가 memory를 비울 때 소속 행이 지워지면 안 된다.
// store.ts와 순환 import — 상대 모듈의 바인딩은 함수 안에서만 쓴다.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { inWorkspace } from "./paths.ts";
import { isCore, type MemoryEntry } from "./store.ts";
import { similarNames, stem, words } from "./tokens.ts";

export const SESSION_TTL_HOURS = 24;
/** 주제 핵심 영역 상한: 태그된 기억(observe·코어 제외)을 주제 신뢰도순으로 최대 30개 */
export const TOPIC_AREA_MAX = 30;
/** 주제 계층 깊이 상한 (최상위 = 1단계) */
export const TOPIC_DEPTH_MAX = 5;
// 권장 주제 점수 — 이름 어절 일치(한 번), 설명 어절 일치(한 번), 관련 기억 태그(건당), 작업 디렉터리가 참조 폴더 안
const RECOMMEND_NAME = 3;
const RECOMMEND_DESC = 1;
const RECOMMEND_HIT = 2;
const RECOMMEND_FOLDER = 2;
/** 이 점수 미만은 버린다 — 설명의 단어 하나만으로는 권장하지 않는다 */
const RECOMMEND_MIN = 2;
const RECOMMEND_MAX = 3;

export interface Topic {
  id: number;
  name: string;
  description: string;
  folders: string[];
  /** 상위 주제 — null = 최상위 */
  parent_id: number | null;
  /** 1 = 기본 주제 (많아야 하나) */
  is_default: number;
  created_at: string;
  updated_at: string;
}
export interface TopicSummary extends Topic { memberCount: number; depth: number }
export interface TopicMember extends MemoryEntry { topic_confidence: number }
export interface SessionRow {
  session_id: string;
  title: string | null;
  first_prompt: string;
  cwd: string | null;
  /** 대표 주제 (session_topics에서 계산한 값) */
  topic_id: number | null;
  topic_rev: number;
  last_seen: string;
  recommend_off: number;
  recommended: number;
}
export interface TopicArea { id: number; area: string }
/** 활성 주제 — 적용 주제와 기본 주제, 그 상위 전체 */
export interface ActiveTopic { id: number; applied: boolean; depth: number; isDefault: boolean }

const NOW = `strftime('%Y-%m-%d %H:%M:%f','now')`;

export function applyTopicSchema(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (${NOW}),
    updated_at TEXT NOT NULL DEFAULT (${NOW}))`);
  db.run(`CREATE TABLE IF NOT EXISTS topic_folders (
    topic_id INTEGER NOT NULL, path TEXT NOT NULL, PRIMARY KEY (topic_id, path))`);
  db.run(`CREATE TABLE IF NOT EXISTS topic_members (
    topic_id INTEGER NOT NULL, memory_id INTEGER NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (topic_id, memory_id))`);
  // topic_id: 0.14.0의 세션 주제 — session_topics로 옮긴 뒤 더는 읽지 않는다 (SessionRow.topic_id는 대표 주제 계산값)
  db.run(`CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY, title TEXT, first_prompt TEXT NOT NULL DEFAULT '', cwd TEXT,
    topic_id INTEGER, topic_rev INTEGER NOT NULL DEFAULT 0, last_seen TEXT NOT NULL)`);
  db.run(`CREATE TABLE IF NOT EXISTS session_topics (
    session_id TEXT NOT NULL, topic_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session_id, topic_id))`);
  // CREATE TABLE IF NOT EXISTS는 기존 DB에 컬럼을 더하지 않는다 — 없을 때만 ALTER
  const addColumn = (table: string, col: string, ddl: string) => {
    if (!db.query(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(col))
      db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  };
  addColumn("topics", "parent_id", "INTEGER");
  addColumn("topics", "is_default", "INTEGER NOT NULL DEFAULT 0");
  addColumn("sessions", "recommend_off", "INTEGER NOT NULL DEFAULT 0");
  addColumn("sessions", "recommended", "INTEGER NOT NULL DEFAULT 0");
  db.run(`INSERT OR IGNORE INTO session_topics (session_id, topic_id, at)
          SELECT session_id, topic_id, last_seen FROM sessions WHERE topic_id IS NOT NULL`);
  db.run(`UPDATE sessions SET topic_id = NULL WHERE topic_id IS NOT NULL`);
}

/** 세션 표시 이름 — 사용자 지정 제목, 없으면 첫 프롬프트 앞 30자 + 세션 id 앞 4자 */
export function sessionLabel(s: SessionRow): string {
  return s.title ?? `${s.first_prompt.slice(0, 30)} · ${s.session_id.slice(0, 4)}`;
}

/** projectDir: 참조 폴더의 상대 경로를 푸는 기준 (폴더 어긋남·권장의 폴더 신호) */
export function createTopicStore(db: Database, projectDir = process.cwd()) {
  applyTopicSchema(db);
  const q = <T>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as T[];
  const one = <T>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as T | null;
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);

  const folders = (id: number) =>
    q<{ path: string }>(`SELECT path FROM topic_folders WHERE topic_id = ? ORDER BY rowid`, id).map((r) => r.path);
  const withFolders = <T extends Omit<Topic, "folders">>(r: T) => ({ ...r, folders: folders(r.id) });
  const setFolders = (id: number, paths: string[]) => {
    run(`DELETE FROM topic_folders WHERE topic_id = ?`, id);
    for (const p of paths) if (p.trim()) run(`INSERT OR IGNORE INTO topic_folders (topic_id, path) VALUES (?, ?)`, id, p.trim());
  };
  // 대시보드가 그대로 보여주므로 SQLite의 영문 UNIQUE 오류 대신 한국어 메시지를 던진다
  const dupName = <T>(name: string, fn: () => T): T => {
    try { return fn(); } catch (e) {
      if (String(e).includes("UNIQUE")) throw new Error(`이미 있는 주제 이름: ${name.trim()}`);
      throw e;
    }
  };
  // MCP 입력 스키마(이름 60·설명 200)와 같은 상한 — 소켓(대시보드) 경로도 같은 검증을 받는다
  const checkLen = (f: { name?: string; description?: string; folders?: string[] }) => {
    if (f.name !== undefined && f.name.trim().length > 60) throw new Error("주제 이름은 60자 이내");
    if (f.description !== undefined && f.description.length > 200) throw new Error("주제 설명은 200자 이내");
    if (f.folders?.some((p) => p.trim().length > 200)) throw new Error("폴더 경로는 200자 이내");
  };
  const cleanName = (n: string) => {
    const name = n.trim();
    if (!name) throw new Error("주제 이름이 비어 있다");
    return name;
  };
  const topicCols = `id, name, description, parent_id, is_default, created_at, updated_at`;
  const get = (id: number): Topic | null => {
    const r = one<Omit<Topic, "folders">>(`SELECT ${topicCols} FROM topics WHERE id = ?`, id);
    return r ? withFolders(r) : null;
  };
  const rate = (topicId: number, memoryId: number, delta: 1 | -1): number | null =>
    one<{ confidence: number }>(
      `UPDATE topic_members SET confidence = max(1, confidence + ?)
       WHERE topic_id = ? AND memory_id = ? RETURNING confidence`, delta, topicId, memoryId
    )?.confidence ?? null;
  const memberSql = `SELECT m.id, m.section, m.area, m.rule, m.evidence, m.confidence, m.kind, m.updated_at,
      tm.confidence AS topic_confidence
    FROM topic_members tm JOIN memory m ON m.id = tm.memory_id WHERE tm.topic_id = ?
    ORDER BY tm.confidence DESC, m.updated_at DESC`;

  // 계층 계산은 주제 수가 적어 메모리에서 한다. 이름순으로 읽어 같은 깊이의 정렬에도 쓴다
  const parents = () =>
    new Map(q<{ id: number; parent_id: number | null }>(`SELECT id, parent_id FROM topics ORDER BY name`)
      .map((r) => [r.id, r.parent_id]));
  /** 최상위 → id 순의 사슬. 없는 주제는 빈 배열 */
  const chainOf = (id: number, pm = parents()): number[] => {
    const out: number[] = [];
    for (let c: number | null | undefined = id; c != null && pm.has(c) && !out.includes(c); c = pm.get(c)) out.unshift(c);
    return out;
  };
  /** id를 뿌리로 한 하위 트리의 단계 수 (자신 = 1) */
  const height = (id: number, pm: Map<number, number | null>): number =>
    1 + Math.max(0, ...[...pm].filter(([, p]) => p === id).map(([c]) => height(c, pm)));
  // 순환·깊이는 store가 검증한다 — 대시보드와 MCP가 같은 검사를 받는다
  const checkParent = (id: number | null, parentId: number | null) => {
    if (parentId === null) return;
    const pm = parents();
    if (!pm.has(parentId)) throw new Error(`상위 주제 #${parentId} 없음`);
    const up = chainOf(parentId, pm);
    if (id !== null && up.includes(id)) throw new Error("순환 — 자기 자신이나 하위 주제를 상위로 지정할 수 없다");
    if (up.length + (id === null ? 1 : height(id, pm)) > TOPIC_DEPTH_MAX)
      throw new Error(`주제 깊이는 ${TOPIC_DEPTH_MAX}단계까지`);
  };
  // 기본 주제는 많아야 하나 — 지정하면 같은 트랜잭션에서 나머지를 내린다. undefined = 유지
  const setDefault = (id: number, on: boolean | undefined) => {
    if (on === undefined) return;
    if (on) run(`UPDATE topics SET is_default = 0 WHERE is_default = 1 AND id != ?`, id);
    run(`UPDATE topics SET is_default = ? WHERE id = ?`, on ? 1 : 0, id);
  };
  const defaultTopic = (): number | null =>
    one<{ id: number }>(`SELECT id FROM topics WHERE is_default = 1 ORDER BY id LIMIT 1`)?.id ?? null;

  const row = (id: string) => one<SessionRow>(`SELECT * FROM sessions WHERE session_id = ?`, id);
  /** 적용 주제 — 적용한 순서 */
  const applied = (sessionId: string) =>
    q<{ topic_id: number }>(`SELECT topic_id FROM session_topics WHERE session_id = ? ORDER BY at, rowid`, sessionId)
      .map((r) => r.topic_id);
  /** 대표 주제: 적용 주제 중 가장 깊은 것, 같으면 가장 늦게 적용된 것. 기본 주제는 적용 주제가 아니므로 되지 않는다 */
  const primary = (sessionId: string): number | null => {
    const pm = parents();
    let best: number | null = null;
    let depth = 1;
    for (const t of applied(sessionId)) {
      const d = chainOf(t, pm).length;
      if (d >= depth) [best, depth] = [t, d];
    }
    return best;
  };
  const withPrimary = (r: SessionRow): SessionRow => ({ ...r, topic_id: primary(r.session_id) });
  /** 적용 주제와 기본 주제, 그 상위 전체 — 넓은 것 → 좁은 것(깊이, 같으면 이름순). 기본 주제는 저장하지 않고 여기서 더한다 */
  const active = (sessionId: string): ActiveTopic[] => {
    const pm = parents();
    const rank = new Map([...pm.keys()].map((id, i) => [id, i]));
    const mine = new Set(applied(sessionId));
    const def = defaultTopic();
    const ids = new Set([...mine, ...(def === null ? [] : [def])].flatMap((t) => chainOf(t, pm)));
    return [...ids]
      .map((id) => ({ id, applied: mine.has(id), depth: chainOf(id, pm).length, isDefault: id === def }))
      .sort((a, b) => a.depth - b.depth || rank.get(a.id)! - rank.get(b.id)!);
  };
  /** 세션의 적용 주제 바꾸기 — replace(빈 배열이면 전부 해제)·add·remove. 세션 행이 없으면 만든다 */
  const applyTopics = (sessionId: string, ids: number[], mode: "replace" | "add" | "remove"): void =>
    db.transaction(() => {
      for (const t of ids) if (!get(t)) throw new Error(`주제 #${t} 없음`);
      run(`INSERT INTO sessions (session_id, last_seen) VALUES (?, ${NOW}) ON CONFLICT(session_id) DO NOTHING`, sessionId);
      if (mode === "replace") run(`DELETE FROM session_topics WHERE session_id = ?`, sessionId);
      for (const t of ids)
        if (mode === "remove") run(`DELETE FROM session_topics WHERE session_id = ? AND topic_id = ?`, sessionId, t);
        else run(`INSERT OR IGNORE INTO session_topics (session_id, topic_id, at) VALUES (?, ?, ${NOW})`, sessionId, t);
    })();

  return {
    create(t: { name: string; description?: string; folders?: string[]; parentId?: number | null; isDefault?: boolean }): number {
      checkLen(t);
      return dupName(t.name, () => db.transaction(() => {
        checkParent(null, t.parentId ?? null);
        const id = (one<{ id: number }>(
          `INSERT INTO topics (name, description, parent_id) VALUES (?, ?, ?) RETURNING id`,
          cleanName(t.name), t.description ?? "", t.parentId ?? null
        ))!.id;
        setFolders(id, t.folders ?? []);
        setDefault(id, t.isDefault);
        return id;
      })());
    },
    /** parentId·isDefault: undefined = 유지, parentId null = 최상위 */
    update(
      id: number,
      f: { name?: string; description?: string; folders?: string[]; parentId?: number | null; isDefault?: boolean }
    ): boolean {
      checkLen(f);
      return dupName(f.name ?? "", () => db.transaction(() => {
        const cur = get(id);
        if (!cur) return false;
        if (f.parentId !== undefined) checkParent(id, f.parentId);
        run(`UPDATE topics SET name = ?, description = ?, parent_id = ?, updated_at = ${NOW} WHERE id = ?`,
          f.name !== undefined ? cleanName(f.name) : cur.name, f.description ?? cur.description,
          f.parentId !== undefined ? f.parentId : cur.parent_id, id);
        if (f.folders) setFolders(id, f.folders);
        setDefault(id, f.isDefault);
        return true;
      })());
    },
    /** 태그·폴더·적용 행 삭제 + 하위 주제를 삭제된 주제의 상위에 다시 연결. 기억·하위 주제는 지우지 않는다.
     *  그 주제를 적용했던 session_id 반환 (topic_rev +1) */
    remove(id: number): string[] {
      return db.transaction(() => {
        const ids = q<{ session_id: string }>(`SELECT session_id FROM session_topics WHERE topic_id = ?`, id)
          .map((r) => r.session_id);
        run(`UPDATE sessions SET topic_rev = topic_rev + 1
             WHERE session_id IN (SELECT session_id FROM session_topics WHERE topic_id = ?)`, id);
        run(`UPDATE topics SET parent_id = (SELECT parent_id FROM topics WHERE id = ?) WHERE parent_id = ?`, id, id);
        run(`DELETE FROM session_topics WHERE topic_id = ?`, id);
        run(`DELETE FROM topic_members WHERE topic_id = ?`, id);
        run(`DELETE FROM topic_folders WHERE topic_id = ?`, id);
        run(`DELETE FROM topics WHERE id = ?`, id);
        return ids;
      })();
    },
    checkLen, // 서버가 폴더 어긋남 검사보다 먼저 부른다
    get,
    byName(name: string): Topic | null {
      const r = one<Omit<Topic, "folders">>(`SELECT ${topicCols} FROM topics WHERE name = ?`, name.trim());
      return r ? withFolders(r) : null;
    },
    /** 계층 순서 — 상위 바로 뒤에 하위, 같은 층은 이름순 */
    list(): TopicSummary[] {
      const rows = q<Omit<Topic, "folders"> & { memberCount: number }>(
        `SELECT ${topicCols}, (SELECT count(*) FROM topic_members WHERE topic_id = topics.id) AS memberCount
         FROM topics ORDER BY name`
      );
      const ids = new Set(rows.map((r) => r.id));
      const out: TopicSummary[] = [];
      const walk = (parent: number | null, depth: number) => {
        for (const r of rows) {
          // 상위가 사라진 주제는 최상위로 보인다 — 목록에서 빠지지 않게
          const p = r.parent_id !== null && ids.has(r.parent_id) ? r.parent_id : null;
          if (p !== parent) continue;
          out.push({ ...withFolders(r), depth });
          walk(r.id, depth + 1);
        }
      };
      walk(null, 1);
      return out;
    },
    defaultTopic,
    chain: (id: number): number[] => chainOf(id),
    children(id: number): Topic[] {
      return q<Omit<Topic, "folders">>(`SELECT ${topicCols} FROM topics WHERE parent_id = ? ORDER BY name`, id).map(withFolders);
    },
    /** 저장하려는 주제의 폴더 어긋남 — 계산만 한다(막는 것은 서버). missing: 디스크에 없는 폴더,
     *  outside: 상위 사슬에서 처음 만나는 폴더 있는 상위 주제(against)의 폴더 밖인 폴더 */
    folderIssues(t: { id?: number; parentId: number | null; folders: string[] }): {
      missing: string[]; outside: string[]; against: string | null;
    } {
      const paths = t.folders.map((p) => p.trim()).filter(Boolean);
      const up = t.parentId === null ? [] : chainOf(t.parentId).reverse();
      const anc = up.map(get).find((x) => x?.folders.length) ?? null;
      return {
        missing: paths.filter((p) => !existsSync(resolve(projectDir, p))),
        outside: anc ? paths.filter((p) => !inWorkspace(projectDir, anc.folders, p)) : [],
        against: anc?.name ?? null,
      };
    },
    /** 첫 작업 요청의 기존 주제 후보 — 프롬프트 어절(tokens), 정밀 검색 상위 기억(hitIds)의 태그, 작업 디렉터리(cwd).
     *  exclude(이미 활성인 주제)는 빼고, 상위·하위가 함께 걸리면 하위만, 점수순 최대 3개 */
    recommend(p: { tokens: string[]; cwd: string | null; hitIds: number[]; exclude?: number[] }): {
      id: number; name: string; description: string; score: number; reasons: string[];
    }[] {
      const prompt = new Set(p.tokens.map((w) => stem(w).toLowerCase()));
      const matches = (s: string) => [...words(s)].some((w) => prompt.has(w));
      const exclude = new Set(p.exclude ?? []);
      const tagged = new Map(p.hitIds.length ? q<{ topic_id: number; n: number }>(
        `SELECT topic_id, count(*) AS n FROM topic_members
         WHERE memory_id IN (${p.hitIds.map(() => "?").join(", ")}) GROUP BY topic_id`, ...p.hitIds
      ).map((r) => [r.topic_id, r.n]) : []);
      const found = q<Omit<Topic, "folders">>(`SELECT ${topicCols} FROM topics ORDER BY name`).map(withFolders)
        .filter((t) => !exclude.has(t.id))
        .map((t) => {
          const reasons: string[] = [];
          let score = 0;
          if (matches(t.name)) { score += RECOMMEND_NAME; reasons.push("이름 일치"); }
          if (matches(t.description)) { score += RECOMMEND_DESC; reasons.push("설명 일치"); }
          const n = tagged.get(t.id) ?? 0;
          if (n) { score += n * RECOMMEND_HIT; reasons.push(`관련 기억 ${n}건`); }
          if (p.cwd && t.folders.length && inWorkspace(projectDir, t.folders, p.cwd)) {
            score += RECOMMEND_FOLDER;
            reasons.push("참조 폴더");
          }
          return { id: t.id, name: t.name, description: t.description, score, reasons };
        })
        .filter((c) => c.score >= RECOMMEND_MIN);
      // 상위는 상속으로 따라오므로 하위만 남긴다
      const pm = parents();
      const ancestors = new Set(found.flatMap((c) => chainOf(c.id, pm).slice(0, -1)));
      // 이름순으로 읽었고 sort는 안정 정렬이다 — 같은 점수는 이름순
      return found.filter((c) => !ancestors.has(c.id)).sort((a, b) => b.score - a.score).slice(0, RECOMMEND_MAX);
    },
    /** 비슷한 기존 주제 이름 (판정은 tokens.ts의 similarNames) */
    similarNames: (name: string, max = 5): string[] =>
      similarNames(name, q<{ name: string }>(`SELECT name FROM topics ORDER BY name`).map((r) => r.name), max),
    /** 초기 주제 신뢰도 = 기억의 전체 신뢰도. 이미 소속이면 건너뛰고 추가 건수를 반환 */
    link(topicId: number, memoryIds: number[]): number {
      return db.transaction(() => {
        if (!get(topicId)) throw new Error(`주제 #${topicId} 없음`);
        let added = 0;
        for (const m of memoryIds) {
          const mem = one<{ confidence: number }>(`SELECT confidence FROM memory WHERE id = ?`, m);
          if (!mem) throw new Error(`기억 #${m} 없음`);
          added += run(`INSERT OR IGNORE INTO topic_members (topic_id, memory_id, confidence) VALUES (?, ?, ?)`,
            topicId, m, mem.confidence).changes;
        }
        return added;
      })();
    },
    unlink(topicId: number, memoryIds: number[]): number {
      return db.transaction(() =>
        memoryIds.reduce((n, m) => n + run(`DELETE FROM topic_members WHERE topic_id = ? AND memory_id = ?`, topicId, m).changes, 0)
      )();
    },
    rate,
    members(topicId: number): TopicMember[] {
      return q<TopicMember>(memberSql, topicId);
    },
    memberIds(topicId: number): number[] {
      return q<{ memory_id: number }>(`SELECT memory_id FROM topic_members WHERE topic_id = ?`, topicId).map((r) => r.memory_id);
    },
    /** 주제 핵심 영역: 태그된 기억 전부(observe·코어 제외)를 주제 신뢰도순으로 최대 30개 */
    areas(topicId: number): TopicArea[] {
      return q<TopicMember>(memberSql, topicId)
        .filter((m) => m.section !== "observe" && !isCore(m))
        .slice(0, TOPIC_AREA_MAX)
        .map((m) => ({ id: m.id, area: m.area }));
    },
    topicsOf(memoryId: number): number[] {
      return q<{ topic_id: number }>(`SELECT topic_id FROM topic_members WHERE memory_id = ?`, memoryId).map((r) => r.topic_id);
    },
    /** upsert + last_seen 갱신 — 행이 새로 생겼으면 true. title은 값이 올 때만, first_prompt는 비어 있을 때만 채운다 */
    registerSession(p: { sessionId: string; title?: string | null; cwd?: string | null; prompt?: string }): boolean {
      const created = !row(p.sessionId);
      run(`INSERT INTO sessions (session_id, title, first_prompt, cwd, last_seen) VALUES (?, ?, ?, ?, ${NOW})
           ON CONFLICT(session_id) DO UPDATE SET
             title = COALESCE(excluded.title, title),
             first_prompt = CASE WHEN first_prompt = '' THEN excluded.first_prompt ELSE first_prompt END,
             cwd = COALESCE(excluded.cwd, cwd),
             last_seen = excluded.last_seen`,
        p.sessionId, p.title || null, p.prompt ?? "", p.cwd || null);
      return created;
    },
    endSession(sessionId: string): void {
      run(`DELETE FROM session_topics WHERE session_id = ?`, sessionId);
      run(`DELETE FROM sessions WHERE session_id = ?`, sessionId);
    },
    applyTopics,
    /** 그 주제 하나로 교체, null이면 전부 해제 (applyTopics replace의 기존 이름) */
    setSessionTopic(sessionId: string, topicId: number | null): void {
      applyTopics(sessionId, topicId === null ? [] : [topicId], "replace");
    },
    activeTopics: active,
    primaryTopic: primary,
    /** 활성 주제 전체의 태그 기억 합집합 */
    activeMemberIds(sessionId: string): number[] {
      const ids = active(sessionId).map((t) => t.id);
      if (!ids.length) return [];
      return q<{ memory_id: number }>(
        `SELECT DISTINCT memory_id FROM topic_members WHERE topic_id IN (${ids.map(() => "?").join(", ")})`, ...ids
      ).map((r) => r.memory_id);
    },
    bumpRev(sessionId: string): number {
      return one<{ topic_rev: number }>(
        `UPDATE sessions SET topic_rev = topic_rev + 1 WHERE session_id = ? RETURNING topic_rev`, sessionId
      )?.topic_rev ?? 0;
    },
    session(id: string): SessionRow | null {
      const r = row(id);
      return r && withPrimary(r);
    },
    sessions(): SessionRow[] {
      return q<SessionRow>(`SELECT * FROM sessions ORDER BY last_seen DESC`).map(withPrimary);
    },
    setRecommendOff(sessionId: string, off: boolean): void {
      run(`UPDATE sessions SET recommend_off = ? WHERE session_id = ?`, off ? 1 : 0, sessionId);
    },
    /** 이 세션에 권장 블록을 냈다고 표시 — 이번에 처음 켰으면 true */
    markRecommended(sessionId: string): boolean {
      return run(`UPDATE sessions SET recommended = 1 WHERE session_id = ? AND recommended = 0`, sessionId).changes > 0;
    },
    /** last_seen이 24시간을 넘은 세션 삭제 — 삭제된 id 반환 */
    expireSessions(now: Date = new Date()): string[] {
      const cutoff = new Date(now.getTime() - SESSION_TTL_HOURS * 3600_000)
        .toISOString().replace("T", " ").replace("Z", "");
      const ids = q<{ session_id: string }>(`SELECT session_id FROM sessions WHERE last_seen < ?`, cutoff)
        .map((r) => r.session_id);
      run(`DELETE FROM session_topics WHERE session_id IN (SELECT session_id FROM sessions WHERE last_seen < ?)`, cutoff);
      run(`DELETE FROM sessions WHERE last_seen < ?`, cutoff);
      return ids;
    },
    /** 활성 주제 중 그 기억에 태그로 붙은 모든 주제의 신뢰도 +1 — 하나라도 올렸으면 true */
    confirmInTopic(sessionId: string, memoryId: number): boolean {
      let hit = false;
      for (const t of active(sessionId)) if (rate(t.id, memoryId, 1) !== null) hit = true;
      return hit;
    },
  };
}

export type TopicStore = ReturnType<typeof createTopicStore>;
