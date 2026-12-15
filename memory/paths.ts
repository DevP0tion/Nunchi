// 경로 포함 판정 — 훅(참조 폴더)과 주제 저장소(폴더 어긋남·권장)가 같은 구현을 쓴다.
// node:path만 import한다 (훅 dist 번들 오염 방지 — session-state.ts와 같은 이유).
import { isAbsolute, resolve } from "node:path";

// 비교용 정규화 — 절대 경로로 풀고 구분자를 "/"로 통일, Windows는 대소문자 무시
function norm(projectDir: string, p: string): string {
  const slashed = p.replace(/\\/g, "/");
  const abs = isAbsolute(slashed) ? resolve(slashed) : resolve(projectDir, slashed);
  const out = abs.replace(/\\/g, "/");
  return process.platform === "win32" ? out.toLowerCase() : out;
}

/** filePath가 작업공간 폴더 중 하나 안인가. folders가 비면 항상 true */
export function inWorkspace(projectDir: string, folders: string[], filePath: string): boolean {
  if (!folders.length) return true;
  const file = norm(projectDir, filePath);
  return folders.some((f) => {
    const folder = norm(projectDir, f);
    return file === folder || file.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
  });
}
