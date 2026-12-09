import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CallSession } from "./cold-call-contract";
import { getCallPrompt, getCallPromptQuestion } from "./cold-call-prompt";
import { getCallAssistanceContextKey } from "./cold-call-assistance-scheduler";

const directory = mkdtempSync(join(tmpdir(), "caraaios-call-prompt-"));
process.env.PROSPECTS_CRM_DB_PATH = join(directory, "SIMULATION-crm.sqlite");
let crm: typeof import("./prospect-factory-crm-db");
let calls: typeof import("./cold-call-db");
beforeAll(async () => { crm = await import("./prospect-factory-crm-db"); calls = await import("./cold-call-db"); });
afterAll(() => { crm.closeProspectCrmDatabase(); rmSync(directory, { recursive: true, force: true }); });
function create(): CallSession {
  const key = `SIMULATION-PROMPT-${randomUUID()}`;
  const prospect = crm.addProspect({ warehouseId: key, snapshot: { dedupeKey: key, companyName: key, commercialName: null, country: "France", territory: "France", region: null, city: null, vertical: "Simulation", recordOrigin: "manual", sourceUrls: "", leadScore: 0, certification: "bronze" } });
  const contact = crm.createProspectContact(prospect.id, { name: "Camille SIMULATION", evidenceType: "to_confirm" });
  return calls.createCallSession({ prospectId: prospect.id, contactId: contact.id, requestId: key });
}

describe("the selected response persists its contextual question", () => {
  it("keeps the selected phrase and question together through a scenario change and database reopen", () => {
    const initial = create();
    const chosen = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, status: "active", scenarioId: "equipped", pinnedPhrase: "SIMULATION : partons de votre outil en place.", pinnedQuestion: "Quelle étape de SAP souhaiteriez-vous regarder ensemble ?", notes: "SIMULATION : formulation en cours de lecture." });
    const moved = calls.patchCallSession(initial.id, { expectedRevision: chosen.revision, scenarioId: "meeting" });
    crm.closeProspectCrmDatabase();
    const reopened = calls.getCallSession(initial.id)!;
    expect(reopened).toMatchObject({ scenarioId: "meeting", pinnedPhrase: chosen.pinnedPhrase, pinnedQuestion: chosen.pinnedQuestion, notes: chosen.notes });
    expect(getCallPromptQuestion(reopened)).toBe(chosen.pinnedQuestion);
    const cleared = calls.patchCallSession(initial.id, { expectedRevision: moved.revision, pinnedPhrase: null, pinnedQuestion: null });
    expect(cleared.pinnedQuestion).toBeNull();
    expect(getCallPromptQuestion(cleared)).toBe(cleared.playbook.scenarios.find(scenario => scenario.id === "meeting")!.question);
  });

  it("keeps an intentionally empty next question empty instead of resurrecting the generic script", () => {
    const initial = create();
    const pinned = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, scenarioId: "budget", pinnedPhrase: "SIMULATION : nous avons déjà précisé ce périmètre.", pinnedQuestion: "" });
    expect(pinned.playbook.scenarios.find(scenario => scenario.id === "budget")!.question).not.toBe("");
    crm.closeProspectCrmDatabase();
    expect(getCallPromptQuestion(calls.getCallSession(initial.id)!)).toBe("");
    const clearedByLegacyClient = calls.patchCallSession(initial.id, { expectedRevision: pinned.revision, pinnedPhrase: null });
    expect(clearedByLegacyClient.pinnedQuestion).toBeNull();
    expect(getCallPromptQuestion(clearedByLegacyClient)).not.toBe("");
  });

  it("reads historical JSON without rewriting it and prevents a legacy re-pin retaining the last AI question", () => {
    const initial = create();
    const historical = { ...initial, pinnedPhrase: "SIMULATION : formulation historique." };
    delete historical.pinnedQuestion;
    crm.getProspectCrmDatabase().prepare("UPDATE cold_call_sessions SET payload=? WHERE id=?").run(JSON.stringify(historical), initial.id);
    crm.closeProspectCrmDatabase();
    const reopened = calls.getCallSession(initial.id)!;
    expect(reopened).not.toHaveProperty("pinnedQuestion");
    expect(getCallPromptQuestion(reopened)).toBe(reopened.playbook.scenarios[0].question);
    const modern = calls.patchCallSession(initial.id, { expectedRevision: reopened.revision, pinnedQuestion: "SIMULATION : question précise." });
    const legacy = calls.patchCallSession(initial.id, { expectedRevision: modern.revision, scenarioId: "meeting", pinnedPhrase: "SIMULATION : nouvelle formulation seule." });
    expect(legacy).not.toHaveProperty("pinnedQuestion");
    expect(getCallPromptQuestion(legacy)).toBe(legacy.playbook.scenarios.find(scenario => scenario.id === "meeting")!.question);
  });

  it("rejects an oversized or stale question atomically and records question changes as manual intent", () => {
    const initial = create();
    expect(() => calls.patchCallSession(initial.id, { expectedRevision: initial.revision, pinnedPhrase: "SIMULATION", pinnedQuestion: "x".repeat(1001) })).toThrow();
    expect(calls.getCallSession(initial.id)?.revision).toBe(initial.revision);
    const pinned = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, pinnedPhrase: "SIMULATION", pinnedQuestion: "Première question ?" });
    const changed = calls.patchCallSession(initial.id, { expectedRevision: pinned.revision, pinnedQuestion: "Question corrigée manuellement ?" });
    expect(changed.choiceRevision).toBeGreaterThan(pinned.choiceRevision);
    expect(getCallAssistanceContextKey(changed)).not.toBe(getCallAssistanceContextKey(pinned));
    expect(() => calls.patchCallSession(initial.id, { expectedRevision: pinned.revision, pinnedQuestion: "Ancienne réponse tardive ?" })).toThrow(/modifiée/);
    expect(calls.getCallSession(initial.id)?.pinnedQuestion).toBe("Question corrigée manuellement ?");
  });
});

describe("an explicitly selected live response does not freeze assistance", () => {
  it("keeps the real rules response for an already proposed meeting slot after selection, new speech and reload", async () => {
    const assistant = await import("./cold-call-ai");
    const initial = create();
    const active = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, status: "active", scenarioId: "right_person", notes: "SIMULATION : jeudi à dix heures a déjà été proposé." });
    const spoken = calls.importCallTranscript(initial.id, { format: "json", sourceId: "SIMULATION-meeting", text: JSON.stringify({ segments: [{ id: "1", text: "Oui, ça vaut un échange. Jeudi à dix heures me convient.", speakerRole: "prospect" }] }) });
    const result = await assistant.runCallAssistant(initial.id, { action: "suggest", mode: "rules", expectedRevision: spoken.revision, choiceRevision: spoken.choiceRevision });
    expect(result.suggestion?.scenarioId).toBe("meeting");
    expect(result.suggestion?.phrase).toContain("je retiens le créneau");
    expect(result.suggestion?.question).not.toMatch(/quel créneau|vous conviendrait/i);
    const suggestion = result.suggestion!;
    const selected = calls.patchCallSession(initial.id, { expectedRevision: result.session.revision, scenarioId: suggestion.scenarioId, selectedPrompt: { scenarioId: suggestion.scenarioId, phrase: suggestion.phrase, question: suggestion.question } });
    expect(selected.pinnedPhrase).toBeNull();
    expect(getCallPrompt(selected)).toEqual({ phrase: suggestion.phrase, question: suggestion.question });
    const newSpeech = calls.importCallTranscript(initial.id, { format: "json", sourceId: "SIMULATION-meeting", text: JSON.stringify({ segments: [{ id: "1", text: "Oui, ça vaut un échange. Jeudi à dix heures me convient.", speakerRole: "prospect" }, { id: "2", text: "Envoyez-moi un e-mail pour préparer cet échange.", speakerRole: "prospect" }] }) });
    const next = await assistant.runCallAssistant(initial.id, { action: "suggest", mode: "rules", expectedRevision: newSpeech.revision, choiceRevision: newSpeech.choiceRevision });
    expect(next.applied).toBe(true);
    expect(next.suggestion?.scenarioId).toBe("send_email");
    expect(getCallPrompt(next.session)).toEqual(getCallPrompt(selected));
    crm.closeProspectCrmDatabase();
    const reopened = calls.getCallSession(initial.id)!;
    expect(getCallPrompt(reopened)).toEqual(getCallPrompt(selected));
    expect(reopened.notes).toBe(active.notes);
    const manuallyMoved = calls.patchCallSession(initial.id, { expectedRevision: reopened.revision, scenarioId: "low_priority" });
    expect(manuallyMoved.selectedPrompt).toBeNull();
    expect(getCallPrompt(manuallyMoved).phrase).toContain("Je ne présume pas");
  });

  it("gives explicit pins priority, preserves an empty selected question and clears a selected response on back", () => {
    const initial = create();
    const selected = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, scenarioId: "budget", selectedPrompt: { scenarioId: "budget", phrase: "SIMULATION : le périmètre a déjà été confirmé.", question: "" } });
    expect(getCallPrompt(selected).question).toBe("");
    const pinned = calls.patchCallSession(initial.id, { expectedRevision: selected.revision, pinnedPhrase: "SIMULATION : phrase épinglée.", pinnedQuestion: "Question épinglée ?" });
    expect(getCallPrompt(pinned)).toEqual({ phrase: "SIMULATION : phrase épinglée.", question: "Question épinglée ?" });
    const unpinned = calls.patchCallSession(initial.id, { expectedRevision: pinned.revision, pinnedPhrase: null });
    expect(getCallPrompt(unpinned)).toEqual(getCallPrompt(selected));
    const back = calls.patchCallSession(initial.id, { expectedRevision: unpinned.revision, goBack: true });
    expect(back.selectedPrompt).toBeNull();
    expect(getCallPrompt(back).phrase).toBe(back.preparation.opening);
  });

  it("refuses a response for another scenario without changing the saved choice and records prompt-only edits as manual intent", () => {
    const initial = create();
    expect(() => calls.patchCallSession(initial.id, { expectedRevision: initial.revision, selectedPrompt: { scenarioId: "budget", phrase: "SIMULATION", question: "" } })).toThrow(/scénario actif/);
    expect(calls.getCallSession(initial.id)?.revision).toBe(initial.revision);
    const chosen = calls.patchCallSession(initial.id, { expectedRevision: initial.revision, selectedPrompt: { scenarioId: initial.scenarioId, phrase: "SIMULATION : accroche choisie.", question: "Question adaptée ?" } });
    expect(chosen.choiceRevision).toBeGreaterThan(initial.choiceRevision);
    expect(getCallAssistanceContextKey(chosen)).not.toBe(getCallAssistanceContextKey(initial));
    expect(getCallPrompt(chosen).phrase).toBe("SIMULATION : accroche choisie.");
  });
});
