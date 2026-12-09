import { describe, expect, it } from "vitest";
import { initialCallPreparation } from "./cold-call-domain";
import { commercialCallReference } from "./cold-call-ai";
import type { CommercialAsset } from "./commercial-generation-contract";
import type { TrackedProspect } from "./prospect-factory-crm-contract";
import type { KnowledgeBlock } from "./commercial-knowledge-contract";

const timestamp = "2026-11-03T10:00:00.000Z";
function assetWith(block: KnowledgeBlock): CommercialAsset {
  return { id: "asset", version: 3, title: "Contenu de simulation", channel: "cold_call", mode: "template", state: "draft", objective: "Vérifier le périmètre", blockRefs: [{ blockId: block.id, version: block.version }], snapshot: { blocks: [block], documents: [{ id: "doc", version: 1, title: "Document simulation", hash: "hash", excerpts: ["Passage interne non sélectionné à ne pas transmettre."] }], prospect: null }, output: { subject: "", body: "", nextStep: "Vérifier", claims: [] }, review: { blockers: [], warnings: [], usedBlockIds: [block.id] }, application: null, createdAt: timestamp, updatedAt: timestamp };
}
function blockWith(fields: Record<string, string>): KnowledgeBlock {
  return { id: "offer", version: 2, kind: "offer", title: "Offre simulation", fields, sourceMode: "document", sourceRefs: [{ documentId: "doc", version: 1, excerpt: "Maintenance des équipements" }], offerKey: "simulation", allowedChannels: ["cold_call"], status: "validated", createdAt: timestamp, updatedAt: timestamp, validatedAt: timestamp, review: { blockers: [], warnings: [], questions: [] } };
}

describe("offer-specific call context", () => {
  it("prepares a different offer without injecting reporting questions or converting its hypothesis into a fact", () => {
    const prospect = { observations: [{ id: "fact", statement: "Un établissement de maintenance.", sourceUrl: "https://example.test/entreprise", evidenceStatus: "observed" }, { id: "hypothesis", statement: "Besoin de maintenance à vérifier.", evidenceStatus: "hypothesis" }], research: { offerHypothesis: null, nextVerification: "Vérifier le périmètre technique." } } as TrackedProspect;
    const playbook = { objective: "Identifier le responsable maintenance et vérifier le périmètre de ses équipements.", scenarios: [{ question: "Qui pilote la maintenance des équipements ?" }, { question: "Comment priorisez-vous les interventions ?" }, { question: "Qui pilote la maintenance des équipements ?" }] };
    const preparation = initialCallPreparation(prospect, "Bonjour, je souhaite vérifier votre périmètre maintenance.", playbook as Parameters<typeof initialCallPreparation>[2]);
    expect(preparation.objective).toBe(playbook.objective);
    expect(preparation.questions).toContain("Comment priorisez-vous les interventions ?");
    expect(JSON.stringify(preparation)).not.toMatch(/reporting|consolidation/i);
    expect(preparation.facts.map(f => f.text)).toEqual(["Un établissement de maintenance."]);
    expect(preparation.hypotheses).toContain("Besoin de maintenance à vérifier.");
  });
  it("passes selected historical block versions and source locators without unrelated source document passages", () => {
    const asset = assetWith(blockWith({ scope: "Maintenance des équipements" }));
    const reference = commercialCallReference(asset)!;
    expect(reference.blockRefs).toEqual([{ blockId: "offer", version: 2 }]);
    expect(JSON.stringify(reference)).toContain("Maintenance des équipements");
    expect(JSON.stringify(reference)).not.toContain("Passage interne non sélectionné");
    expect(commercialCallReference(null)).toBeNull();
  });
  it("uses the bounded playbook fallback instead of silently truncating commercial limitations", () => {
    const asset = assetWith(blockWith({ claim: "Texte ".repeat(10000), limits: "Condition impérative de publication" }));
    const reference = commercialCallReference(asset)!;
    expect(reference.blocks).toEqual([]);
    expect("limitation" in reference && reference.limitation).toContain("playbook sélectionné");
    expect(reference.blockRefs).toEqual(asset.blockRefs);
  });
});
