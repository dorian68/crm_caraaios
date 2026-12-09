import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prospect-factory-db", () => {
  class ProspectFactoryInputError extends Error {}
  return {
    ProspectFactoryInputError,
    getProspectFactoryById: vi.fn(async (warehouseId: string) => ({
      warehouseId,
      dedupeKey: "source:acme",
      companyName: "Acme Caraïbes",
      commercialName: "Acme",
      country: "France",
      territory: "Guadeloupe",
      region: "Guadeloupe",
      city: "Les Abymes",
      vertical: "Construction",
      activityDetail: "Travaux d'installation électrique",
      employeeRange: "10 à 19 salariés",
      contactName: "Contact public",
      email: "source@acme.test",
      phone: "+590 590 00 00 00",
      website: "https://acme.test",
      leadScore: 88,
      prioritySegment: null,
      certification: "gold",
      qualityReasons: [],
      recordOrigin: "sirene",
      sourceType: "public",
      sourceUrls: "https://example.test/source/acme",
      sourceReferenceDate: null,
      retrievedAt: null,
      administrativeStatus: null,
      siren: "123456789",
      siret: null,
      businessId: null
    }))
  };
});

import { GET as getDetail, PATCH as patchDetail } from "./prospects/[id]/route";
import { GET as getActivities, POST as postActivity } from "./prospects/[id]/activities/route";
import { GET as getStrategy } from "./prospects/[id]/strategy/route";
import { GET as getProspects, POST as postProspect } from "./prospects/route";
import { getProspectFactoryById } from "@/lib/prospect-factory-db";
import { addProspect, addProspectActivity, closeProspectCrmDatabase } from "@/lib/prospect-factory-crm-db";
import type { ProspectActivityPage } from "@/lib/prospect-factory-crm-contract";

const temporaryDirectory = mkdtempSync(join(tmpdir(), "guad-prospect-crm-routes-"));
const databasePath = join(temporaryDirectory, "prospect-factory-crm.sqlite");
const environment = process.env as Record<string, string | undefined>;

function request(path: string, init: { method?: string; body?: string; headers?: HeadersInit } = {}) {
  return new NextRequest(`http://localhost${path}`, {
    ...init,
    headers: {
      "x-admin-token": "crm-route-test-token",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers
    }
  });
}

function createProspect() {
  return addProspect({
    warehouseId: "warehouse-001",
    snapshot: {
      dedupeKey: "source:acme",
      companyName: "Acme Caraïbes",
      commercialName: "Acme",
      country: "France",
      territory: "Guadeloupe",
      region: "Guadeloupe",
      city: "Les Abymes",
      vertical: "Construction",
      recordOrigin: "sirene",
      sourceUrls: "https://example.test/source/acme",
      leadScore: 88,
      certification: "gold"
    }
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  environment.ADMIN_ACCESS_TOKEN = "crm-route-test-token";
  environment.ADMIN_SESSION_SECRET = "crm-route-test-session-secret";
  environment.ADMIN_ROLE = "DATA_ADMIN";
  environment.PROSPECTS_CRM_DB_PATH = databasePath;
  closeProspectCrmDatabase();
  rmSync(databasePath, { force: true });
  rmSync(`${databasePath}-shm`, { force: true });
  rmSync(`${databasePath}-wal`, { force: true });
});

afterAll(() => {
  closeProspectCrmDatabase();
  rmSync(temporaryDirectory, { recursive: true, force: true });
});

describe("Prospect Factory CRM detail routes", () => {
  it("exposes canonical strategy notes whose titles do not contain the word strategy", async () => {
    const prospect = createProspect();
    const analysis = addProspectActivity(prospect.id, { type: "note", subject: "Analyse B2B complète — Acme — 2026-10-13", body: "Dossier complet", actorRole: "DATA_ADMIN" })!;
    const correction = addProspectActivity(prospect.id, { type: "note", subject: "Périmètre corrigé", body: "Précision sourcée", actorRole: "DATA_ADMIN", metadata: { source_urls: ["https://example.test/source"] } })!;
    // Emulate the canonical MCP events in this isolated test database.
    const fixtureDatabase = new DatabaseSync(databasePath);
    fixtureDatabase.prepare("UPDATE prospect_factory_activities SET detail_type='strategy' WHERE id IN (?,?)").run(analysis.activity.id, correction.activity.id);
    fixtureDatabase.close();
    const response = await getStrategy(request(`/api/prospect-factory/crm/prospects/${prospect.id}/strategy`), { params: Promise.resolve({ id: prospect.id }) });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.reports).toEqual([
      expect.objectContaining({ title: "Analyse B2B complète — Acme — 2026-10-13", kind: "analysis", body: "Dossier complet" }),
      expect.objectContaining({ title: "Périmètre corrigé", kind: "note", sourceUrls: ["https://example.test/source"] })
    ]);
  });

  it("reads the complete account strategy even when it is older than the last 100 activities", async () => {
    const prospect = createProspect();
    const title = "Analyse stratégique complète — Reporting Operations — 2026-10-03";
    for (const part of [3, 2, 1]) addProspectActivity(prospect.id, {
      type: "note", subject: `${title} (${part}/3)`, body: `Partie ${part}`, actorRole: "DATA_ADMIN",
      occurredAt: "2026-10-03T10:00:00.000Z"
    });
    for (let index = 0; index < 101; index++) addProspectActivity(prospect.id, {
      type: "note", subject: "Suivi quotidien", body: `Note récente ${index}`, actorRole: "DATA_ADMIN",
      occurredAt: "2026-10-13T10:00:00.000Z"
    });
    const response = await getStrategy(request(`/api/prospect-factory/crm/prospects/${prospect.id}/strategy`), {
      params: Promise.resolve({ id: prospect.id })
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ reports: [{
      title, body: "Partie 1\n\nPartie 2\n\nPartie 3", partCount: 3, expectedPartCount: 3, missingParts: []
    }] });
  });

  it("lists the pipeline without optional filters and adds prospects idempotently", async () => {
    createProspect();
    const list = await getProspects(request("/api/prospect-factory/crm/prospects"));
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ total: 1, prospects: [{ warehouseId: "warehouse-001" }], counts: { total: 1 } });

    const existing = await postProspect(request("/api/prospect-factory/crm/prospects", {
      method: "POST",
      body: JSON.stringify({ warehouseId: "warehouse-001" })
    }));
    expect(existing.status).toBe(200);
    expect(await existing.json()).toMatchObject({ created: false, prospect: { warehouseId: "warehouse-001" } });

    const created = await postProspect(request("/api/prospect-factory/crm/prospects", {
      method: "POST",
      body: JSON.stringify({ warehouseId: "warehouse-002" })
    }));
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      created: true,
      prospect: {
        warehouseId: "warehouse-002",
        snapshot: {
          contactName: "Contact public",
          email: "source@acme.test",
          phone: "+590 590 00 00 00",
          website: "https://acme.test",
          activityDetail: "Travaux d'installation électrique",
          employeeRange: "10 à 19 salariés"
        },
        enrichment: { contactName: null, email: null, phone: null, website: null }
      }
    });
  });

  it("returns the tracked record, current canonical row and timeline without public caching", async () => {
    const prospect = createProspect();
    const response = await getDetail(request(`/api/prospect-factory/crm/prospects/${prospect.id}`), {
      params: Promise.resolve({ id: prospect.id })
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      prospect: { id: prospect.id, warehouseId: "warehouse-001" },
      canonical: { warehouseId: "warehouse-001", companyName: "Acme Caraïbes" },
      activities: []
    });
  });

  it("returns independent Kanban pages and validates stage offsets", async () => {
    createProspect();
    const response = await getProspects(request("/api/prospect-factory/crm/prospects?board=1"));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.total).toBe(1);
    expect(payload.columns).toHaveLength(9);
    expect(payload.columns.find((column: { status: string }) => column.status === "to_qualify")).toMatchObject({ total: 1, limit: 25, offset: 0 });
    for (const invalid of ["not-json", JSON.stringify({ opportunity: -1 }), JSON.stringify({ wrong: 0 }), JSON.stringify({ opportunity: 1.5 })]) {
      const rejected = await getProspects(request(`/api/prospect-factory/crm/prospects?board=1&columnOffsets=${encodeURIComponent(invalid)}`));
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({ code: "INVALID_COLUMN_OFFSETS" });
    }
    const next = await getProspects(request(`/api/prospect-factory/crm/prospects?board=1&columnOffsets=${encodeURIComponent(JSON.stringify({ to_qualify: 25 }))}`));
    expect(await next.json()).toMatchObject({ total: 1, prospects: [], columns: expect.arrayContaining([expect.objectContaining({ status: "to_qualify", total: 1, offset: 25 })]) });
  });

  it.each([
    `mcp:${"a".repeat(64)}`,
    "manual:3536542b-3dbb-4ee7-80c6-ab2c4652f8f8",
    `qualification:${"b".repeat(48)}`
  ])("opens CRM-created accounts and their strategy without a warehouse reference (%s)", async (warehouseId) => {
    const source = createProspect();
    const prospect = addProspect({ warehouseId, snapshot: { ...source.snapshot, dedupeKey: warehouseId, recordOrigin: "caraaios_mcp" } });
    const activity = addProspectActivity(prospect.id, { type: "note", subject: "Analyse stratégique", body: "Dossier du compte", actorRole: "DATA_ADMIN" })!;
    const response = await getDetail(request(`/api/prospect-factory/crm/prospects/${prospect.id}`), { params: Promise.resolve({ id: prospect.id }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ prospect: { id: prospect.id, warehouseId }, canonical: null, activities: [{ id: activity.activity.id, body: "Dossier du compte" }] });
    expect(getProspectFactoryById).not.toHaveBeenCalled();
  });

  it("updates strictly and returns the current record on an optimistic-lock conflict", async () => {
    const prospect = createProspect();
    const first = await patchDetail(request(`/api/prospect-factory/crm/prospects/${prospect.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        expectedVersion: prospect.version,
        enrichment: { email: "contact@acme.test", website: "https://acme.test" },
        qualification: { status: "in_conversation", notes: "Premier échange." }
      })
    }), { params: Promise.resolve({ id: prospect.id }) });

    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      prospect: { version: 2, enrichment: { email: "contact@acme.test" } },
      activities: [{ type: "enrichment" }, { type: "status_change" }]
    });

    const stale = await patchDetail(request(`/api/prospect-factory/crm/prospects/${prospect.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: 1, qualification: { notes: "Écriture obsolète" } })
    }), { params: Promise.resolve({ id: prospect.id }) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "VERSION_CONFLICT", current: { version: 2 } });

    const unsafeUrl = await patchDetail(request(`/api/prospect-factory/crm/prospects/${prospect.id}`, {
      method: "PATCH",
      body: JSON.stringify({ expectedVersion: 2, enrichment: { website: "javascript:alert(1)" } })
    }), { params: Promise.resolve({ id: prospect.id }) });
    expect(unsafeUrl.status).toBe(422);
  });

  it("records an authenticated activity atomically and exposes its timeline", async () => {
    const prospect = createProspect();
    const created = await postActivity(request(`/api/prospect-factory/crm/prospects/${prospect.id}/activities`, {
      method: "POST",
      body: JSON.stringify({
        type: "call",
        direction: "outbound",
        outcome: "reached",
        body: "Échange avec le décideur.",
        statusAfter: "contacted",
        nextActionAt: "2026-09-10T09:00:00.000Z"
      })
    }), { params: Promise.resolve({ id: prospect.id }) });

    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    expect(await created.json()).toMatchObject({
      activity: { type: "call", actorRole: "DATA_ADMIN" },
      prospect: { version: 2, qualification: { status: "contacted" } }
    });

    const timeline = await getActivities(request(`/api/prospect-factory/crm/prospects/${prospect.id}/activities?limit=25`), {
      params: Promise.resolve({ id: prospect.id })
    });
    expect(timeline.status).toBe(200);
    expect(await timeline.json()).toMatchObject({ activities: [{ type: "call", body: "Échange avec le décideur." }] });
  });

  it("accepts the detailed note payload sent by the activity form", async () => {
    const prospect = createProspect();
    const created = await postActivity(request(`/api/prospect-factory/crm/prospects/${prospect.id}/activities`, {
      method: "POST",
      body: JSON.stringify({
        type: "note",
        detailType: "note",
        direction: "internal",
        contactId: null,
        subject: null,
        body: "Contexte utile pour le prochain échange.",
        occurredAt: "2026-10-12T09:00:00.000Z"
      })
    }), { params: Promise.resolve({ id: prospect.id }) });

    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      activity: { type: "note", detailType: "note", body: "Contexte utile pour le prochain échange." },
      prospect: { qualification: { nextActionLabel: null, nextActionAt: null } }
    });
  });

  it("pages beyond 100 activities with identical timestamps without gaps or duplicates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-13T09:00:00.000Z"));
    try {
      const prospect = createProspect();
      const originalIds = Array.from({ length: 103 }, (_, index) => addProspectActivity(prospect.id, {
        type: "note", body: `Note ${index + 1}`, actorRole: "DATA_ADMIN",
        occurredAt: "2026-10-12T09:00:00.000Z"
      })!.activity.id);
      const path = `/api/prospect-factory/crm/prospects/${prospect.id}/activities`;
      const context = { params: Promise.resolve({ id: prospect.id }) };
      const first = await getActivities(request(path), context);
      expect(first.status).toBe(200);
      const firstPage = await first.json() as ProspectActivityPage;
      expect(firstPage.activities).toHaveLength(100);
      expect(firstPage.nextCursor).toBe(firstPage.activities.at(-1)?.id);

      // A new entry must not move or duplicate entries on the older page.
      addProspectActivity(prospect.id, { type: "note", body: "Nouvelle note", actorRole: "DATA_ADMIN" });
      const second = await getActivities(request(`${path}?cursor=${firstPage.nextCursor}`), context);
      expect(second.status).toBe(200);
      const secondPage = await second.json() as ProspectActivityPage;
      expect(secondPage.activities).toHaveLength(3);
      expect(secondPage.nextCursor).toBeNull();
      expect([...firstPage.activities, ...secondPage.activities].map((item) => item.id)).toEqual(originalIds.reverse());
    } finally {
      vi.useRealTimers();
    }
  }, 10_000);

  it.each(["not-a-uuid", "00000000-0000-4000-8000-000000000001"])("rejects an invalid or missing activity cursor: %s", async (cursor) => {
    const prospect = createProspect();
    const response = await getActivities(request(`/api/prospect-factory/crm/prospects/${prospect.id}/activities?cursor=${cursor}`), {
      params: Promise.resolve({ id: prospect.id })
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "INVALID_ACTIVITY_CURSOR" });
  });

  it("rejects a cursor belonging to a different prospect", async () => {
    const prospect = createProspect();
    const other = addProspect({ warehouseId: "warehouse-other", snapshot: { ...prospect.snapshot, dedupeKey: "source:other" } });
    const foreignActivity = addProspectActivity(other.id, { type: "note", body: "Autre fiche", actorRole: "DATA_ADMIN" })!;
    const response = await getActivities(request(`/api/prospect-factory/crm/prospects/${prospect.id}/activities?cursor=${foreignActivity.activity.id}`), {
      params: Promise.resolve({ id: prospect.id })
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "INVALID_ACTIVITY_CURSOR" });
  });

  it("persists a detailed outbound activity and its scheduled follow-up", async () => {
    const prospect = createProspect();
    const path = `/api/prospect-factory/crm/prospects/${prospect.id}/activities`;
    const created = await postActivity(request(path, {
      method: "POST",
      body: JSON.stringify({
        type: "email",
        detailType: "linkedin_message",
        direction: "outbound",
        outcome: "follow_up",
        subject: "Prise de contact",
        body: "Message envoyé au décideur.",
        occurredAt: "2026-10-12T09:00:00.000Z",
        nextActionLabel: "  Envoyer une proposition  ",
        nextActionAt: "2026-10-15T09:00:00.000Z",
        statusAfter: "contacted"
      })
    }), { params: Promise.resolve({ id: prospect.id }) });

    const expectedActivity = {
      type: "email",
      detailType: "linkedin_message",
      direction: "outbound",
      nextActionLabel: "Envoyer une proposition",
      nextActionAt: "2026-10-15T09:00:00.000Z"
    };
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      activity: expectedActivity,
      prospect: { qualification: {
        status: "contacted",
        nextActionLabel: "Envoyer une proposition",
        nextActionAt: "2026-10-15T09:00:00.000Z"
      } }
    });

    const timeline = await getActivities(request(path), { params: Promise.resolve({ id: prospect.id }) });
    expect(await timeline.json()).toMatchObject({ activities: [expectedActivity] });
  });

  it("records an idempotent planned internal follow-up without marking a contact approached",async()=>{
    const prospect=createProspect();
    addProspectActivity(prospect.id,{type:"note",body:"Tâche existante à préserver",nextActionAt:"2026-11-18T08:00:00.000Z",nextActionLabel:"Action existante",actorRole:"DATA_ADMIN"});
    const path=`/api/prospect-factory/crm/prospects/${prospect.id}/activities`;
    const payload={type:"note",detailType:"follow_up",direction:"internal",body:"Vérifier la stratégie avant de programmer.",nextActionAt:"2026-11-19T08:00:00.000Z",nextActionLabel:"Vérifier le contact",preserveEarlierNextAction:true,idempotencyKey:"planned-contact-test",reportingTimezone:"Europe/Paris"};
    const execute=()=>postActivity(request(path,{method:"POST",body:JSON.stringify(payload)}),{params:Promise.resolve({id:prospect.id})});
    const first=await execute();const second=await execute();
    expect(first.status).toBe(201);expect(second.status).toBe(201);
    const a=await first.json();const b=await second.json();
    expect(a.activity.id).toBe(b.activity.id);
    expect(a.activity).toMatchObject({eventType:"follow_up_scheduled",direction:"internal",nextActionAt:payload.nextActionAt});
    expect(a.prospect.qualification.lastContactedAt).toBe(prospect.qualification.lastContactedAt);
    expect(a.prospect.qualification.status).toBe(prospect.qualification.status);
    expect(a.prospect.qualification).toMatchObject({nextActionAt:"2026-11-18T08:00:00.000Z",nextActionLabel:"Action existante"});
    const timeline=await getActivities(request(path),{params:Promise.resolve({id:prospect.id})});
    const activities=(await timeline.json()).activities;
    expect(activities.filter((r:{id:string})=>r.id===a.activity.id)).toHaveLength(1);
  });

  it.each([
    { description: "an unknown activity detail type", invalidFields: { detailType: "fax" } },
    { description: "an oversized next-action label", invalidFields: { nextActionLabel: "x".repeat(501) } }
  ])("rejects $description without writing an activity", async ({ invalidFields }) => {
    const prospect = createProspect();
    const path = `/api/prospect-factory/crm/prospects/${prospect.id}/activities`;
    const response = await postActivity(request(path, {
      method: "POST",
      body: JSON.stringify({ type: "note", body: "Note", ...invalidFields })
    }), { params: Promise.resolve({ id: prospect.id }) });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "INVALID_ACTIVITY" });
    const timeline = await getActivities(request(path), { params: Promise.resolve({ id: prospect.id }) });
    expect(await timeline.json()).toMatchObject({ activities: [] });
  });

  it("rejects unauthenticated access and client-controlled actor roles", async () => {
    const prospect = createProspect();
    const anonymous = await getDetail(new NextRequest(`http://localhost/api/prospect-factory/crm/prospects/${prospect.id}`), {
      params: Promise.resolve({ id: prospect.id })
    });
    expect(anonymous.status).toBe(401);

    const spoofed = await postActivity(request(`/api/prospect-factory/crm/prospects/${prospect.id}/activities`, {
      method: "POST",
      body: JSON.stringify({ type: "note", body: "Note", actorRole: "SUPER_ADMIN" })
    }), { params: Promise.resolve({ id: prospect.id }) });
    expect(spoofed.status).toBe(422);
  });
});
