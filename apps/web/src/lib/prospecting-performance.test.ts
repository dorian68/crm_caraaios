import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { addProspect, addProspectActivity, closeProspectCrmDatabase, getProspectCrmDatabase, getPipelineCounts } from "./prospect-factory-crm-db";
import { readProspectingPerformance } from "./prospecting-performance";

const directory = mkdtempSync(join(tmpdir(), "caraaios-performance-"));

afterEach(() => {
  closeProspectCrmDatabase();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

function company(warehouseId: string, companyName: string) {
  return addProspect({ warehouseId, snapshot: { dedupeKey: warehouseId, companyName, commercialName: null,
    country: "France", territory: "Guadeloupe", region: null, city: null, vertical: null,
    recordOrigin: "manual", sourceUrls: "", leadScore: 0, certification: "bronze" } });
}

it("keeps the Gmail coverage date while reconciling new CRM accounts and confirmed sends only once", async () => {
  const file = join(directory, "snapshot.json");
  vi.stubEnv("PROSPECTS_CRM_DB_PATH", join(directory, "crm.sqlite"));
  vi.stubEnv("PROSPECTING_PERFORMANCE_SNAPSHOT_PATH", file);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-09T22:00:00Z"));
  const existing = company("current", "Compte actuel");
  const incoming = company("incoming", "Nouveau compte");
  const cutoff = "2026-12-06T19:27:00Z";
  const campaign = "guadeloupe-vague-2";
  const historicalId = "1a23ebb1250274d0";
  const receiptId = "1a25c8f31fa4556a";
  writeFileSync(file, JSON.stringify({
    generatedAt: cutoff, crmAsOf: cutoff, gmailAsOf: cutoff,
    accounts: [{ id: existing.id, name: "Compte au relevé", siren: null, territory: "Guadeloupe", city: null,
      sector: "Industrie", sectorCode: "industry", sectorQuality: "official", sectorSource: null, sectorUrl: null,
      ape: null, employeeBand: null, employeeYear: null, employeeQuality: null }],
    targets: [{ accountId: existing.id, campaign, signal: "Activité documentée", signalUrl: null,
      signalDate: null, signalDateType: null, box: null, origin: null, state: "review", hasAddress: false }],
    sends: [{ id: historicalId, accountId: null, campaign, phase: "initial", at: cutoff, box: null, signal: null }],
    returns: [], campaigns: [{ id: campaign, label: "Guadeloupe · vague 2" }],
  }));
  const db = getProspectCrmDatabase();
  db.exec(`
    CREATE TABLE prospect_factory_email_reviews (review_key TEXT PRIMARY KEY, prospect_id TEXT, state TEXT, recipient_email TEXT, review_note TEXT);
    CREATE TABLE prospect_factory_email_deliveries (id TEXT PRIMARY KEY, review_key TEXT, prospect_id TEXT, provider_message_id TEXT, sender_email TEXT, state TEXT, sent_at TEXT);
    CREATE TABLE prospect_factory_email_schedules (id TEXT PRIMARY KEY, review_key TEXT, prospect_id TEXT, provider_message_id TEXT, payload_json TEXT, state TEXT, sent_at TEXT);
  `);
  const sentAt = "2026-12-09T20:46:57.000Z";
  db.prepare("INSERT INTO prospect_factory_email_reviews VALUES(?,?,'ready',?,?)")
    .run("outreach:pilot", existing.id, "destinataire@example.test", "Révision Guadeloupe · vague 2 · À vérifier avant validation\n\nContrôle individuel enregistré");
  db.prepare("INSERT INTO prospect_factory_email_deliveries VALUES(?,?,?,?,?,'sent',?)")
    .run("delivery", "outreach:pilot", existing.id, receiptId, "sender@example.test", sentAt);
  const schedule = db.prepare("INSERT INTO prospect_factory_email_schedules VALUES(?,?,?,?,?,?,?)");
  schedule.run("schedule", "outreach:pilot", existing.id, receiptId, "{}", "sent", sentAt);
  schedule.run("unsent", "outreach:other", incoming.id, "1a25c8f52a827dec", "{}", "scheduled", sentAt);
  const returnId = "1a25afdc321aaafb";
  const foreignReturnId = "1a25afdc321aaafc";
  const receivedAt = "2026-12-09T21:16:00.000Z";
  addProspectActivity(existing.id, { type: "email", direction: "inbound", outcome: "other", body: "Avis d’absence", actorRole: "test",
    occurredAt: receivedAt, idempotencyKey: `gmail-inbound:${returnId}`,
    metadata: { provider_message_id: returnId, related_provider_message_id: receiptId, inbound_kind: "auto" } });
  addProspectActivity(incoming.id, { type: "email", direction: "inbound", outcome: "replied", body: "Fiche différente", actorRole: "test",
    occurredAt: receivedAt, idempotencyKey: `gmail-inbound:${foreignReturnId}`,
    metadata: { related_provider_message_id: receiptId } });

  const result = await readProspectingPerformance();
  expect(result.gmailAsOf).toBe(cutoff);
  expect(result.crmAsOf).toBe("2026-12-09T22:00:00.000Z");
  expect(result.accounts.find((account) => account.id === existing.id)).toMatchObject({ name: "Compte actuel", sectorQuality: "official" });
  expect(result.accounts.some((account) => account.id === incoming.id)).toBe(true);
  expect(result.targets[0]).toMatchObject({ state: "sent", hasAddress: true });
  expect(result.sends.map((send) => send.id)).toEqual([historicalId, receiptId]);
  expect(result.sends[1]).toMatchObject({ accountId: existing.id, campaign, phase: "initial", at: sentAt });
  expect(result.returns).toMatchObject([{ id: returnId, sendId: receiptId, at: receivedAt, kind: "auto" }]);
  expect(result.latestLinkedActivityAt).toBe(receivedAt);
  expect(getPipelineCounts().activityEvidence).toMatchObject({ approachedCompanies: 1, approachEvents: 0, outboundEmails: 0, gmailConfirmedSends: 1 });
});
