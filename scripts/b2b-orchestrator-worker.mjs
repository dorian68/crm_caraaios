import {
  mkdir,
  open,
  readFile,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { resolve } from "node:path";
const root = process.cwd(),
  base = process.env.B2B_CRM_BASE_URL ?? "http://127.0.0.1:3000";
// This process can only advance the authenticated local orchestration route.
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname))
  throw new Error("CRM local requis.");
if (!process.env.ADMIN_ACCESS_TOKEN)
  process.loadEnvFile(resolve(root, "apps/web/.env.local"));
const dir = resolve(
    process.env.B2B_PIPELINE_DATA_DIR ??
      resolve(root, "data/private/b2b-orchestrator"),
  ),
  lock = resolve(dir, "worker.lock");
await mkdir(dir, { recursive: true });
let owned = false;
for (let tries = 0; tries < 2; tries++) {
  try {
    const fd = await open(lock, "wx");
    await fd.writeFile(String(process.pid));
    await fd.close();
    owned = true;
    break;
  } catch {
    try {
      const pid = Number(await readFile(lock, "utf8"));
      if (!pid && Date.now() - (await stat(lock)).mtimeMs < 10_000)
        process.exit(0);
      if (pid > 0) {
        process.kill(pid, 0);
        process.exit(0);
      }
    } catch {}
    try {
      await unlink(lock);
    } catch {}
  }
}
if (!owned) process.exit(0);
const concurrency = Math.max(
  1,
  Math.min(
    6,
    Number.parseInt(process.env.B2B_WORKER_CONCURRENCY ?? "1", 10) || 1,
  ),
);
async function runLane(lane) {
  let idle = 0,
    errors = 0,
    worked = false;
  while (idle < 90 && errors < 12) {
    try {
      const response = await fetch(
        `${base}/api/prospect-factory/crm/enrichment/work`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-admin-token": process.env.ADMIN_ACCESS_TOKEN,
          },
          body: "{}",
          signal: AbortSignal.timeout(24 * 60_000),
        },
      );
      if (!response.ok) throw new Error(`CRM ${response.status}`);
      const result = await response.json();
      worked = Boolean(result.worked);
      errors = 0;
      idle = worked || result.pending ? 0 : idle + 1;
      await writeFile(
        resolve(dir, "worker-status.json"),
        JSON.stringify({
          pid: process.pid,
          lane,
          concurrency,
          updatedAt: new Date().toISOString(),
          lastItemId: result.itemId ?? null,
          idle,
        }),
      );
    } catch {
      errors++;
    }
    await new Promise((r) =>
      setTimeout(r, errors ? 5000 : worked ? 250 : idle ? 2000 : 5000),
    );
  }
}
try {
  await Promise.all(
    Array.from({ length: concurrency }, (_, index) => runLane(index)),
  );
} finally {
  try {
    if (Number(await readFile(lock, "utf8")) === process.pid)
      await unlink(lock);
  } catch {}
}
