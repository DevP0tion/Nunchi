// memory server 프로세스 스폰 — 클라이언트(서버 미기동 시)와 서버 자신(설정 저장 뒤 다시 시작)이 함께 쓴다.
// server.ts를 import하지 않는다 (memory-config.ts 머리말의 번들 문제) — 경로만 계산해 새 프로세스로 띄운다.
import { spawn } from "node:child_process";
import { basename, join } from "node:path";
import { BUNDLED, PLUGIN_ROOT } from "../hooks/config.ts";

const SERVER_PATH = join(PLUGIN_ROOT, BUNDLED ? "dist/memory/server.js" : "memory/server.ts");

/** 기다리지 않는다 — 떴는지는 호출자가 접속으로 확인한다 (동시 스폰 경쟁은 서버의 포트 락이 정리).
 *  프로젝트는 환경 변수가 아니라 인자로 넘긴다 — 여러 세션이 함께 시작하면 wt가 새 탭에 다른 호출의 환경 변수를 넣는다 */
export function spawnServer(projectDir: string): void {
  // NUNCHI_NO_WINDOW=1: 창 없이 detached 스폰 — 테스트 전체 실행이 창 수십 개를 띄우지 않도록
  if (process.platform === "win32" && process.env.NUNCHI_NO_WINDOW !== "1") {
    // 터미널에서 실행 — 서버 생존이 눈에 보이고, 탭(창)을 닫으면 종료된다.
    // (백그라운드 detached는 세션 종료 후 orphan으로 남아 memory.db를 잠그는 문제가 있었다)
    const title = `Nunchi [${basename(projectDir)}]`;
    // 끝의 "\"(D:\, \\NAS\Team Files\)는 닫는 따옴표를 이스케이프하므로 "/"로 바꾼다 — wt도 명령을 다시 이을 때 공백이 든 인자를 따옴표로만 감싼다
    const dir = projectDir.replace(/\\$/, "/");
    // wt는 ';'를 명령 구분자로 해석한다 — 인자에 섞여 있으면 cmd start로 폴백
    if (Bun.which("wt") && !`${title}${projectDir}${SERVER_PATH}`.includes(";")) {
      // Windows Terminal: 이름이 'nunchi'인 창에 탭으로 모은다 (창이 없으면 그 이름으로 생성).
      // -d: 보강 CLI가 서버의 작업 폴더에서 실행되므로 탭의 작업 폴더도 프로젝트로 맞춘다
      spawn(
        "wt",
        ["-w", "nunchi", "nt", "--title", title, "--suppressApplicationTitle", "-d", projectDir, "bun", SERVER_PATH, dir],
        { detached: true, stdio: "ignore" }
      ).unref();
    } else {
      // cmd /s /c: 바깥 따옴표 한 겹을 벗기고 안쪽을 보존. start의 첫 따옴표 인자는 창 제목
      spawn("cmd", ["/d", "/s", "/c", `"start "${title}" bun "${SERVER_PATH}" "${dir}""`], {
        detached: true,
        stdio: "ignore",
        windowsVerbatimArguments: true,
      }).unref();
    }
  } else {
    // 비Windows: 범용적인 '새 터미널 창' 실행 방법이 없어 기존 detached 백그라운드 유지
    // detached: 부모(단명 클라이언트) 종료 시 자식이 함께 죽지 않도록
    spawn("bun", [SERVER_PATH, projectDir], { detached: true, stdio: "ignore" }).unref();
  }
}
