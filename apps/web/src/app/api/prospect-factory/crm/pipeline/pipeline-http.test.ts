import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getPipeline, POST as createDeal } from "./route";
import { GET as getDeal, PATCH as updateDeal } from "./[id]/route";
import { POST as recordActivity } from "./[id]/activities/route";
import { addProspect, closeProspectCrmDatabase } from "@/lib/prospect-factory-crm-db";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "guad-pipeline-http-"));
const databasePath = join(temporaryDirectory, "crm.sqlite");
const basePath = "/api/prospect-factory/crm/pipeline";

function request(path = basePath, method = "GET", body?: unknown, extraHeaders: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "x-admin-token": "pipeline-http-test-token", ...(body === undefined ? {} : { "content-type": "application/json" }), ...extraHeaders },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

function account() {
  return addProspect({
    warehouseId: "manual:pipeline-http-fixture",
    snapshot: {
      dedupeKey: "fixture:pipeline-http", companyName: "SIMULATION Atelier du Lagon", commercialName: "SIMULATION Atelier du Lagon",
      country: "France", territory: "Guadeloupe", region: null, city: "Les Abymes", vertical: "Services",
      recordOrigin: "SIMULATION", sourceUrls: "", leadScore: 0, certification: "bronze"
    }
  });
}

beforeEach(() => {
  vi.stubEnv("ADMIN_ACCESS_TOKEN", "pipeline-http-test-token");
  vi.stubEnv("ADMIN_SESSION_SECRET", "pipeline-http-test-secret");
  vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN");
  vi.stubEnv("PROSPECTS_CRM_DB_PATH", databasePath);
  closeProspectCrmDatabase();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));
});

afterEach(() => { closeProspectCrmDatabase(); vi.useRealTimers(); vi.unstubAllEnvs(); });
afterAll(() => {
  if (!temporaryDirectory.startsWith(join(tmpdir(), "guad-pipeline-http-"))) throw new Error("Unexpected fixture cleanup path.");
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe("commercial pipeline HTTP boundary", () => {
  it("requires a data role for every read and write", async () => {
    const anonymous = new NextRequest(`http://localhost${basePath}`);
    expect((await getPipeline(anonymous)).status).toBe(401);
    expect((await createDeal(new NextRequest(`http://localhost${basePath}`, { method: "POST" }))).status).toBe(401);
    const params = { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) };
    expect((await getDeal(anonymous, params)).status).toBe(401);
    expect((await updateDeal(anonymous, params)).status).toBe(401);
    expect((await recordActivity(anonymous, params)).status).toBe(401);
    vi.stubEnv("ADMIN_ROLE", "MODERATOR");
    expect((await getPipeline(request())).status).toBe(403);
    expect((await createDeal(request(basePath, "POST", {}))).status).toBe(403);
  });

  it("rejects cross-origin, invalid offers and malformed payloads without creating affairs", async () => {
    const prospect = account();
    const payload = { accountId: prospect.id, name: "Diagnostic", offerId: "gp-diagnostic" };
    expect((await createDeal(request(basePath, "POST", payload, { origin: "https://external.example" }))).status).toBe(403);
    expect((await createDeal(request(basePath, "POST", { ...payload, offerId: "not-an-offer" }))).status).toBe(422);
    expect((await createDeal(request(basePath, "POST", { ...payload, amount: -1 }))).status).toBe(422);
    expect((await createDeal(request(basePath, "POST", { ...payload, injected: true }))).status).toBe(422);
    const response = await getPipeline(request());
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.json()).deals).toHaveLength(0);
  });

  it("persists several affairs for one account, uses the signed amount, and detects stale updates", async () => {
    const prospect = account();
    const one = await createDeal(request(basePath, "POST", { accountId: prospect.id, name: "Reporting", offerId: "ro-fluidite", amount: 10_000, probability: 50 }));
    expect(one.status).toBe(201);
    const first = (await one.json()).deal;
    const two = await createDeal(request(basePath, "POST", { accountId: prospect.id, name: "Transformation", offerId: "gp-transformation", amount: 20_000, probability: 25 }));
    expect(two.status).toBe(201);
    let overview = await (await getPipeline(request())).json();
    expect(overview.metrics).toMatchObject({ openCount: 2, pipelineValue: 30_000, weightedPipelineValue: 10_000, winRate: null });
    const context = { params: Promise.resolve({ id: first.id }) };
    const won = await updateDeal(request(`${basePath}/${first.id}`, "PATCH", { expectedVersion: first.version, stage: "won", finalSignedAmount: 12_000, actualClosedAt: "2026-11-09T12:00:00.000Z" }), context);
    expect(won.status).toBe(200);
    const conflict = await updateDeal(request(`${basePath}/${first.id}`, "PATCH", { expectedVersion: first.version, amount: 1 }), context);
    expect(conflict.status).toBe(409);
    overview = await (await getPipeline(request())).json();
    expect(overview.metrics).toMatchObject({ openCount: 1, pipelineValue: 20_000, weightedPipelineValue: 5_000, wonValue: 12_000, wonCount: 1, winRate: 1 });
    const detail = await (await getDeal(request(`${basePath}/${first.id}`), context)).json();
    expect(detail.deal).toMatchObject({ stage: "won", finalSignedAmount: 12_000 });
    expect(detail.events.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps Guadeloupe quote amounts unknown and records activity against the selected affair", async () => {
    const prospect = account();
    const created = await createDeal(request(basePath, "POST", { accountId: prospect.id, name: "Diagnostic local", offerId: "gp-diagnostic" }));
    expect(created.status).toBe(201);
    const { deal } = await created.json();
    expect(deal.amount).toBeNull();
    expect(deal.probability).toBeNull();
    const context = { params: Promise.resolve({ id: deal.id }) };
    const logged = await recordActivity(request(`${basePath}/${deal.id}/activities`, "POST", { expectedVersion: deal.version, note: "Appel réalisé : périmètre du diagnostic confirmé." }), context);
    expect(logged.status).toBe(200);
    const detail = await (await getDeal(request(`${basePath}/${deal.id}`), context)).json();
    expect(detail.deal.lastCommercialActivityAt).toBe("2026-11-09T12:00:00.000Z");
    expect(detail.events.some((event: { note: string | null }) => event.note?.includes("Appel réalisé"))).toBe(true);
    const overview = await (await getPipeline(request())).json();
    expect(overview.metrics).toMatchObject({ openCount: 1, amountKnownCount: 0, weightedKnownCount: 0 });
    expect(overview.offers.some((offer: { id: string }) => offer.id === "gp-diagnostic")).toBe(true);
  });
});
