import { mkdir, open, readFile, unlink, stat } from "node:fs/promises";
import { resolve } from "node:path";
const root = process.cwd();
if (!process.env.ADMIN_ACCESS_TOKEN) process.loadEnvFile(resolve(root, "apps/web/.env.local"));
const base = process.env.WEB_ENRICHMENT_BASE_URL || process.env.B2B_CRM_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname)) throw new Error("CRM local requis.");
const directory = resolve(process.env.WEB_ENRICHMENT_DATA_DIR || resolve(root, "data/private/web-enrichment"));
await mkdir(directory, { recursive: true });
const lock = resolve(directory, "worker.lock"); let owned = false;
for (let attempt = 0; attempt < 2; attempt++) {
  try { const file = await open(lock, "wx"); await file.writeFile(String(process.pid)); await file.close(); owned = true; break; }
  catch { try { const pid = Number(await readFile(lock, "utf8")); if (!pid && Date.now() - (await stat(lock)).mtimeMs < 10000) process.exit(0); if (pid > 0) { process.kill(pid, 0); process.exit(0); } } catch {} try { await unlink(lock); } catch {} }
}
if (!owned) process.exit(0);
try {
  let idle = 0, errors = 0;
  while (idle < 6 && errors < 3) {
    try {
      const response = await fetch(`${base}/api/prospect-factory/crm/web-enrichment/work`, { method: "POST", headers: { "content-type": "application/json", "x-admin-token": process.env.ADMIN_ACCESS_TOKEN }, body: "{}", signal: AbortSignal.timeout(8 * 60000) });
      if (!response.ok) throw new Error(`CRM ${response.status}`);
      const result = await response.json(); idle = result.worked ? 0 : idle + 1; errors = 0;
    } catch { errors++; }
    await new Promise(r => setTimeout(r, errors ? 3000 : 1500));
  }
} finally { try { if (Number(await readFile(lock, "utf8")) === process.pid) await unlink(lock); } catch {} }
