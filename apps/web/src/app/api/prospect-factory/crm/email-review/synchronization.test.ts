import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Manual CRM accounts have no warehouse row; any accidental lookup stays local.
vi.mock("@/lib/prospect-factory-db", () => ({
  ProspectFactoryInputError: class ProspectFactoryInputError extends Error {},
  getProspectFactoryById: vi.fn(async () => null)
}));

import * as crm from "@/lib/prospect-factory-crm-db";
import { emailReviewDatabase, findEmailDelivery, getEmailReviewCard } from "@/lib/prospect-email-review-db";
import { findEmailSchedule, type ScheduledEmailPayload } from "@/lib/prospect-email-schedule-db";
import { encryptGmailToken, GMAIL_SEND_SCOPE, GMAIL_SETTINGS_SCOPE } from "@/lib/prospect-gmail";
import { GET as getReviewCard, POST as swipeRight } from "./[key]/route";
import { GET as getQueue } from "./route";
import { GET as getProspects } from "../prospects/route";
import { GET as getStats } from "../stats/route";
import { GET as getDetail } from "../prospects/[id]/route";
import { GET as getActivities } from "../prospects/[id]/activities/route";
import { GET as getMarket } from "../market/route";

const directory = mkdtempSync(join(tmpdir(), "guad-swipe-ecosystem-"));
const databasePath = join(directory, "isolated.sqlite");
const sender = "prospection@example.com";
const endpoint = "https://script.google.com/macros/s/isolated-test-deployment/exec";
const secret = "isolated-test-secret-at-least-32-characters";
const signature = { html: "<b>Dorian Exemple</b><br>CARAAIOS", text: "Dorian Exemple\nCARAAIOS" };
const swipeAt = "2026-10-19T12:00:00.000Z";
const scheduledAt = "2026-10-20T06:00:00.000Z";
const sentAt = "2026-10-20T06:01:17.000Z";
const observedAt = "2026-10-20T06:02:00.000Z";
const rootPath = "/api/prospect-factory/crm";
const statsPath = `${rootPath}/stats?from=2026-10-18T22:00:00.000Z&to=2026-10-25T23:00:00.000Z`;
const views = ["stats", "prospects", "detail", "activities", "queue", "market"] as const;
type View = typeof views[number];
type Envelope = { action: string; version: number; nonce: string; timestamp: number; signature: string; payload: Record<string, unknown> };

beforeEach(() => {
  vi.restoreAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(swipeAt));
  vi.stubEnv("PROSPECTS_CRM_DB_PATH", databasePath);
  vi.stubEnv("ADMIN_ACCESS_TOKEN", "swipe-integration-admin");
  vi.stubEnv("ADMIN_SESSION_SECRET", "swipe-integration-session-secret");
  vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN");
  vi.stubEnv("GMAIL_CLIENT_ID", "isolated-client");
  vi.stubEnv("GMAIL_CLIENT_SECRET", "isolated-client-secret");
  vi.stubEnv("GMAIL_TOKEN_ENCRYPTION_KEY", undefined);
  vi.stubEnv("GMAIL_SCHEDULER_WEBAPP_URL", endpoint);
  vi.stubEnv("GMAIL_SCHEDULER_SECRET", secret);
  crm.closeProspectCrmDatabase();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(databasePath + suffix, { force: true });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected external request: no real network is permitted"); }));
});

afterEach(() => {
  crm.closeProspectCrmDatabase();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function request(path: string, body?: unknown) {
  return new NextRequest(`http://localhost${path}`, {
    method: body ? "POST" : "GET",
    headers: { "x-admin-token": "swipe-integration-admin", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

function fixture() {
  const currentTime = Date.now();
  // Accounts and contacts predate this week's campaign; their enrichment audit
  // remains intact but is not an outreach event or part of the weekly total.
  vi.setSystemTime(new Date("2026-10-18T12:00:00.000Z"));
  const id = randomUUID();
  const company = crm.addProspect({
    warehouseId: `manual:${id}`,
    snapshot: { dedupeKey: id, companyName: `Entreprise ${id}`, commercialName: null, country: "France", territory: "Guadeloupe", region: null, city: null, vertical: "Conseil", recordOrigin: "manual", sourceUrls: "", leadScore: 50, certification: "bronze" },
    qualification: { status: "to_contact" }
  });
  const contact = crm.createProspectContact(company.id, { name: "Alice Martin", email: `alice-${id}@example.test` });
  crm.createProspectContact(company.id, { name: "Autre interlocuteur", email: `other-${id}@example.test` });
  const draft = crm.createProspectEmailDraft(company.id, { subject: "Proposition pour Alice", body: "Bonjour Alice,\n\nNotre proposition personnalisée.", contactId: contact.id })!;
  const item = { company, contact, card: getEmailReviewCard(`copywriting:${draft.id}`), initialActivities: crm.listProspectActivities(company.id) };
  vi.setSystemTime(currentTime);
  return item;
}

function connect() {
  emailReviewDatabase().prepare("INSERT INTO prospect_factory_gmail_connection(id,email,refresh_token_encrypted,signature_html,signature_text,signature_synced_at,granted_scopes,connected_at) VALUES(1,?,?,?,?,?,?,?)")
    .run(sender, encryptGmailToken("isolated-refresh-token"), signature.html, signature.text, swipeAt, `${GMAIL_SEND_SCOPE} ${GMAIL_SETTINGS_SCOPE}`, swipeAt);
}

function cloud() {
  const accepted = new Map<string, ScheduledEmailPayload>();
  const actions: Envelope[] = [];
  const remote = { state: "scheduled" as "scheduled" | "sent", unavailable: false };
  function receipt(id: string) {
    const payload = accepted.get(id);
    if (!payload) throw new Error(`Unexpected schedule lookup ${id}`);
    return { id, state: remote.state, scheduledAt: payload.scheduledAt, ...(remote.state === "sent" ? { providerMessageId: `gmail-${id}`, sentAt } : {}) };
  }
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "isolated-access-token" });
    expect(String(url)).toBe(endpoint); // Includes a hard failure for every Gmail send endpoint.
    expect(init?.method).toBe("POST");
    const envelope = JSON.parse(String(init?.body)) as Envelope;
    expect(envelope.signature).toBe(createHmac("sha256", secret).update(JSON.stringify([envelope.version, envelope.action, envelope.nonce, envelope.timestamp, envelope.payload])).digest("hex"));
    actions.push(envelope);
    if (remote.unavailable) throw new TypeError("Cloud temporarily unavailable");
    if (envelope.action === "health") return Response.json({ ok: true, email: sender, timeZone: "Europe/Paris", triggerInstalled: true, quotaRemaining: 100 });
    if (envelope.action === "schedule") {
      const payload = envelope.payload as unknown as ScheduledEmailPayload;
      expect(accepted.has(payload.id)).toBe(false);
      accepted.set(payload.id, payload);
      return Response.json({ ok: true, schedule: receipt(payload.id) });
    }
    expect(envelope.action).toBe("status");
    expect(envelope.payload.senderEmail).toBe(sender);
    if (Array.isArray(envelope.payload.ids)) return Response.json({ ok: true, schedules: envelope.payload.ids.map((id) => receipt(String(id))) });
    return Response.json({ ok: true, schedule: receipt(String(envelope.payload.id)) });
  });
  return { accepted, actions, remote };
}

async function schedule(item: ReturnType<typeof fixture>) {
  const response = await swipeRight(request(`${rootPath}/email-review/${encodeURIComponent(item.card.id)}`, { expectedRevision: item.card.revision, scheduledAt }), { params: Promise.resolve({ key: item.card.id }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ scheduled: true, sent: false, card: { state: "scheduled" } });
  expect(findEmailSchedule(item.card.id)?.payload).toMatchObject({ senderEmail: sender, recipientEmail: item.contact.email, subject: item.card.subject, body: item.card.body, signatureHtml: signature.html, signatureText: signature.text, scheduledAt, timezone: "Europe/Paris" });
}

describe("individual decision verification", () => {
  it("returns a single untouched card without calling Google or changing it", async () => {
    const item = fixture();
    const response = await getReviewCard(request(`${rootPath}/email-review/${encodeURIComponent(item.card.id)}`), {params:Promise.resolve({key:item.card.id})});
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({card:item.card});
    expect(fetch).not.toHaveBeenCalled();
    expect(findEmailSchedule(item.card.id)).toBeNull();
  });

  it("checks a lost scheduling confirmation without scheduling or sending again", async () => {
    const item = fixture(); connect(); const google = cloud(); await schedule(item);
    emailReviewDatabase().prepare("UPDATE prospect_factory_email_schedules SET state='schedule_unknown' WHERE review_key=?").run(item.card.id);
    google.actions.length = 0;
    const response = await getReviewCard(request(`${rootPath}/email-review/${encodeURIComponent(item.card.id)}`), {params:Promise.resolve({key:item.card.id})});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({card:{id:item.card.id,state:"scheduled"}});
    expect(google.actions.map(action=>action.action)).toEqual(["status"]);
    expect(google.accepted.size).toBe(1);
  });

  it("records a confirmed send exactly once when checking a single card", async () => {
    const item = fixture(); connect(); const google = cloud(); await schedule(item);
    google.remote.state = "sent"; google.actions.length = 0; vi.setSystemTime(new Date(observedAt));
    for(let i=0;i<2;i++) {
      const response = await getReviewCard(request(`${rootPath}/email-review/${encodeURIComponent(item.card.id)}`), {params:Promise.resolve({key:item.card.id})});
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({card:{state:"sent",activityRecorded:true}});
    }
    expect(google.actions.map(action=>action.action)).toEqual(["status"]);
    assertRecorded(item);
  });

  it("preserves the pending decision when Google cannot confirm its status", async () => {
    const item = fixture(); connect(); const google = cloud(); await schedule(item);
    google.remote.unavailable = true; google.actions.length = 0;
    const response = await getReviewCard(request(`${rootPath}/email-review/${encodeURIComponent(item.card.id)}`), {params:Promise.resolve({key:item.card.id})});
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(findEmailSchedule(item.card.id)?.state).toBe("scheduled");
    expect(google.actions.map(action=>action.action)).toEqual(["status"]);
    expect(google.accepted.size).toBe(1);
  });

  it("rejects unauthenticated or invalid card checks before touching Google", async () => {
    const item = fixture();
    const unauthorized = await getReviewCard(new NextRequest(`http://localhost${rootPath}/email-review/${encodeURIComponent(item.card.id)}`),{params:Promise.resolve({key:item.card.id})});
    expect(unauthorized.status).toBe(401);
    const invalid = await getReviewCard(request(`${rootPath}/email-review/invalid`),{params:Promise.resolve({key:"invalid"})});
    expect(invalid.status).toBe(422);
    expect(fetch).not.toHaveBeenCalled();
  });
});

async function read(view: View, prospectId: string) {
  const context = { params: Promise.resolve({ id: prospectId }) };
  const response = await (view === "stats" ? getStats(request(statsPath))
    : view === "prospects" ? getProspects(request(`${rootPath}/prospects`))
    : view === "detail" ? getDetail(request(`${rootPath}/prospects/${prospectId}`), context)
    : view === "activities" ? getActivities(request(`${rootPath}/prospects/${prospectId}/activities`), context)
    : view === "market" ? getMarket(request(`${rootPath}/market`))
    : getQueue(request(`${rootPath}/email-review`)));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}

function assertRecorded(item: ReturnType<typeof fixture>, status = "contacted") {
  const activities = crm.listProspectActivities(item.company.id);
  expect(activities).toHaveLength(item.initialActivities.length + 1);
  expect(activities[0]).toMatchObject({ type: "email", detailType: "email", actionKind: "approach", direction: "outbound", contactId: item.contact.id, subject: item.card.subject, body: `${item.card.body}\n\n-- \n${signature.text}`, occurredAt: sentAt, metadata: expect.objectContaining({ sender_email: sender, recipient_email: item.contact.email, provider: "gmail", provider_message_id: `gmail-${findEmailSchedule(item.card.id)!.id}`, delivery_confirmation: "provider_receipt" }) });
  expect(crm.getProspect(item.company.id)?.qualification).toMatchObject({ status, lastContactedAt: sentAt });
  expect(getEmailReviewCard(item.card.id)).toMatchObject({ state: "sent", activityRecorded: true, sentAt });
}

describe("swipe scheduling integration across CRM read surfaces", () => {
  it("preserves the pre-contact status, timeline and weekly target until Google actually sends", async () => {
    const item = fixture(); connect(); const provider = cloud();
    await schedule(item);
    for (const view of views) await read(view, item.company.id);
    expect(crm.getProspect(item.company.id)?.qualification).toMatchObject({ status: "to_contact", lastContactedAt: null });
    expect(crm.listProspectActivities(item.company.id)).toEqual(item.initialActivities);
    expect(findEmailDelivery(item.card.id)).toBeNull();
    expect(await read("stats", item.company.id)).toMatchObject({ newContactsApproached: 0, approachEvents: 0, totalActivities: 0, target: { newContactsApproached: 50, remaining: 50, met: false } });
    expect(await read("queue", item.company.id)).toMatchObject({ counts: { ready: 0, sent: 0, scheduled: 1 } });
    expect(provider.actions.filter((action) => action.action === "schedule")).toHaveLength(1);
    expect(provider.actions.filter((action) => action.action === "status")).toHaveLength(0);
  });

  it.each(views)("reconciles a receipt on the first %s read, then every view stays consistent and idempotent", async (firstView) => {
    const item = fixture(); connect(); const provider = cloud(); await schedule(item);
    vi.setSystemTime(new Date(observedAt)); provider.remote.state = "sent";
    await read(firstView, item.company.id);
    assertRecorded(item);
    const activityId = crm.listProspectActivities(item.company.id)[0].id;
    for (const view of views) await read(view, item.company.id);
    vi.setSystemTime(new Date("2026-10-20T06:04:00.000Z"));
    for (const view of views) await read(view, item.company.id);
    assertRecorded(item);
    expect(crm.listProspectActivities(item.company.id)[0].id).toBe(activityId);
    expect(await read("stats", item.company.id)).toMatchObject({ newContactsApproached: 1, newAccountsApproached: 1, approachEvents: 1, followUpApproachEvents: 0, totalActivities: 1, byType: { email: 1 }, byDay: [{ date: "2026-10-20", newContactsApproached: 1, activities: 1 }], target: { newContactsApproached: 50, remaining: 49, met: false } });
    expect(await read("prospects", item.company.id)).toMatchObject({ prospects: [{ id: item.company.id, qualification: { status: "contacted", lastContactedAt: sentAt } }] });
    expect(await read("detail", item.company.id)).toMatchObject({ prospect: { id: item.company.id, qualification: { status: "contacted", lastContactedAt: sentAt } }, activities: expect.arrayContaining([expect.objectContaining({ id: activityId, contactId: item.contact.id, occurredAt: sentAt })]) });
    expect(await read("activities", item.company.id)).toMatchObject({ activities: expect.arrayContaining([expect.objectContaining({ id: activityId, contactId: item.contact.id, occurredAt: sentAt })]) });
    expect(await read("queue", item.company.id)).toMatchObject({ counts: { ready: 0, sent: 1, scheduled: 0 }, cards: [{ state: "sent", activityRecorded: true }] });
    expect(provider.actions.filter((action) => action.action === "schedule")).toHaveLength(1);
  });

  it("updates the sent journal without overwriting an advanced stage or the user's next action", async () => {
    const item = fixture(); connect(); const provider = cloud(); await schedule(item);
    const nextAction = { nextActionAt: "2026-10-23T08:00:00.000Z", nextActionLabel: "Relancer après le comité" };
    crm.updateProspect(item.company.id, { expectedVersion: crm.getProspect(item.company.id)!.version, qualification: { status: "in_conversation", ...nextAction } });
    vi.setSystemTime(new Date(observedAt)); provider.remote.state = "sent";
    await read("detail", item.company.id);
    assertRecorded(item, "in_conversation");
    expect(crm.getProspect(item.company.id)?.qualification).toMatchObject(nextAction);
    expect(await read("stats", item.company.id)).toMatchObject({ newContactsApproached: 1, target: { remaining: 49 } });
  });

  it("repairs a confirmed send after a journal write failure without submitting the email again", async () => {
    const item = fixture(); connect(); const provider = cloud(); await schedule(item);
    vi.setSystemTime(new Date(observedAt)); provider.remote.state = "sent";
    vi.spyOn(crm, "addProspectActivity").mockImplementationOnce(() => { throw new Error("Temporary journal failure"); });
    await read("stats", item.company.id);
    expect(findEmailSchedule(item.card.id)?.state).toBe("sent");
    expect(crm.listProspectActivities(item.company.id)).toEqual(item.initialActivities);
    vi.setSystemTime(new Date("2026-10-20T06:03:00.000Z"));
    const statusRequests = provider.actions.filter((action) => action.action === "status").length;
    expect(await read("stats", item.company.id)).toMatchObject({ newContactsApproached: 1, target: { remaining: 49 } });
    assertRecorded(item);
    expect(provider.actions.filter((action) => action.action === "schedule")).toHaveLength(1);
    expect(provider.actions.filter((action) => action.action === "status")).toHaveLength(statusRequests);
  });

  it("loads the CRM during a cloud outage and catches up on recovery without fake contacts or re-sends", async () => {
    const item = fixture(); connect(); const provider = cloud(); await schedule(item);
    vi.setSystemTime(new Date(observedAt)); provider.remote.state = "sent"; provider.remote.unavailable = true;
    for (const view of views) await read(view, item.company.id);
    expect(crm.listProspectActivities(item.company.id)).toEqual(item.initialActivities);
    expect(crm.getProspect(item.company.id)?.qualification.status).toBe("to_contact");
    expect(await read("stats", item.company.id)).toMatchObject({ newContactsApproached: 0, target: { remaining: 50 } });
    expect(getEmailReviewCard(item.card.id).state).toBe("scheduled");
    provider.remote.unavailable = false; vi.setSystemTime(new Date("2026-10-20T06:08:00.000Z"));
    expect(await read("stats", item.company.id)).toMatchObject({ newContactsApproached: 1, target: { remaining: 49 } });
    assertRecorded(item);
    expect(provider.actions.filter((action) => action.action === "schedule")).toHaveLength(1);
  });

  it("reconciles more than ten confirmed sends before returning weekly counters", async () => {
    const items = Array.from({ length: 12 }, fixture); connect(); const provider = cloud();
    for (const item of items) await schedule(item);
    vi.setSystemTime(new Date(observedAt)); provider.remote.state = "sent";
    expect(await read("stats", items[0].company.id)).toMatchObject({ newContactsApproached: 12, approachEvents: 12, totalActivities: 12, target: { remaining: 38 } });
    for (const item of items) assertRecorded(item);
    expect(provider.actions.filter((action) => action.action === "schedule")).toHaveLength(12);
    expect(await read("queue", items[0].company.id)).toMatchObject({ counts: { ready: 0, sent: 12, scheduled: 0 } });
  });
});
