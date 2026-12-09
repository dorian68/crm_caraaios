import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PATCH } from "./route";
import { PATCH as patchProspect } from "./[id]/route";
import { addProspect, closeProspectCrmDatabase, getProspect } from "@/lib/prospect-factory-crm-db";

const directory = mkdtempSync(join(tmpdir(), "guad-valuation-http-"));
const databasePath = join(directory, "crm.sqlite");
const path = "/api/prospect-factory/crm/valuation";
const token = "valuation-isolated-route-token";

function request(method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, {
    method, headers: { "x-admin-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
function fixture() {
  return addProspect({ warehouseId: "manual:valuation-http", snapshot: { dedupeKey: "test:valuation-http", companyName: "SIMULATION Quant prospect",
    commercialName: null, country: "France", territory: "France", region: null, city: null, vertical: "Services",
    recordOrigin: "SIMULATION", sourceUrls: "", leadScore: 99, certification: "bronze" },
    qualification: { status: "qualified", potentialValue: 10_000, notes: "Note existante à conserver" } });
}
beforeEach(() => {
  vi.stubEnv("ADMIN_ACCESS_TOKEN", token); vi.stubEnv("ADMIN_SESSION_SECRET", "valuation-route-secret");
  vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN"); vi.stubEnv("PROSPECTS_CRM_DB_PATH", databasePath);
  closeProspectCrmDatabase();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
});
afterEach(() => { closeProspectCrmDatabase(); vi.unstubAllEnvs(); });
afterAll(() => {
  if (!directory.startsWith(join(tmpdir(), "guad-valuation-http-"))) throw new Error("Unexpected test cleanup path.");
  rmSync(directory, { recursive: true, force: true });
});

describe("prospect valuation API", () => {
  it("requires a data session for portfolio reads and both mutation routes", async () => {
    const anonymous = new NextRequest(`http://localhost${path}`);
    expect((await GET(anonymous)).status).toBe(401);
    expect((await PATCH(anonymous)).status).toBe(401);
    expect((await patchProspect(anonymous, { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) })).status).toBe(401);
    vi.stubEnv("ADMIN_ROLE", "MODERATOR");
    expect((await GET(request())).status).toBe(403);
    expect((await PATCH(request("PATCH", {}))).status).toBe(403);
  });

  it("values an existing prospect directly from offers without creating a deal or changing its source amount", async () => {
    const prospect = fixture();
    const response = await GET(request()); expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const result = await response.json();
    expect(result.totals.accountCount).toBe(1); expect(result.totals.expectedRevenue).toBeGreaterThan(0);
    expect(result.totals.expectedRevenue).toBeLessThan(10_000);
    expect(result.prospects[0].probabilitySource).toBe("stage_prior");
    expect(result.prospects[0].scenarios.every((scenario: { economicsSource: string }) => scenario.economicsSource === "document")).toBe(true);
    expect(result.totals.manualPotentialTotal).toBe(10_000);
    expect(getProspect(prospect.id)?.qualification).toMatchObject({ potentialValue: 10_000, probability: null, notes: "Note existante à conserver" });
  });

  it("recalculates the exact affine contribution and rejects a stale or cross-origin settings write", async () => {
    fixture();
    const initial = await (await GET(request())).json();
    const response = await PATCH(request("PATCH", { expectedVersion: initial.settings.version, settings: { internalDayCost: 350 } }));
    expect(response.status).toBe(200); const next = await response.json();
    expect(next.totals.expectedPnl).toBeCloseTo(initial.totals.expectedPnl - 350 * initial.totals.expectedTotalDays, 7);
    expect(next.totals.expectedRevenue).toBe(initial.totals.expectedRevenue);
    expect((await PATCH(request("PATCH", { expectedVersion: initial.settings.version, settings: { internalDayCost: 1 } }))).status).toBe(409);
    expect((await PATCH(request("PATCH", { expectedVersion: next.settings.version, settings: { internalDayCost: 1 } }, { origin: "https://foreign.example" }))).status).toBe(403);
  });

  it("persists probability overrides separately and rejects invalid probability units", async () => {
    const prospect = fixture(); const context = { params: Promise.resolve({ id: prospect.id }) };
    const response = await patchProspect(request("PATCH", { expectedVersion: 0, override: { probability: 0.45 } }), context);
    expect(response.status).toBe(200); const result = await response.json();
    expect(result.prospects[0].pWin12Months).toBe(0.45);
    expect(result.prospects[0].probabilitySource).toBe("override");
    expect(getProspect(prospect.id)?.qualification.probability).toBeNull();
    expect((await patchProspect(request("PATCH", { expectedVersion: 0, override: { probability: 0.3 } }), context)).status).toBe(409);
    expect((await patchProspect(request("PATCH", { expectedVersion: 1, override: { probability: 45 } }), context)).status).toBe(422);
  });
});
