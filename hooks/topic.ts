// 주제 관련 훅 공용 렌더링 — SessionStart·SubagentStart·UserPromptSubmit·PostToolUse와
// MCP(nunchi_topic set 결과)가 같은 문구를 쓴다. bun:sqlite·socket.io를 import하지 않는다.
import { formatMemoryEntries, type MemoryEntryLite } from "./config.ts";
import { TOPIC_AREA_MAX, type TopicState } from "../memory/session-state.ts";

const CORE_HEADING = "[확정 규칙 — '재발 방지'·'권장(방법)' 신뢰도 높음(3+). 항상 지킨다]";
const CORE_OUTSIDE_HEADING = "[확정 규칙 — 주제 밖, 전문은 nunchi_list(ids)로 조회. 항상 지킨다]";
export const TOPIC_LIST_MAX = 20;

export const TOPIC_CLEARED = "[nunchi] 현재 주제 없음 — 이전에 주입된 주제 블록은 무효";
export const RECOMMEND_OFF = "[nunchi] 권장 질문 꺼짐 — 주제가 바뀌어도 다시 묻지 않는다";
const UNATTENDED =
  "사용자가 지켜보지 않는 실행이면 ask를 부르지 않고 1번 기존 주제를 nunchi_topic(set)으로 적용한 뒤 보고에 적는다. 기존 후보가 없으면 주제 없이 진행한다.";

export function sessionIdLine(sid: string): string {
  return `[nunchi] 이 세션 id: ${sid} — nunchi_topic·nunchi_record·nunchi_update·nunchi_search 호출 시 session_id로 넘긴다`;
}

/** 주제 목록(최대 max개, 넘치면 "외 N개") + 규약 1줄. 목록이 비어도 규약은 낸다 (사용자 요청 시 주제를 만들 수 있다) */
export function formatTopicList(topics: { name: string; description: string }[], max = TOPIC_LIST_MAX): string {
  const lines: string[] = [];
  if (topics.length) {
    lines.push("[nunchi] 주제 목록:");
    const shown = topics.slice(0, max);
    for (const t of shown) lines.push(t.description ? `- ${t.name} — ${t.description}` : `- ${t.name}`);
    if (topics.length > shown.length) lines.push(`- 외 ${topics.length - shown.length}개 — 전체는 nunchi_topic(list)`);
  }
  lines.push(
    "[nunchi] 주제는 권장 블록이 나오면 nunchi_topic(ask)로 사용자에게 물어 적용한다. 작업 주제가 크게 바뀌면 nunchi_topic(list)에서 후보를 골라 같은 방식으로 다시 묻는다. 사용자가 고르거나 요청하지 않은 주제는 스스로 적용하지 않는다(사용자가 지켜보지 않는 실행에서 권장 1번을 적용하는 것은 예외). 사용자가 주제 변경을 요청하면(`/nunchi:topic`, 자연어) nunchi_topic(set)으로 따른다. 기록할 때 맞는 주제를 nunchi_record의 topics로 태그한다."
  );
  return lines.join("\n");
}

/** 권장 블록 (스펙 4.5) — 첫 작업 요청의 UserPromptSubmit. 선택지는 합쳐서 3개라 기존 후보가 3개 미만이면 새 주제로 채우게 한다 */
export function formatRecommendBlock(
  sid: string, topics: { name: string; description: string; reasons: string[] }[]
): string {
  const n = topics.length;
  const lines = n
    ? [
        `[nunchi] 권장 주제 (기존 ${n}개):`,
        ...topics.map((t, i) => `${i + 1}. ${t.name}${t.description ? ` — ${t.description}` : ""} (근거: ${t.reasons.join(", ")})`),
      ]
    : ["[nunchi] 권장 주제: 맞는 기존 주제가 없다"];
  const args = [`session_id: "${sid}"`, ...(n ? ["names: [위 주제 이름]"] : []), ...(n < 3 ? ["proposals: [{name, description}]"] : [])];
  lines.push(`작업을 시작하기 전에 nunchi_topic(action: "ask", ${args.join(", ")})를 호출한다.${n < 3 ? "" : " proposals 없이 호출한다."}`);
  if (n < 3) lines.push(`proposals에는 이 요청에 맞는 새 주제를 ${["1–3", "1–2", "1"][n]}개 넣는다(기존 주제와 겹치지 않게).`);
  lines.push(
    "도구가 사용자에게 직접 묻고 고른 주제를 적용한다. 그 뒤의 처리는 도구 응답을 따른다.",
    UNATTENDED,
    "이후 작업 주제가 크게 바뀌면 nunchi_topic(list)에서 후보를 골라 같은 방식으로 다시 호출한다."
  );
  return lines.join("\n");
}

const CHANGED_LINE = "[nunchi] 주제 정보가 갱신됨";
const AREA_HEADING = "주제 핵심 영역(주제 신뢰도순, 전문은 nunchi_list(ids)로 조회):";
const MULTI_HEADING = "[nunchi] 적용 중인 주제 (넓은 것 → 좁은 것. 규칙이 충돌하면 좁은 주제를 따른다):";
const nameOf = (t: TopicState) => `${t.name}${t.isDefault ? " (기본)" : ""}`;

/** 주제 블록 (set 결과·훅 주입 공통). changed면 변경 안내 줄을 앞에 붙인다. 영역은 maxAreas개까지, 넘치면 "외 N개" */
export function formatTopicBlock(t: TopicState, changed = false, maxAreas = Infinity): string {
  const lines: string[] = [];
  if (changed) lines.push(CHANGED_LINE);
  lines.push(`[nunchi] 현재 주제: ${nameOf(t)}${t.description ? ` — ${t.description}` : ""}`);
  if (t.folders.length) lines.push(`참조 폴더: ${t.folders.join(", ")}`);
  if (t.areas.length) {
    lines.push(AREA_HEADING);
    const shown = t.areas.slice(0, maxAreas);
    for (const a of shown) lines.push(`- #${a.id} ${a.area}`);
    if (t.areas.length > shown.length) lines.push(`- 외 ${t.areas.length - shown.length}개`);
  }
  return lines.join("\n");
}

/** 영역 줄을 줄여 budget 안에 맞춘 주제 블록 — 뒤에 붙는 줄이 하드 슬라이스에 잘리지 않게 한다.
 *  영역을 다 빼도 넘치면(이름·설명·폴더가 긴 비정상) 그대로 반환 — 호출자의 최종 슬라이스가 맡는다 */
export function fitTopicBlock(t: TopicState, budget: number, changed = false): string {
  let n = t.areas.length;
  let block = formatTopicBlock(t, changed, n);
  while (n > 0 && block.length > budget) block = formatTopicBlock(t, changed, --n);
  return block;
}

/** 활성 주제 블록 (스펙 4.7). 비면 TOPIC_CLEARED, 하나·상위 없음이면 formatTopicBlock과 같다(구버전 서버의 topic 포함).
 *  여럿이면 계층 순서로 들여 쓰고 핵심 영역은 좁은 주제 것부터 합쳐서 TOPIC_AREA_MAX개.
 *  budget을 넘으면 ① 넓은 주제의 영역 줄 ② 설명(넓은 것부터) ③ 참조 폴더(넓은 것부터) 순으로 줄이고 이름 줄은 남긴다 */
export function formatTopicsBlock(topics: TopicState[], changed = false, budget = Infinity): string {
  if (!topics.length) return TOPIC_CLEARED;
  if (topics.length === 1 && topics[0]!.parentId == null) return fitTopicBlock(topics[0]!, budget, changed);
  // 상위 바로 뒤에 하위 — 입력(깊이순·이름순)의 형제 순서를 유지한다
  const ids = new Set(topics.map((t) => t.id));
  const tree: TopicState[] = [];
  const visit = (pid: number | null) =>
    topics.filter((t) => (t.parentId != null && ids.has(t.parentId) ? t.parentId : null) === pid)
      .forEach((t) => { tree.push(t); visit(t.id); });
  visit(null);
  // 같은 기억은 가장 좁은 주제의 한 줄만 (sort는 안정 정렬이라 같은 깊이는 입력 순서)
  const seen = new Set<number>();
  const areas: string[] = [];
  for (const t of [...topics].sort((a, b) => (b.depth ?? 1) - (a.depth ?? 1)))
    for (const a of t.areas) if (!seen.has(a.id)) { seen.add(a.id); areas.push(`- #${a.id} ${a.area} (${t.name})`); }
  const broad = topics.map((t) => t.id); // 줄이는 순서 — 입력이 넓은 것 → 좁은 것
  const render = (n: number, noDesc: number, noFolders: number) => {
    const cut = (k: number) => new Set(broad.slice(0, k));
    const [d, f] = [cut(noDesc), cut(noFolders)];
    const lines = changed ? [CHANGED_LINE, MULTI_HEADING] : [MULTI_HEADING];
    for (const t of tree) {
      const desc = t.description && !d.has(t.id) ? ` — ${t.description}` : "";
      const folders = t.folders.length && !f.has(t.id) ? ` · 참조 폴더: ${t.folders.join(", ")}` : "";
      lines.push(`${"  ".repeat(Math.max(0, (t.depth ?? 1) - 1))}- ${nameOf(t)}${desc}${folders}`);
    }
    if (areas.length) {
      lines.push(AREA_HEADING, ...areas.slice(0, n));
      if (areas.length > n) lines.push(`- 외 ${areas.length - n}개`);
    }
    return lines.join("\n");
  };
  let [n, d, f] = [Math.min(areas.length, TOPIC_AREA_MAX), 0, 0];
  let block = render(n, d, f);
  while (block.length > budget && n > 0) block = render(--n, d, f);
  while (block.length > budget && d < broad.length) block = render(n, ++d, f);
  while (block.length > budget && f < broad.length) block = render(n, d, ++f);
  return block;
}

/** 코어 블록. memberIds null(주제 없음)이면 기존 훅 출력과 동일. 배열이면 소속은 전문, 비소속은 `#id · area` 줄 */
export function formatCoreBlock(core: MemoryEntryLite[], memberIds: number[] | null): string {
  if (!core.length) return "";
  if (memberIds === null) return `${CORE_HEADING}\n${formatMemoryEntries(core)}`;
  const ids = new Set(memberIds);
  const inside = core.filter((r) => ids.has(r.id));
  const outside = core.filter((r) => !ids.has(r.id));
  const blocks: string[] = [];
  if (inside.length) blocks.push(`${CORE_HEADING}\n${formatMemoryEntries(inside)}`);
  if (outside.length) blocks.push(`${CORE_OUTSIDE_HEADING}\n${outside.map((r) => `- #${r.id} · ${r.area}`).join("\n")}`);
  return blocks.join("\n\n");
}

export { inWorkspace } from "../memory/paths.ts";
