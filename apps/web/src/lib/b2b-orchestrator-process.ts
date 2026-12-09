import "server-only";
import { spawn, type ChildProcess } from "node:child_process";

/** Stop the launcher AND its CLI children; killing node alone leaves work running on Windows. */
export function stopPipelineProcess(child: ChildProcess) {
  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
      shell: false,
    });
    killer.on("error", () => child.kill());
  } else child.kill("SIGTERM");
}
