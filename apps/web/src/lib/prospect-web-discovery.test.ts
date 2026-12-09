import { describe, expect, it, vi } from "vitest";
import { classifyEvidenceSource, nativeResearchQueries, planEvidenceQueries, searchCompanyEvidence, type ResearchInput } from "./prospect-web-discovery";
import { classifyContactPurpose, detectPeopleContradictions, extractTextPeople } from "./prospect-web-relevance";
import type { WebEnrichmentCandidate } from "./prospect-web-enrichment-contract";
const company = { name: "Simulation Atelier Boréal", city: "Baie-Mahault", country: "France", siren: "123456789" };
const base: ResearchInput = { company, gaps: ["identity", "business", "commercial_contact"], knownSites: [], priorQueries: [] };

describe("adaptive public evidence research", () => {
  it("distinguishes native URL-opening events from actual search queries including grouped queries", () => {
    expect(nativeResearchQueries({ type: "web_search", query: "https://company.example/leadership" })).toEqual([]);
    expect(nativeResearchQueries({ type: "web_search", action: { type: "search", queries: ["company leadership", "company registry", "https://company.example/"] } })).toEqual(["company leadership", "company registry"]);
    expect(nativeResearchQueries({ type: "web_search", action: { type: "open_page", url: "https://company.example/report.pdf" } })).toEqual([]);
  });
  it("changes objective, domain and query variants after missing evidence, without repeating history", () => {
    const initial = planEvidenceQueries(base);
    expect(initial.some(p => p.goals.includes("identity"))).toBe(true);
    const followup: ResearchInput = { ...base, gaps: ["commercial_contact", "decision_maker", "corroboration"], knownSites: ["https://boreal.example"], priorQueries: initial.map(p => p.query), snippets: [{ url: "https://boreal.example", text: "Le reporting est supervisé par notre DAF." }] };
    const next = planEvidenceQueries(followup);
    expect(next.some(p => p.query.includes("site:boreal.example"))).toBe(true);
    expect(next.some(p => p.query.includes('"directeur financier"'))).toBe(true);
    expect(next.every(p => !p.goals.includes("identity"))).toBe(true);
    const third = planEvidenceQueries({ ...followup, priorQueries: [...followup.priorQueries, ...next.map(p => p.query)], round: 1 });
    expect(third.every(p => ![...initial, ...next].some(previous => previous.query === p.query))).toBe(true);
    expect(third.some(p => p.query.includes("-site:boreal.example"))).toBe(true);
    expect(planEvidenceQueries({ ...base, remainingQueries: 0 })).toEqual([]);
  });
  it("performs distinct bounded Brave requests and keeps sources as unverified research leads", async () => {
    const fetcher = vi.fn(async (request: RequestInfo | URL) => {
      expect(String(request)).toContain("https://api.search.brave.com/res/v1/web/search?");
      return new Response(JSON.stringify({ web: { results: [
      { url: "https://boreal.example/contact", title: "Contact", description: "Piste publique à vérifier" },
      { url: "https://annuaire-entreprises.data.gouv.fr/entreprise/123456789", title: "Identité publique" },
      { url: "javascript:alert(1)", title: "Invalid URL" }
    ] } }), { status: 200 }); });
    const result = await searchCompanyEvidence({ ...base, remainingQueries: 2 }, { provider: "brave", fetch: fetcher });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const queries = fetcher.mock.calls.map(call => new URL(String(call[0])).searchParams.get("q"));
    expect(new Set(queries).size).toBe(2);
    expect(result.queries).toEqual(queries);
    expect(result.leads.map(l => l.url)).toEqual(["https://boreal.example/contact", "https://annuaire-entreprises.data.gouv.fr/entreprise/123456789"]);
    expect(result.leads.find(l => l.sourceKind === "registry")?.reason).toContain("vérifier");
    expect(classifyEvidenceSource("https://pappers.fr.attacker.example/report", [])).toBe("publication");
  });
  it("preserves partial search failures and never fabricates a replacement URL", async () => {
    const result = await searchCompanyEvidence({ ...base, remainingQueries: 2 }, { provider: "brave", fetch: vi.fn(async () => new Response("down", { status: 503 })) });
    expect(result.leads).toEqual([]); expect(result.warnings).toHaveLength(2); expect(result.queries).toHaveLength(2);
    const absent = await searchCompanyEvidence(base, { provider: null });
    expect(absent.leads).toEqual([]); expect(absent.queries).toEqual([]); expect(absent.warnings[0]).toContain("non configurée");
  });
  it("gives model research only the public company fields and filters unrelated goals", async () => {
    const raw = { ...base, company: { ...company, privateNotes: "must not be forwarded" }, gaps: ["decision_maker"] as ResearchInput["gaps"] };
    const codex = vi.fn(async (context: ResearchInput) => ({ queries: ["Simulation Atelier Boréal équipe direction"], leads: [
      { url: "https://boreal.example/equipe", title: "Équipe", snippet: "Nom à relire", sourceKind: "company" as const, goals: ["decision_maker" as const], reason: "Personne à vérifier dans la page" },
      { url: "https://irrelevant.example", title: "Other", snippet: "Other", sourceKind: "publication" as const, goals: ["identity" as const], reason: "Wrong goal" }
    ], warnings: context.company.name ? [] : ["missing"] }));
    const result = await searchCompanyEvidence(raw, { provider: "codex", codex });
    expect(codex.mock.calls[0][0].company).toEqual(company);
    expect(result.leads).toHaveLength(1); expect(result.leads[0].url).toBe("https://boreal.example/equipe");
  });
});

describe("contradictory and historical publications", () => {
  const person: WebEnrichmentCandidate = { id: "person-test", field: "contact", value: "Camille Duret", label: "Camille Duret", sourceUrl: "https://boreal.example/equipe", excerpt: "Camille Duret — Directrice financière", collectedAt: "2026-11-02T10:00:00Z", confidence: "identity", person: { name: "Camille Duret", title: "Directrice financière" } };
  it("flags a named departure while keeping a different appointed person unchallenged", () => {
    const other = { ...person, id: "new-person", value: "Nadia Leroy", person: { name: "Nadia Leroy", title: "Directrice" } };
    const conflicts = detectPeopleContradictions("Camille Duret a quitté ses fonctions. Nadia Leroy devient directrice financière.", [person, other]);
    expect(conflicts.map(c => c.candidateId)).toEqual([person.id]); expect(conflicts[0].excerpt).toContain("a quitté");
    expect(detectPeopleContradictions("Camille Duret n’est plus directrice financière.", [person])).toHaveLength(1);
    expect(detectPeopleContradictions("Camille Duret est directrice financière.", [person])).toEqual([]);
  });
  it("does not recommend obsolete coordinates and does not create an employee from a historical role", () => {
    expect(classifyContactPurpose({ field: "phone", value: "+590590000001", sourceUrl: "https://boreal.example/contact", excerpt: "Ancien numéro : +590590000001. Ne plus utiliser." })).toMatchObject({ recommended: false, relevance: 0 });
    expect(extractTextPeople("<h1>Notre équipe</h1><p>Camille Duret — Ancienne directrice financière, a quitté l’entreprise.</p>", "https://boreal.example/equipe", [company.name])).toEqual([]);
    expect(extractTextPeople("<h1>Direction générale</h1><p>Cabinet d’audit : commissaire aux comptes indépendant</p><p>Camille Duret</p><p>Directrice associée</p>", "https://boreal.example/rapport.pdf", [company.name])).toEqual([]);
  });
});
