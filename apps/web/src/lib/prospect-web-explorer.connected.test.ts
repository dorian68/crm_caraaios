import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { addProspect, closeProspectCrmDatabase, getProspect } from "./prospect-factory-crm-db";
import { searchWebEnrichment } from "./prospect-web-enrichment";

it.skipIf(process.env.WEB_ENRICHMENT_ADAPTIVE_CONNECTED !== "1")("continues actual public Caraaios research after reading its known website, in a disposable CRM", async () => {
  const folder = mkdtempSync(join(tmpdir(), "caraaios-adaptive-public-SIMULATION-"));
  const previous = process.env.PROSPECTS_CRM_DB_PATH;
  closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = join(folder, "simulation.sqlite");
  try {
    const account = addProspect({ warehouseId: "manual:SIMULATION-public-adaptive", snapshot: { dedupeKey: "siren:943812297", companyName: "Caraaios", commercialName: "Caraaios", country: "France", territory: "Guadeloupe", region: null, city: null, vertical: "Conseil", recordOrigin: "SIMULATION-public-research", sourceUrls: "https://caraaios.com/", leadScore: 0, certification: "bronze", website: "https://caraaios.com/" }, qualification: { notes: "SIMULATION only. Preserve this manual note.", status: "to_qualify" } });
    const started = performance.now();
    const codeHashesAtTestStart = Object.fromEntries(["prospect-web-discovery.ts", "prospect-web-explorer.ts", "prospect-web-reader.ts"].map(name => [name, createHash("sha256").update(readFileSync(resolve(process.cwd(), "src/lib", name))).digest("hex")]));
    const run = await searchWebEnrichment(account.id, { requestId: "SIMULATION-adaptive-public-full-run" }, { localSites: () => [] });
    const output = resolve(process.cwd(), "outputs/web-enrichment-adaptive"); mkdirSync(output, { recursive: true });
    writeFileSync(resolve(output, "caraaios-adaptive-exploration-connected.json"), JSON.stringify({
      recordedAt: new Date().toISOString(), environment: "temporary-simulation-crm", seededWebsite: true, seededContacts: false, budget: "normal product budgets, no benchmark-only shortening", latencyMs: Math.round(performance.now() - started),
      codeHashesAtTestStart, state: run.state, coverage: run.coverage, searches: run.searches, metrics: run.metrics, sources: run.sources, warnings: run.warnings,
      candidates: run.candidates.map(candidate => ({ field: candidate.field, ...(candidate.field === "business" || candidate.field === "fact" ? { valueLength: candidate.value.length, valueSha256: createHash("sha256").update(candidate.value).digest("hex") } : { value: candidate.value }), sourceUrl: candidate.sourceUrl, purpose: candidate.purpose, recommended: candidate.recommended, disputed: candidate.disputed, evidenceUrls: candidate.evidenceSources?.map(source => source.url) })),
      applied: false, caveat: "This is an observed public research run, not a claim that all publicly available information about Caraaios has been found."
    }, null, 2));
    expect(run.state).not.toBe("failed");
    expect(run.sources.some(source => source.status === 200 && new URL(source.url).hostname.replace(/^www\./, "") === "caraaios.com")).toBe(true);
    expect(run.searches?.length).toBeGreaterThan(0);
    expect(run.searches?.some(search => search.goals.includes("commercial_contact") || search.goals.includes("decision_maker"))).toBe(true);
    expect(run.coverage?.stopReason.length).toBeGreaterThan(0);
    expect(run.coverage?.goals).toHaveLength(5);
    expect(run.appliedCandidateIds).toEqual([]);
    expect(getProspect(account.id)?.qualification.notes).toBe("SIMULATION only. Preserve this manual note.");
    expect(getProspect(account.id)?.enrichment.email).toBeNull();
  } finally {
    closeProspectCrmDatabase(); if (previous === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = previous;
    rmSync(folder, { recursive: true, force: true });
  }
}, 400_000);
