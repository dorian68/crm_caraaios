import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { beforeEach, afterAll, describe, expect, it } from "vitest";
import { closeProspectCrmDatabase, getProspectCrmDatabase } from "./prospect-factory-crm-db";
import { archiveKnowledgeDocument, createKnowledgeBlock, getKnowledgeBlockVersion, getKnowledgeDocumentVersion, listCommercialKnowledge, resolveGenerationKnowledgeBlocks, resolveValidatedKnowledgeBlocks, reviewKnowledgeBlock, saveKnowledgeDocument, updateKnowledgeBlock } from "./commercial-knowledge-db";
import { proposeKnowledgeBlocks } from "./commercial-knowledge-import";
import type { KnowledgeBlockDraft } from "./commercial-knowledge-contract";
const directory = mkdtempSync(join(tmpdir(), "caraaios-commercial-knowledge-SIMULATION-")), path = join(directory, "crm.sqlite");
beforeEach(() => { closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = path; for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true }); });
afterAll(() => { closeProspectCrmDatabase(); const target = resolve(directory); if (target.toLowerCase().startsWith((resolve(tmpdir()) + sep).toLowerCase())) rmSync(target, { recursive: true, force: true }); });
const offer = (extra: Partial<KnowledgeBlockDraft> = {}): KnowledgeBlockDraft => ({ kind: "offer", title: "Offre SIMULATION", offerKey: "simulation-reporting", fields: { scope: "Fiabiliser les contrôles de reporting", deliverables: "Diagnostic puis cadrage", limits: "Le périmètre reste à confirmer", nextStep: "Échange de découverte" }, allowedChannels: ["cold_call", "cold_email", "follow_up"], sourceMode: "manual", ...extra });
describe("versioned commercial knowledge", () => {
  it("requires explicit validation, keeps historical versions and revokes approval on every edit", () => {
    const first = createKnowledgeBlock(offer());
    expect(first.status).toBe("draft"); expect(() => resolveValidatedKnowledgeBlocks([{ blockId: first.id, version: 1 }], "cold_email")).toThrow(/validé/);
    const approved = updateKnowledgeBlock(first.id, { action: "validate", expectedVersion: 1 });
    expect(approved.status).toBe("validated"); expect(approved.validatedAt).toBeTruthy();
    const next = updateKnowledgeBlock(first.id, { action: "update", expectedVersion: 1, title: first.title, offerKey: first.offerKey, fields: { ...first.fields, scope: "Nouveau périmètre explicitement relu" }, allowedChannels: first.allowedChannels, sourceMode: first.sourceMode, sourceRefs: first.sourceRefs });
    expect(next.version).toBe(2); expect(next.status).toBe("draft"); expect(next.validatedAt).toBeNull();
    expect(getKnowledgeBlockVersion(first.id, 1)?.fields.scope).toBe(first.fields.scope);
    expect(() => resolveValidatedKnowledgeBlocks([{ blockId: first.id, version: 1 }], "cold_email")).toThrow(/courante/);
    closeProspectCrmDatabase(); expect(getKnowledgeBlockVersion(first.id, 2)?.fields.scope).toContain("Nouveau");
  });
  it("checks exact excerpts and invalidates approval for new generations when a document changes", () => {
    const source = saveKnowledgeDocument({ title: "Offre SIMULATION", text: "Le périmètre est un diagnostic puis un cadrage. Aucune promesse de délai n’est publiée." });
    const block = createKnowledgeBlock(offer({ sourceMode: "document", sourceRefs: [{ documentId: source.id, version: 1, excerpt: "Le périmètre est un diagnostic puis un cadrage." }] }));
    updateKnowledgeBlock(block.id, { action: "validate", expectedVersion: 1 });
    expect(resolveValidatedKnowledgeBlocks([{ blockId: block.id, version: 1 }], "cold_call")).toHaveLength(1);
    saveKnowledgeDocument({ documentId: source.id, expectedVersion: 1, title: source.title, text: source.text + " La seconde version change la portée." });
    expect(getKnowledgeDocumentVersion(source.id, 1)?.text).toBe(source.text);
    expect(() => resolveValidatedKnowledgeBlocks([{ blockId: block.id, version: 1 }], "cold_call")).toThrow(/nouvelle version/);
    const forged = createKnowledgeBlock(offer({ sourceMode: "document", sourceRefs: [{ documentId: source.id, version: 2, excerpt: "Ce résultat n’est pas écrit dans la source." }] }));
    expect(forged.review.blockers.some(i => i.code === "EXCERPT_MISMATCH")).toBe(true);
    expect(() => updateKnowledgeBlock(forged.id, { action: "validate", expectedVersion: 1 })).toThrow(/exactement/);
  });
  it("allows a fresh complete draft for preview without approving it or bypassing proof authorization", () => {
    const doc = saveKnowledgeDocument({ title: "SIMULATION source preview", text: "Le diagnostic porte sur le processus décrit puis un cadrage." });
    const draft = createKnowledgeBlock(offer({ sourceMode: "document", sourceRefs: [{ documentId: doc.id, version: 1, excerpt: doc.text }] }));
    const refs = [{ blockId: draft.id, version: draft.version }];
    expect(() => resolveGenerationKnowledgeBlocks(refs, "cold_email")).toThrow(/validé/);
    expect(resolveGenerationKnowledgeBlocks(refs, "cold_email", { allowDrafts: true })[0].status).toBe("draft");
    expect(getKnowledgeBlockVersion(draft.id)?.validatedAt).toBeNull();
    expect(() => resolveValidatedKnowledgeBlocks(refs, "cold_email")).toThrow(/validé/);
    const proof = createKnowledgeBlock({ kind: "proof", title: "Preuve SIMULATION en attente", fields: { claim: "Un diagnostic a été réalisé", evidence: "Compte rendu SIMULATION", authorization: "to_confirm", limits: "Cas particulier" }, allowedChannels: ["cold_email"], sourceMode: "manual" });
    expect(() => resolveGenerationKnowledgeBlocks([{ blockId: proof.id, version: 1 }], "cold_email", { allowDrafts: true })).toThrow(/autorisé/);
    saveKnowledgeDocument({ documentId: doc.id, expectedVersion: 1, title: doc.title, text: doc.text + " Le périmètre a changé." });
    expect(() => resolveGenerationKnowledgeBlocks(refs, "cold_email", { allowDrafts: true })).toThrow(/nouvelle version/);
  });
  it("keeps nested approvals inside the caller transaction and rolls them back with publication failure", () => {
    const one = createKnowledgeBlock(offer());
    const incomplete = createKnowledgeBlock(offer({ fields: { ...offer().fields, scope: "" } }));
    const connection = getProspectCrmDatabase();
    connection.exec("BEGIN IMMEDIATE");
    try {
      updateKnowledgeBlock(one.id, { action: "validate", expectedVersion: 1 }, "DATA_ADMIN", { withinTransaction: true });
      expect(getKnowledgeBlockVersion(one.id)?.status).toBe("validated");
      expect(() => updateKnowledgeBlock(incomplete.id, { action: "validate", expectedVersion: 1 }, "DATA_ADMIN", { withinTransaction: true })).toThrow(/compléter/);
      // Failure rolls back its savepoint, without committing or aborting the outer transaction.
      expect(getKnowledgeBlockVersion(one.id)?.status).toBe("validated");
    } finally { connection.exec("ROLLBACK"); }
    expect(getKnowledgeBlockVersion(one.id)?.status).toBe("draft");
    expect(getKnowledgeBlockVersion(one.id)?.validatedAt).toBeNull();
    expect(getKnowledgeBlockVersion(incomplete.id)?.status).toBe("draft");
  });
  it("does not let a source approve a client claim or an unsupported quantified promise", () => {
    const doc = saveKnowledgeDocument({ title: "Référence SIMULATION", text: "Affirmation autorisée: résultat de cadrage observé\nPreuve: compte rendu daté à consulter\nAutorisation: external_approved\nLimites: cas particulier, sans garantie pour les suivants" });
    const proposed = proposeKnowledgeBlocks(doc.id, 1, "proof").proposals[0];
    expect(proposed.fields.authorization).toBe("to_confirm");
    const proof = createKnowledgeBlock(proposed); expect(proof.review.blockers.some(i => i.code === "PROOF_NOT_AUTHORIZED")).toBe(true);
    expect(() => updateKnowledgeBlock(proof.id, { action: "validate", expectedVersion: 1 })).toThrow(/autorisé/);
    const quantified = createKnowledgeBlock(offer({ fields: { ...offer().fields, deliverables: "Livraison en 5 jours" }, sourceMode: "document", sourceRefs: [{ documentId: doc.id, version: 1, excerpt: "compte rendu daté à consulter" }] }));
    expect(quantified.review.blockers.some(i => i.code === "UNSUPPORTED_NUMBER")).toBe(true);
  });
  it("protects stale edits, channel restrictions and offer consistency", () => {
    const one = createKnowledgeBlock(offer({ allowedChannels: ["cold_call"] })); updateKnowledgeBlock(one.id, { action: "validate", expectedVersion: 1 });
    expect(() => resolveValidatedKnowledgeBlocks([{ blockId: one.id, version: 1 }], "cold_email")).toThrow(/canal/);
    const other = createKnowledgeBlock(offer({ offerKey: "other-offer" })); updateKnowledgeBlock(other.id, { action: "validate", expectedVersion: 1 });
    expect(() => resolveValidatedKnowledgeBlocks([{ blockId: one.id, version: 1 }, { blockId: other.id, version: 1 }], "cold_call")).toThrow(/plusieurs offres/);
    expect(() => updateKnowledgeBlock(one.id, { action: "archive", expectedVersion: 3 })).toThrow(/changé/);
    updateKnowledgeBlock(one.id, { action: "archive", expectedVersion: 1 }); expect(() => resolveValidatedKnowledgeBlocks([{ blockId: one.id, version: 1 }], "cold_call")).toThrow(/validé/);
  });
  it("rejects unfilled templates and contradictory proof permissions without blocking voice avoidance instructions", () => {
    for (const placeholder of ["[À compléter]", "TODO", "<à renseigner>"]) {
      const block = createKnowledgeBlock(offer({ fields: { ...offer().fields, scope: placeholder } }));
      expect(block.review.blockers.some(i => i.code === "PLACEHOLDER_FIELD")).toBe(true);
      expect(() => updateKnowledgeBlock(block.id, { action: "validate", expectedVersion: 1 })).toThrow(/trame/);
    }
    const proof = createKnowledgeBlock({ kind: "proof", title: "Référence SIMULATION non publiable", offerKey: null, fields: { claim: "Un diagnostic a été réalisé", evidence: "Compte rendu SIMULATION", authorization: "external_approved", limits: "Usage interne uniquement. Ne pas diffuser." }, allowedChannels: ["cold_email"], sourceMode: "manual" });
    expect(proof.review.blockers.some(i => i.code === "PROOF_PERMISSION_CONFLICT")).toBe(true);
    expect(() => updateKnowledgeBlock(proof.id, { action: "validate", expectedVersion: 1 })).toThrow(/contredit/);
    const voice = createKnowledgeBlock({ kind: "voice", title: "Ton SIMULATION", offerKey: null, fields: { tone: "Professionnel et naturel", addressing: "Vouvoiement", avoid: "Ne pas diffuser les noms de clients non autorisés", signature: "Dorian SIMULATION, fondateur" }, allowedChannels: ["cold_email"], sourceMode: "manual" });
    expect(updateKnowledgeBlock(voice.id, { action: "validate", expectedVersion: 1 }).status).toBe("validated");
  });
  it("distinguishes forbidden promises from affirmative or mixed claims in any field", () => {
    const warns = (limits: string) => reviewKnowledgeBlock(offer({ fields: { ...offer().fields, limits } })).warnings.some(issue => issue.code === "STRONG_CLAIM");
    for (const negative of [
      "Aucun gain chiffré, retour sur investissement ou résultat garanti.",
      "Ne pas inventer de référence client, résultat chiffré, ROI garanti ou urgence.",
      "Aucune autorisation de logo, certification produit, garantie de résultat ou engagement supplémentaire n’en découle.",
      "Le résultat n’est pas garanti. Nous ne garantissons pas de gain.",
      "Sans garantie de résultat. Les promesses de ROI garanti sont interdites.",
    ]) expect(warns(negative), negative).toBe(false);
    for (const affirmative of [
      "Un gain garanti sans risque.",
      "Aucun délai garanti, mais la solution fonctionne toujours.",
      "Ne pas annoncer de ROI garanti. Nous garantissons un résultat sans risque.",
      "Sans modifier les outils, nous garantissons le résultat.",
    ]) expect(warns(affirmative), affirmative).toBe(true);
  });
  it("deduplicates repeated writes without merging different content and keeps archived sources out of generation", () => {
    const a = createKnowledgeBlock({ ...offer(), requestId: "SIMULATION-same-write" });
    expect(createKnowledgeBlock({ ...offer(), requestId: "SIMULATION-same-write" }).id).toBe(a.id);
    expect(() => createKnowledgeBlock({ ...offer({ title: "Différent" }), requestId: "SIMULATION-same-write" })).toThrow(/autre contenu/);
    const doc = saveKnowledgeDocument({ title: "SIMULATION source", text: "Texte de référence avec ses limites explicites." });
    expect(saveKnowledgeDocument({ title: doc.title, text: doc.text }).id).toBe(doc.id);
    const block = createKnowledgeBlock(offer({ sourceMode: "document", sourceRefs: [{ documentId: doc.id, version: 1, excerpt: doc.text }] })); updateKnowledgeBlock(block.id, { action: "validate", expectedVersion: 1 });
    archiveKnowledgeDocument(doc.id, 1);
    expect(() => resolveValidatedKnowledgeBlocks([{ blockId: block.id, version: 1 }], "cold_email")).toThrow(/archivée/);
    expect(listCommercialKnowledge().documents[0].status).toBe("archived");
  });
});
