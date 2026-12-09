import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { searchCompanyEvidence, type ResearchResult } from "./prospect-web-discovery";

it.skipIf(process.env.WEB_ENRICHMENT_ADAPTIVE_CONNECTED !== "1")("continues public research for missing people and corroboration despite a known Mozilla site", async () => {
  const started = Date.now();
  const input = { company: { name: "Mozilla Foundation", city: null, country: "United States", siren: null }, gaps: ["decision_maker", "corroboration"] as const, knownSites: ["https://www.mozilla.org/"], priorQueries: [], remainingQueries: 6, timeoutMs: 60_000, snippets: [{ url: "https://www.mozilla.org/en-US/contact/", text: "The contact page provides specialized services. No finance or operations contact was established by the previous reader." }] };
  let result: ResearchResult | null = null, error: string | null = null;
  try { result = await searchCompanyEvidence({ ...input, gaps: [...input.gaps] }); }
  catch (caught) { error = caught instanceof Error ? caught.message : String(caught); }
  const folder = resolve("outputs/web-enrichment-adaptive"); await mkdir(folder, { recursive: true });
  await writeFile(resolve(folder, "public-mozilla-adaptive-search.json"), JSON.stringify({ recordedAt: new Date().toISOString(), environment: "public-read-only-research-no-crm-write", latencyMs: Date.now() - started, input, result, error }, null, 2));
  expect(error).toBeNull(); expect(result?.queries.length).toBeGreaterThan(0); expect(result?.queries.length).toBeLessThanOrEqual(6);
  expect(result?.metrics?.webCalls).toBeGreaterThan(0);
  expect(result?.leads.length).toBeGreaterThan(0);
  expect(result?.leads.some(lead => lead.goals.includes("decision_maker") || lead.goals.includes("corroboration"))).toBe(true);
  expect(result?.leads.every(lead => /^https?:\/\//.test(lead.url))).toBe(true);
}, 80_000);
