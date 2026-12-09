import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { PipelineJob } from "../src/lib/b2b-orchestrator-contract";
import type { SourcingEntry, SourcingRun } from "../src/lib/prospect-sourcing-contract";

test.beforeEach(async ({ page }) => {
  // Specific fixtures below take precedence; every other mutation is blocked.
  await page.route("**/api/**", async route => {
    if (["GET", "HEAD", "OPTIONS"].includes(route.request().method())) return route.continue();
    await route.fulfill({ status: 405, json: { error: "Mutation non simulée interdite." } });
    throw new Error(`Unexpected API mutation: ${route.request().method()} ${new URL(route.request().url()).pathname}`);
  });
});

const id = "00000000-0000-4000-8000-000000000001";
function fixture(): PipelineJob {
  return {
    id,
    state: "completed",
    createdAt: "2026-10-22T09:00:00Z",
    updatedAt: "2026-10-22T09:01:00Z",
    config: {
      campaign: "B",
      mode: "research",
      discoverEmployees: false,
      maxProfiles: 25,
      maxApifyUsd: 0,
      perCompanyApifyUsd: 0.15,
    },
    items: [
      {
        id,
        jobId: id,
        input: { companyName: "Atelier Exemple" },
        prospectId: id,
        stage: "done",
        state: "completed",
        error: null,
        attempts: 4,
        updatedAt: "2026-10-22T09:01:00Z",
        metrics: {},
        receipts: {
          targetDetails: [{ name: "Camille Martin", contactRef: "p1" }],
        },
        audit: {
          passed: true,
          checkedSourceIds: ["s1"],
          issues: [],
          summary: "Signal et interlocutrice vérifiés.",
        },
        research: {
          identity: {
            resolved: true,
            companyName: "Atelier Exemple",
            country: "France",
            website: "https://example.test",
            reason: "Site officiel",
          },
          businessSummary:
            "L’entreprise accompagne des réseaux de partenaires.",
          verdict: "ready",
          sections: Array.from({ length: 12 }, (_, i) => ({
            number: i + 1,
            body: "**Fait sourcé**\n\nLe programme prévoit une revue trimestrielle.\n\n- Les éléments sont présentés aux partenaires.\n- La préparation manuelle reste à qualifier.",
            sourceIds: ["s1"],
          })),
          sources: [
            {
              id: "s1",
              title: "Programme partenaires",
              url: "https://example.test/partners",
              kind: "primary",
              publishedAt: null,
              quote: "Revue trimestrielle",
            },
          ],
          signals: [],
          people: [
            {
              ref: "p1",
              name: "Camille Martin",
              title: "Channel Manager",
              linkedin: null,
              employment: "current",
              sourceIds: ["s1"],
            },
          ],
          targets: [
            {
              role: "potential_champion",
              contactRef: "p1",
              rationale: "Prépare les revues partenaires.",
              verificationQuestion: "Comment sont préparés les éléments ?",
            },
          ],
          scores: {
            fit: 20,
            pain: 10,
            timing: 5,
            persona: 15,
            reason: "Processus documenté",
          },
          email: {
            contactRef: "p1",
            subject: "Vos revues partenaires",
            body: "Bonjour Camille,\n\nJe suis Dorian, fondateur de Caraaios. Comment préparez-vous vos revues partenaires ?\n\nDorian",
            signalIds: [],
          },
          limitations: "Budget inconnu.",
          nextVerification: "Qualifier la préparation.",
        },
      },
    ],
  };
}

test("une liste lance un lot ; dossier lisible et aucun appel de messagerie", async ({
  page,
}, info) => {
  let jobs: PipelineJob[] = [],
    launches = 0;
  const mutations: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (request.method() !== "GET")
      mutations.push(`${request.method()} ${path}`);
    if (path.endsWith("/enrichment/accounts"))
      return route.fulfill({ json: { companies: [] } });
    if (path.endsWith("/enrichment") && request.method() === "POST") {
      const data = request.postDataJSON();
      expect(data.companies).toEqual([
        { companyName: "Atelier Exemple" },
        { companyName: "Second compte" },
      ]);
      expect(data.config.discoverEmployees).toBe(false);
      expect(data.config.mode).toBe("auto");
      expect(data.idempotencyKey).toBeTruthy();
      launches++;
      jobs = [fixture()];
      return route.fulfill({ status: 201, json: { job: jobs[0] } });
    }
    if (path.endsWith("/enrichment"))
      return route.fulfill({
        json: {
          jobs: jobs.map((j) => ({
            ...j,
            items: j.items.map((i) => ({ ...i, research: null })),
          })),
          settings: {
            codexInstalled: true,
            apifyConfigured: true,
            model: "Codex CLI",
          },
        },
      });
    if (path.endsWith(`/enrichment/${id}`))
      return route.fulfill({ json: { job: fixture() } });
    return route.fulfill({ status: 404, json: { error: "Unexpected route" } });
  });
  await page.goto("/prospects/enrichment");
  await page
    .getByLabel("Un nom par ligne")
    .fill("Atelier Exemple\nSecond compte");
  await expect(page.getByText("2 entreprises sélectionnées")).toBeVisible();
  await page.getByRole("button", { name: "Préparer un lot" }).click();
  await expect(page.getByText("1 dossier dans ce périmètre")).toBeVisible();
  expect(launches).toBe(1);
  await page.getByRole("button", { name: "Voir le dossier" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Camille Martin")).toBeVisible();
  await dialog.locator("summary").first().click();
  await expect(
    dialog.locator("strong").filter({ hasText: "Fait sourcé" }).first(),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Programme partenaires" }).first(),
  ).toHaveAttribute("href", "https://example.test/partners");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await mkdir("outputs/b2b-orchestrator", { recursive: true });
  await page.screenshot({
    path: `outputs/b2b-orchestrator/dossier-${info.project.name}.png`,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: "Voir le dossier" }),
  ).toBeFocused();
  await page.screenshot({
    path: `outputs/b2b-orchestrator/workspace-${info.project.name}.png`,
    fullPage: true,
  });
  expect(mutations).toEqual(["POST /api/prospect-factory/crm/enrichment"]);
});

test("collecte et conserve les entreprises hors cible avant de préparer les cibles", async ({ page }) => {
  const runId = "00000000-0000-4000-8000-000000000022";
  const run: SourcingRun = {
    id: runId,
    request: { name: "Agroalimentaire en Guadeloupe", territory: "971", activityCodes: ["01", "10"], employeeMin: 6, employeeMax: 49, targetCount: 2 },
    state: "running",
    createdAt: "2026-12-09T15:00:00Z",
    updatedAt: "2026-12-09T15:00:00Z",
    source: { name: "Sirene", url: "https://www.insee.fr/fr/information/3591226", referenceDate: "2026-12-01", retrievedAt: "2026-12-09T15:00:00Z" },
    counts: { target: 1, surplus: 0, outside: 0, uncertain: 0, total: 1 },
    targetReached: false,
  };
  function entry(name: string, siren: string, classification: SourcingEntry["classification"]): SourcingEntry {
    return {
      siren, siret: siren + "00010", companyName: name, city: "Petit-Bourg", territory: "971", classification,
      reasonCodes: [classification === "outside" ? "activity_outside" : classification === "uncertain" ? "workforce_unknown" : "criteria_met"],
      crmCompanyId: null,
      companyInput: { companyName: name, registrySiren: siren, country: "France", sourcingRunId: runId },
      activityCode: "10.11Z", establishmentActivityCode: "10.11Z",
      establishmentCount: 1, establishmentCountScope: "registry_coverage",
      workforce: { band: "12", minimum: 20, maximum: 49, year: 2024, scope: "legal_unit" },
      sourceUrl: `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`,
      establishmentSourceUrl: `https://annuaire-entreprises.data.gouv.fr/etablissement/${siren}00010`,
      referenceDate: "2026-12-01",
    };
  }
  const targets = [entry("Ferme Pilote", "123456781", "target"), entry("Atelier Pilote", "123456782", "target")];
  const outside = [entry("Commerce conservé", "123456783", "outside")];
  let created = false;
  const mutations: string[] = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() !== "GET") mutations.push(`${request.method()} ${path}`);
    if (path.endsWith("/sourcing") && request.method() === "POST") {
      const body = request.postDataJSON();
      expect(body.request).toEqual(run.request);
      expect(body.idempotencyKey).toBeTruthy();
      created = true;
      return route.fulfill({ status: 201, json: { run } });
    }
    if (path.endsWith("/sourcing")) return route.fulfill({ json: { runs: created ? [run] : [] } });
    if (path.endsWith("/advance")) {
      run.state = "target_reached";
      run.targetReached = true;
      run.counts = { target: 2, surplus: 0, outside: 1, uncertain: 0, total: 3 };
      return route.fulfill({ json: { run } });
    }
    if (path.endsWith(`/sourcing/${runId}`)) {
      return route.fulfill({ json: { run, entries: url.searchParams.get("classification") === "outside" ? outside : targets, nextCursor: null } });
    }
    if (path.endsWith("/enrichment/accounts")) return route.fulfill({ json: { companies: [] } });
    if (path.endsWith("/enrichment") && request.method() === "POST") {
      expect(request.postDataJSON().companies).toEqual(targets.map(({ companyInput }) => companyInput));
      expect(request.postDataJSON().config.mode).toBe("auto");
      return route.fulfill({ status: 201, json: { job: fixture() } });
    }
    if (path.endsWith("/enrichment")) return route.fulfill({
      json: { jobs: [], settings: { codexInstalled: true, apifyConfigured: false, model: "Codex CLI" } },
    });
    return route.fulfill({ status: 404, json: { error: "Unexpected route" } });
  });
  await page.goto("/prospects/enrichment");
  await page.getByText("Rechercher des entreprises", { exact: true }).click();
  await page.getByLabel("Nom de la collecte").fill(run.request.name);
  await page.getByLabel("Objectif d’entreprises").fill("2");
  await page.getByLabel("Codes d’activité NAF").fill("01, 10");
  await page.getByLabel("Effectif minimum").fill("6");
  await page.getByLabel("Effectif maximum").fill("49");
  await page.getByRole("button", { name: "Lancer la collecte" }).click();
  await expect(page.getByText("Objectif atteint", { exact: true })).toBeVisible();
  await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
  await page.getByLabel("Entreprises collectées").selectOption("outside");
  await expect(page.getByText("Commerce conservé", { exact: true })).toBeVisible();
  await expect(page.getByText("Ferme Pilote", { exact: true })).toHaveCount(0);
  await page.getByLabel("Entreprises collectées").selectOption("target");
  await page.getByRole("button", { name: "Ajouter les 2 cibles affichées" }).click();
  await expect(page.getByText("2 entreprises sélectionnées", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Source du SIREN 123456781" })).toBeVisible();
  await page.getByRole("button", { name: "Préparer un lot" }).click();
  await expect.poll(() => mutations).toEqual([
    "POST /api/prospect-factory/crm/sourcing",
    `POST /api/prospect-factory/crm/sourcing/${runId}/advance`,
    "POST /api/prospect-factory/crm/enrichment",
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("CSV importé et plafonds Apify restent explicites", async ({ page }) => {
  await page.route("**/api/prospect-factory/crm/enrichment**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/accounts")
        ? { companies: [] }
        : {
            jobs: [],
            settings: {
              codexInstalled: true,
              apifyConfigured: true,
              model: "Codex CLI",
            },
          },
    }),
  );
  await page.goto("/prospects/enrichment");
  await page
    .locator('input[type="file"]')
    .setInputFiles({
      name: "entreprises.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        'company_name;website;country\n"Atelier; France";https://example.test;France',
      ),
    });
  await expect(
    page.getByRole("button", { name: "Préparer un lot" }),
  ).toBeEnabled();
  await page.getByLabel("Compléter les collaborateurs avec Apify").check();
  await expect(page.getByLabel("Budget total maximal ($)")).toHaveValue("1");
  await expect(page.getByLabel("Plafond / entreprise ($)")).toHaveValue("0.15");
  await expect(
    page.getByText("Tous les profils reçus sont conservés.", { exact: false }),
  ).toBeVisible();
});

test("la file réunit les lots d’une collecte et sépare les blocages des brouillons", async ({ page }) => {
  const collectionId = "00000000-0000-4000-8000-000000000091";
  const original = fixture();
  const secondId = "00000000-0000-4000-8000-000000000092";
  const laterJobId = "00000000-0000-4000-8000-000000000093";
  const originalItem = original.items[0];
  const item = (jobId: string, companyName: string, state: PipelineJob["items"][number]["state"], siren: string) => ({
    ...originalItem, id: siren, jobId, input: { companyName, registrySiren: siren, sourcingRunId: collectionId }, state, research: null,
  });
  const queued = item(original.id, "Ferme des Alizés", "queued", "012345678");
  const blocked = {
    ...item(secondId, "Coopérative du Morne", "needs_enrichment", "012345679"), error: "Adresse professionnelle à vérifier.",
  };
  const draft = {
    ...item(secondId, "Horizon Agricole", "completed", "012345680"), receipts: { matchingPrepared: true },
  };
  const jobs = [
    { ...original, id: laterJobId },
    { ...original, items: [queued] },
    { ...original, id: secondId, items: [blocked, draft] },
  ];
  await page.route("**/crm/enrichment*", (route) => route.fulfill({
    json: { jobs, settings: { codexInstalled: true, apifyConfigured: false, model: "Codex CLI" } },
  }));
  await page.route("**/crm/enrichment/accounts*", (route) => route.fulfill({ json: { companies: [] } }));
  await page.route("**/crm/sourcing", (route) => route.fulfill({
    json: { runs: [{ id: collectionId, request: { name: "Agro Guadeloupe" } }] },
  }));
  await page.goto(`/prospects/enrichment?sourcingRun=${collectionId}&preparationScope=pending#lots`);
  const queue = page.getByRole("region", { name: "Dossiers de préparation" });
  await expect(queue.getByLabel("Collecte")).toHaveValue(collectionId);
  await expect(queue.getByText("Ferme des Alizés")).toBeVisible();
  await expect(queue.getByText("Coopérative du Morne")).toBeVisible();
  await expect(queue.getByText("Horizon Agricole")).not.toBeVisible();
  await expect(queue.getByText("Atelier Exemple")).not.toBeVisible();
  await expect(queue.getByText("Adresse professionnelle à vérifier.")).toBeVisible();
  await expect(queue.getByRole("button", { name: /2 Reste à traiter/ })).toHaveAttribute("aria-pressed", "true");
  await queue.getByRole("button", { name: /1 Brouillons préparés/ }).click();
  await expect(queue.getByText("Horizon Agricole")).toBeVisible();
  await expect(queue.getByText("Coopérative du Morne")).not.toBeVisible();
  await expect(queue.getByRole("link", { name: "Brouillons du lot" }))
    .toHaveAttribute("href", new RegExp(`crmEmailBatch=${secondId}`));
  await queue.getByLabel("État du dossier").selectOption("all");
  await queue.getByLabel("Rechercher un dossier").fill("cooperative");
  await expect(queue.getByText("Coopérative du Morne")).toBeVisible();
  await expect(queue.getByText("Horizon Agricole")).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
