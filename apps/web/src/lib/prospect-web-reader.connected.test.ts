import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { addProspect, closeProspectCrmDatabase } from "./prospect-factory-crm-db";
import { createWebReader } from "./prospect-web-reader";

// Public primary sources only. A disposable CRM makes their association explicit;
// neither real contacts nor user prospect records are imported or applied.
it.skipIf(process.env.WEB_ENRICHMENT_READER_CONNECTED !== "1").each([
  { name: "Caraaios-public-home", source: "https://caraaios.com/", expectedKind: "html", expectedText: "Caraaios", publishedDocumentYear: null },
  { name: "Mozilla-public-contact", source: "https://www.mozilla.org/en-US/contact/", expectedKind: "html", expectedText: "Mozilla", publishedDocumentYear: null },
  { name: "Mozilla-audited-financial-statements-2023", source: "https://assets.mozilla.net/annualreport/2024/mozilla-fdn-2023-fs-final-short-1209.pdf", expectedKind: "pdf", expectedText: "Mozilla Foundation", publishedDocumentYear: 2023 },
])("reads actual public $name evidence without applying CRM changes", async reference => {
  const folder = mkdtempSync(join(tmpdir(), "caraaios-reader-SIMULATION-"));
  const previous = process.env.PROSPECTS_CRM_DB_PATH;
  closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = join(folder, "simulation.sqlite");
  const reader = createWebReader({ maxRequests: 12, deadlineMs: 70_000, renderJavascript: true });
  try {
    const company = reference.name.startsWith("Caraaios") ? "Caraaios" : "Mozilla";
    const account = addProspect({ warehouseId: "manual:SIMULATION-reader-public", snapshot: { dedupeKey: "SIMULATION-reader-public", companyName: `${company} (compte fictif de validation)`, commercialName: company, country: company === "Caraaios" ? "France" : "United States", territory: company === "Caraaios" ? "Guadeloupe" : "United States", region: null, city: null, vertical: null, recordOrigin: "SIMULATION-public-read", sourceUrls: reference.source, leadScore: 0, certification: "bronze" } });
    const start = performance.now(), result = await reader.read(reference.source, { render: "auto" });
    const output = resolve(process.cwd(), "outputs/web-enrichment-adaptive"); mkdirSync(output, { recursive: true });
    writeFileSync(resolve(output, `${reference.name.toLowerCase()}-connected.json`), JSON.stringify({
      recordedAt: new Date().toISOString(), environment: "temporary-simulation-crm", simulatedProspectId: account.id,
      reference, latencyMs: Math.round(performance.now() - start), result: { url: result.url, status: result.status, kind: result.kind, warnings: result.warnings, linksCount: result.links.length, textLength: result.text.length, expectedTextFound: result.text.toLowerCase().includes(reference.expectedText.toLowerCase()) }, metrics: reader.metrics(), applied: false,
      caveat: "A historical financial report confirms publication and PDF reading; it is not a current statement of employment or financial condition."
    }, null, 2));
    expect(result.status).toBe(200);
    if (reference.expectedKind === "pdf") expect(result.kind).toBe("pdf");
    else expect(["html", "rendered"]).toContain(result.kind);
    expect(result.text.toLowerCase()).toContain(reference.expectedText.toLowerCase());
    expect(account.enrichment.email).toBeNull();
  } finally {
    await reader.close(); closeProspectCrmDatabase();
    if (previous === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = previous;
    rmSync(folder, { recursive: true, force: true });
  }
}, 90_000);
