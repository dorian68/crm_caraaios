import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallReview } from "./cold-call-contract";
import type { CallModelRunner } from "./cold-call-ai";

const directory = mkdtempSync(join(tmpdir(), "caraaios-call-ai-concurrency-"));
const databasePath = join(directory, "crm.sqlite");
process.env.PROSPECTS_CRM_DB_PATH = databasePath;
let crm: typeof import("./prospect-factory-crm-db");
let calls: typeof import("./cold-call-db");
let assistant: typeof import("./cold-call-ai");

beforeAll(async () => {
  crm = await import("./prospect-factory-crm-db");
  calls = await import("./cold-call-db");
  assistant = await import("./cold-call-ai");
});
beforeEach(() => {
  crm.closeProspectCrmDatabase();
  for (const suffix of ["", "-shm", "-wal"]) rmSync(databasePath + suffix, { force: true });
});
afterAll(() => {
  crm.closeProspectCrmDatabase();
  rmSync(directory, { recursive: true, force: true });
});

function create() {
  const prospect = crm.addProspect({
    warehouseId: "manual:ai-concurrency-simulation",
    snapshot: { dedupeKey: "test:ai-concurrency", companyName: "Entreprise simulée — tests de concurrence", commercialName: null, country: "France", territory: "France", region: null, city: null, vertical: null, recordOrigin: "manual", sourceUrls: "", leadScore: 0, certification: "bronze" },
  });
  const contact = crm.createProspectContact(prospect.id, { name: "Contact simulé", evidenceType: "to_confirm" });
  return calls.createCallSession({ prospectId: prospect.id, contactId: contact.id, requestId: "simulated-call" });
}

/** Resolves only when the test explicitly releases the simulated provider. */
function delayedProvider(response: unknown) {
  let signalStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const deferred = new Promise<void>(resolve => { release = resolve; });
  let invocations = 0;
  const run: CallModelRunner = async () => {
    invocations += 1;
    signalStarted();
    await deferred;
    return response;
  };
  return { run, started, release, invocations: () => invocations };
}
const generatedSuggestion = { scenarioId: "budget", situation: "Objection simulée", phrase: "Le périmètre détermine le budget.", question: "Quel processus souhaitez-vous examiner ?" };
const generatedReview: CallReview = { outcome: "reached", summary: "Résumé IA simulé", learned: "", toConfirm: "Périmètre à confirmer", nextAction: "", callbackAt: null, proposals: [], followUpDraft: "" };

describe("delayed call assistance against the real CRM database", () => {
  it("does not repeat a question marked as asked while its earlier answer was pending", async () => {
    const initial = create();
    const provider = delayedProvider(generatedSuggestion);
    const pending = assistant.runCallAssistant(initial.id, { action: "suggest", mode: "ai", expectedRevision: initial.revision, choiceRevision: initial.choiceRevision }, provider.run);
    await provider.started;
    calls.patchCallSession(initial.id, { expectedRevision: initial.revision, askedQuestions: [generatedSuggestion.question] });
    provider.release();
    const result = await pending;
    expect(result.applied).toBe(false);
    expect(result.session.suggestions).toHaveLength(0);
    expect(result.session.askedQuestions).toContain(generatedSuggestion.question);
  });
  it("removes a provider question already marked as asked even when the provider repeats it", async () => {
    const initial = create();
    const asked = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, askedQuestions: [generatedSuggestion.question.toUpperCase()] });
    const result = await assistant.runCallAssistant(initial.id, { action: "suggest", mode: "ai", expectedRevision: asked.revision, choiceRevision: asked.choiceRevision }, async () => generatedSuggestion);
    expect(result.applied).toBe(true);
    expect(result.suggestion?.phrase).toBe(generatedSuggestion.phrase);
    expect(result.suggestion?.question).toBe("");
  });
  it("preserves speaker uncertainty even when the provider omits it from its situation", async () => {
    const initial = create();
    const imported = calls.importCallTranscript(initial.id, { format: "json", text: JSON.stringify([{ id: "unknown", text: "Quel est votre prix ?", speakerRole: "unknown" }]) });
    const result = await assistant.runCallAssistant(initial.id, { action: "suggest", mode: "ai", expectedRevision: imported.revision, choiceRevision: imported.choiceRevision }, async () => generatedSuggestion);
    expect(result.suggestion?.situation).toMatch(/^Locuteur inconnu · à confirmer/);
    expect(result.session.segments[0].speakerRole).toBe("unknown");
    expect(result.session.review.proposals).toEqual([]);
  });
  it("ignores a late answer after manual scenario selection and preserves notes after reload", async () => {
    const initial = create();
    const provider = delayedProvider(generatedSuggestion);
    const pending = assistant.runCallAssistant(initial.id, { action: "suggest", mode: "ai", expectedRevision: initial.revision, choiceRevision: initial.choiceRevision }, provider.run);
    await provider.started;
    const manual = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, scenarioId: "meeting", notes: "Le prospect a proposé de rappeler mardi — note manuelle simulée." });
    provider.release();
    const result = await pending;
    expect(result.applied).toBe(false);
    expect(result.session.scenarioId).toBe("meeting");
    expect(result.session.suggestions).toHaveLength(0);
    crm.closeProspectCrmDatabase();
    expect(calls.getCallSession(initial.id)).toMatchObject({ scenarioId: "meeting", notes: manual.notes, revision: manual.revision });
  });

  it("keeps a phrase pinned while an earlier provider request finishes", async () => {
    const initial = create();
    const provider = delayedProvider(generatedSuggestion);
    const pending = assistant.runCallAssistant(initial.id, { action: "suggest", mode: "ai", expectedRevision: initial.revision, choiceRevision: initial.choiceRevision }, provider.run);
    await provider.started;
    const pinned = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, pinnedPhrase: "Phrase épinglée que Dorian est en train de lire." });
    provider.release();
    const result = await pending;
    expect(result.applied).toBe(false);
    expect(result.session.pinnedPhrase).toBe(pinned.pinnedPhrase);
    expect(calls.getCallSession(initial.id)?.suggestions).toHaveLength(0);
  });

  it("discards a suggestion if its transcript segment was corrected before the response arrived", async () => {
    const initial = create();
    const imported = calls.importCallTranscript(initial.id, { format: "json", sourceId: "simulation:transcript", eventId: "first", text: JSON.stringify([{ id: "1", speakerRole: "prospect", text: "Nous n’avons pas de budget." }]) });
    const provider = delayedProvider(generatedSuggestion);
    const pending = assistant.runCallAssistant(initial.id, { action: "suggest", mode: "ai", expectedRevision: imported.revision, choiceRevision: imported.choiceRevision }, provider.run);
    await provider.started;
    const corrected = calls.importCallTranscript(initial.id, { format: "json", sourceId: "simulation:transcript", eventId: "corrected", text: JSON.stringify([{ id: "1", speakerRole: "prospect", text: "Le budget n’est pas le problème." }]) });
    provider.release();
    const result = await pending;
    expect(result.applied).toBe(false);
    expect(result.session.segments).toHaveLength(1);
    expect(result.session.segments[0].text).toBe("Le budget n’est pas le problème.");
    expect(result.session.revision).toBe(corrected.revision);
    expect(result.session.suggestions).toHaveLength(0);
  });

  it("preserves a human review entered while an older generation was pending", async () => {
    const initial = create();
    const provider = delayedProvider(generatedReview);
    const pending = assistant.runCallAssistant(initial.id, { action: "review", mode: "ai", expectedRevision: initial.revision }, provider.run);
    await provider.started;
    const edited = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, review: { ...initial.review, summary: "Compte rendu corrigé manuellement — simulation", toConfirm: "Budget non évoqué par le prospect." } });
    provider.release();
    const result = await pending;
    expect(result.applied).toBe(false);
    expect(result.session.review).toEqual(edited.review);
    expect(calls.getCallSession(initial.id)?.reviewEdited).toBe(true);
    expect(crm.listProspectActivities(initial.prospectId).filter(activity => activity.type === "call")).toHaveLength(0);
  });

  it("coalesces identical pending requests and persists only one useful suggestion", async () => {
    const initial = create();
    const provider = delayedProvider(generatedSuggestion);
    const request = { action: "suggest" as const, mode: "ai" as const, expectedRevision: initial.revision, choiceRevision: initial.choiceRevision };
    const first = assistant.runCallAssistant(initial.id, request, provider.run);
    await provider.started;
    const duplicate = assistant.runCallAssistant(initial.id, request, provider.run);
    provider.release();
    const results = await Promise.all([first, duplicate]);
    expect(provider.invocations()).toBe(1);
    expect(results.every(result => result.applied)).toBe(true);
    expect(calls.getCallSession(initial.id)?.suggestions).toHaveLength(1);
    expect(results[0].suggestion?.id).toBe(results[1].suggestion?.id);
  });
});

it("creates an offline extractive review without a provider, keeps unknown speakers uncertain and never accepts facts automatically", async () => {
  const initial = create();
  const imported = calls.importCallTranscript(initial.id, { format: "json", text: JSON.stringify([
    { id: "prospect", speaker: "Sarah", speakerRole: "prospect", text: "Nous utilisons SAP pour notre reporting." },
    { id: "commercial", speaker: "Dorian", speakerRole: "salesperson", text: "Votre processus est difficile et chronophage." },
    { id: "inconnu", speakerRole: "unknown", text: "Le budget est limité, proposition simulée sans attribution." },
  ]) });
  let providerCalls = 0;
  const unusedProvider: CallModelRunner = async () => { providerCalls += 1; throw new Error("Aucun appel fournisseur ne doit être effectué"); };
  const result = await assistant.runCallAssistant(initial.id, { action: "review", mode: "rules", expectedRevision: imported.revision }, unusedProvider);
  expect(providerCalls).toBe(0);
  expect(result.applied).toBe(true);
  expect(result.session.review.summary).toContain("Nous utilisons SAP pour notre reporting.");
  expect(result.session.review.summary).not.toContain("difficile et chronophage");
  expect(result.session.review.toConfirm).toContain("sans attribution");
  expect(result.session.review.proposals).toHaveLength(1);
  expect(result.session.review.proposals[0]).toMatchObject({ field: "tools", value: "Nous utilisons SAP pour notre reporting.", accepted: false });
  expect(result.session.review.proposals[0].sourceSegmentIds).toEqual([imported.segments[0].id]);
  expect(crm.getProspect(initial.prospectId)?.contacts[0].verifiedTitle).toBeNull();
});
