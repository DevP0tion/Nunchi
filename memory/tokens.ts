// 프롬프트 → 검색 단어. 훅(자동 주입)과 store가 함께 쓴다.
// bun:sqlite·socket.io를 import하지 않는다 (훅 dist 번들 오염 방지 — session-state.ts와 같은 이유).
// 규칙의 근거: 과거 프롬프트 56건 평가 세트 (정밀도 27% → 50%). 목록은 그 자료로 다듬은 것이라
// 다른 말투에서는 덜 맞을 수 있다 — 고칠 때는 평가 세트로 다시 잰다

/** 한국어 어절 끝 조사 — 떼어낸 어간은 원래 어절의 접두사라 부분 문자열 검색의 회수를 줄이지 않는다.
 *  ponytail: 조사 목록 휴리스틱 — 어미(고쳐줘·확인해줘)는 다루지 않는다. 형태소 분석이 필요해지면 교체 */
const JOSA = /(에서|으로|에게|까지|부터|처럼|보다|한테|이나|이랑|하고|[은는이가을를의에도만와과로랑])$/;
export const stem = (w: string): string => {
  const s = w.replace(JOSA, "");
  return s !== w && [...s].length >= 2 ? s : w;
};

// 한국어 기능어·부사·보조 표현 (도메인어 제외) — 어느 항목에나 걸려 주입만 늘린다
const STOP_KO = new Set(
  ("에서 으로 에게 까지 부터 처럼 보다 하고 같은 같이 않는 않은 않고 아니라 아니고 하는 하게 해서 해줘 해주세요 하자 할래 " +
    "싶어 싶다 있는 있다 없는 없다 이런 그런 저런 어떤 이것 그것 지금 현재 이번 이전 다음 모두 전부 전체 전체적 여전히 " +
    "그래서 그리고 그런데 하지만 또는 혹은 특히 다른 정도 내가 우리 이제 좀 더 잘 다시 바로 그냥 그대로 가능 가능할까 " +
    "대한 위한 통해 관련 경우 부분").split(" ")
);
const ASCII = /^[\x00-\x7f]+$/;

/** 다른 세션이 넘긴 인계 메시지("Background (…): 배경 / Task: 지시 / Shared notes folder …")에서 머리말 줄·
 *  "Task:" 표지·노트 안내를 뗀다 (내용이 아니다). 배경은 남긴다: 평가 세트의 인계 2건에서 지시문보다
 *  배경(프로젝트·작업 맥락)으로 찾은 쪽이 관련 항목을 더 많이 회수했다 (4/8 대 1/7) */
export function stripHandoff(typed: string): string {
  if (!/^Background \(from the session that started this one\):/.test(typed)) return typed;
  return typed.replace(/^.*\n?/, "").replace(/^Task:[ \t]*$/m, " ")
    .split(/\nShared notes folder for this group of sessions/)[0].trim();
}

/** 자동 주입용 검색 단어 — 절대 경로·URL과 기능어를 뺀 뒤 등장 순으로 max개.
 *  2~3글자 영문(UI·PR·git·mcp)은 남긴다 — store.search(strict)가 단어 경계로만(3글자는 area에서만) 일치시킨다. 그 밖의 짧은 ASCII(숫자 등)는 뺀다.
 *  3글자 영문은 맨 뒤로 보낸다: 등장 순에 두면 fix·the·two가 창을 채워 뒤의 도메인어를 밀어낸다 (평가 세트 25/50 → 23/49) */
export function promptTokens(prompt: string, max = 8): string[] {
  const text = prompt.replace(/https?:\/\/\S+/g, " ").replace(/[A-Za-z]:[\\/][^\s`'")\]]*/g, " ");
  return [...new Set(text.split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2))]
    .filter((t) => {
      const s = stem(t);
      if (STOP_KO.has(s) || STOP_KO.has(t)) return false;
      return !ASCII.test(s) || s.length >= 4 || /^[A-Za-z]{2,3}$/.test(s);
    })
    .sort((a, b) => +/^[A-Za-z]{3}$/.test(a) - +/^[A-Za-z]{3}$/.test(b))
    .slice(0, max);
}

/** 이름·설명·프롬프트를 같은 방식으로 다듬은 어절 — 기능어를 빼고 조사를 뗀다 (주제 권장·비슷한 이름 판정) */
export const words = (s: string): Set<string> => new Set(promptTokens(s, Infinity).map((w) => stem(w).toLowerCase()));

/** 비슷한 주제 이름 — 공백을 뺀 이름이 서로 포함 관계이거나 다듬은 어절이 하나 이상 같다.
 *  store(기록의 없는 태그)와 MCP(ask의 새 주제 이름)가 같은 판정을 쓴다 */
export function similarNames(name: string, candidates: string[], max = 5): string[] {
  const flat = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  const key = flat(name);
  const mine = words(name);
  if (!key) return [];
  return candidates
    .filter((n) => flat(n).includes(key) || key.includes(flat(n)) || [...words(n)].some((w) => mine.has(w)))
    .slice(0, max);
}

const WORDING = /(표현|문구|말투|문장|어휘|단어)\S*\s.*?(바꿔|바꾸|개선|고쳐|다듬|검수|제거|알맞)/s;
const APPROVAL = new Set(
  "네 예 응 그래 좋아 좋아요 오케이 ok okay yes 승인 진행 확정 정상 계속 시작 호출 질문 도구 질문도구 계획 수립 작성 설계 이대로 하되 알겠어 맞아".split(" ")
);

/** 검색을 건너뛸 프롬프트 — 문구 다듬기 요청과 짧은 승인. 보정 항목이 도울 일이 없는데 일반어로 걸린다.
 *  길이 제한: 긴 작업 지시 안의 우연한 "문장 … 제거" 조합을 피한다. "릴리스 진행"처럼 도메인어가 있으면 승인으로 보지 않는다 */
export function skipsSearch(prompt: string): boolean {
  const n = [...prompt].length;
  if (n <= 150 && WORDING.test(prompt)) return true;
  return n <= 20 && promptTokens(prompt, Infinity).every((w) => APPROVAL.has(w.replace(/(으로|로|을|를|은|는|이|가)$/, "")));
}
