import { mockPortfolioForecast } from "./fixtures/portfolio-forecast";
import { expect, test, type Page } from "@playwright/test";
import { PROSPECT_QUALIFICATION_STATUSES, type ProspectActivity, type TrackedProspect } from "../src/lib/prospect-factory-crm-contract";

test.setTimeout(60_000);
const now = "2026-10-20T06:00:00.000Z";
const prospectId = "00000000-0000-4000-8000-000000000001";
const activityId = "00000000-0000-4000-8000-000000000002";
const facets = { countries: [], territories: [], verticals: [], origins: [], certifications: [], contacts: [], elapsedMs: 0, cached: false };

function prospect(sent: boolean): TrackedProspect {
  return {
    id: prospectId, warehouseId: `manual:${prospectId}`, dedupeKey: "tracking-sync-test", version: sent ? 2 : 1,
    snapshot: { dedupeKey: "tracking-sync-test", companyName: "Acme Synchronisation", commercialName: null, country: "France", territory: "Guadeloupe", region: "Guadeloupe", city: "Les Abymes", vertical: "Conseil", recordOrigin: "manual", sourceUrls: "", leadScore: 75, certification: "gold", contactName: null, email: null, phone: null, website: null, activityDetail: null, employeeRange: null },
    enrichment: { contactName: null, email: null, phone: null, website: null, jobTitle: null, linkedin: null, address: null },
    qualification: { status: sent ? "contacted" : "to_contact", priority: "normal", tags: [], notes: "", nextActionAt: null, nextActionLabel: null, lastContactedAt: sent ? now : null, owner: null, campaign: null, potentialValue: null, probability: null, expectedCloseAt: null, disqualificationReason: null, fitScore: null, painScore: null, timingScore: null, personaScore: null, scoreTotal: null, tier: null, confidence: null, scoreReason: null },
    research: { accountKey: null, businessSummary: null, offerHypothesis: null, nextVerification: null, recommendedNextActionAt: null, sourceInput: null, firstActionAt: null, lastActionAt: null, firstApproachedAt: null, lastApproachedAt: null, firstResearchedAt: null, lastResearchedAt: null, firstQualifiedAt: null, lastQualifiedAt: null, statusChangedAt: null, reportingTimezone: "Europe/Paris" },
    contacts: [], market: { icpId: null, segmentId: null, groupName: null, siren: null, siret: null, employeeCountEstimate: null, establishmentCount: null, entityCount: null, operationalSignals: [], icpFitScore: null, icpFitReason: null },
    legacyContact: null, researchSources: [], observations: [], createdAt: now, updatedAt: now
  };
}

const sentActivity: ProspectActivity = {
  id: activityId, prospectId, contactId: null, type: "email", detailType: "email", actionKind: "approach", eventType: "approach", direction: "outbound", outcome: null,
  subject: "Message confirmé par Google", body: "E-mail envoyé depuis prospection@example.com.", nextActionLabel: null, nextActionAt: null,
  occurredAt: now, statusBefore: "to_contact", statusAfter: "contacted", actorRole: "DATA_ADMIN", actorId: null, source: "ui", idempotencyKey: "tracking-sync-test",
  reportingTimezone: "Europe/Paris", metadata: { provider: "gmail", delivery_confirmation: "provider_receipt" }, recordedAt: now, createdAt: now
};

async function openTracking(page: Page, nextCheckAt: string) {
  const state = { sent: false, listReads: 0, statsReads: 0, activityReads: 0, mutations: 0, emailViewReads: 0, unexpected: [] as string[] };
  let reportedListReceipt = false;
  let reportedStatsReceipt = false;
  await page.clock.install({ time: new Date(now) });
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() !== "GET") {
      state.mutations += 1;
      await route.fulfill({ status: 405, json: { error: "No mutations allowed in the tracking preview test" } });
      return;
    }
    let json: unknown;
    if (pathname === "/api/admin/session") json = { configured: true, authenticated: true, role: "DATA_ADMIN" };
    else if (pathname === "/api/prospect-factory/overview") json = { status: { databaseSizeBytes: 0 }, snapshot: { schemaVersion: 1, generatedAt: now, database: "test", elapsedMs: 0, definitions: {}, summary: { total: 1, distinctDedupeKeys: 1 }, dimensions: { countries: [], territories: [], verticals: [], origins: [] } } };
    else if (pathname === "/api/prospect-factory/facets") json = facets;
    else if (pathname === "/api/prospect-factory/prospects") json = { rows: [], total: 0, nextCursor: null, elapsedMs: 0, cached: false };
    else if (pathname === "/api/prospect-factory/crm/stats") {
      state.statsReads += 1;
      json = { newContactsApproached: state.sent ? 1 : 0, newAccountsApproached: state.sent ? 1 : 0, approachEvents: state.sent ? 1 : 0, followUpApproachEvents: 0, reportingTimezone: "Europe/Paris", target: { newContactsApproached: 50 }, reconciliation: { changed: state.sent && !reportedStatsReceipt ? 1 : 0, pending: state.sent ? 0 : 1, nextCheckAt: state.sent ? null : nextCheckAt } };
      if (state.sent) reportedStatsReceipt = true;
    } else if (pathname === "/api/prospect-factory/crm/prospects") {
      state.listReads += 1;
      json = { prospects: [prospect(state.sent)], total: 1, limit: 25, offset: 0, filterOptions: facets,
        counts: { total: 1, byStatus: Object.fromEntries(PROSPECT_QUALIFICATION_STATUSES.map((status) => [status, status === (state.sent ? "contacted" : "to_contact") ? 1 : 0])), byPriority: { high: 0, normal: 1, low: 0 }, byTier: { A: 0, B: 0, C: 0, unscored: 1 }, overdueNextActions: 0, withoutNextAction: 1, pipelineValue: 0, weightedPipelineValue: 0, wonValue: 0 },
        reconciliation: { changed: state.sent && !reportedListReceipt ? 1 : 0, pending: state.sent ? 0 : 1, nextCheckAt: state.sent ? null : nextCheckAt } };
      if (state.sent) reportedListReceipt = true;
    } else if (pathname === `/api/prospect-factory/crm/prospects/${prospectId}/activities`) {
      state.activityReads += 1;
      json = { activities: state.sent ? [sentActivity] : [], nextCursor: null };
    } else {
      if (pathname.startsWith("/api/prospect-factory/crm/email-review")) state.emailViewReads += 1;
      state.unexpected.push(pathname);
      await route.fulfill({ status: 404, json: { error: `Unexpected mocked request ${pathname}` } });
      return;
    }
    await route.fulfill({ json });
  });
  await mockPortfolioForecast(page, () => [prospect(state.sent)]);
  await page.goto("/prospects?workspace=tracking&crmView=rows");
  await expect(page.locator(`[data-tracking-prospect-id="${prospectId}"]`)).toBeVisible();
  await page.locator("summary").filter({ hasText: "Tableau de bord" }).click();
  await expect(page.getByText("0 / 50", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Actualiser le suivi", exact: true })).toBeEnabled();
  return state;
}

function assertIsolated(state: Awaited<ReturnType<typeof openTracking>>) {
  expect(state.mutations).toBe(0);
  expect(state.emailViewReads).toBe(0);
  expect(state.unexpected).toEqual([]);
}

test("refreshes a scheduled receipt, the list, weekly KPI and open activity panel when due", async ({ page }) => {
  const state = await openTracking(page, "2026-10-20T06:00:15.000Z");
  const row = page.locator(`[data-tracking-prospect-id="${prospectId}"]`);
  await expect(row).toHaveAttribute("aria-label", /, À contacter,/);
  await row.click();
  await expect(page.getByText("Aucune activité enregistrée", { exact: true })).toBeVisible();
  const initialReads = { lists: state.listReads, stats: state.statsReads, activities: state.activityReads };

  state.sent = true;
  await page.clock.runFor(16_000);
  await expect(page.getByText("1 / 50", { exact: true })).toBeVisible();
  await expect(row).toHaveAttribute("aria-label", /, Contacté,/);
  await expect(page.getByRole("complementary", { name: "Activité de Acme Synchronisation" }).getByText(sentActivity.body, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Actualiser le suivi", exact: true })).toBeEnabled();
  expect(state.listReads).toBe(initialReads.lists + 1);
  expect(state.statsReads).toBe(initialReads.stats + 1);
  expect(state.activityReads).toBeGreaterThan(initialReads.activities);

  const settledReads = { lists: state.listReads, stats: state.statsReads };
  await page.clock.runFor(90_000);
  expect(state.listReads).toBe(settledReads.lists);
  expect(state.statsReads).toBe(settledReads.stats);
  assertIsolated(state);
});

test("catches up on focus outside the email view and coalesces repeated focus and visibility events", async ({ page }) => {
  const state = await openTracking(page, "2026-10-20T07:00:00.000Z");
  const initialReads = { lists: state.listReads, stats: state.statsReads };
  state.sent = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText("1 / 50", { exact: true })).toBeVisible();
  await expect(page.locator(`[data-tracking-prospect-id="${prospectId}"]`)).toHaveAttribute("aria-label", /, Contacté,/);
  await expect(page.getByRole("button", { name: "Actualiser le suivi", exact: true })).toBeEnabled();
  expect(state.listReads).toBe(initialReads.lists + 1);
  expect(state.statsReads).toBe(initialReads.stats + 1);

  // Repeat after the response has replaced reconciliation summaries in React.
  // The five-second guard must survive that render and effect cleanup.
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  await page.clock.runFor(1_000);
  expect(state.listReads).toBe(initialReads.lists + 1);
  expect(state.statsReads).toBe(initialReads.stats + 1);
  await page.clock.runFor(5_100);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => state.listReads).toBe(initialReads.lists + 2);
  await expect.poll(() => state.statsReads).toBe(initialReads.stats + 2);
  assertIsolated(state);
});
