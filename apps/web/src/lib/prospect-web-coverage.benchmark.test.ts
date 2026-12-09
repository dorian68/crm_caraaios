import { describe, expect, it } from "vitest";
import { buildEnrichmentCoverage } from "./prospect-web-coverage";
import type { WebEnrichmentCandidate, WebEnrichmentRun } from "./prospect-web-enrichment-contract";

const collectedAt = "2026-11-02T12:00:00Z";
function candidate(field: WebEnrichmentCandidate["field"], value: string, extra: Partial<WebEnrichmentCandidate> = {}): WebEnrichmentCandidate {
  return { id: `${field}:${value}`, field, value, label: value, sourceUrl: "https://atelier.example/contact", excerpt: `Publication fictive : ${value}`, collectedAt, confidence: "identity", ...extra };
}
const successful: WebEnrichmentRun["sources"] = [{ url: "https://atelier.example/mentions", status: 200, identity: "matched" }];
const goal = (coverage: ReturnType<typeof buildEnrichmentCoverage>, name: string) => coverage.goals.find(item => item.goal === name)!;

describe("coverage acceptance benchmark — evidence sufficiency rather than process completion", () => {
  it("does not claim commercial coverage from a published press or legal mailbox", () => {
    const result = buildEnrichmentCoverage([
      candidate("email", "presse@atelier.example", { purpose: "press", recommended: false }),
      candidate("email", "dpo@atelier.example", { purpose: "legal", recommended: false })
    ], successful, ["identity", "commercial_contact"], "Budget de recherche atteint");
    expect(goal(result, "commercial_contact").status).toBe("missing");
    expect(goal(result, "decision_maker").status).toBe("missing");
    expect(result.status).toBe("partial");
    expect(result.stopReason).toBe("Budget de recherche atteint");
  });

  it("does not treat the home page and a corporate subdomain as independent corroboration", () => {
    const value = candidate("email", "commercial@atelier.example", { purpose: "commercial", recommended: true, evidenceSources: [
      { url: "https://atelier.example/contact", excerpt: "Adresse publiée", collectedAt },
      { url: "https://group.atelier.example/filiale", excerpt: "Même adresse sur le site du groupe", collectedAt }
    ] });
    const result = buildEnrichmentCoverage([value], successful);
    expect(goal(result, "commercial_contact").status).toBe("found");
    expect(goal(result, "corroboration").status).toBe("missing");
  });

  it("recognises two independent publishers supporting the same literal value", () => {
    const value = candidate("phone", "+590590123456", { purpose: "general", recommended: true, evidenceSources: [
      { url: "https://atelier.example/contact", excerpt: "Standard publié", collectedAt },
      { url: "https://chambre-economique.example/membres/atelier", excerpt: "Même standard dans le registre public", collectedAt }
    ] });
    const result = buildEnrichmentCoverage([value], successful);
    expect(goal(result, "commercial_contact").status).toBe("corroborated");
    expect(goal(result, "corroboration").status).toBe("corroborated");
    expect(result.status).toBe("partial");
  });

  it("keeps conflicting phone evidence out of a sufficient-coverage claim", () => {
    const result = buildEnrichmentCoverage([
      candidate("phone", "+590590123456", { purpose: "general", recommended: true, disputed: true }),
      candidate("phone", "+590590987654", { purpose: "general", recommended: true, disputed: true })
    ], successful);
    expect(goal(result, "commercial_contact").status).toBe("conflicting");
    expect(result.status).not.toBe("complete");
  });

  it("distinguishes a named decision maker from a company address or unnamed function", () => {
    const result = buildEnrichmentCoverage([
      candidate("address", "1 rue du Test, 97122 Baie-Mahault"),
      candidate("contact", "Direction financière", { recommended: false })
    ], successful);
    expect(goal(result, "decision_maker").status).toBe("missing");
    expect(goal(result, "business").status).toBe("missing");
  });

  it("keeps access refusal visible as blocked rather than missing data proven absent", () => {
    const result = buildEnrichmentCoverage([], [{ url: "https://atelier.example", status: 403, error: "Accès refusé" }], ["identity", "commercial_contact"], "Sources inaccessibles");
    expect(goal(result, "commercial_contact").status).toBe("blocked");
    expect(goal(result, "decision_maker").status).toBe("missing");
    expect(result.status).toBe("insufficient");
  });

  it("reports sufficient coverage only when every declared objective has evidence", () => {
    const proof = [
      { url: "https://atelier.example/contact", excerpt: "Standard", collectedAt },
      { url: "https://chambre-economique.example/atelier", excerpt: "Même standard", collectedAt }
    ];
    const result = buildEnrichmentCoverage([
      candidate("website", "https://atelier.example/"),
      candidate("business", "Fabrication et maintenance de machines"),
      candidate("phone", "+590590123456", { purpose: "general", recommended: true, evidenceSources: proof }),
      candidate("contact", "Camille Duret", { purpose: "personal", recommended: true, person: { name: "Camille Duret", title: "Directrice financière" } })
    ], successful, undefined, "Objectifs documentés");
    expect(result.status).toBe("complete");
    expect(result.goals.every(item => item.status === "found" || item.status === "corroborated")).toBe(true);
  });
});
