import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
vi.mock("./prospect-web-worker", () => ({ startWebEnrichmentWorker: vi.fn() }));
import { lookup } from "node:dns/promises";
import { addProspect, closeProspectCrmDatabase, getProspect, getProspectCrmDatabase, listProspectActivities, updateProspect } from "./prospect-factory-crm-db";
import { applyWebEnrichment, extractPublicContacts, fetchPublicWebPage, getWebEnrichment, publicWebsiteUrl, queueWebEnrichment, robotsAllows, searchWebEnrichment, workNextWebEnrichment } from "./prospect-web-enrichment";
import { GET, POST } from "../app/api/prospect-factory/crm/prospects/[id]/web-enrichment/route";
import { GET as GET_ACTIVITY } from "../app/api/prospect-factory/crm/web-enrichment/activity/route";
import { startWebEnrichmentWorker } from "./prospect-web-worker";

const directory = mkdtempSync(join(tmpdir(), "caraaios-web-enrichment-SIMULATION-"));
const path = join(directory, "simulation.sqlite");
beforeEach(() => {
  closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = path;
  process.env.ADMIN_ACCESS_TOKEN = "SIMULATION-web-enrichment-token"; process.env.ADMIN_ROLE = "DATA_ADMIN";
  for (const suffix of ["", "-shm", "-wal"]) rmSync(path + suffix, { force: true });
  vi.mocked(lookup).mockReset();
});
afterAll(() => { closeProspectCrmDatabase(); rmSync(directory, { recursive: true, force: true }); });
function account(name = "SIMULATION Atelier Caraibe", website: string | null = "https://atelier.example/") {
  return addProspect({ warehouseId: `manual:${name}`, snapshot: { dedupeKey: `siren:${name === "SIMULATION Atelier Caraibe" ? "123456789" : "987654321"}`, companyName: name, commercialName: name, country: "France", territory: "Guadeloupe", region: null, city: "Baie-Mahault", vertical: "Services", recordOrigin: "simulation", sourceUrls: "", leadScore: 0, certification: "bronze", website }, qualification: { notes: "Note manuelle à préserver", status: "to_contact" } });
}
const page = `<h1>SIMULATION Atelier Caraibe · Baie-Mahault</h1><a href="/contact">Nous contacter</a><a href="mailto:accueil@atelier.example">Écrire</a><a href="tel:+590590000001">Appeler</a>`;
function simulatedFetch(html = page) { return vi.fn(async (url: string) => ({ url, status: url.endsWith("robots.txt") ? 404 : 200, html: url.endsWith("robots.txt") ? "" : html })); }

describe("public contact extraction", () => {
  it("reads published anchors and JSON-LD, deduplicates, and excludes unrelated authors or web designers", () => {
    const html = page + `<a href="mailto:accueil@atelier.example">Email répété</a><a href="mailto:designer@external.example">Agence web</a><script type="application/ld+json">${JSON.stringify([{ "@type": "Person", name: "Camille SIMULATION", jobTitle: "Directrice", worksFor: { "@type": "Organization", name: "SIMULATION Atelier Caraibe" }, email: "camille@atelier.example" }, { "@type": "Person", name: "Auteur externe", email: "author@example.net" }, { "@type": "Organization", address: { streetAddress: "1 rue SIMULATION", postalCode: "97122", addressLocality: "Baie-Mahault" } }])}</script>`;
    const result = extractPublicContacts(html, "https://atelier.example/", "domain", "2026-11-02T10:00:00Z", ["SIMULATION Atelier Caraibe"]);
    expect(result.candidates.filter(c => c.field === "email").map(c => c.value)).toEqual(["accueil@atelier.example"]);
    expect(result.candidates.find(c => c.field === "contact")).toMatchObject({ value: "Camille SIMULATION", person: { name: "Camille SIMULATION", title: "Directrice", email: "camille@atelier.example" }, collectedAt: "2026-11-02T10:00:00Z" });
    expect(result.candidates.some(c => c.value.includes("Auteur externe"))).toBe(false);
    expect(result.candidates.find(c => c.field === "phone")?.value).toBe("+590590000001");
    expect(result.links).toEqual(["https://atelier.example/contact"]);
  });
  it("honours specific robot groups and allow exceptions", () => {
    const robots = "User-agent: *\nDisallow: /private\nAllow: /private/public\nUser-agent: OtherBot\nDisallow: /";
    expect(robotsAllows(robots, "/private/details")).toBe(false);
    expect(robotsAllows(robots, "/private/public")).toBe(true);
    expect(robotsAllows("User-agent: CaraaiosContactResearch\nDisallow: /\nUser-agent: *\nAllow: /", "/contact")).toBe(false);
  });
  it("rejects credentials, custom ports, unsupported targets and DNS rebinding to private/reserved ranges", async () => {
    for (const url of ["file:///C:/secret", "https://token@site.example/", "https://site.example:8443", "https://localhost/", "https://facebook.com/business"]) expect(() => publicWebsiteUrl(url)).toThrow();
    for (const address of ["127.0.0.1", "169.254.169.254", "10.1.2.3", "::1", "::ffff:127.0.0.1", "203.0.113.1"]) {
      vi.mocked(lookup).mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }] as never);
      await expect(fetchPublicWebPage("https://public-name.example/private")).rejects.toThrow(/privée|réservée/);
    }
  });
});
describe("persistent reviewed enrichment", () => {
  it("runs a durable contact search separately from the full run and retains distinct public channels with evidence", async () => {
    const p = account();
    const contactPage = `
      <p>Standard · 0590 12 34 56</p>
      <p><a href="tel:+590590123456">Appeler le standard</a></p>
      <p>Agence · 0691 23 45 67</p>
      <p>Fax n° 0590 99 88 77</p>
      <p>SIRET n° 123 456 789 00012</p>
      <p>RCS n° 01 23 45 67 89 1234</p>
      <p><a href="mailto:a.b@atelier.example,a-b@atelier.example">Écrire à l’atelier</a></p>
      <p>devis@atelier.example</p>
      <p><a href="mailto:web@prestataire.example">Site réalisé par notre agence web</a></p>`;
    const teamPage = `<script type="application/ld+json">${JSON.stringify([
      { "@type": "Organization", name: p.snapshot.companyName, employee: {
        "@type": "Person", name: "Camille SIMULATION", jobTitle: "Directrice",
        email: ["camille@atelier.example", "direction@atelier.example"], telephone: "06 90 12 34 56"
      } },
      { "@type": "Person", name: "Auteur Externe", contactPoint: { "@type": "ContactPoint", email: "auteur@tiers.example" } }
    ])}</script>`;
    const pages: Record<string, string> = {
      "/": `<h1>${p.snapshot.companyName}</h1><a href="/n01">Nous contacter</a><a href="/equipe">Notre équipe</a>`,
      "/n01": contactPage,
      "/equipe": teamPage
    };
    const fetchPage = vi.fn(async (url: string) => {
      const html = pages[new URL(url).pathname];
      return { url, status: html ? 200 : 404, html: html ?? "" };
    });
    const full = await searchWebEnrichment(p.id, { requestId: "SIMULATION-legacy-full" }, { fetchPage: simulatedFetch(), localSites: () => [] });
    const queued = queueWebEnrichment(p.id, { mode: "contacts", requestId: "SIMULATION-contact-queue" });
    closeProspectCrmDatabase();
    const search = vi.fn();
    expect(await workNextWebEnrichment({ fetchPage, localSites: () => [], osmProfiles: () => [], publicOfficers: () => [], search })).toMatchObject({ runId: queued.id, state: "completed" });
    expect(search).not.toHaveBeenCalled();

    const run = getWebEnrichment(p.id, "contacts")!;
    expect(getWebEnrichment(p.id)?.id).toBe(full.id);
    expect(run.candidates.filter(c => c.field === "phone").map(c => c.value).sort()).toEqual(["+590590123456", "+590690123456", "+590691234567"]);
    expect(run.candidates.filter(c => c.field === "email").map(c => c.value).sort()).toEqual([
      "a-b@atelier.example", "a.b@atelier.example", "camille@atelier.example", "devis@atelier.example", "direction@atelier.example"
    ]);
    expect(run.candidates.filter(c => c.field === "contact")).toMatchObject([{ value: "Camille SIMULATION", person: { title: "Directrice", email: "camille@atelier.example", phone: "+590690123456" } }]);
    const branch = run.candidates.find(c => c.value === "+590691234567")!;
    expect(branch.sourceUrl).toBe("https://atelier.example/n01");
    expect(branch.excerpt).toContain("0691 23 45 67");
    const direct = run.candidates.find(c => c.value === "direction@atelier.example")!;
    expect(direct).toMatchObject({ sourceUrl: "https://atelier.example/equipe", person: { name: "Camille SIMULATION" } });
    expect(() => applyWebEnrichment(p.id, { runId: run.id, candidateIds: [direct.id], expectedVersion: p.version }, "DATA_ADMIN")).toThrow(/Sélectionnez l’interlocuteur/);
    expect(getProspect(p.id)?.enrichment.email).toBeNull();
    const activityRequest = new NextRequest("http://localhost/api/prospect-factory/crm/web-enrichment/activity", { headers: { "x-admin-token": "SIMULATION-web-enrichment-token" } });
    const { activity } = await (await GET_ACTIVITY(activityRequest)).json();
    expect(activity).toEqual(expect.arrayContaining([expect.objectContaining({ id: full.id, mode: "full" }), expect.objectContaining({ id: run.id, mode: "contacts" })]));
  });
  it("finds locally sourced establishment channels and a declared director without a website", async () => {
    const p = account(undefined, null);
    const siren = "123456789";
    const sourceUrl = `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`;
    const officer = { id: 1, officer_key: "simulation", siren, officer_type: "personne physique", display_name: "Alex SIMULATION", family_name: "SIMULATION", given_names: "Alex", role: "Gérant", related_siren: "", source_updated_at: null, retrieved_at: "2026-11-01T10:00:00Z", source: "simulation", source_url: sourceUrl };
    const fetchPage = simulatedFetch();
    const run = await searchWebEnrichment(p.id, { mode: "contacts", requestId: "SIMULATION-local-contact-sources" }, {
      fetchPage, localSites: () => [], publicOfficers: () => [officer, { ...officer, role: "Commissaire aux comptes", display_name: "Jo SIMULATION" }],
      osmProfiles: () => [{ element_type: "node", osm_id: 1, siren, siret: `${siren}00012`, name: p.snapshot.companyName, brand: null, operator_name: null, category_key: null, category_value: null, website: null, public_email: "accueil@atelier.example;commercial@atelier.example", phone: "0590 12 34 56", opening_hours: null, wheelchair: null, internet_access: null, address: null, description: null, latitude: null, longitude: null, services_json: "{}", social_json: "{}", source_reference_date: "2026-11-01" }]
    });
    expect(fetchPage).not.toHaveBeenCalled();
    expect(run.candidates).toHaveLength(4);
    expect(run.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: "accueil@atelier.example", sourceUrl: "https://www.openstreetmap.org/node/1" }),
      expect.objectContaining({ value: "commercial@atelier.example", sourceUrl: "https://www.openstreetmap.org/node/1" }),
      expect.objectContaining({ value: "+590590123456", sourceUrl: "https://www.openstreetmap.org/node/1" }),
      expect.objectContaining({ value: "Alex SIMULATION", sourceUrl, person: { name: "Alex SIMULATION", title: "Gérant" }, recommended: false })
    ]));
  });
  it("restores each latest search in the activity list and resumes queued work for an authorized operator", async () => {
    const first = account();
    const second = account("SIMULATION Seconde entreprise");
    const previous = await searchWebEnrichment(first.id, { requestId: "SIMULATION-old-activity" }, { fetchPage: simulatedFetch(), localSites: () => [] });
    getProspectCrmDatabase().prepare("UPDATE prospect_web_enrichment_runs SET created_at=? WHERE id=?").run("2026-01-01T00:00:00Z", previous.id);
    const queued = queueWebEnrichment(first.id, { requestId: "SIMULATION-queued-activity" });
    const finished = await searchWebEnrichment(second.id, { requestId: "SIMULATION-finished-activity" }, { fetchPage: simulatedFetch(), localSites: () => [] });
    closeProspectCrmDatabase();

    const url = "http://localhost/api/prospect-factory/crm/web-enrichment/activity";
    expect((await GET_ACTIVITY(new NextRequest(url))).status).toBe(401);
    const response = await GET_ACTIVITY(new NextRequest(url, { headers: { "x-admin-token": "SIMULATION-web-enrichment-token" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { activity } = await response.json();
    expect(activity).toMatchObject([
      { id: queued.id, prospectId: first.id, companyName: first.snapshot.companyName, state: "queued", candidateCount: 0 },
      { id: finished.id, prospectId: second.id, companyName: second.snapshot.companyName, state: finished.state, candidateCount: finished.candidates.length }
    ]);
    expect(activity[1]).not.toHaveProperty("candidates");
    expect(startWebEnrichmentWorker).toHaveBeenCalledOnce();
  });
  it("keeps two accounts separate and deduplicates lookup and validation retries without changing notes or status", async () => {
    const first = account(), second = account("SIMULATION Seconde entreprise", "https://second.example/");
    const fetchPage = simulatedFetch();
    const run = await searchWebEnrichment(first.id, { requestId: "SIMULATION-request-one" }, { fetchPage, localSites: () => [] });
    const count = fetchPage.mock.calls.length;
    expect((await searchWebEnrichment(first.id, { requestId: "SIMULATION-request-one" }, { fetchPage })).id).toBe(run.id);
    expect(fetchPage).toHaveBeenCalledTimes(count);
    expect(getWebEnrichment(second.id)).toBeNull();
    const ids = run.candidates.filter(c => c.field === "email" || c.field === "phone").map(c => c.id);
    const result = applyWebEnrichment(first.id, { runId: run.id, candidateIds: ids, expectedVersion: first.version }, "DATA_ADMIN");
    expect(result.prospect?.enrichment).toMatchObject({ email: "accueil@atelier.example", phone: "+590590000001" });
    expect(result.prospect?.qualification).toMatchObject({ notes: "Note manuelle à préserver", status: "to_contact" });
    expect(applyWebEnrichment(first.id, { runId: run.id, candidateIds: ids, expectedVersion: first.version }, "DATA_ADMIN").idempotent).toBe(true);
    expect(listProspectActivities(first.id).filter(a => a.subject === "Enrichissement web validé")).toHaveLength(1);
    expect(() => applyWebEnrichment(second.id, { runId: run.id, candidateIds: ids, expectedVersion: second.version }, "DATA_ADMIN")).toThrow(/introuvable/);
    closeProspectCrmDatabase(); expect(getWebEnrichment(first.id)?.appliedCandidateIds).toEqual(ids);
  });
  it("rejects stale manual edits and all-or-nothing conflicting proposals", async () => {
    const p = account(); const run = await searchWebEnrichment(p.id, { requestId: "SIMULATION-request-conflict" }, { fetchPage: simulatedFetch(page + '<a href="mailto:autre@atelier.example">Autre email</a>'), localSites: () => [] });
    updateProspect(p.id, { enrichment: { phone: "+590590999999" }, expectedVersion: p.version });
    const phone = run.candidates.find(c => c.field === "phone")!;
    expect(() => applyWebEnrichment(p.id, { runId: run.id, candidateIds: [phone.id], expectedVersion: p.version }, "DATA_ADMIN")).toThrow(/fiche a changé/);
    expect(() => applyWebEnrichment(p.id, { runId: run.id, candidateIds: [phone.id], expectedVersion: getProspect(p.id)!.version }, "DATA_ADMIN")).toThrow(/déjà renseigné/);
    const emails = run.candidates.filter(c => c.field === "email");
    expect(() => applyWebEnrichment(p.id, { runId: run.id, candidateIds: emails.map(c => c.id), expectedVersion: getProspect(p.id)!.version }, "DATA_ADMIN")).toThrow(/seule proposition/);
    expect(getProspect(p.id)?.enrichment).toMatchObject({ phone: "+590590999999", email: null });
  });
  it("protects source coordinates even if an API client bypasses the selector with the current version", async () => {
    const p = addProspect({ warehouseId: "manual:source-phone", snapshot: { dedupeKey: "SIMULATION-source-phone", companyName: "SIMULATION Source conservée", commercialName: "SIMULATION Source conservée", country: "France", territory: "Guadeloupe", region: null, city: null, vertical: null, recordOrigin: "SIMULATION", sourceUrls: "", leadScore: 0, certification: "bronze", phone: "+590590999998", website: "https://atelier.example/" } });
    const run = await searchWebEnrichment(p.id, { requestId: "SIMULATION-protect-source" }, { fetchPage: simulatedFetch(), localSites: () => [] });
    const phone = run.candidates.find(c => c.field === "phone")!;
    const request = new NextRequest("http://localhost/api/", { method: "POST", headers: { "Content-Type": "application/json", "x-admin-token": "SIMULATION-web-enrichment-token" }, body: JSON.stringify({ action: "apply", runId: run.id, candidateIds: [phone.id], expectedVersion: getProspect(p.id)!.version }) });
    expect((await POST(request, { params: Promise.resolve({ id: p.id }) })).status).toBe(409);
    expect(getProspect(p.id)?.enrichment.phone).toBeNull();
    expect(getProspect(p.id)?.snapshot.phone).toBe("+590590999998");
    expect(listProspectActivities(p.id)).toHaveLength(0);
  });
  it("adds a confirmed company person once while preserving existing contacts", async () => {
    const p = account(); const html = `<script type="application/ld+json">${JSON.stringify({ "@type": "Person", name: "Camille SIMULATION", worksFor: { name: p.snapshot.companyName }, jobTitle: "Direction", email: "camille@atelier.example" })}</script>`;
    const run = await searchWebEnrichment(p.id, { requestId: "SIMULATION-person" }, { fetchPage: simulatedFetch(html), localSites: () => [] });
    const ids = run.candidates.filter(c => c.field === "contact").map(c => c.id);
    const result = applyWebEnrichment(p.id, { runId: run.id, candidateIds: ids, expectedVersion: p.version }, "DATA_ADMIN");
    expect(result.prospect?.contacts).toHaveLength(1);
    expect(result.prospect?.contacts[0]).toMatchObject({ name: "Camille SIMULATION", inputTitle: "Direction", email: "camille@atelier.example", sourceUrl: "https://atelier.example/" });
    const again = await searchWebEnrichment(p.id, { requestId: "SIMULATION-person-again" }, { fetchPage: simulatedFetch(html), localSites: () => [] });
    applyWebEnrichment(p.id, { runId: again.id, candidateIds: again.candidates.filter(c => c.field === "contact").map(c => c.id), expectedVersion: getProspect(p.id)!.version }, "DATA_ADMIN");
    expect(getProspect(p.id)?.contacts).toHaveLength(1);
  });
  it("searches when no site is known, excludes homonyms and cross-domain redirects, and respects robot refusals", async () => {
    const p = account(undefined, null); const discover = vi.fn(async () => ["https://homonym.example/", "https://real-company.example/"]);
    const fetchPage = vi.fn(async (url: string) => ({ url, status: url.endsWith("robots.txt") ? 404 : 200, html: url.includes("homonym") ? '<h1>Autre entreprise</h1><a href="mailto:accueil@homonym.example">Email</a>' : page.replaceAll("atelier.example", "real-company.example") }));
    const run = await searchWebEnrichment(p.id, { requestId: "SIMULATION-discover" }, { discover, fetchPage, localSites: () => [] });
    expect(discover).toHaveBeenCalledOnce(); expect(run.candidates.some(c => c.value.includes("homonym"))).toBe(false); expect(run.candidates.some(c => c.value === "accueil@real-company.example")).toBe(true);
    const redirected = await searchWebEnrichment(p.id, { requestId: "SIMULATION-redirect", website: "https://known.example/" }, { fetchPage: async url => url.endsWith("robots.txt") ? { url, status: 404, html: "" } : { url: "https://unrelated.example/", status: 200, html: '<a href="mailto:accueil@unrelated.example">Email</a>' }, localSites: () => [] });
    expect(redirected.candidates).toEqual([]);
    const deniedFetch = vi.fn(async (url: string) => ({ url, status: 200, html: "User-agent: *\nDisallow: /" }));
    const denied = await searchWebEnrichment(p.id, { requestId: "SIMULATION-robots", website: "https://known.example/" }, { fetchPage: deniedFetch, localSites: () => [] });
    expect(denied.candidates).toEqual([]); expect(deniedFetch).toHaveBeenCalledTimes(1);
  });
  it("exposes interrupted runs as retryable and uses the CRM permission and same-origin guards", async () => {
    const p = account(); const run = await searchWebEnrichment(p.id, { requestId: "SIMULATION-stale" }, { fetchPage: simulatedFetch(), localSites: () => [] });
    run.state = "running"; run.createdAt = new Date(Date.now() - 900_000).toISOString();
    if (run.progress) run.progress.updatedAt = run.createdAt;
    getProspectCrmDatabase().prepare("UPDATE prospect_web_enrichment_runs SET payload_json=? WHERE id=?").run(JSON.stringify(run), run.id);
    expect(getWebEnrichment(p.id)).toMatchObject({ state: "failed" });
    const ctx = { params: Promise.resolve({ id: p.id }) };
    expect((await GET(new NextRequest("http://localhost/api/"), ctx)).status).toBe(401);
    const bad = await POST(new NextRequest("http://localhost/api/", { method: "POST", headers: { "Content-Type": "application/json", "x-admin-token": "SIMULATION-web-enrichment-token", origin: "https://unrelated.example" }, body: JSON.stringify({ action: "search", requestId: "SIMULATION-denied" }) }), ctx);
    expect(bad.status).toBe(403);
  });
});
