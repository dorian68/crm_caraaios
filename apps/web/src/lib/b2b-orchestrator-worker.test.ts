import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { stopPipelineProcess } from "./b2b-orchestrator-process";

it.each([1, 3, 6])(
  "le worker détaché garde une instance et %i étape(s) indépendante(s)",
  async (concurrency) => {
    const dir = mkdtempSync(join(tmpdir(), "caraaios-worker-")),
      children: ChildProcess[] = [];
    let requests = 0,
      active = 0,
      peak = 0;
    const server = createServer((req, res) => {
      expect(req.url).toBe("/api/prospect-factory/crm/enrichment/work");
      expect(req.method).toBe("POST");
      expect(req.headers["x-admin-token"]).toBe("isolated-test-token");
      active++;
      peak = Math.max(peak, active);
      requests++;
      res.setHeader("content-type", "application/json");
      setTimeout(() => {
        res.end(JSON.stringify({ worked: true, pending: true }));
        active--;
      }, 50);
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Test server missing");
    try {
      for (let i = 0; i < 2; i++)
        children.push(
          spawn(
            process.execPath,
            [resolve("../../scripts/b2b-orchestrator-worker.mjs")],
            {
              cwd: dir,
              env: {
                ...process.env,
                ADMIN_ACCESS_TOKEN: "isolated-test-token",
                B2B_PIPELINE_DATA_DIR: dir,
                B2B_CRM_BASE_URL: `http://127.0.0.1:${address.port}`,
                B2B_WORKER_CONCURRENCY: String(concurrency),
              },
              windowsHide: true,
              stdio: "ignore",
            },
          ),
        );
      const deadline = Date.now() + 10_000;
      while (requests < concurrency * 3 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 100));
      expect(requests).toBeGreaterThanOrEqual(3);
      expect(peak).toBe(concurrency);
      const lock = Number(readFileSync(join(dir, "worker.lock"), "utf8"));
      expect(children.map((c) => c.pid)).toContain(lock);
      expect(children.filter((c) => c.exitCode === null)).toHaveLength(1);
    } finally {
      for (const child of children)
        if (child.exitCode === null) {
          const closed = new Promise<void>((ok) =>
            child.once("close", () => ok()),
          );
          stopPipelineProcess(child);
          await closed;
        }
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  },
  20_000,
);
