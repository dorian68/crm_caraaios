import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readPreparation, POST as prepare } from "@/app/api/prospect-factory/crm/sourcing/[id]/prepare/route";
import { addProspect, closeProspectCrmDatabase, getProspectCrmDatabase } from "./prospect-factory-crm-db";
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
let feedPath: string;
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

function existing(name: string, options: { siren?: string; city?: string; territory?: string } = {}) {
  const warehouseId = options.siren ? `map:FR:SIREN:${options.siren}` : `manual:${crypto.randomUUID()}`;
  return addProspect({
    warehouseId,
    snapshot: { dedupeKey: options.siren ? `FR:SIREN:${options.siren}` : warehouseId,
      companyName: name, commercialName: null, country: "France", territory: options.territory ?? "Guadeloupe",
      region: null, city: options.city ?? "Territoire source", vertical: null, recordOrigin: "manual",
      sourceUrls: "", leadScore: 0, certification: "bronze" },
  });
}

const request = createSourcingRunSchema.parse({
  idempotencyKey: "sourcing-guadeloupe",
  request: { name: "Agro Guadeloupe", territory: "971", activityCodes: ["01"], employeeMin: 5, employeeMax: 19, targetCount: 1 },
});

beforeEach(() => {
  closeProspectCrmDatabase();
  const directory = mkdtempSync(join(tmpdir(), "caraaios-sourcing-test-"));
  registryPath = join(directory, "sirene.sqlite");
  feedPath = join(directory, "sector-feed.json");
  vi.stubEnv("PROSPECTS_CRM_DB_PATH", join(directory, "crm.sqlite"));
  vi.stubEnv("ANTILLES_GUYANE_ENTERPRISE_DB_PATH", registryPath);
  vi.stubEnv("PROSPECT_SECTOR_EVIDENCE_PATH", feedPath);
});
afterEach(() => {
  closeProspectCrmDatabase();
  vi.unstubAllEnvs();
});

describe("sourcing Sirene inclusif", () => {
  const bioEvidence = {
    source: "agence_bio", category: "certification", claim: "Opérateur certifié", url: "https://example.fr/certificat",
    territory: "971", referenceDate: "2026-04-10",
  };
  function writeBioFeed(companies: Record<string, Array<typeof bioEvidence>>) {
    writeFileSync(feedPath,JSON.stringify({ schemaVersion: 1, observedAt: "2026-12-09", companies }));
  }

  it("prioritizes exact public feed identities and keeps ineligible observations with their evidence", () => {
    const registry = seedRegistry();
    for (const siren of ["090000001", "190000002", "190000003", "190000004"]) {
      company(registry, siren, siren === "190000003" ? "00" : "03");
      local(registry, siren);
    }
    registry.close();
    writeBioFeed({
      "190000002": [bioEvidence, bioEvidence],
      "190000003": [bioEvidence],
      "190000004": [{...bioEvidence, territory:"972"}],
      "190000005": [bioEvidence],
    });
    const run = createSourcingRun({ ...request, request: { ...request.request, priorityFeeds:["agence_bio"] } });
    expect(run).toMatchObject({ state: "target_reached", source: { priority: {
      selected: ["agence_bio"], observedAt:"2026-12-09", candidates: 3,
    }}, counts: {target:1, outside:1, uncertain:1, total:3} });
    const entries = getSourcingPage(run.id,{ limit:10 }).entries;
    expect(entries.map(({siren,classification,reasonCodes}) => ({siren,classification,reasonCodes}))).toEqual([
      {siren:"190000002",classification:"target",reasonCodes:["criteria_met"]},
      {siren:"190000003",classification:"outside",reasonCodes:["workforce_outside"]},
      {siren:"190000005",classification:"uncertain",reasonCodes:["official_identity_unconfirmed"]},
    ]);
    expect(entries[0].feedEvidence).toEqual([{...bioEvidence, observedAt:"2026-12-09",siret:null}]);
    expect(() => assertSourcingQualificationInput(run.id,"190000005")).toThrow("ne répond pas");
  });

  it.each([
    ["rge", "43.21A", "43"],
    ["icpe", "23.61Z", "23"],
    ["transport_routier", "49.41A", "49"],
    ["formation_pro", "85.59A", "85"],
  ] as const)("prioritizes %s outside the agricultural cohort", (source, naf, prefix) => {
    const registry = seedRegistry();
    const siren = "190000002";
    const siret = siren + "00001";
    company(registry, siren, "03", naf);
    local(registry, siren, "00001", {naf});
    registry.close();
    const evidence = {...bioEvidence, source, siret};
    writeBioFeed({[siren]: [evidence]});
    const run = createSourcingRun({...request, request: {...request.request, activityCodes:[prefix], priorityFeeds:[source]}});
    const [entry] = getSourcingPage(run.id, {limit:10}).entries;
    expect(entry).toMatchObject({siren, classification:"target", feedEvidence:[evidence]});
  });

  it("continues on Sirene after the immutable seed phase without double-counting a seeded company", () => {
    const registry = seedRegistry();
    company(registry,"190000002","03");
    local(registry,"190000002");
    company(registry,"190000006","03");
    local(registry,"190000006");
    registry.close();
    writeBioFeed({"190000002":[bioEvidence]});
    const input = {...request, request:{...request.request, targetCount:2, priorityFeeds:["agence_bio" as const]}};
    const first = createSourcingRun(input);
    expect(first).toMatchObject({state:"running",counts:{target:1,total:1}});
    writeBioFeed({"190000002":[{...bioEvidence, claim:"Nouveau relevé"}], "190000005":[bioEvidence]});
    const completed = advanceSourcingRun(first.id);
    expect(completed).toMatchObject({state:"target_reached",counts:{target:2,total:2}});
    const entries = getSourcingPage(first.id,{limit:10}).entries;
    expect(entries.map((item) => item.siren)).toEqual(["190000002","190000006"]);
    expect(entries[0].feedEvidence?.[0].claim).toBe(bioEvidence.claim);
    expect(entries[1].feedEvidence).toBeUndefined();
    expect(createSourcingRun(input)).toEqual(completed);
  });

  it("rejects a selected source without a territorial observation when coverage is unavailable", () => {
    seedRegistry().close();
    writeBioFeed({"190000005":[{...bioEvidence, territory:"972"}]});
    expect(() => createSourcingRun({...request, request:{...request.request, priorityFeeds:["agence_bio"]}}))
      .toThrow("Sources prioritaires non disponibles");
    expect(listSourcingRuns().runs).toEqual([]);
  });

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
    expect(run.counts).toEqual({ target: 1, surplus: 1, outside: 2, uncertain: 2, existing: 0, total: 6 });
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

  it("counts only new accounts, archives CRM matches and leaves homonyms or generic names alone", () => {
    const registry = seedRegistry();
    for (let index = 1; index <= 7; index++) {
      const siren = String(110_000_000 + index);
      company(registry, siren, "03");
      local(registry, siren);
    }
    registry.exec("UPDATE companies SET legal_name='ENTREPRENEUR INDIVIDUEL' WHERE siren='110000006'");
    registry.close();
    const exact = existing("Ancienne dénomination", { siren: "110000001" });
    const localName = existing("Entreprise 110000002");
    existing("Entreprise 110000003", { siren: "999000003" });
    existing("Entreprise 110000004", { city: "Autre commune" });
    existing("Entreprise 110000005");
    existing("Entreprise 110000005");
    existing("ENTREPRENEUR INDIVIDUEL");
    existing("Entreprise 110000007", { city: "" });

    const run = createSourcingRun({ ...request, request: { ...request.request, targetCount: 3 } });
    expect(run).toMatchObject({ noveltyPolicy: "new_crm_only", state: "target_reached",
      counts: { target: 3, surplus: 0, outside: 0, uncertain: 2, existing: 2, total: 7 } });
    expect(getSourcingPage(run.id, { limit: 6, classification: "target" }).entries.map(({ siren }) => siren)).toEqual([
      "110000003", "110000004", "110000006",
    ]);
    expect(getSourcingPage(run.id, { limit: 6, classification: "existing" }).entries).toMatchObject([
      { classification: "existing", crmCompanyId: exact.id, reasonCodes: ["crm_existing_identity"] },
      { classification: "existing", crmCompanyId: localName.id, reasonCodes: ["crm_existing_name_commune"] },
    ]);
    expect(getSourcingPage(run.id, { limit: 6, classification: "outside" }).entries).toEqual([]);
    expect(getSourcingPage(run.id, { limit: 6, classification: "uncertain" }).entries).toMatchObject([
      { crmMatch: { kind: "ambiguous", companyId: null }, reasonCodes: ["crm_ambiguous_identity"] },
      { crmMatch: { kind: "ambiguous", companyId: null }, reasonCodes: ["crm_ambiguous_identity"] },
    ]);
    expect(() => assertSourcingQualificationInput(run.id, "110000001")).toThrow("ne répond pas");
  });

  it("rechecks CRM membership when preparing a prior list without rewriting the collectible history", () => {
    const registry = seedRegistry();
    company(registry, "120000001", "03");
    local(registry, "120000001");
    company(registry, "120000002", "03");
    local(registry, "120000002");
    registry.close();
    const original = createSourcingRun({ ...request, request: { ...request.request, targetCount: 2 } });
    existing("Compte créé après la collecte", { siren: "120000001" });
    const preparation = prepareSourcingRun(original.id, sourcingPreparationSchema.parse({ idempotencyKey: "after-sourcing" }));
    expect(preparation.counts).toMatchObject({ eligible: 2, alreadyInCrm: 1, enqueued: 1 });
    expect(getSourcingRun(original.id)).toEqual(original);
  });

  it("rechecks placed accounts at enqueue while replaying the same job receipt", () => {
    const registry = seedRegistry();
    company(registry, "130000001", "03");
    local(registry, "130000001");
    company(registry, "130000002", "03");
    local(registry, "130000002");
    registry.close();
    const run = createSourcingRun({ ...request, request: { ...request.request, targetCount: 2 } });
    const companies = getSourcingPage(run.id, { classification: "target", limit: 3 }).entries.map(({companyInput}) => companyInput);
    existing("Entreprise 130000001", { city: "" });
    const payload = { idempotencyKey: "late-existing-account", companies, config: {
      campaign: "auto" as const, discoverEmployees: false, maxProfiles: 25, maxApifyUsd: 0, perCompanyApifyUsd: .15, mode: "auto" as const,
    } };
    const job = createPipelineJob(payload);
    expect(job.items.map(({ input }) => input.registrySiren)).toEqual(["130000002"]);
    existing("Entreprise 130000002");
    expect(createPipelineJob(payload).id).toBe(job.id);
    const skipped = createPipelineJob({ ...payload, idempotencyKey: "all-now-existing" });
    expect(skipped).toMatchObject({ state: "completed", items: [] });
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
