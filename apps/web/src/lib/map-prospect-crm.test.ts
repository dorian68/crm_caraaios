import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prospect-factory-db", () => ({ ProspectFactoryInputError: class extends Error {}, getProspectFactoryById: vi.fn() }));
vi.mock("@/lib/prospect-email-schedule", () => ({ reconcileEmailSchedules: vi.fn(async () => null) }));

vi.mock("@/lib/map-prospect-source", () => ({
  MapProspectSourceError: class extends Error {},
  resolveMapProspect: vi.fn(async ({ siren, siret }: { siren: string; siret?: string }) => ({
    siren, siret: siret ?? `${siren}00010`,
    input: {
      warehouseId: `map:FR:SIREN:${siren}`,
      snapshot: { dedupeKey: `FR:SIREN:${siren}`, companyName: "SIMULATION Carte", commercialName: null,
        country: "France", territory: "Guadeloupe", region: "Guadeloupe", city: "Les Abymes", vertical: "Services",
        recordOrigin: "interactive_map_sirene", sourceUrls: `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`,
        leadScore: 0, certification: "bronze" }, enrichment: { address: "Adresse simulée" }
    }, source: { sourceUrl: `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`, referenceDate: "2026-11-02", establishmentCount: 2 }
  }))
}));

import { GET, POST } from "@/app/api/prospect-factory/crm/map-prospects/route";
import { POST as addWarehouseAccount } from "@/app/api/prospect-factory/crm/prospects/route";
import { GET as openAccount } from "@/app/api/prospect-factory/crm/prospects/[id]/route";
import { getProspectFactoryById } from "./prospect-factory-db";
import { addProspect, closeProspectCrmDatabase, createProspectContact, getProspect, getProspectByFrenchIdentity, listProspectActivities, listProspects, updateProspect } from "./prospect-factory-crm-db";
import { resolveMapProspect } from "./map-prospect-source";
import type { TrackedProspect } from "./prospect-factory-crm-contract";

const directory = mkdtempSync(join(tmpdir(), "caraaios-map-crm-simulation-"));
const dbPath = join(directory, "SIMULATION.sqlite");
function request(method: string, identity: unknown, authorized = true) {
  const url = method === "GET" ? `http://localhost/api/prospect-factory/crm/map-prospects?${new URLSearchParams(identity as Record<string,string>)}` : "http://localhost/api/prospect-factory/crm/map-prospects";
  return new NextRequest(url, { method, headers: { "Content-Type": "application/json", ...(authorized ? { "x-admin-token": "simulation-map-only" } : {}) }, ...(method === "POST" ? { body: JSON.stringify(identity) } : {}) });
}
beforeEach(() => {
  closeProspectCrmDatabase();
  process.env.PROSPECTS_CRM_DB_PATH = dbPath;
  process.env.ADMIN_ACCESS_TOKEN = "simulation-map-only";
  process.env.ADMIN_SESSION_SECRET = "simulation-map-session-only";
  process.env.ADMIN_ROLE = "DATA_ADMIN";
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
  vi.clearAllMocks();
});
afterAll(() => { closeProspectCrmDatabase(); rmSync(directory, { recursive: true, force: true }); });

describe("interactive map to CRM identity and persistence", () => {
  it("creates one sourced account for repeated clicks and another establishment, then restores it after reopen", async () => {
    const identity = { siren: "123456789", siret: "12345678900010" };
    const responses = await Promise.all([POST(request("POST", identity)), POST(request("POST", identity))]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const first = await responses[0].json() as { prospect: TrackedProspect; href: string };
    expect(first.prospect.market).toMatchObject(identity);
    expect(first.prospect.contacts).toEqual([]);
    expect(first.href).toContain(`crmDrawer=${first.prospect.id}`);
    const otherLocation = await POST(request("POST", { siren: identity.siren, siret: "12345678900028" }));
    expect((await otherLocation.json()).prospect.id).toBe(first.prospect.id);
    expect(listProspects({ limit: 10 }).total).toBe(1);
    expect(listProspectActivities(first.prospect.id)).toHaveLength(1);
    expect(listProspectActivities(first.prospect.id)[0].metadata).toMatchObject({ siren: identity.siren, source: "interactive_map" });
    closeProspectCrmDatabase();
    expect(getProspect(first.prospect.id)?.market.siret).toBe(identity.siret);
  });

  it.each(["FR:SIREN:123456789", "SIREN:123456789", "FR:SIRET:12345678900010", "SIRET:12345678900010"])("recognizes legacy warehouse identity %s without altering commercial work", async dedupeKey => {
    const original = addProspect({ warehouseId: "warehouse-existing", snapshot: { dedupeKey, companyName: "SIMULATION Déjà suivi", commercialName: null,
      country: "France", territory: "Guadeloupe", region: null, city: null, vertical: null, recordOrigin: "legacy", sourceUrls: "https://example.test", leadScore: 90, certification: "gold" } });
    updateProspect(original.id, { qualification: { status: "contacted", notes: "Note commerciale conservée" }, enrichment: { phone: "+590590000001" } });
    const contact = createProspectContact(original.id, { name: "SIMULATION Contact", email: "contact@example.test" });
    const before = getProspect(original.id)!;
    const response = await POST(request("POST", { siren: "123456789" }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.prospect).toEqual(before);
    expect(payload.prospect.contacts[0].id).toBe(contact.id);
    expect(resolveMapProspect).not.toHaveBeenCalled();
    expect(getProspectByFrenchIdentity("123456789")?.id).toBe(original.id);
  });

  it("opens a map account through the authenticated CRM detail route even when the warehouse is unavailable", async () => {
    const { prospect } = await (await POST(request("POST", { siren: "123456789" }))).json() as { prospect: TrackedProspect };
    vi.mocked(getProspectFactoryById).mockRejectedValue(new Error("SIMULATION warehouse unavailable"));
    const detailRequest = new NextRequest(`http://localhost/api/prospect-factory/crm/prospects/${prospect.id}`, { headers: { "x-admin-token": "simulation-map-only" } });
    const response = await openAccount(detailRequest, { params: Promise.resolve({ id: prospect.id }) });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({ canonical: null, prospect: { id: prospect.id, warehouseId: "map:FR:SIREN:123456789" } });
    expect(payload.activities).toHaveLength(1);
    expect(payload.activities[0].subject).toBe("Ajout depuis la carte");
    expect(getProspectFactoryById).not.toHaveBeenCalled();
  });

  it("rolls back the account and its public identifiers if the source event fails", async () => {
    listProspects({ limit: 1 });
    const fixture = new DatabaseSync(dbPath);
    fixture.exec("CREATE TRIGGER simulation_fail_map_event BEFORE INSERT ON prospect_factory_activities WHEN NEW.subject='Ajout depuis la carte' BEGIN SELECT RAISE(ABORT,'SIMULATION source event failure'); END;");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await POST(request("POST", { siren: "123456789" }))).status).toBe(503);
      expect(listProspects({ limit: 10 }).total).toBe(0);
    } finally { fixture.close(); log.mockRestore(); }
  });

  it("also reuses a map account when the same company is later added through the warehouse explorer", async () => {
    const first = await (await POST(request("POST", { siren: "123456789" }))).json();
    updateProspect(first.prospect.id, { qualification: { status: "contacted", notes: "SIMULATION travail conservé" } });
    vi.mocked(getProspectFactoryById).mockResolvedValue({ warehouseId: "warehouse-copy", siren: "123456789", dedupeKey: "FR:SIREN:123456789" } as NonNullable<Awaited<ReturnType<typeof getProspectFactoryById>>>);
    const response = await addWarehouseAccount(request("POST", { warehouseId: "warehouse-copy" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ created: false, prospect: { id: first.prospect.id, qualification: { status: "contacted", notes: "SIMULATION travail conservé" } } });
    expect(listProspects({ limit: 10 }).total).toBe(1);
    expect(listProspectActivities(first.prospect.id)).toHaveLength(1);
  });

  it("requires CRM authentication even for lookup, and rejects mismatched or client-forged records before resolving sources", async () => {
    expect((await GET(request("GET", { siren: "123456789" }, false))).status).toBe(401);
    expect((await POST(request("POST", { siren: "123456789" }, false))).status).toBe(401);
    expect((await POST(request("POST", { siren: "123456789", siret: "98765432100010" }))).status).toBe(422);
    expect((await POST(request("POST", { siren: "123456789", companyName: "forged" }))).status).toBe(422);
    expect(resolveMapProspect).not.toHaveBeenCalled();
    expect(await (await GET(request("GET", { siren: "123456789" }))).json()).toMatchObject({ prospect: null, href: null });
  });
});
