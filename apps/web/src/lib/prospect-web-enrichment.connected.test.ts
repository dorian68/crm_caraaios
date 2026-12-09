import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { addProspect, closeProspectCrmDatabase } from "./prospect-factory-crm-db";
import { searchWebEnrichment } from "./prospect-web-enrichment";

// Opt-in public HTTP validation; all CRM writes use a disposable simulation DB.
it.skipIf(process.env.WEB_ENRICHMENT_CONNECTED !== "1").each([
  { name: "Caraaios", source: "https://caraaios.com/", hasContact: false, expectBlocked: false },
  { name: "Mozilla", source: "https://www.mozilla.org/en-US/contact/", hasContact: true, expectBlocked: false },
  { name: "CCI-Guadeloupe", source: "https://www.guadeloupe.cci.fr/nos-agences", hasContact: false, expectBlocked: true },
])("reads $name public pages or reports their access refusal in a simulated CRM", async ({ name, source, hasContact, expectBlocked }) => {
  const folder = mkdtempSync(join(tmpdir(), "caraaios-connected-SIMULATION-"));
  const previous = process.env.PROSPECTS_CRM_DB_PATH;
  closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = join(folder, "SIMULATION.sqlite");
  try {
    const account = addProspect({ warehouseId: "manual:SIMULATION-public-site", snapshot: { dedupeKey: "SIMULATION-public-site", companyName: `${name} (SIMULATION de compte)`, commercialName: name, country: "France", territory: "Guadeloupe", region: null, city: null, vertical: null, recordOrigin: "SIMULATION", sourceUrls: source, leadScore: 0, certification: "bronze", website: source } });
    const started = performance.now();
    const run = await searchWebEnrichment(account.id, { requestId: "SIMULATION-connected-public-site" }, { localSites: () => [] });
    const proof = { recordedAt: new Date().toISOString(), environment: "temporary-simulation-crm", source, latencyMs: Math.round(performance.now() - started), run };
    const output = resolve(process.cwd(), "outputs/web-enrichment"); mkdirSync(output, { recursive: true }); writeFileSync(join(output, `public-site-${name.toLowerCase()}-connected.json`), JSON.stringify(proof, null, 2));
    expect(run.state).not.toBe("failed");
    if (expectBlocked) {
      expect(run.state).toBe("partial");
      expect(run.sources.some(s => s.error?.includes("HTTP 403"))).toBe(true);
    } else expect(run.sources.some(s => s.status === 200)).toBe(true);
    expect(run.candidates.some(c => c.field === "email" || c.field === "phone")).toBe(hasContact);
    expect(run.appliedCandidateIds).toEqual([]);
  } finally { closeProspectCrmDatabase(); if (previous === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = previous; rmSync(folder, { recursive: true, force: true }); }
}, 90_000);

it.skipIf(process.env.WEB_ENRICHMENT_DISCOVERY_CONNECTED !== "1")("discovers the public Caraaios site without a seeded website in a simulated CRM", async () => {
  const folder = mkdtempSync(join(tmpdir(), "caraaios-discovery-SIMULATION-"));
  const previous = process.env.PROSPECTS_CRM_DB_PATH;
  closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = join(folder, "SIMULATION.sqlite");
  try {
    const account = addProspect({ warehouseId: "manual:SIMULATION-public-discovery", snapshot: { dedupeKey: "siren:943812297", companyName: "Caraaios", commercialName: "Caraaios", country: "France", territory: "Guadeloupe", region: null, city: null, vertical: null, recordOrigin: "SIMULATION-public-website-discovery", sourceUrls: "", leadScore: 0, certification: "bronze", website: null } });
    const started = performance.now();
    const run = await searchWebEnrichment(account.id, { requestId: "SIMULATION-discovery-connected" }, { localSites: () => [] });
    const output = resolve(process.cwd(), "outputs/web-enrichment"); mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "public-site-discovery-connected.json"), JSON.stringify({ recordedAt: new Date().toISOString(), environment: "temporary-simulation-crm", seededWebsite: false, latencyMs: Math.round(performance.now() - started), run }, null, 2));
    expect(run.state).not.toBe("failed");
    expect(run.candidates.some(c => c.field === "website" && new URL(c.value).hostname.replace(/^www\./, "") === "caraaios.com")).toBe(true);
  } finally { closeProspectCrmDatabase(); if (previous === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = previous; rmSync(folder, { recursive: true, force: true }); }
}, 170_000);
