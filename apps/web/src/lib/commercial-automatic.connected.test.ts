import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeProspectCrmDatabase } from "./prospect-factory-crm-db";
import { createKnowledgeBlock, getKnowledgeBlockVersion, updateKnowledgeBlock } from "./commercial-knowledge-db";
import { generateAutomaticCommercialAsset } from "./commercial-generation-service";
import { getCommercialGeneration } from "./commercial-generation-db";
import type { KnowledgeBlock, KnowledgeKind } from "./commercial-knowledge-contract";

const enabled = process.env.COMMERCIAL_AUTOMATIC_CONNECTED === "1";
describe.skipIf(!enabled)("real automatic assembly with a synthetic competing offer", () => {
  let directory = "";
  const targetBlocks: KnowledgeBlock[] = [];
  const previous = { db: process.env.PROSPECTS_CRM_DB_PATH, ai: process.env.COMMERCIAL_AI_ENABLED };
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "commercial-auto-SIMULATION-"));
    closeProspectCrmDatabase();
    process.env.PROSPECTS_CRM_DB_PATH = join(directory, "crm.sqlite");
    process.env.COMMERCIAL_AI_ENABLED = "1";
    const offers: Array<{ key: string; title: string; validated: boolean; entries: Array<[KnowledgeKind, Record<string, string>]> }> = [
      { key: "SIMULATION-backups", title: "Diagnostic sauvegardes SIMULATION", validated: false, entries: [
        ["offer", { scope: "Examiner les pratiques de sauvegarde et les possibilités de restauration.", deliverables: "État des lieux des pratiques\nQuestions de vérification", limits: "Périmètre à confirmer. Aucun prix, délai ou résultat autorisé.", nextStep: "Vérifier la pertinence du sujet avec le responsable informatique." }],
        ["audience", { roles: "Responsables informatiques", context: "Entreprises gérant des sauvegardes informatiques.", triggers: "Projet ou besoin de vérification à confirmer.", exclusions: "Aucun sujet de sauvegarde ni de restauration." }],
        ["value_proposition", { problem: "Les possibilités de restauration peuvent demander une vérification.", benefit: "mieux connaître les possibilités de restauration", mechanism: "Examiner les pratiques et formuler les questions utiles à leur vérification.", limits: "Les difficultés sont des hypothèses à vérifier ; aucun gain promis." }],
      ] },
      { key: "SIMULATION-finance", title: "Diagnostic facturation SIMULATION", validated: true, entries: [
        ["offer", { scope: "Examiner le traitement des factures fournisseurs.", deliverables: "Cartographie du traitement des factures", limits: "Aucune intervention sur les sauvegardes informatiques. Aucun prix autorisé.", nextStep: "Vérifier le périmètre comptable avec le responsable financier." }],
        ["audience", { roles: "Responsables financiers et comptables", context: "Équipes chargées des factures fournisseurs.", triggers: "Projet comptable exprimé à vérifier.", exclusions: "Sujet exclusivement informatique." }],
        ["value_proposition", { problem: "Le suivi des factures peut être difficile.", benefit: "mieux comprendre le traitement des factures", mechanism: "Examiner les étapes comptables.", limits: "Aucun résultat garanti, aucune restauration informatique incluse." }],
      ] },
    ];
    for (const offer of offers) for (const [kind, fields] of offer.entries) {
      const draft = createKnowledgeBlock({ kind, title: `${offer.title} · ${kind}`, offerKey: offer.key, fields, allowedChannels: ["cold_call", "cold_email", "follow_up"], sourceMode: "manual", sourceRefs: [] });
      if (offer.validated) updateKnowledgeBlock(draft.id, { action: "validate", expectedVersion: draft.version });
      else targetBlocks.push(draft);
    }
    createKnowledgeBlock({ kind: "voice", title: "Voix partagée SIMULATION", offerKey: null, fields: { tone: "Français professionnel, bref et naturel.", addressing: "Vouvoiement.", avoid: "Ne pas inventer de client, prix, délai ou engagement. Les problèmes du destinataire restent des hypothèses.", signature: "Alex · Cabinet de simulation" }, allowedChannels: ["cold_call", "cold_email", "follow_up"], sourceMode: "manual", sourceRefs: [] });
  });
  afterAll(() => {
    closeProspectCrmDatabase();
    if (previous.db === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = previous.db;
    if (previous.ai === undefined) delete process.env.COMMERCIAL_AI_ENABLED; else process.env.COMMERCIAL_AI_ENABLED = previous.ai;
    const target = resolve(directory), expected = resolve(tmpdir()) + sep;
    if (directory && target.toLowerCase().startsWith(expected.toLowerCase()) && basename(target).startsWith("commercial-auto-SIMULATION-")) rmSync(target, { recursive: true, force: true });
  });
  for (const channel of ["cold_email", "cold_call"] as const) it(`plans and writes ${channel} using actual provider without approving the source drafts`, async () => {
    const started = Date.now();
    const input = { requestId: `SIMULATION-auto-${channel}`, channel, objective: "Vérifier la pertinence d’un diagnostic des sauvegardes et des possibilités de restauration avec un responsable informatique." };
    const { asset } = await generateAutomaticCommercialAsset(input);
    const selectedOfferKeys = [...new Set(asset.snapshot.blocks.map(b => b.offerKey).filter(Boolean))];
    const evidence = { recordedAt: new Date().toISOString(), environment: "isolated-temporary-simulation-crm", source: "synthetic-blocks-only", channel, latencyMs: Date.now() - started, assembly: asset.assembly, selectedOfferKeys, modelAttempts: asset.modelAttempts, review: asset.review, output: asset.output, state: asset.state, persisted: Boolean(getCommercialGeneration(asset.id)), originalDraftStatuses: targetBlocks.map(b => getKnowledgeBlockVersion(b.id)?.status), applied: false };
    const outputDirectory = resolve("outputs/commercial-studio"); mkdirSync(outputDirectory, { recursive: true });
    writeFileSync(join(outputDirectory, `automatic-${channel}-provider-connected.json`), JSON.stringify(evidence, null, 2));
    expect(asset.assembly?.mode).toBe("automatic");
    expect(selectedOfferKeys).toEqual(["SIMULATION-backups"]);
    expect(asset.assembly?.pendingApprovalRefs.length).toBeGreaterThanOrEqual(3);
    expect(asset.review.blockers).toEqual([]);
    expect(asset.state).toBe("draft");
    expect(asset.application).toBeNull();
    expect(asset.objective).toBe(input.objective);
    for (const block of targetBlocks) expect(getKnowledgeBlockVersion(block.id)?.status).toBe("draft");
    expect((await generateAutomaticCommercialAsset(input)).asset.id).toBe(asset.id);
    if (channel === "cold_call") expect(asset.output.playbook?.scenarios.some(s => s.id === "refusal")).toBe(true);
    else expect(asset.output.body).toContain("?");
  }, 300000);
});
