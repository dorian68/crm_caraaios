import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeProspectCrmDatabase } from "./prospect-factory-crm-db";
import { createKnowledgeBlock, updateKnowledgeBlock } from "./commercial-knowledge-db";
import { generateCommercialAsset } from "./commercial-generation-service";
import { getCommercialGeneration } from "./commercial-generation-db";
import type { KnowledgeKind } from "./commercial-knowledge-contract";
const enabled = process.env.COMMERCIAL_GENERATION_CONNECTED === "1";
describe.skipIf(!enabled)("real modular generation with synthetic inputs", () => {
  let directory = "";
  const previous = { db: process.env.PROSPECTS_CRM_DB_PATH, ai: process.env.COMMERCIAL_AI_ENABLED };
  beforeAll(() => { directory = mkdtempSync(join(tmpdir(), "commercial-ai-SIMULATION-")); closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = join(directory, "crm.sqlite"); process.env.COMMERCIAL_AI_ENABLED = "1"; });
  afterAll(() => {
    closeProspectCrmDatabase();
    if (previous.db === undefined) delete process.env.PROSPECTS_CRM_DB_PATH; else process.env.PROSPECTS_CRM_DB_PATH = previous.db;
    if (previous.ai === undefined) delete process.env.COMMERCIAL_AI_ENABLED; else process.env.COMMERCIAL_AI_ENABLED = previous.ai;
    const target = resolve(directory), expected = resolve(tmpdir()) + sep;
    if (directory && target.toLowerCase().startsWith(expected.toLowerCase())) rmSync(target, { recursive: true, force: true });
  });
  function blocks() {
    const entries: Array<[KnowledgeKind, Record<string, string>]> = [
      ["offer", { scope: "SIMULATION : examiner la préparation et la restauration des sauvegardes.", deliverables: "État des lieux des pratiques\nQuestions de vérification", limits: "Le périmètre utile doit être confirmé, aucun prix ni résultat n’est autorisé.", nextStep: "Vérifier la pertinence du sujet lors d’un échange." }],
      ["audience", { roles: "Responsables informatiques", context: "SIMULATION : entreprises qui gèrent des sauvegardes.", triggers: "Projet de vérification à confirmer", exclusions: "Absence de sujet lié aux sauvegardes" }],
      ["value_proposition", { problem: "Les équipes peuvent manquer de visibilité sur les possibilités de restauration.", benefit: "mieux connaître les possibilités de restauration", mechanism: "Examiner les pratiques actuelles et formuler les questions utiles à leur vérification.", limits: "Les difficultés restent des hypothèses à vérifier." }],
      ["voice", { tone: "Professionnel, bref et naturel", addressing: "Vouvoiement, français simple", avoid: "Aucun client, prix, résultat, certification ou engagement de délai ne doit être inventé.", signature: "Alex · Cabinet de simulation" }]
    ];
    return entries.map(([kind, fields]) => { const draft = createKnowledgeBlock({ kind, title: kind === "offer" ? "Diagnostic sauvegardes SIMULATION" : `${kind} SIMULATION`, offerKey: "SIMULATION-backups", fields, allowedChannels: ["cold_call", "cold_email", "follow_up"], sourceMode: "manual", sourceRefs: [] }); return updateKnowledgeBlock(draft.id, { action: "validate", expectedVersion: draft.version }); });
  }
  for (const channel of ["cold_email", "cold_call"] as const) it(`runs the actual provider and persists a reviewed ${channel} draft`, async () => {
    const selected = blocks(), started = Date.now();
    const result = await generateCommercialAsset({ requestId: `SIMULATION-real-${channel}`, mode: "ai", channel, objective: "Vérifier la pertinence du diagnostic et identifier la bonne personne", blockRefs: selected.map(b => ({ blockId: b.id, version: b.version })) });
    const evidence = { recordedAt: new Date().toISOString(), environment: "temporary-simulation-crm", source: "manually-authored-synthetic-blocks-only", channel, latencyMs: Date.now() - started, modelAttempts: result.asset.modelAttempts, assetId: result.asset.id, mode: result.asset.mode, review: result.asset.review, output: result.asset.output, state: result.asset.state, persisted: Boolean(getCommercialGeneration(result.asset.id)), applied: false };
    const output = resolve("outputs/commercial-studio"); mkdirSync(output, { recursive: true }); writeFileSync(join(output, `${channel}-provider-connected.json`), JSON.stringify(evidence, null, 2));
    expect(result.asset.mode).toBe("ai"); expect(result.asset.state).toBe("draft"); expect(result.asset.review.blockers).toEqual([]);
    expect(getCommercialGeneration(result.asset.id)?.snapshot.blocks).toHaveLength(4);
    expect(result.asset.application).toBeNull();
    if (channel === "cold_call") expect(result.asset.output.playbook?.scenarios.some(s => s.id === "refusal")).toBe(true);
    else expect(result.asset.output.body).toContain("?");
  }, 210000);
});
