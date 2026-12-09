import { mkdtempSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readPreparation, POST as prepare } from "@/app/api/prospect-factory/crm/sourcing/[id]/prepare/route";
import { closeProspectCrmDatabase, getProspectCrmDatabase } from "./prospect-factory-crm-db";
import { createPipelineJob, getPipelineJob } from "./b2b-orchestrator-db";
import { startPipelineWorker } from "./b2b-orchestrator-worker";
import { createSourcingRunSchema } from "./prospect-sourcing-contract";
import { sourcingPreparationSchema } from "./prospect-sourcing-preparation-contract";
import { getSourcingPreparation, prepareSourcingRun } from "./prospect-sourcing-preparation";
import {
  advanceSourcingRun, assertSourcingQualificationInput, createSourcingRun,
  getSourcingPage, getSourcingRun, listSourcingRuns,
} from "./prospect-sourcing-service";

let registryPath: string;
vi.mock("./b2b-orchestrator-worker", () => ({ startPipelineWorker: vi.fn() }));
function seedRegistry() {
  const db = new DatabaseSync(registryPath);
  db.exec(`
    CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO metadata VALUES('source','Stock Sirene de test'),('source_reference_date','2026-07-01');
    CREATE TABLE companies(siren TEXT PRIMARY KEY, legal_name TEXT, primary_activity TEXT,
      workforce_band TEXT, workforce_year INTEGER, source_reference_date TEXT,
      administrative_status TEXT, diffusion_status TEXT);
    CREATE TABLE establishments(id INTEGER PRIMARY KEY, siren TEXT, siret TEXT, commune TEXT, commune_code TEXT,
      naf_code TEXT, is_head_office INTEGER, administrative_status TEXT, diffusion_status TEXT);
    CREATE INDEX test_siret_siren_idx ON establishments(siren);
  `);
  return db;
}

function company(db: DatabaseSync, siren: string, band: string, legalNaf = "01.13Z", status = "O") {
  db.prepare("INSERT INTO companies VALUES(?,?,?,?,2023,'2026-07-01','A',?)")
    .run(siren, `Entreprise ${siren}`, legalNaf, band, status);
}

function local(db: DatabaseSync, siren: string, nic = "00001", options?: { code?: string; naf?: string; head?: number }) {
  db.prepare("INSERT INTO establishments VALUES(NULL,?,?,?,?,?,?,'A','O')")
    .run(siren, siren + nic, "Territoire source", options?.code ?? "97102", options?.naf ?? "01.13Z", options?.head ?? 0);
}

const request = createSourcingRunSchema.parse({
  idempotencyKey: "sourcing-guadeloupe",
  request: { name: "Agro Guadeloupe", territory: "971", activityCodes: ["01"], employeeMin: 5, employeeMax: 19, targetCount: 1 },
});

beforeEach(() => {
  closeProspectCrmDatabase();
  const directory = mkdtempSync(join(tmpdir(), "caraaios-sourcing-test-"));
  registryPath = join(directory, "sirene.sqlite");
  vi.stubEnv("PROSPECTS_CRM_DB_PATH", join(directory, "crm.sqlite"));
  vi.stubEnv("ANTILLES_GUYANE_ENTERPRISE_DB_PATH", registryPath);
});
afterEach(() => {
  closeProspectCrmDatabase();
  vi.unstubAllEnvs();
});

describe("sourcing Sirene inclusif", () => {
  it("counts unique in-range legal units and retains surplus, outside and uncertain with evidence", () => {
    const registry = seedRegistry();
    company(registry, "100000001", "03");
    local(registry, "100000001");
    local(registry, "100000001", "00002", { code: "97201", head: 1 });
    local(registry, "100000001", "00003", { naf: "56.10A", head: 1 });
    company(registry, "100000002", "11");
    local(registry, "100000002");
    company(registry, "100000003", "02");
    local(registry, "100000003");
    company(registry, "100000004", "12");
    local(registry, "100000004");
    company(registry, "100000005", "NN");
    local(registry, "100000005");
    company(registry, "100000006", "03", "46.19B");
    local(registry, "100000006");
    company(registry, "100000007", "03", "01.13Z", "P");
    local(registry, "100000007");
    company(registry, "100000008", "03");
    local(registry, "100000008", "00001", { code: "97301" });
    registry.close();

    const run = createSourcingRun(request);
    expect(run.state).toBe("target_reached");
    expect(run.source.referenceDate).toBe("2026-07-01");
    expect(run.counts).toEqual({ target: 1, surplus: 1, outside: 2, uncertain: 2, total: 6 });
    expect(createSourcingRun(request)).toEqual(run);
    expect(advanceSourcingRun(run.id)).toEqual(run);
    expect(() => createSourcingRun({ ...request, request: { ...request.request, targetCount: 2 } }))
      .toThrow("Cette clé a déjà servi");
    const page = getSourcingPage(run.id, { limit: 3 });
    const second = getSourcingPage(run.id, { limit: 3, after: page.nextCursor! });
    expect(second.nextCursor).toBeNull();
    expect([...page.entries, ...second.entries].map((entry) => entry.siren)).toEqual([
      "100000001", "100000002", "100000003", "100000004", "100000005", "100000006",
    ]);
    expect(page.entries[0]).toMatchObject({
      classification: "target", siret: "10000000100001",
      establishmentCount: 3, establishmentCountScope: "registry_coverage",
      workforce: { minimum: 6, maximum: 9, year: 2023, scope: "legal_unit" },
      companyInput: { companyName: "Entreprise 100000001", sourcingRunId: run.id, registrySiren: "100000001" },
      sourceUrl: "https://annuaire-entreprises.data.gouv.fr/entreprise/100000001",
    });
    expect(page.entries[2].reasonCodes).toEqual(["workforce_overlap"]);
    expect(second.entries[2].reasonCodes).toEqual(["activity_outside"]);
    expect(getSourcingPage(run.id, { limit: 100, classification: "surplus" }).entries).toHaveLength(1);
    expect(assertSourcingQualificationInput(run.id, "100000002").territory).toBe("971");
    expect(() => assertSourcingQualificationInput(run.id, "100000003")).toThrow("ne répond pas");
    expect(getProspectCrmDatabase().prepare("SELECT COUNT(*) AS n FROM prospect_factory_prospects").get()).toHaveProperty("n", 0);
  });

  it("resumes a page without duplicates and distinguishes source exhaustion from target attained", () => {
    const registry = seedRegistry();
    registry.exec("BEGIN");
    for (let index = 1; index <= 752; index++) {
      const siren = String(200_000_000 + index);
      company(registry, siren, index <= 750 ? "NN" : "03");
      local(registry, siren);
    }
    registry.exec("COMMIT");
    registry.close();

    const first = createSourcingRun({ ...request, request: { ...request.request, targetCount: 500 } });
    expect(first).toMatchObject({ state: "running", counts: { uncertain: 750, total: 750 } });
    const last = advanceSourcingRun(first.id);
    expect(last).toMatchObject({ state: "exhausted", targetReached: false, counts: { target: 2, uncertain: 750, total: 752 } });
    expect(advanceSourcingRun(first.id)).toEqual(last);
    expect(listSourcingRuns().runs).toEqual([last]);
    expect(getSourcingPage(first.id, { limit: 100, classification: "target" }).entries).toHaveLength(2);
  });

  it("keeps the existing page when a source changes during a run", () => {
    const registry = seedRegistry();
    registry.exec("BEGIN");
    for (let index = 1; index <= 750; index++) {
      const siren = String(300_000_000 + index);
      company(registry, siren, "NN");
      local(registry, siren);
    }
    registry.exec("COMMIT");
    registry.close();

    const first = createSourcingRun(request);
    const now = new Date();
    utimesSync(registryPath, now, new Date(now.getTime() + 10_000));
    expect(() => advanceSourcingRun(first.id)).toThrow("Le stock Sirene a changé");
    expect(getSourcingRun(first.id)).toEqual(first);
  });

  it("enqueues a completed source by bounded chunks, deduplicates selected companies and honors the shared Apify budget", () => {
    const registry = seedRegistry();
    registry.exec("BEGIN");
    for (let index = 1; index <= 507; index++) {
      const siren = String(400_000_000 + index);
      company(registry, siren, "03");
      local(registry, siren);
    }
    registry.exec("COMMIT");
    registry.close();

    const run = createSourcingRun({ ...request, request: { ...request.request, targetCount: 503 } });
    const entry = assertSourcingQualificationInput(run.id, "400000001");
    createPipelineJob({
      idempotencyKey: "manual-source-selection",
      companies: [entry.companyInput],
      config: { campaign: "auto", mode: "auto", discoverEmployees: false, maxProfiles: 25, maxApifyUsd: 0, perCompanyApifyUsd: 0.15 },
    });
    const prepRequest = sourcingPreparationSchema.parse({
      idempotencyKey: "prepare-selected",
      apify: { maxBudgetCents: 51, perCompanyCents: 15 },
    });
    const prep = prepareSourcingRun(run.id, prepRequest);
    expect(prep).toMatchObject({
      state: "enqueued",
      counts: { eligible: 503, alreadyAssigned: 1, deferred: 0, planned: 502, enqueued: 502, deduplicated: 0 },
      budget: { apifyLimitCents: 51, apifyAllocatedCents: 45, companiesWithDiscovery: 3 },
      canSend: false,
    });
    expect(prep.batches.map(({ companyCount }) => companyCount)).toEqual([3, 100, 100, 100, 100, 99]);
    const jobs = prep.batches.map(({ jobId }) => getPipelineJob(jobId!)!);
    expect(jobs[0].config).toMatchObject({ mode: "auto", discoverEmployees: true, maxApifyUsd: 0.45 });
    expect(jobs.slice(1).every((job) => job.config.mode === "auto" && !job.config.discoverEmployees)).toBe(true);
    const identities = jobs.flatMap((job) => job.items.map(({ input }) => [input.registrySiren, input.sourcingRunId]));
    expect(new Set(identities.map(([siren]) => siren)).size).toBe(502);
    expect(identities.every(([siren, source]) => source === run.id && Number(siren) > 400_000_001 && Number(siren) <= 400_000_503)).toBe(true);
    expect(getSourcingPreparation(run.id, prep.id)).toEqual(prep);

    // Simulate an interrupted request after job creation but before the last receipt.
    getProspectCrmDatabase().prepare("UPDATE prospect_sourcing_preparation_batches SET job_id=NULL WHERE preparation_id=? AND position=?")
      .run(prep.id, prep.batches.length);
    expect(getSourcingPreparation(run.id, prep.id).state).toBe("pending");
    expect(prepareSourcingRun(run.id, prepRequest)).toEqual(prep);
    expect(() => prepareSourcingRun(run.id, { ...prepRequest, includeSurplus: true })).toThrow("une autre préparation");

    const more = prepareSourcingRun(run.id, sourcingPreparationSchema.parse({
      idempotencyKey: "prepare-explicit-surplus", includeSurplus: true, maxCompanies: 2,
    }));
    expect(more.counts).toEqual({ eligible: 507, alreadyAssigned: 503, deferred: 2, planned: 2, enqueued: 2, deduplicated: 0 });
    expect(getPipelineJob(more.batches[0].jobId!)?.items.map(({ input }) => input.registrySiren)).toEqual(["400000504", "400000505"]);
    expect(getProspectCrmDatabase().prepare("SELECT COUNT(*) AS n FROM prospect_factory_prospects").get()).toHaveProperty("n", 0);
    expect(getProspectCrmDatabase().prepare("SELECT COUNT(*) AS n FROM prospect_factory_activities WHERE activity_type='email'").get())
      .toHaveProperty("n", 0);
  });

  it("resumes enqueueing after the per-request bound and applies the Apify cap to each worker job", () => {
    const registry = seedRegistry();
    registry.exec("BEGIN");
    for (let index = 1; index <= 230; index++) {
      const siren = String(500_000_000 + index);
      company(registry, siren, "03");
      local(registry, siren);
    }
    registry.exec("COMMIT");
    registry.close();

    const run = createSourcingRun({ ...request, request: { ...request.request, targetCount: 230 } });
    const prepRequest = sourcingPreparationSchema.parse({
      idempotencyKey: "prepare-chunked-discovery",
      apify: { maxBudgetCents: 115_000, perCompanyCents: 500 },
    });
    const first = prepareSourcingRun(run.id, prepRequest);
    expect(first).toMatchObject({ state: "pending", counts: { planned: 230, enqueued: 200 } });
    const second = prepareSourcingRun(run.id, prepRequest);
    expect(second).toMatchObject({
      id: first.id, state: "enqueued", counts: { planned: 230, enqueued: 230 },
      budget: { apifyLimitCents: 115_000, apifyAllocatedCents: 115_000, companiesWithDiscovery: 230 },
    });
    expect(second.batches.every((batch) => batch.apifyLimitCents <= 10_000)).toBe(true);
    expect(new Set(second.batches.map(({ jobId }) => jobId)).size).toBe(12);
  });

  it("only enqueues authenticated, valid preparation requests from the CRM origin and exposes a read-only receipt", async () => {
    vi.stubEnv("ADMIN_ACCESS_TOKEN", "isolated-sourcing-token");
    vi.stubEnv("ADMIN_SESSION_SECRET", "isolated-sourcing-session-secret-with-sufficient-entropy");
    vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN");
    const registry = seedRegistry();
    company(registry, "600000001", "03");
    local(registry, "600000001");
    registry.close();
    const run = createSourcingRun(request);
    const url = `http://localhost/api/prospect-factory/crm/sourcing/${run.id}/prepare`;
    const context = { params: Promise.resolve({ id: run.id }) };
    const post = (token?: string, origin = "http://localhost") => new NextRequest(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...(token ? { "x-admin-token": token } : {}) },
      body: JSON.stringify({ idempotencyKey: "http-prepare" }),
    });
    expect((await prepare(post(), context)).status).toBe(401);
    expect((await prepare(post("isolated-sourcing-token", "https://example.test"), context)).status).toBe(403);
    expect(startPipelineWorker).not.toHaveBeenCalled();

    const response = await prepare(post("isolated-sourcing-token"), context);
    expect(response.status).toBe(200);
    const { preparation } = await response.json();
    expect(preparation).toMatchObject({ state: "enqueued", counts: { enqueued: 1 }, canSend: false });
    expect(startPipelineWorker).toHaveBeenCalledTimes(1);
    const receipt = await readPreparation(new NextRequest(`${url}?preparationId=${preparation.id}`, {
      headers: { "x-admin-token": "isolated-sourcing-token" },
    }), context);
    expect(receipt.status).toBe(200);
    expect((await receipt.json()).preparation).toEqual(preparation);
    expect(startPipelineWorker).toHaveBeenCalledTimes(1);
  });
});
