import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addProspect, addProspectActivity, closeProspectCrmDatabase, createProspectContact, getProspect, listProspectActivities, listProspectEmailDrafts } from "./prospect-factory-crm-db";
import { listCallPlaybooks } from "./cold-call-db";
import { createKnowledgeBlock, updateKnowledgeBlock } from "./commercial-knowledge-db";
import type { KnowledgeBlock, KnowledgeKind } from "./commercial-knowledge-contract";
import { applyCommercialAsset, generateCommercialAsset, reviewCommercialOutput, updateCommercialAsset } from "./commercial-generation-service";
import { commercialGenerationDb, getCommercialGeneration, getCommercialGenerationForPlaybook, listCommercialGenerations } from "./commercial-generation-db";
import type { CommercialGenerationInput, CommercialOutput } from "./commercial-generation-contract";
import { GET, POST } from "../app/api/prospect-factory/crm/commercial/generations/route";

const directory = mkdtempSync(join(tmpdir(), "commercial-generation-SIMULATION-")), path = join(directory, "crm.sqlite");
beforeEach(() => { closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = path; process.env.ADMIN_ACCESS_TOKEN = "SIMULATION-commercial-token"; process.env.ADMIN_ROLE = "DATA_ADMIN"; process.env.COMMERCIAL_AI_ENABLED = "0"; process.env.COLD_CALL_AI_ENABLED = "0"; for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true }); });
afterAll(() => { closeProspectCrmDatabase(); const root = join(tmpdir(), ""); if (!directory.startsWith(root)) throw new Error("Dossier temporaire invalide."); rmSync(directory, { recursive: true, force: true }); });
const definitions: Record<KnowledgeKind, Record<string, string>> = {
  offer: { scope: "Examiner les pratiques de sauvegarde et de restauration des données.", deliverables: "État des lieux des sauvegardes\nPlan de vérification", limits: "Le périmètre est confirmé après découverte.", nextStep: "Vérifier ensemble la pertinence d’un diagnostic.", pricing: "", commitments: "" },
  value_proposition: { problem: "Les équipes peuvent manquer de visibilité sur leurs sauvegardes.", benefit: "mieux connaître les possibilités de restauration", mechanism: "Nous examinons les pratiques actuelles et les conditions de vérification.", limits: "Le besoin et la situation du prospect restent à confirmer." },
  audience: { roles: "Responsables informatiques", context: "Entreprises disposant de données à sauvegarder", triggers: "Projet de continuité à vérifier", exclusions: "Absence de sujet lié aux sauvegardes" },
  proof: { claim: "Une simulation interne a documenté les étapes du diagnostic.", evidence: "Compte rendu de simulation conservé", authorization: "external_approved", limits: "Aucun résultat financier ni client réel ne doit être attribué à cette simulation." },
  objection: { objection: "Nous sommes déjà équipés", response: "Je comprends. Le fonctionnement actuel est le point de départ de l’examen.", question: "Comment vérifiez-vous les possibilités de restauration ?", limits: "Ne pas présumer une insuffisance des outils." },
  voice: { tone: "Professionnel et concis", addressing: "Vouvoiement", avoid: "Ne pas promettre un résultat financier", signature: "Alex · Entreprise de simulation" },
  sequence: { context: "Prise de contact puis suivi sans supposer un échange", steps: "Premier contact : vérifier la pertinence\nSuivi : demander si le sujet mérite un échange", stopRules: "Arrêt en cas de refus ou de demande de ne plus contacter" },
  playbook: { objective: "Vérifier la pertinence du diagnostic", opening: "Bonjour. Je souhaitais vérifier si le sujet des sauvegardes relève de votre périmètre.", questions: "Comment vérifiez-vous vos sauvegardes ?", branches: "Déjà équipé\nPeu de temps", nextStep: "Convenir d’un échange si le sujet est pertinent" }
};
function block(kind: KnowledgeKind, fields: Record<string, string> = {}) {
  const draft = createKnowledgeBlock({ kind, title: kind === "offer" ? "Diagnostic sauvegardes SIMULATION" : `Bloc ${kind} SIMULATION`, offerKey: "SIMULATION-backups", fields: { ...definitions[kind], ...fields }, allowedChannels: ["cold_call", "cold_email", "follow_up"], sourceMode: "manual", sourceRefs: [] });
  return updateKnowledgeBlock(draft.id, { action: "validate", expectedVersion: draft.version });
}
function inputs(channel: CommercialGenerationInput["channel"] = "cold_email", extras: KnowledgeBlock[] = []) {
  const blocks = [block("offer"), block("audience"), block("value_proposition"), ...extras];
  return { input: { requestId: `SIMULATION-${channel}`, channel, objective: "Vérifier la pertinence du sujet et convenir d’une prochaine étape", mode: "template" as const, blockRefs: blocks.map(b => ({ blockId: b.id, version: b.version })) }, blocks };
}
function account(name = "Compte SIMULATION") { return addProspect({ warehouseId: `manual:${name}`, snapshot: { dedupeKey: `SIMULATION:${name}`, companyName: name, commercialName: name, country: "France", territory: "Guadeloupe", city: "Les Abymes", region: null, vertical: "Services", recordOrigin: "SIMULATION", sourceUrls: "", leadScore: 0, certification: "bronze" }, qualification: { notes: "Ma note manuelle", status: "to_contact" } }); }
const output = (body: string): CommercialOutput => ({ subject: "Sujet de simulation", body, nextStep: "Vérifier le sujet", claims: [] });

describe("modular commercial generation", () => {
  it("builds an offer-specific call workflow and publishes once with immutable context for that playbook version", async () => {
    const { input, blocks } = inputs("cold_call", [block("objection")]);
    const generated = await generateCommercialAsset(input);
    expect(generated.asset.output.playbook?.scenarios.length).toBeGreaterThanOrEqual(14);
    expect(JSON.stringify(generated.asset.output)).toContain("sauvegardes");
    expect(JSON.stringify(generated.asset.output)).not.toContain("reporting");
    expect(generated.asset.review.blockers).toEqual([]);
    const applied = applyCommercialAsset(generated.asset.id, 1, "DATA_ADMIN");
    expect(applyCommercialAsset(generated.asset.id, 1, "DATA_ADMIN").idempotent).toBe(true);
    expect(listCallPlaybooks().filter(p => p.id === applied.result.playbookId)).toHaveLength(1);
    const captured = getCommercialGenerationForPlaybook(applied.result.playbookId!, applied.result.playbookVersion!)!;
    updateKnowledgeBlock(blocks[0].id, { action: "update", expectedVersion: blocks[0].version, title: "Nouvelle offre", offerKey: "SIMULATION-backups", fields: { ...blocks[0].fields, scope: "Périmètre différent" }, allowedChannels: blocks[0].allowedChannels, sourceMode: "manual", sourceRefs: [] });
    expect(captured.snapshot.blocks[0].fields.scope).toContain("sauvegarde");
    expect(getCommercialGenerationForPlaybook(applied.result.playbookId!, 2)).toBeNull();
  });
  it("saves a targeted email draft without sending, changing notes or duplicating publication", async () => {
    const p = account(), contact = createProspectContact(p.id, { name: "Camille SIMULATION", email: "camille@example.test" });
    const { input } = inputs();
    const { asset } = await generateCommercialAsset({ ...input, prospectId: p.id, contactId: contact.id });
    const applied = applyCommercialAsset(asset.id, asset.version, "DATA_ADMIN");
    expect(listProspectEmailDrafts(p.id)).toHaveLength(1);
    expect(applied.result.emailDraftId).toBe(listProspectEmailDrafts(p.id)[0].id);
    expect(listProspectEmailDrafts(p.id)[0].versions[0].contactId).toBe(contact.id);
    expect(getProspect(p.id)?.qualification).toMatchObject({ notes: "Ma note manuelle", status: "to_contact" });
    expect(listProspectActivities(p.id).every(a => a.direction === "internal")).toBe(true);
    applyCommercialAsset(asset.id, 1, "DATA_ADMIN"); expect(listProspectEmailDrafts(p.id)).toHaveLength(1);
  });
  it("preserves earlier output versions and rejects a late overwrite or a modified source", async () => {
    const { input, blocks } = inputs(); const { asset } = await generateCommercialAsset(input);
    const original = asset.output.body;
    const changed = updateCommercialAsset(asset.id, { expectedVersion: 1, output: { ...asset.output, body: "Texte corrigé manuellement." } });
    expect(changed.version).toBe(2); expect(getCommercialGeneration(asset.id, 1)?.output.body).toBe(original);
    expect(() => updateCommercialAsset(asset.id, { expectedVersion: 1, output: asset.output })).toThrow(/modifié ailleurs/);
    updateKnowledgeBlock(blocks[0].id, { action: "archive", expectedVersion: blocks[0].version });
    expect(() => applyCommercialAsset(asset.id, 2, "DATA_ADMIN")).toThrow(/validé/);
  });
  it("deduplicates a retried request but refuses reusing its key for another channel", async () => {
    const { input } = inputs();
    const first = await generateCommercialAsset(input), second = await generateCommercialAsset(input);
    expect(second.asset.id).toBe(first.asset.id);
    await expect(generateCommercialAsset({ ...input, channel: "follow_up" })).rejects.toThrow(/autres paramètres/);
    expect(listCommercialGenerations()).toHaveLength(1);
  });
  it("rejects invented numbers, written prices, guarantees and token-only citations", async () => {
    const { input, blocks } = inputs(); const { asset } = await generateCommercialAsset(input);
    for (const phrase of ["Notre prix est de 900 €.", "Notre prix est de cinq cents euros.", "Nous garantissons tous les résultats.", "Nous livrons sous deux semaines.", "Nous avons accompagné Client Imaginaire."]) {
      const forged = { ...output(phrase), claims: [{ text: "Nous", blockId: blocks[0].id, excerpt: blocks[0].fields.scope }] };
      expect(reviewCommercialOutput(forged, asset.snapshot, input.channel).blockers.length, phrase).toBeGreaterThan(0);
    }
    const falseFact = reviewCommercialOutput(output("Vous utilisez un outil obsolète et vous perdez du temps."), asset.snapshot, input.channel);
    expect(falseFact.blockers.join(" ")).toMatch(/fait acquis/);
  });
  it("requires explicit price and commitment fields and never treats wording-to-avoid as authorization", async () => {
    const { input } = inputs("cold_email", [block("voice", { avoid: "Nous garantissons tous les résultats. Notre prix est de 500 euros." })]);
    const { asset } = await generateCommercialAsset(input);
    const voice = asset.snapshot.blocks.find(b => b.kind === "voice")!;
    const phrase = "Nous garantissons tous les résultats.";
    expect(reviewCommercialOutput({ ...output(phrase), claims: [{ text: phrase, blockId: voice.id, excerpt: phrase }] }, asset.snapshot, input.channel).blockers.join(" ")).toMatch(/formulation entière autorisée/);
    const offer = block("offer", { pricing: "Le tarif est de cinq cents euros.", commitments: "Nous livrons sous deux semaines après validation du périmètre." });
    const snapshot = { ...asset.snapshot, blocks: [offer, ...asset.snapshot.blocks.filter(b => b.kind !== "offer")] };
    const body = `${offer.fields.pricing}\n${offer.fields.commitments}`;
    expect(reviewCommercialOutput({ ...output(body), claims: [offer.fields.pricing, offer.fields.commitments].map(text => ({ text, blockId: offer.id, excerpt: text })) }, snapshot, input.channel).blockers).toEqual([]);
  });
  it("only accepts externally approved whole proof claims", async () => {
    const proof = block("proof", { claim: "Notre client SIMULATION a réduit ses coûts de 20 %." });
    const { input } = inputs("cold_email", [proof]); const { asset } = await generateCommercialAsset(input);
    expect(asset.review.blockers).toEqual([]);
    const forged = { ...output("Notre client Inventé a réduit ses coûts de 20 %."), claims: [{ text: "20 %", blockId: proof.id, excerpt: proof.fields.claim }] };
    expect(reviewCommercialOutput(forged, asset.snapshot, input.channel).blockers.length).toBeGreaterThan(0);
  });
  it("distinguishes absent prices and guarantees from real promises, including promises ending in a question", async () => {
    const { input } = inputs(), { asset } = await generateCommercialAsset(input);
    for (const phrase of ["Aucun prix n’est fourni.", "Je n’ai pas de prix à vous communiquer.", "Nous ne garantissons pas de gain.", "Cette étape est proposée sans garantie de résultat."]) {
      expect(reviewCommercialOutput(output(phrase), asset.snapshot, input.channel).blockers, phrase).toEqual([]);
    }
    for (const phrase of ["Nous garantissons un gain sans risque.", "Nous garantissons un gain sans risque, cela vous intéresse ?", "Aucune garantie écrite mais nous garantissons un gain.", "Aucun prix n’est fourni ici ; le diagnostic est gratuit."]) {
      expect(reviewCommercialOutput(output(phrase), asset.snapshot, input.channel).blockers.length, phrase).toBeGreaterThan(0);
    }
  });
  it("repairs an initial blocked generation once and preserves a still-blocked draft for manual review", async () => {
    const { input } = inputs();
    const model = vi.fn().mockResolvedValueOnce(output("Notre prix est de 900 €." )).mockResolvedValueOnce(output("Bonjour, ce sujet relève-t-il de votre périmètre ?"));
    const { asset } = await generateCommercialAsset({ ...input, mode: "ai" }, model);
    expect(model).toHaveBeenCalledTimes(2); expect(asset.modelAttempts).toBe(2); expect(asset.review.blockers).toEqual([]);
    expect(model.mock.calls[1][0].repair.issues.join(" ")).toContain("900");
    const invalid = vi.fn(async () => output("Notre prix est de cinq cents euros."));
    const blocked = await generateCommercialAsset({ ...input, requestId: "SIMULATION-still-blocked", mode: "ai" }, invalid);
    expect(invalid).toHaveBeenCalledTimes(2); expect(blocked.asset.review.blockers.length).toBeGreaterThan(0);
    expect(() => applyCommercialAsset(blocked.asset.id, 1, "DATA_ADMIN")).toThrow(/cinq cents/);
  });
  it("rejects source invalidation during a repair, including when that repair fails", async () => {
    const { input, blocks } = inputs();
    const model = vi.fn().mockResolvedValueOnce(output("Notre prix est de 900 €.")).mockImplementationOnce(async () => {
      updateKnowledgeBlock(blocks[0].id, { action: "archive", expectedVersion: blocks[0].version });
      throw new Error("SIMULATION fournisseur interrompu");
    });
    await expect(generateCommercialAsset({ ...input, mode: "ai" }, model)).rejects.toThrow(/validé/);
    expect(listCommercialGenerations()).toHaveLength(0);
  });
  it("preserves signature provenance through punctuation without allowing a larger factual claim", async () => {
    const voice = block("voice"), { input } = inputs("cold_email", [voice]), { asset } = await generateCommercialAsset(input);
    const text = "Alex, Entreprise de simulation";
    expect(reviewCommercialOutput({ ...output(text), claims: [{ text, blockId: voice.id, excerpt: voice.fields.signature }] }, asset.snapshot, input.channel).blockers).toEqual([]);
    const expanded = "Alex, Entreprise de simulation, certifié et partenaire officiel";
    expect(reviewCommercialOutput({ ...output(expanded), claims: [{ text: expanded, blockId: voice.id, excerpt: voice.fields.signature }] }, asset.snapshot, input.channel).blockers.length).toBeGreaterThan(0);
  });
  it("does not attribute another contact’s history or an offer hypothesis to the prospect", async () => {
    const p = account(), first = createProspectContact(p.id, { name: "Alex SIMULATION" }), other = createProspectContact(p.id, { name: "Morgan SIMULATION" });
    addProspectActivity(p.id, { type: "email", direction: "outbound", contactId: other.id, body: "Ancien message de test", actorRole: "DATA_ADMIN" });
    const { input } = inputs("follow_up");
    const model = vi.fn(async () => output("Suite à notre échange, vous utilisez un logiciel obsolète."));
    const { asset } = await generateCommercialAsset({ ...input, mode: "ai", prospectId: p.id, contactId: first.id }, model);
    expect(asset.snapshot.prospect?.recentExchanges).toEqual([]);
    expect(asset.review.blockers.join(" ")).toMatch(/échange passé/);
    expect(asset.review.blockers.join(" ")).toMatch(/fait acquis/);
    expect(() => applyCommercialAsset(asset.id, 1, "DATA_ADMIN")).toThrow(); expect(listProspectEmailDrafts(p.id)).toHaveLength(0);
  });
  it("keeps a follow-up generic without history and cannot hide an email behind a playbook", async () => {
    const { input } = inputs("follow_up"), { asset } = await generateCommercialAsset(input);
    expect(asset.output.body).not.toMatch(/reviens vers|suite à|comme convenu/i);
    const calls = inputs("cold_call"), call = await generateCommercialAsset(calls.input);
    const mixed = { ...output("Notre tarif est de 900 €."), playbook: call.asset.output.playbook };
    const review = reviewCommercialOutput(mixed, asset.snapshot, "cold_email");
    expect(review.blockers.join(" ")).toMatch(/e-mail ne peut pas/);
    expect(review.blockers.join(" ")).toMatch(/900/);
  });
  it("rejects a foreign contact and rechecks a new opt-out before publication", async () => {
    const p = account(), other = account("Autre SIMULATION"), foreign = createProspectContact(other.id, { name: "Contact hors compte" });
    const { input } = inputs();
    await expect(generateCommercialAsset({ ...input, prospectId: p.id, contactId: foreign.id })).rejects.toThrow(/n’appartient pas/);
    const contact = createProspectContact(p.id, { name: "Contact SIMULATION" });
    const { asset } = await generateCommercialAsset({ ...input, prospectId: p.id, contactId: contact.id });
    addProspectActivity(p.id, { type: "call", direction: "outbound", contactId: contact.id, body: "Refus explicite simulé", actorRole: "DATA_ADMIN", metadata: { doNotContact: true } });
    expect(() => applyCommercialAsset(asset.id, 1, "DATA_ADMIN")).toThrow(/ne plus être contacté/);
    expect(listProspectEmailDrafts(p.id)).toHaveLength(0);
  });
  it("ignores a model reply after a selected block is archived", async () => {
    const { input, blocks } = inputs(); let finish!: (value: CommercialOutput) => void;
    const result = new Promise<CommercialOutput>(resolve => { finish = resolve; });
    const task = generateCommercialAsset({ ...input, mode: "ai" }, async () => result);
    await Promise.resolve();
    updateKnowledgeBlock(blocks[0].id, { action: "archive", expectedVersion: blocks[0].version }); finish(output("Bonjour, ce sujet est-il pertinent pour vous ?"));
    await expect(task).rejects.toThrow(/validé/); expect(listCommercialGenerations()).toHaveLength(0);
  });
  it("rolls back canonical draft publication if saving the asset fails", async () => {
    const p = account(), { input } = inputs(); const { asset } = await generateCommercialAsset({ ...input, prospectId: p.id });
    const db = commercialGenerationDb(); db.exec("CREATE TEMP TRIGGER simulation_reject_asset BEFORE INSERT ON commercial_generation_versions WHEN NEW.version=2 BEGIN SELECT RAISE(ABORT,'SIMULATION rollback'); END;");
    expect(() => applyCommercialAsset(asset.id, 1, "DATA_ADMIN")).toThrow(/SIMULATION rollback/);
    expect(listProspectEmailDrafts(p.id)).toHaveLength(0); expect(listProspectActivities(p.id)).toHaveLength(0); expect(getCommercialGeneration(asset.id)?.state).toBe("draft");
    db.exec("DROP TRIGGER simulation_reject_asset");
    expect(applyCommercialAsset(asset.id, 1, "DATA_ADMIN").idempotent).toBe(false);
  });
  it("keeps route authentication and same-origin guards", async () => {
    expect((await GET(new NextRequest("http://localhost/api/"))).status).toBe(401);
    const { input } = inputs();
    const headers = { "content-type": "application/json", "x-admin-token": "SIMULATION-commercial-token" };
    expect((await POST(new NextRequest("http://localhost/api/", { method: "POST", headers: { ...headers, origin: "https://unrelated.example" }, body: JSON.stringify(input) }))).status).toBe(403);
    expect((await POST(new NextRequest("http://localhost/api/", { method: "POST", headers, body: JSON.stringify(input) }))).status).toBe(201);
  });
});
