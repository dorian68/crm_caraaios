import "server-only";
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
export function startPipelineWorker(requestOrigin?: string) {
  const root = process.cwd().replaceAll("\\", "/").endsWith("/apps/web")
    ? resolve(process.cwd(), "../..")
    : process.cwd();
  const lock = resolve(
    process.env.B2B_PIPELINE_DATA_DIR ??
      resolve(root, "data/private/b2b-orchestrator"),
    "worker.lock",
  );
  try {
    const pid = Number(readFileSync(lock, "utf8"));
    if (pid > 0) {
      process.kill(pid, 0);
      return;
    }
    if (Date.now() - statSync(lock).mtimeMs < 10_000) return;
  } catch {
    /* No live lock: the worker claims it atomically. */
  }
  const isLoopback = (url: URL) =>
    ["127.0.0.1","localhost","[::1]"].includes(url.hostname) &&
    ["http:","https:"].includes(url.protocol);
  const requested = requestOrigin ? new URL(requestOrigin) : null;
  const url = process.env.B2B_CRM_BASE_URL ?? (requested && isLoopback(requested) ? requested.origin : "http://127.0.0.1:3000");
  const parsed = new URL(url);
  if (
    !["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname) ||
    !["http:", "https:"].includes(parsed.protocol)
  )
    throw new Error("Le worker local exige une URL CRM locale explicite.");
  const child = spawn(
    process.execPath,
    [resolve(root, "scripts/b2b-orchestrator-worker.mjs")],
    {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, B2B_CRM_BASE_URL: url },
    },
  );
  child.on("error", () => {
    /* The UI exposes pending jobs; restarting is safe. */
  });
  child.unref();
}
