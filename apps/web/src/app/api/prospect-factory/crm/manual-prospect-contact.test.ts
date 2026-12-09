import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prospect-factory-db", () => {
  class ProspectFactoryInputError extends Error {}
  return { ProspectFactoryInputError, getProspectFactoryById: vi.fn(() => { throw new Error("Manual creation must not read the warehouse."); }) };
});

import { POST as createAccount } from "./prospects/route";
import { POST as enqueue } from "../calls/queue/route";
import { closeProspectCrmDatabase, getProspect, listProspects } from "@/lib/prospect-factory-crm-db";
import type { TrackedProspect } from "@/lib/prospect-factory-crm-contract";

const temporary = mkdtempSync(join(tmpdir(), "caraaios-manual-contact-test-"));
const databasePath = join(temporary, "SIMULATION-crm.sqlite");
const environment = process.env as Record<string, string | undefined>;

function request(path: string, body: unknown) {
  return new NextRequest(`http://localhost${path}`, { method: "POST", headers: { "Content-Type": "application/json", "x-admin-token": "manual-contact-simulated-only" }, body: JSON.stringify(body) });
}

beforeEach(() => {
  closeProspectCrmDatabase();
  environment.PROSPECTS_CRM_DB_PATH = databasePath;
  environment.ADMIN_ACCESS_TOKEN = "manual-contact-simulated-only";
  environment.ADMIN_SESSION_SECRET = "manual-contact-simulated-session-only";
  environment.ADMIN_ROLE = "DATA_ADMIN";
  for (const suffix of ["", "-shm", "-wal"]) rmSync(`${databasePath}${suffix}`, { force: true });
});

afterAll(() => { closeProspectCrmDatabase(); rmSync(temporary, { recursive: true, force: true }); });

describe("manual CRM account and callable person", () => {
  it("returns a persisted named contact whose native identity can be explicitly queued", async () => {
    const response = await createAccount(request("/api/prospect-factory/crm/prospects", {
      manual: true, companyName: "SIMULATION Création avec interlocuteur", country: "France", territory: "France",
      contactName: "Camille SIMULATION", email: "camille@example.test", phone: "+33100000001", notes: "Données de test uniquement."
    }));
    expect(response.status).toBe(201);
    const { prospect } = await response.json() as { prospect: TrackedProspect };
    expect(prospect.contacts).toHaveLength(1);
    const contact = prospect.contacts[0];
    expect(contact).toMatchObject({ name: "Camille SIMULATION", email: "camille@example.test", phone: "+33100000001", evidenceType: "to_confirm" });
    expect(contact.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(getProspect(prospect.id)?.contacts[0].id).toBe(contact.id);
    const queued = await enqueue(request("/api/prospect-factory/calls/queue", { prospectId: prospect.id, contactId: contact.id, requestId: "SIMULATION-manual-contact-queue" }));
    expect(queued.status).toBe(201);
    expect(await queued.json()).toMatchObject({ entry: { prospectId: prospect.id, contactId: contact.id, contactName: contact.name, phone: contact.phone, status: "waiting" } });
  });

  it("keeps company coordinates without inventing a person when no name was supplied", async () => {
    const response = await createAccount(request("/api/prospect-factory/crm/prospects", {
      manual: true, companyName: "SIMULATION Standard seul", country: "France", territory: "France", phone: "+33100000002", email: "accueil@example.test"
    }));
    expect(response.status).toBe(201);
    const { prospect } = await response.json() as { prospect: TrackedProspect };
    expect(prospect.contacts).toEqual([]);
    expect(prospect.enrichment).toMatchObject({ contactName: null, phone: "+33100000002", email: "accueil@example.test" });
  });

  it.each(["contact", "activity"] as const)("rolls back account, contacts and events when the %s write fails", async failure => {
    listProspects({ limit: 1 }); // Initialize only the dedicated temporary schema.
    const fixture = new DatabaseSync(databasePath);
    const table = failure === "contact" ? "prospect_factory_contacts" : "prospect_factory_activities";
    const condition = failure === "contact" ? "NEW.name='SIMULATION Contact refusé'" : "NEW.subject='Ajout manuel au suivi'";
    fixture.exec(`CREATE TRIGGER simulation_manual_write_failure BEFORE INSERT ON ${table} WHEN ${condition} BEGIN SELECT RAISE(ABORT, 'SIMULATION atomic rollback'); END;`);
    const expectedError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await createAccount(request("/api/prospect-factory/crm/prospects", {
        manual: true, companyName: "SIMULATION Écriture atomique", country: "France", territory: "France", contactName: "SIMULATION Contact refusé", phone: "+33100000003"
      }));
      expect(response.status).toBe(503);
      for (const name of ["prospect_factory_prospects", "prospect_factory_contacts", "prospect_factory_activities"]) {
        expect(fixture.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get()).toMatchObject({ count: 0 });
      }
    } finally { expectedError.mockRestore(); fixture.close(); }
  });
});
