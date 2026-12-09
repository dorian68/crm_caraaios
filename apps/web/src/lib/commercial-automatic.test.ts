import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addProspect, addProspectActivity, closeProspectCrmDatabase, listProspectActivities, listProspectEmailDrafts } from "./prospect-factory-crm-db";
import { createKnowledgeBlock, getKnowledgeBlockVersion, updateKnowledgeBlock } from "./commercial-knowledge-db";
import type { KnowledgeBlock, KnowledgeKind } from "./commercial-knowledge-contract";
import type { CommercialAssemblyPlan, CommercialOutput } from "./commercial-generation-contract";
import { applyCommercialAsset, generateAutomaticCommercialAsset, generateCommercialAsset, updateCommercialAsset } from "./commercial-generation-service";
import { commercialGenerationDb, getCommercialGeneration, listCommercialGenerations } from "./commercial-generation-db";

const directory = mkdtempSync(join(tmpdir(), "commercial-automatic-SIMULATION-")), path = join(directory, "crm.sqlite");
beforeEach(() => { closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = path; process.env.COMMERCIAL_AI_ENABLED = "0"; process.env.COLD_CALL_AI_ENABLED = "0"; for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true }); });
afterAll(() => { closeProspectCrmDatabase(); if (!directory.startsWith(join(tmpdir(), ""))) throw new Error("Dossier temporaire invalide."); rmSync(directory, { recursive: true, force: true }); });
const fields: Record<KnowledgeKind, Record<string, string>> = {
  offer: { scope: "Examiner les sauvegardes sur un périmètre défini.", deliverables: "Cartographie et questions de vérification", limits: "Pas de déploiement inclus", nextStep: "Vérifier la pertinence lors d’un échange", pricing: "", commitments: "" },
  audience: { roles: "Responsable informatique", context: "PME disposant de sauvegardes", triggers: "Restauration à examiner", exclusions: "Absence de besoin confirmé" },
  value_proposition: { problem: "Visibilité sur les sauvegardes parfois limitée", benefit: "mieux connaître les conditions de restauration", mechanism: "Examiner les pratiques avant toute recommandation", limits: "Le besoin reste à confirmer" },
  voice: { tone: "Concis", addressing: "Vouvoiement", avoid: "Promesse non documentée", signature: "Alex, cabinet SIMULATION" },
  proof: { claim: "Un diagnostic SIMULATION a été documenté.", evidence: "Document de test", authorization: "to_confirm", limits: "Ne pas citer de résultat client" },
  objection: { objection: "Déjà équipé", response: "Le fonctionnement actuel est le point de départ.", question: "Comment est-il vérifié ?", limits: "Ne pas présumer de difficulté" },
  sequence: { context: "Premier contact", steps: "Vérifier la pertinence", stopRules: "Arrêt sur refus" },
  playbook: { objective: "Vérifier la pertinence", opening: "Bonjour, est-ce votre périmètre ?", questions: "Comment faites-vous ?", branches: "Bon interlocuteur / refus", nextStep: "Convenir d’un échange" }
};
function block(kind: KnowledgeKind, offerKey = "SIMULATION-backups", overrides: Record<string, string> = {}) { return createKnowledgeBlock({ kind, title: `${kind} ${offerKey}`, fields: { ...fields[kind], ...overrides }, offerKey, sourceMode: "manual", sourceRefs: [], allowedChannels: ["cold_email", "cold_call", "follow_up"] }); }
function core(key = "SIMULATION-backups") { return [block("offer", key), block("audience", key), block("value_proposition", key)]; }
function plan(blocks: KnowledgeBlock[]): CommercialAssemblyPlan { return { objective: "Vérifier la pertinence du sujet", rationale: "Une offre de diagnostic ciblée avec son persona et sa valeur, sans élargissement implicite.", selections: blocks.map(b => ({ blockId: b.id, version: b.version, reason: `Ce bloc ${b.kind} cadre ce diagnostic.` })) }; }
const message = (): CommercialOutput => ({ subject: "Votre processus de sauvegarde", body: "Bonjour, ce sujet relève-t-il de votre périmètre ?", nextStep: "Vérifier la pertinence", claims: [] });
const input = { requestId: "SIMULATION-auto", channel: "cold_email" as const };
function account() { return addProspect({ warehouseId: "manual:auto-SIMULATION", snapshot: { dedupeKey: "SIMULATION:auto", companyName: "Compte SIMULATION", commercialName: "Compte SIMULATION", country: "France", territory: "Guadeloupe", city: "Les Abymes", region: null, vertical: "Services", recordOrigin: "SIMULATION", sourceUrls: "", leadScore: 0, certification: "bronze" } }); }

describe("automatic commercial assembly", () => {
  it("asks the real planner boundary to choose from fresh compatible material, preserves the objective and does not approve drafts", async () => {
    const selected = core(), other = core("SIMULATION-finance"), voice = block("voice");
    for (const b of other) updateKnowledgeBlock(b.id, { action: "validate", expectedVersion: b.version });
    const planner = vi.fn(async () => plan([...selected, voice])), writer = vi.fn(async () => message());
    const explicitObjective = "Identifier la personne qui vérifie les restaurations";
    const { asset } = await generateAutomaticCommercialAsset({ ...input, objective: explicitObjective }, { planner, writer });
    const context = planner.mock.calls[0] as unknown[]; expect(context).toHaveLength(1);
    expect((context[0] as { catalogue: KnowledgeBlock[] }).catalogue).toHaveLength(7);
    expect(asset.objective).toBe(explicitObjective);
    expect((writer.mock.calls[0] as unknown[])[0]).toMatchObject({ objective: explicitObjective });
    expect(asset.assembly?.selections).toEqual(plan([...selected, voice]).selections);
    expect(asset.assembly?.pendingApprovalRefs).toHaveLength(4); expect(asset.review.blockers).toEqual([]);
    expect(selected.every(b => getKnowledgeBlockVersion(b.id)?.status === "draft")).toBe(true);
    await expect(generateCommercialAsset({ requestId: "SIMULATION-manual", channel: input.channel, objective: explicitObjective, blockRefs: asset.blockRefs })).rejects.toThrow(/validé/);
    await expect(generateAutomaticCommercialAsset({ ...input, allowDrafts: true }, { planner, writer })).rejects.toThrow();
  });
  it("uses an optional offer constraint and excludes incomplete, stale and unapproved proofs before the planner", async () => {
    const selected = core(), other = core("SIMULATION-finance"), unauthorized = block("proof");
    block("voice", "SIMULATION-backups", { signature: "" });
    const stale = block("objection"); updateKnowledgeBlock(stale.id, { action: "archive", expectedVersion: stale.version });
    const planner = vi.fn(async () => plan(selected));
    await generateAutomaticCommercialAsset({ ...input, offerKey: "SIMULATION-backups" }, { planner, writer: async () => message() });
    const supplied = ((planner.mock.calls[0] as unknown[])[0] as { catalogue: KnowledgeBlock[] }).catalogue;
    expect(supplied.map(b => b.id).sort()).toEqual(selected.map(b => b.id).sort());
    expect(supplied.some(b => b.id === unauthorized.id || other.some(o => o.id === b.id))).toBe(false);
  });
  it.each(["missing-id", "wrong-version"])("rejects a hallucinated %s without invoking the writer or persisting", async scenario => {
    const selected = core(), forged = plan(selected); forged.selections[0] = { ...forged.selections[0], ...(scenario === "missing-id" ? { blockId: "invented" } : { version: 99 }) };
    const writer = vi.fn(async () => message());
    await expect(generateAutomaticCommercialAsset(input, { planner: async () => forged, writer })).rejects.toThrow(/absent du catalogue/);
    expect(writer).not.toHaveBeenCalled(); expect(listCommercialGenerations()).toHaveLength(0);
  });
  it("rejects cross-offer, duplicate and incomplete selections", async () => {
    const selected = core(), other = core("SIMULATION-finance"), writer = vi.fn(async () => message());
    for (const [index, refs] of [[selected[0], other[1], selected[2]], [selected[0], selected[0], selected[2]], [selected[0], block("voice"), selected[2]]].entries()) {
      await expect(generateAutomaticCommercialAsset({ ...input, requestId: `SIMULATION-invalid-${index}` }, { planner: async () => plan(refs), writer })).rejects.toThrow();
    }
    expect(writer).not.toHaveBeenCalled(); expect(listCommercialGenerations()).toHaveLength(0);
  });
  it("does not fabricate missing core material and checks contact scope or opt-out before any provider request", async () => {
    const planner = vi.fn(async () => plan([])); block("offer");
    await expect(generateAutomaticCommercialAsset(input, { planner })).rejects.toThrow(/catalogue ne contient pas/);
    await expect(generateAutomaticCommercialAsset({ ...input, contactId: "23404070-2f46-4c0e-b313-12109de28dc8" }, { planner })).rejects.toThrow(/rattaché/);
    const p = account(); addProspectActivity(p.id, { type: "email", direction: "inbound", body: "Ne plus contacter SIMULATION", actorRole: "DATA_ADMIN", metadata: { doNotContact: true } });
    await expect(generateAutomaticCommercialAsset({ ...input, prospectId: p.id }, { planner })).rejects.toThrow(/ne plus être contacté/);
    expect(planner).not.toHaveBeenCalled();
  });
  it("refuses oversized catalogues explicitly instead of silently truncating source material", async () => {
    core(); for (let index = 0; index < 62; index++) block("voice");
    const planner = vi.fn(async () => plan([]));
    await expect(generateAutomaticCommercialAsset(input, { planner })).rejects.toThrow(/trop volumineux/);
    expect(planner).not.toHaveBeenCalled(); expect(listCommercialGenerations()).toHaveLength(0);
  });
  it("rejects selected material changed while planning and while writing", async () => {
    const selected = core(), writer = vi.fn(async () => message());
    const planner = async () => { updateKnowledgeBlock(selected[0].id, { action: "archive", expectedVersion: selected[0].version }); return plan(selected); };
    await expect(generateAutomaticCommercialAsset(input, { planner, writer })).rejects.toThrow(/validé/);
    expect(writer).not.toHaveBeenCalled();
    const second = core("SIMULATION-second");
    await expect(generateAutomaticCommercialAsset({ ...input, requestId: "SIMULATION-late-write" }, { planner: async () => plan(second), writer: async () => { updateKnowledgeBlock(second[0].id, { action: "archive", expectedVersion: second[0].version }); return message(); } })).rejects.toThrow(/validé/);
    expect(listCommercialGenerations()).toHaveLength(0);
  });
  it("retries with the original automatic fingerprint without replanning or overwriting a manual edit", async () => {
    const selected = core(), planner = vi.fn(async () => plan(selected)), writer = vi.fn(async () => message());
    const result = await generateAutomaticCommercialAsset(input, { planner, writer });
    const edited = updateCommercialAsset(result.asset.id, { expectedVersion: 1, output: { ...result.asset.output, body: "Ma correction manuelle." } });
    updateKnowledgeBlock(selected[0].id, { action: "archive", expectedVersion: selected[0].version });
    const retry = await generateAutomaticCommercialAsset(input, { planner, writer });
    expect(retry.asset.id).toBe(edited.id); expect(retry.asset.output.body).toBe("Ma correction manuelle."); expect(retry.asset.version).toBe(2);
    expect(planner).toHaveBeenCalledTimes(1); expect(writer).toHaveBeenCalledTimes(1);
    await expect(generateAutomaticCommercialAsset({ ...input, objective: "Autre objectif" }, { planner, writer })).rejects.toThrow(/autres paramètres/);
  });
  it("deduplicates concurrent automatic requests while the planner is still deciding", async () => {
    const selected = core(); let finish!: (value: CommercialAssemblyPlan) => void;
    const deferred = new Promise<CommercialAssemblyPlan>(resolve => { finish = resolve; });
    const planner = vi.fn(async () => deferred), writer = vi.fn(async () => message());
    const first = generateAutomaticCommercialAsset(input, { planner, writer }), second = generateAutomaticCommercialAsset(input, { planner, writer });
    await expect(generateAutomaticCommercialAsset({ ...input, channel: "follow_up" }, { planner, writer })).rejects.toThrow(/autres paramètres/);
    finish(plan(selected));
    const results = await Promise.all([first, second]); expect(results[0].asset.id).toBe(results[1].asset.id);
    expect(planner).toHaveBeenCalledTimes(1); expect(writer).toHaveBeenCalledTimes(1); expect(listCommercialGenerations()).toHaveLength(1);
  });
  it("requires explicit approval and commits approval plus canonical publication atomically and once", async () => {
    const selected = core(), p = account();
    const { asset } = await generateAutomaticCommercialAsset({ ...input, prospectId: p.id }, { planner: async () => plan(selected), writer: async () => message() });
    expect(() => applyCommercialAsset(asset.id, 1, "DATA_ADMIN")).toThrow(/explicitement/);
    const db = commercialGenerationDb(); db.exec("CREATE TEMP TRIGGER simulation_reject_auto BEFORE INSERT ON commercial_generation_versions WHEN NEW.version=2 BEGIN SELECT RAISE(ABORT,'SIMULATION approval rollback'); END;");
    expect(() => applyCommercialAsset(asset.id, 1, "DATA_ADMIN", { approveSelectedBlocks: true })).toThrow(/approval rollback/);
    expect(selected.every(b => getKnowledgeBlockVersion(b.id)?.status === "draft")).toBe(true);
    expect(listProspectEmailDrafts(p.id)).toHaveLength(0); expect(listProspectActivities(p.id)).toHaveLength(0); expect(getCommercialGeneration(asset.id)?.state).toBe("draft");
    db.exec("DROP TRIGGER simulation_reject_auto");
    const applied = applyCommercialAsset(asset.id, 1, "DATA_ADMIN", { approveSelectedBlocks: true });
    expect(applied.asset.assembly?.approvedAt).toBeTruthy(); expect(applied.asset.assembly?.pendingApprovalRefs).toEqual([]);
    expect(getCommercialGeneration(asset.id, 1)?.assembly?.pendingApprovalRefs).toHaveLength(3);
    expect(selected.every(b => getKnowledgeBlockVersion(b.id)?.status === "validated")).toBe(true);
    expect(applyCommercialAsset(asset.id, 1, "DATA_ADMIN", { approveSelectedBlocks: true }).idempotent).toBe(true);
    expect(listProspectEmailDrafts(p.id)).toHaveLength(1); expect(listProspectActivities(p.id)).toHaveLength(1);
  });
  it("cannot approve changed sources or a proof whose publication permission is still to confirm", async () => {
    const selected = core(), proof = block("proof"), p = account();
    await expect(generateAutomaticCommercialAsset(input, { planner: async () => plan([...selected, proof]), writer: async () => message() })).rejects.toThrow(/absent du catalogue/);
    expect(getKnowledgeBlockVersion(proof.id)?.fields.authorization).toBe("to_confirm");
    const { asset } = await generateAutomaticCommercialAsset({ ...input, prospectId: p.id }, { planner: async () => plan(selected), writer: async () => message() });
    updateKnowledgeBlock(selected[0].id, { action: "update", expectedVersion: selected[0].version, title: "Offre modifiée", offerKey: selected[0].offerKey, fields: selected[0].fields, allowedChannels: selected[0].allowedChannels, sourceMode: "manual", sourceRefs: [] });
    expect(() => applyCommercialAsset(asset.id, 1, "DATA_ADMIN", { approveSelectedBlocks: true })).toThrow(/version courante/);
    expect(selected.slice(1).every(b => getKnowledgeBlockVersion(b.id)?.status === "draft")).toBe(true); expect(listProspectEmailDrafts(p.id)).toHaveLength(0);
  });
});
