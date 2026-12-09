import { mockPortfolioForecast } from "./fixtures/portfolio-forecast";
import { expect, test, type Page } from "@playwright/test";
import { PROSPECT_QUALIFICATION_STATUSES, type TrackedProspect } from "../src/lib/prospect-factory-crm-contract";
import type { ProspectingPerformance } from "../src/lib/prospecting-performance-contract";
import type { SourcingRun } from "../src/lib/prospect-sourcing-contract";

test.setTimeout(60_000);
const id = "00000000-0000-4000-8000-000000000601";
const name = "SIMULATION · Navigation commerciale";
const base = "/prospects?workspace=tracking&crmView=rows";
const detailPath = `/api/prospect-factory/crm/prospects/${id}`;
const nextAction = "Appeler le responsable opérations pour confirmer le périmètre du reporting mensuel et fixer la revue du devis";

function account(index = 0): TrackedProspect {
  const accountId = index ? `00000000-0000-4000-8000-${String(index + 700).padStart(12, "0")}` : id;
  return {
    id: accountId, warehouseId: `manual:${accountId}`, dedupeKey: `simulation:${accountId}`, version: 1,
    snapshot: { dedupeKey: accountId, companyName: index ? `Entreprise ${index}` : name, commercialName: null, country: "France", territory: "Guadeloupe", region: null, city: "Les Abymes", vertical: "Services", recordOrigin: "manual", sourceUrls: "", leadScore: 0, certification: "bronze", contactName: null, email: null, phone: null, website: null, activityDetail: null, employeeRange: null },
    enrichment: { contactName: null, email: null, phone: null, website: null, jobTitle: null, linkedin: null, address: null },
    qualification: { status: index ? "to_qualify" : "opportunity", priority: "normal", tags: [], notes: "Note persistée", nextActionAt: "2026-11-10T09:00:00Z", nextActionLabel: nextAction, lastContactedAt: "2026-11-09T12:00:00Z", owner: null, campaign: null, potentialValue: null, probability: null, expectedCloseAt: null, disqualificationReason: null, fitScore: null, painScore: null, timingScore: null, personaScore: null, scoreTotal: null, tier: null, confidence: null, scoreReason: null },
    research: { accountKey: null, businessSummary: null, offerHypothesis: null, nextVerification: null, recommendedNextActionAt: null, sourceInput: null, firstActionAt: null, lastActionAt: null, firstApproachedAt: null, lastApproachedAt: null, firstResearchedAt: null, lastResearchedAt: null, firstQualifiedAt: null, lastQualifiedAt: null, statusChangedAt: null, reportingTimezone: "Europe/Paris" },
    contacts: [], market: { icpId: null, segmentId: null, groupName: null, siren: null, siret: null, employeeCountEstimate: null, establishmentCount: null, entityCount: null, operationalSignals: [], icpFitScore: null, icpFitReason: null },
    legacyContact: null, researchSources: [], observations: [], createdAt: "2026-11-09T12:00:00Z", updatedAt: "2026-11-09T12:00:00Z"
  };
}

async function fixture(page: Page, options: { firstDetailStatus?: number; many?: boolean; performance?: ProspectingPerformance; sourcing?: SourcingRun[] } = {}) {
  const current = account();
  const accounts = options.many ? [...Array.from({ length: 35 }, (_, index) => account(index + 1)), current] : [current];
  const facets = { countries: [], territories: [], verticals: [], origins: [], certifications: [], contacts: [], elapsedMs: 0, cached: false };
  const errors: string[] = [], unexpected: string[] = [];
  let detailReads = 0;
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (request.method() !== "GET") { unexpected.push(`${request.method()} ${path}`); await route.fulfill({ status: 405, json: { error: "Fixture en lecture seule" } }); return; }
    let json: unknown;
    if (path === "/api/admin/session") json = { configured: true, authenticated: true, role: "DATA_ADMIN" };
    else if (path === "/api/prospect-factory/overview") json = { status: { databaseSizeBytes: 0 }, snapshot: { generatedAt: "2026-11-09T12:00:00Z", elapsedMs: 0, definitions: {}, summary: { total: accounts.length, distinctDedupeKeys: accounts.length }, dimensions: { countries: [], territories: [], verticals: [], origins: [] } } };
    else if (path === "/api/prospect-factory/facets") json = facets;
    else if (path === "/api/prospect-factory/prospects") json = { rows: [], total: 0, nextCursor: null, elapsedMs: 0, cached: false };
    else if (path === "/api/prospect-factory/crm/prospects") {
      const filtered = accounts.filter(item => !url.searchParams.get("query") || item.snapshot.companyName.includes(url.searchParams.get("query")!));
      const board = url.searchParams.get("board") === "1";
      const offsets = JSON.parse(url.searchParams.get("columnOffsets") ?? "{}") as Record<string, number>;
      const columns = PROSPECT_QUALIFICATION_STATUSES.map(status => {
        const stock = filtered.filter(item => item.qualification.status === status), offset = offsets[status] ?? 0;
        return { status, total: stock.length, offset, limit: 25, prospects: stock.slice(offset, offset + 25) };
      });
      json = {
        prospects: board ? columns.flatMap(column => column.prospects) : filtered.slice(0, 25),
        total: filtered.length, limit: 25, offset: 0,
        ...(board ? { columns: columns.map(({ status, total, offset, limit }) => ({ status, total, offset, limit })) } : {}),
        filterOptions: facets, counts: { total: accounts.length, byStatus: Object.fromEntries(PROSPECT_QUALIFICATION_STATUSES.map(status => [status, accounts.filter(item => item.qualification.status === status).length])), byPriority: { high: 0, normal: accounts.length, low: 0 }, byTier: { A: 0, B: 0, C: 0, unscored: accounts.length }, overdueNextActions: accounts.length, withoutNextAction: 0, pipelineValue: 0, weightedPipelineValue: 0, wonValue: 0 }
      };
    } else if (path === "/api/prospect-factory/crm/stats") json = { newContactsApproached: 0, newAccountsApproached: 0, approachEvents: 0, followUpApproachEvents: 0, reportingTimezone: "Europe/Paris", target: { newContactsApproached: 50 } };
    else if (path === "/api/prospect-factory/crm/prospecting-performance" && options.performance) json = options.performance;
    else if (path === "/api/prospect-factory/crm/sourcing") json = { runs: options.sourcing ?? [] };
    else if (path === detailPath) {
      detailReads++;
      if (detailReads === 1 && options.firstDetailStatus) { await route.fulfill({ status: options.firstDetailStatus, json: { error: "Échec simulé" } }); return; }
      json = { prospect: current, canonical: null, activities: [] };
    } else if (path === `${detailPath}/activities`) json = { activities: [], nextCursor: null };
    else if (path === `${detailPath}/email-drafts`) json = { drafts: [] };
    else if (path === `${detailPath}/web-enrichment`) json = { run: null };
    else if (path === `${detailPath}/strategy`) json = { reports: [] };
    else { unexpected.push(`${request.method()} ${path}`); await route.fulfill({ status: 501, json: { error: "Lecture non prévue dans la fixture" } }); return; }
    await route.fulfill({ json });
  });
  await mockPortfolioForecast(page, () => accounts);
  return { errors, unexpected };
}

function clean(state: Awaited<ReturnType<typeof fixture>>) { expect(state.errors).toEqual([]); expect(state.unexpected).toEqual([]); }

test("opens prospecting analytics and returns from a CRM record to the same segment", async ({ page }) => {
  const date = "2026-12-09T12:00:00Z";
  const wave = "guadeloupe-vague-2";
  const relaunch = "relances-2026-11-09";
  const state = await fixture(page, { sourcing: [{
    id, request: { name: "Agroalimentaire Guadeloupe", territory: "971", activityCodes: ["01", "10"], targetCount: 50 },
    state: "target_reached", targetReached: true, createdAt: date, updatedAt: date,
    source: { name: "Sirene", referenceDate: date, retrievedAt: date, url: "https://example.test/registre" },
    counts: { target: 50, surplus: 5, outside: 6, uncertain: 4, total: 65 },
  }], performance: {
    generatedAt: date, gmailAsOf: date, crmAsOf: date, freshness: { crm: "recent", gmail: "recent" },
    accounts: [{
      id, name, siren: "123456789", territory: "Guadeloupe", city: "Les Abymes",
      sector: "Construction", sectorCode: "construction", sectorQuality: "official",
      sectorSource: "Sirene", sectorUrl: "https://example.test/secteur", ape: "43.21A",
      employeeBand: "6 à 9", employeeYear: 2024, employeeQuality: "official",
      sectorRaw: "Services", sectorConflict: true, sectorReview: {
        status: "verified", originalConflict: true, at: "2026-12-09",
        url: "https://example.test/arbitrage", relatedUrls: [],
        proof: "Le registre confirme les travaux d’installation électrique.", identity: "Unité légale",
      },
    }, {
      id: "insufficient-sector", name: "Homonyme", siren: null, territory: null, city: null,
      sector: "Activité non documentée", sectorCode: "unknown", sectorQuality: "missing",
      sectorSource: null, sectorUrl: null, ape: null, employeeBand: null, employeeYear: null, employeeQuality: null,
      sectorReview: { status: "insufficient", originalConflict: false, at: "2026-12-09",
        url: null, relatedUrls: [], proof: "Le nom correspond à plusieurs sociétés.", identity: "Identité à préciser" },
    }],
    targets: [{
      accountId: id, campaign: wave, signal: "Fait daté et documenté", signalUrl: "https://example.test/signal",
      signalDate: "2026-11-23", signalDateType: "event", box: "Nominative", origin: "Sélection initiale",
      state: "review", hasAddress: true,
    }],
    sends: [{ id: "simulated-send", accountId: id, campaign: relaunch, phase: "relance",
      at: "2026-12-04T08:00:00Z", box: "Nominative", signal: null }],
    returns: [{ id: "simulated-reply", sendId: "simulated-send", at: "2026-12-05T08:00:00Z", kind: "reply" }],
    campaigns: [{ id: wave, label: "Guadeloupe · Vague 2" }, { id: relaunch, label: "Relances" }],
  } });
  await page.goto(base);
  await page.getByRole("button", { name: "Pilotage prospection", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pilotage de la prospection", exact: true })).toBeVisible();
  const sourcing = page.getByRole("region", { name: "Sourcing des entreprises" });
  await expect(sourcing.getByText("50 / 50", { exact: true })).toBeVisible();
  await expect(sourcing.getByText("15", { exact: true })).toBeVisible();
  await expect(sourcing.getByText("4", { exact: true })).toBeVisible();
  await expect(sourcing.getByText("65", { exact: true })).toBeVisible();
  await expect(sourcing.getByRole("link", { name: "Agroalimentaire Guadeloupe" })).toHaveAttribute("href", `/prospects/enrichment?sourcingRun=${id}#sourcing`);
  await expect.poll(() => new URL(page.url()).searchParams.get("crmView")).toBe("prospecting");
  const proof = page.getByRole("combobox", { name: "Preuve du secteur", exact: true });
  const segments = page.getByRole("region", { name: "Tableau des segments" });
  await proof.selectOption("review_insufficient");
  await expect(segments.getByRole("button", { name: "Activité non documentée", exact: true })).toBeVisible();
  await expect(segments.getByRole("button", { name: "Construction", exact: true })).toHaveCount(0);
  await proof.selectOption("resolved_conflict");
  await expect(segments.getByRole("button", { name: "Construction", exact: true })).toBeVisible();
  await expect(segments.getByRole("button", { name: "Activité non documentée", exact: true })).toHaveCount(0);
  await proof.selectOption("conflict");
  await expect(segments.getByRole("button", { name: "Construction", exact: true })).toHaveCount(0);
  const campaign = page.getByRole("combobox", { name: "Campagne", exact: true });
  await campaign.selectOption(relaunch);
  const row = page.getByRole("region", { name: "Tableau des segments" }).getByRole("row").last();
  await expect(row).toContainText(/1\s*\/\s*1\s*·\s*100/);
  await page.getByRole("combobox", { name: "Recul", exact: true }).selectOption("336");
  await expect(row).not.toContainText(/1\s*\/\s*1\s*·\s*100/);
  await campaign.selectOption(wave);
  await page.getByRole("combobox", { name: "Dimension", exact: true }).selectOption("signal");
  await page.getByRole("button", { name: "Fait daté et documenté", exact: true }).click();
  const details = page.getByRole("region", { name: "Entreprises du segment" });
  await expect(details.getByRole("link", { name: "Source du signal", exact: true })).toBeVisible();
  await details.getByText(/^Écart arbitré/).click();
  await expect(details.getByText("Libellé d’origine · Services", { exact: true })).toBeVisible();
  await expect(details.getByRole("link", { name: "Source de la vérification", exact: true })).toBeVisible();
  await details.getByText(name, { exact: true }).click();
  const drawer = page.getByRole("dialog", { name, exact: true });
  await expect(drawer).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("crmDrawer")).toBe(id);
  await drawer.getByRole("button", { name: `Fermer la fiche de ${name}`, exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect(details).toBeVisible();
  await expect(campaign).toHaveValue(wave);
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await expect(page.locator(`[data-tracking-prospect-id="${id}"]`)).toBeVisible();
  clean(state);
});

async function openFromList(page: Page) {
  await page.goto(base);
  const row = page.locator(`[data-tracking-prospect-id="${id}"]`);
  await row.click();
  await page.getByRole("complementary", { name: `Activité de ${name}`, exact: true }).getByRole("button", { name: "Ouvrir la fiche complète", exact: true }).click();
  const drawer = page.getByRole("dialog", { name, exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("textbox", { name: "Notes commerciales", exact: true })).toBeEnabled();
  return drawer;
}

test("keeps a linked record target through a temporary error and retry", async ({ page }) => {
  const state = await fixture(page, { firstDetailStatus: 503 });
  await page.goto(`${base}&crmDrawer=${id}&crmDrawerTab=activity`);
  await expect(page.getByRole("heading", { name: "Fiche indisponible", exact: true })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("crmDrawer")).toBe(id);
  await page.getByRole("button", { name: "Réessayer", exact: true }).click();
  const drawer = page.getByRole("dialog", { name, exact: true });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("tab", { name: /^Activité/ })).toHaveAttribute("aria-selected", "true");
  clean(state);
});

test("explains a missing linked record and clears only its target", async ({ page }) => {
  const state = await fixture(page, { firstDetailStatus: 404 });
  await page.goto(`${base}&crmDrawer=${id}&crmDrawerTab=activity&crmQuery=absente`);
  await expect(page.getByText("Cette fiche est introuvable.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Réessayer", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Fermer le lien de fiche", exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.has("crmDrawer")).toBe(false);
  expect(new URL(page.url()).searchParams.get("crmQuery")).toBe("absente");
  clean(state);
});

test("shares the selected section and restores list and record with back and forward", async ({ page }) => {
  const state = await fixture(page);
  let drawer = await openFromList(page);
  await expect.poll(() => new URL(page.url()).searchParams.get("crmDrawer")).toBe(id);
  await drawer.getByRole("tab", { name: /^Activité/ }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("crmDrawerTab")).toBe("activity");
  await page.reload();
  drawer = page.getByRole("dialog", { name, exact: true });
  await expect(drawer.getByRole("tab", { name: /^Activité/ })).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => window.history.back());
  await expect(drawer).toBeHidden();
  await expect.poll(() => new URL(page.url()).searchParams.has("crmDrawer")).toBe(false);
  await page.evaluate(() => window.history.forward());
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole("tab", { name: /^Activité/ })).toHaveAttribute("aria-selected", "true");
  await drawer.getByRole("button", { name: `Fermer la fiche de ${name}`, exact: true }).click();
  await expect(drawer).toBeHidden();
  clean(state);
});

test("protects a dirty record during back and replays only the confirmed navigation", async ({ page }) => {
  const state = await fixture(page);
  const drawer = await openFromList(page);
  await drawer.getByRole("textbox", { name: "Notes commerciales", exact: true }).fill("Brouillon protégé par le retour navigateur");
  await page.evaluate(() => window.history.back());
  const prompt = page.getByRole("alertdialog", { name: "Modifications non enregistrées", exact: true });
  await expect(prompt).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("crmDrawer")).toBe(id);
  await prompt.getByRole("button", { name: "Continuer la modification", exact: true }).click();
  await expect(drawer.getByRole("textbox", { name: "Notes commerciales", exact: true })).toHaveValue("Brouillon protégé par le retour navigateur");
  await page.evaluate(() => window.history.back());
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "Abandonner les modifications", exact: true }).click();
  await expect(drawer).toBeHidden();
  await expect.poll(() => new URL(page.url()).searchParams.has("crmDrawer")).toBe(false);
  await page.evaluate(() => window.history.forward());
  await expect(drawer.getByRole("textbox", { name: "Notes commerciales", exact: true })).toHaveValue("Note persistée");
  clean(state);
});

test("paginates each Kanban column beyond the global first 25 accounts", async ({ page }) => {
  const state = await fixture(page, { many: true });
  await page.goto("/prospects?workspace=tracking&crmView=kanban");
  const early = page.getByRole("region", { name: "Pipeline commercial par étape", exact: true }).locator('section[aria-labelledby="tracking-stage-to_qualify"]');
  const opportunity = page.locator('section[aria-labelledby="tracking-stage-opportunity"]');
  await expect(early.getByText("1–25 sur 35", { exact: true })).toBeVisible();
  await expect(opportunity.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  await expect(early.locator("button").filter({ hasText: "Entreprise" })).toHaveCount(25);
  await early.getByRole("button", { name: "Suivants", exact: true }).click();
  await expect(early.getByText("26–35 sur 35", { exact: true })).toBeVisible();
  await expect(opportunity.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("crmBoard_to_qualify")).toBe("25");
  await page.reload();
  await expect(early.getByText("26–35 sur 35", { exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Rechercher un prospect dans le suivi" }).fill("introuvable");
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Aucun résultat", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Effacer les filtres", exact: true }).click();
  await expect(early.getByText("1–25 sur 35", { exact: true })).toBeVisible();
  clean(state);
});

test("keeps list controls and readable context at the reflow width for 200 percent zoom", async ({ page }) => {
  const state = await fixture(page);
  await page.setViewportSize({ width: 640, height: 480 });
  await page.goto(base);
  const row = page.locator(`[data-tracking-prospect-id="${id}"]`);
  await expect(row).toBeVisible();
  await expect(row).toHaveAccessibleName(new RegExp(nextAction));
  await row.focus(); await expect(row).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const group = page.getByRole("group", { name: "Choisir la présentation du suivi commercial", exact: true });
  await expect(group.getByRole("button")).toHaveCount(6);
  await group.getByRole("button", { name: "Kanban", exact: true }).click();
  await expect(group.getByRole("button", { name: "Kanban", exact: true })).toHaveAttribute("aria-pressed", "true");
  clean(state);
});
