import "server-only";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { readFileSync, statSync } from "node:fs";
export function startWebEnrichmentWorker() {
  const root = process.cwd().replaceAll("\\", "/").endsWith("/apps/web") ? resolve(process.cwd(), "../..") : process.cwd();
  const base = process.env.WEB_ENRICHMENT_BASE_URL || process.env.B2B_CRM_BASE_URL || "http://127.0.0.1:3000";
  const url = new URL(base);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)) throw new Error("Le worker exige une adresse locale du CRM.");
  const lock = resolve(process.env.WEB_ENRICHMENT_DATA_DIR || resolve(root, "data/private/web-enrichment"), "worker.lock");
  try { const pid = Number(readFileSync(lock, "utf8")); if (pid > 0) { process.kill(pid, 0); return; } if (Date.now() - statSync(lock).mtimeMs < 10_000) return; } catch { /* Only one detached worker claims the lock. */ }
  const child = spawn(process.execPath, [resolve(root, "scripts/prospect-web-worker.mjs")], { cwd: root, env: { ...process.env, WEB_ENRICHMENT_BASE_URL: base }, detached: true, windowsHide: true, stdio: "ignore" });
  child.on("error", () => {}); child.unref();
}
