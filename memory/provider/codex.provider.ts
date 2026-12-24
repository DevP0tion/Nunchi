import type { Provider } from "./provider.ts";

// stdout에는 진행 로그가 섞이므로 --output-last-message 파일로 최종 메시지만 회수.
// "-"는 프롬프트를 stdin에서 읽으라는 지시자.
// --disable plugins가 없으면 nunchi 자신의 훅과 MCP 서버가 이 호출 안에서 다시 실행된다.
export const codex: Provider = {
  argv: (model, outFile) => [
    "codex", "exec", "--skip-git-repo-check", "--disable", "plugins",
    "--model", model, "--output-last-message", outFile, "-",
  ],
  output: "file",
};
