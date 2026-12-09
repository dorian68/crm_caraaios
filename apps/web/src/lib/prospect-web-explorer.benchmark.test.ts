import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convert } from "html-to-text";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addProspect, closeProspectCrmDatabase } from "./prospect-factory-crm-db";
import { exploreProspect, type ExplorationDependencies } from "./prospect-web-explorer";
import type { WebEnrichmentRun } from "./prospect-web-enrichment-contract";
import type { ResearchLead } from "./prospect-web-discovery";

const directory = mkdtempSync(join(tmpdir(), "caraaios-exploration-benchmark-SIMULATION-"));
const database = join(directory, "simulation.sqlite"), originalPath = process.env.PROSPECTS_CRM_DB_PATH;
beforeEach(() => { closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = database; for (const suffix of ["", "-wal", "-shm"]) rmSync(database + suffix, { force: true }); });
afterAll(() => { closeProspectCrmDatabase(); if (originalPath === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = originalPath; rmSync(directory, { recursive: true, force: true }); });
const companyName = "Boréal Machines", origin = "https://boreal.example";
const registry = "https://annuaire-entreprises.data.gouv.fr/entreprise/123456789";
const business = "Boréal Machines fabrique et entretient des machines industrielles pour les entreprises de Guadeloupe, depuis son établissement de Baie-Mahault.";
const identity = `<h1>${companyName}</h1><p>SIREN 123456789 · Baie-Mahault · France</p>`;
const home = `${identity}<p>${business}</p>`;
function account(website: string | null = `${origin}/`) {
  return addProspect({ warehouseId: "manual:SIMULATION-adaptive-corpus", snapshot: { dedupeKey: "siren:123456789", companyName, commercialName: companyName, country: "France", territory: "Guadeloupe", region: "Guadeloupe", city: "Baie-Mahault", vertical: "Industrie", recordOrigin: "SIMULATION", sourceUrls: "", leadScore: 0, certification: "bronze", website } });
}
function run(prospectId: string): WebEnrichmentRun { return { id: "SIMULATION-run", prospectId, state: "running", createdAt: "2026-11-02T12:00:00Z", completedAt: null, candidates: [], sources: [], warnings: [], appliedCandidateIds: [], searches: [] }; }
type Document = { html: string; kind?: "html" | "pdf" | "rendered"; links?: string[]; status?: number };
function reader(documents: Record<string, Document>, sitemap: string[] = []) {
  const readUrls: string[] = []; let closed = false;
  const create: ExplorationDependencies["reader"] = () => ({
    async read(url) {
      readUrls.push(url); const document = documents[url]; if (!document) throw new Error(`Page fictive absente : ${url}`);
      return { url, status: document.status ?? 200, html: document.html, text: convert(document.html, { wordwrap: false }), kind: document.kind ?? "html", links: document.links ?? [], warnings: [] };
    },
    async discoverSitemapUrls() { return sitemap; },
    metrics: () => ({ requests: readUrls.length, renderedPages: readUrls.filter(url => documents[url]?.kind === "rendered").length, pdfDocuments: readUrls.filter(url => documents[url]?.kind === "pdf").length, sitemapDocuments: sitemap.length ? 1 : 0, blockedRequests: 0, warnings: [], rendered: 0, pdfs: 0 }),
    async close() { closed = true; }
  });
  return { create, readUrls, isClosed: () => closed };
}
const lead = (url: string, sourceKind: ResearchLead["sourceKind"] = "company"): ResearchLead => ({ url, title: companyName, snippet: "Publication fictive rattachée au compte", sourceKind, goals: ["identity", "commercial_contact", "decision_maker", "corroboration"], reason: "Document de référence du corpus" });

describe("adaptive exploration acceptance corpus — network fully simulated", () => {
  it("continues after finding a press email and seeks the still-missing commercial channel", async () => {
    const p = account(); const source = reader({ [`${origin}/`]: { html: `${home}<a href="mailto:presse@boreal.example">Journalistes et relations presse uniquement</a>` }, [registry]: { html: `${identity}<a href="${origin}/">Site de la société</a>` }, [`${origin}/contact-commercial`]: { html: `${identity}<p>Demandes de devis : service commercial</p><a href="mailto:devis@boreal.example">Service commercial et devis</a>` } });
    const searches: Array<string[]> = [];
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async request => { searches.push(request.gaps); return { leads: searches.length === 1 ? [{ ...lead(`${origin}/contact-commercial`), goals: ["commercial_contact"] }] : [], queries: [`SIMULATION commercial round ${searches.length}`], warnings: [], provider: "brave" }; } });
    expect(searches[0]).toContain("commercial_contact");
    expect(result.candidates.find(candidate => candidate.value === "presse@boreal.example")?.recommended).toBe(false);
    expect(result.candidates.find(candidate => candidate.value === "devis@boreal.example")?.recommended).toBe(true);
    expect(result.coverage?.goals.find(goal => goal.goal === "commercial_contact")?.status).toBe("found");
    expect(result.coverage?.goals.find(goal => goal.goal === "decision_maker")?.status).toBe("missing");
    expect(result.state).toBe("partial"); expect(source.isClosed()).toBe(true);
  });

  it("follows a sitemap to otherwise unlinked team and PDF documents", async () => {
    const p = account(); const pdfUrl = `${origin}/documents/fiche-entreprise.pdf`, teamUrl = `${origin}/organisation`;
    const source = reader({ [`${origin}/`]: { html: home }, [registry]: { html: identity }, [pdfUrl]: { kind: "pdf", html: `${identity}<p>${business}</p><p>Contact commercial : devis@boreal.example</p>` }, [teamUrl]: { html: `${identity}<h1>Notre équipe</h1><h2>Camille Duret</h2><p>Directrice financière</p>` } }, [pdfUrl, teamUrl]);
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async () => ({ leads: [], queries: ["SIMULATION corroboration"], warnings: [], provider: null }) });
    expect(source.readUrls).toContain(pdfUrl); expect(source.readUrls).toContain(teamUrl);
    expect(result.sources.find(item => item.url === pdfUrl)?.kind).toBe("report");
    expect(result.candidates.some(item => item.value === "devis@boreal.example")).toBe(true);
    expect(result.candidates.some(item => item.person?.name === "Camille Duret")).toBe(true);
  });

  it("uses rendered document evidence rather than declaring a JavaScript shell empty", async () => {
    const p = account(); const source = reader({ [`${origin}/`]: { kind: "rendered", html: `${home}<h2>Notre équipe</h2><p>Nadia Leroy — Directrice générale</p><a href="tel:+590590123456">Standard de l’entreprise</a>` }, [registry]: { html: identity } });
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async () => ({ leads: [], queries: ["SIMULATION source indépendante"], warnings: [], provider: null }) });
    expect(result.candidates.some(item => item.person?.name === "Nadia Leroy")).toBe(true);
    expect(result.candidates.some(item => item.field === "phone" && item.value === "+590590123456")).toBe(true);
    expect(result.sources.some(item => item.url === `${origin}/` && item.status === 200)).toBe(true);
  });

  it("rejects a homonym with a conflicting legal identity while exploring another result", async () => {
    const p = account(null); const falseUrl = "https://homonyme.example/", realUrl = `${origin}/`;
    const source = reader({ [registry]: { html: identity }, [falseUrl]: { html: `<h1>${companyName}</h1><p>SIREN 987654321 · Baie-Mahault</p><a href="mailto:contact@homonyme.example">Contact général</a>` }, [realUrl]: { html: `${home}<a href="mailto:accueil@boreal.example">Contact général</a>` } });
    let calls = 0;
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async () => ({ leads: calls++ === 0 ? [lead(falseUrl), lead(realUrl)] : [], queries: [`SIMULATION identité round ${calls}`], warnings: [], provider: "brave" }) });
    expect(result.candidates.some(item => item.value.includes("homonyme"))).toBe(false);
    expect(result.candidates.some(item => item.value === "accueil@boreal.example")).toBe(true);
    expect(result.sources.find(item => item.url === falseUrl)?.identity).toBe("conflict");
  });

  it("deduplicates revisited search results and exposes remaining objectives when searches are exhausted", async () => {
    const p = account(); const source = reader({ [`${origin}/`]: { html: home }, [registry]: { html: identity } });
    let calls = 0;
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async () => ({ leads: [lead(`${origin}/`), lead(`${origin}/?utm_source=duplicate`)], queries: [`SIMULATION round ${++calls}`], warnings: [], provider: "brave" }) });
    expect(source.readUrls.filter(value => value === `${origin}/`)).toHaveLength(1);
    expect(calls).toBeLessThanOrEqual(3);
    expect(result.coverage?.status).not.toBe("complete");
    expect(result.coverage?.goals.find(goal => goal.goal === "decision_maker")?.status).toBe("missing");
    expect(result.coverage?.stopReason.length).toBeGreaterThan(0);
    expect(result.appliedCandidateIds).toEqual([]);
  });

  it.each(["before", "after"])("marks an employee departure discovered %s the team page as contradictory", async order => {
    const p = account(); const teamUrl = `${origin}/equipe`, departureUrl = `${origin}/actualites/depart`;
    const team = `${identity}<h1>Notre équipe</h1><h2>Camille Duret</h2><p>Directrice financière</p>`;
    const departure = `${identity}<h1>Actualité de l’entreprise</h1><p>Camille Duret a quitté l’entreprise. Sa fonction actuelle doit être confirmée.</p>`;
    const source = reader({
      [`${origin}/`]: { html: order === "before" ? `${home}${departure}` : `${home}${team}`, links: [order === "before" ? teamUrl : departureUrl] },
      [registry]: { html: identity }, [teamUrl]: { html: team }, [departureUrl]: { html: departure }
    });
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async () => ({ leads: [], queries: ["SIMULATION confirmer fonction actuelle"], warnings: [], provider: null }) });
    const person = result.candidates.find(item => item.person?.name === "Camille Duret");
    expect(person).toBeDefined(); expect(person?.disputed).toBe(true); expect(person?.recommended).toBe(false);
    expect(new Set(person?.evidenceSources?.map(item => item.url)).size).toBeGreaterThanOrEqual(2);
    expect(result.coverage?.goals.find(item => item.goal === "decision_maker")?.status).toBe("conflicting");
    expect(result.state).toBe("partial");
  });

  it("keeps a person found in an old PDF visible without recommending their role as current", async () => {
    const p = account(); const pdfUrl = `${origin}/rapports/2021/gouvernance.pdf`;
    const source = reader({ [`${origin}/`]: { html: home, links: [pdfUrl] }, [registry]: { html: identity }, [pdfUrl]: { kind: "pdf", html: `${identity}<h1>Notre équipe — Rapport annuel 2021</h1><p>Camille Duret — Directrice financière</p>` } });
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => [], search: async () => ({ leads: [], queries: ["SIMULATION fonction actuelle"], warnings: [], provider: null }) });
    const person = result.candidates.find(item => item.person?.name === "Camille Duret");
    expect(person).toBeDefined(); expect(person?.publicationYear).toBe(2021); expect(person?.recommended).toBe(false);
    expect(result.coverage?.goals.find(item => item.goal === "decision_maker")?.status).toBe("missing");
  });

  it.each(["local", "search"])("keeps another brand's activity and email separate despite a common SIREN (%s source)", async mode => {
    const p = account(); const otherBrandUrl = "https://soleil-hotels.example/";
    const source = reader({ [`${origin}/`]: { html: home }, [registry]: { html: identity }, [otherBrandUrl]: { html: `<h1>Hôtels du Soleil</h1><p>SIREN 123456789 · Baie-Mahault · France</p><p>Hôtels du Soleil propose des services d’hébergement et de restauration aux voyageurs et aux entreprises dans ses établissements touristiques.</p><a href="mailto:commercial@soleil-hotels.example">Service commercial et devis de Hôtels du Soleil</a>` } });
    let calls = 0;
    const result = await exploreProspect(p, run(p.id), undefined, { reader: source.create, localSites: () => mode === "local" ? [otherBrandUrl] : [], search: async () => ({ leads: mode === "search" && calls++ === 0 ? [lead(otherBrandUrl)] : [], queries: ["SIMULATION vérifier marque et identité juridique"], warnings: [], provider: "brave" }) });
    expect(source.readUrls).toContain(otherBrandUrl);
    expect(result.candidates.some(item => item.value === "commercial@soleil-hotels.example")).toBe(false);
    expect(result.candidates.some(item => item.field === "business" && /Hôtels du Soleil/i.test(item.value))).toBe(false);
    expect(result.candidates.some(item => item.field === "website" && item.value === otherBrandUrl)).toBe(false);
    expect(result.candidates.some(item => item.field === "business" && item.sourceUrl === `${origin}/` && /machines industrielles/i.test(item.value))).toBe(true);
  });
});
