import type { Provider } from "./provider.ts";

// 독립 최소 세션 — 사용자 환경(플러그인·훅·스킬·MCP·CLAUDE.md)과 내장 도구를 싣지 않고 transcript도 남기지 않는다.
// 없으면 키워드 한 줄에 입력 7만~9만 토큰이 들고 nunchi 자신의 훅이 중첩 실행된다. --bare는 OAuth를 읽지 않아 쓰지 않는다
export const claude: Provider = {
  argv: (model) => ["claude", "-p", "--model", model, "--safe-mode", "--no-session-persistence", "--tools", ""],
  output: "stdout",
};
