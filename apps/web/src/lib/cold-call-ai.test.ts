import { describe, expect, it } from "vitest";
import type { CallSession } from "./cold-call-contract";
import { INITIAL_CALL_PLAYBOOK } from "./cold-call-playbook";
import { suggestCallScenario } from "./cold-call-ai-rules";
import { runCodexCallModel, validateCallPreparation, validateCallReview } from "./cold-call-ai";

function session(text: string, role: "prospect" | "salesperson" | "unknown" = "prospect"): CallSession {
  return {
    playbook: INITIAL_CALL_PLAYBOOK, choiceRevision: 3,
    preparation: { objective: "Identifier le bon interlocuteur", opening: "Bonjour", questions: [], facts: [{ text: "Éditeur logiciel", source: "CRM observation 1" }], hypotheses: [], missing: [], nextStep: "Rappel" },
    segments: [{ id: "s1", sourceId: "import", externalId: "1", text, startMs: null, endMs: null, speaker: null, speakerRole: role, final: true, updatedAt: "2026-10-25T10:00:00Z" }],
  } as unknown as CallSession;
}
describe("call assistance respects meaning and attribution", () => {
  it("does not turn a negated budget difficulty into an objection", () => {
    expect(suggestCallScenario(session("Le budget n’est pas le problème."))).toBeNull();
    expect(suggestCallScenario(session("Nous n'avons pas de budget."))?.scenarioId).toBe("budget");
    expect(suggestCallScenario(session("Quel est votre prix ?"))?.scenarioId).toBe("budget");
  });
  it("excludes the salesperson and retains an unknown speaker label", () => {
    expect(suggestCallScenario(session("Nous n'avons pas de budget.", "salesperson"))).toBeNull();
    expect(suggestCallScenario(session("Nous n'avons pas de budget.", "unknown"))?.situation).toContain("Locuteur inconnu");
  });
  it("does not infer an existing supplier or tool from a negated statement", () => {
    for (const phrase of ["Nous n’utilisons pas SAP.", "Nous n’utilisons plus Power BI.", "Nous n’avons pas de prestataire."]) expect(suggestCallScenario(session(phrase)), phrase).toBeNull();
  });
  it("does not propose a question already marked as asked", () => {
    const current = session("Quel est votre prix ?");
    current.askedQuestions = [INITIAL_CALL_PLAYBOOK.scenarios.find(scenario => scenario.id === "budget")!.question];
    expect(suggestCallScenario(current)?.question).toBe("");
  });
  it("routes an opt out to closure without converting it into a CRM update", () => {
    const current = session("Ne me contactez plus, retirez-moi de vos listes.");
    expect(suggestCallScenario(current)?.scenarioId).toBe("refusal");
    expect(current.choiceRevision).toBe(3);
    for (const phrase of ["Merci de ne plus m’appeler.", "Ne me contactez pas.", "Je ne souhaite pas être rappelé.", "Arrêtez de nous contacter."]) {
      current.segments.push({ ...current.segments[0], id: "latest", text: phrase });
      expect(suggestCallScenario(current)?.scenarioId, phrase).toBe("refusal");
      current.segments.pop();
    }
  });
  it("takes the latest correction before a previous objection", () => {
    const current = session("Nous n'avons pas de budget.");
    current.segments.push({ ...current.segments[0], id: "s2", text: "Envoyez un e-mail à ma collègue." });
    expect(suggestCallScenario(current)?.scenarioId).toBe("send_email");
    current.segments[1].text = "En fait, le budget n’est pas le problème.";
    expect(suggestCallScenario(current)).toBeNull();
    current.segments[1].text = "Le budget n’est plus le problème.";
    expect(suggestCallScenario(current)).toBeNull();
  });
  it("drops generated facts absent from the authorized source set", () => {
    const current = session("Bonjour");
    const value = { ...current.preparation, facts: [...current.preparation.facts, { text: "Le prospect perd 10 heures", source: "source inventée" }] };
    expect(validateCallPreparation(value, current).facts).toEqual(current.preparation.facts);
  });
  it("requires an actual prospect excerpt for proposed facts and leaves them unaccepted", () => {
    const current = session("Nous utilisons SAP.");
    current.segments.push({ ...current.segments[0], id: "s2", speakerRole: "salesperson", text: "Vous manquez de temps." });
    const review = validateCallReview({ outcome: "reached", summary: "À relire", learned: "", toConfirm: "", nextAction: "", callbackAt: null, followUpDraft: "", proposals: [
      { id: "p1", field: "tools", value: "SAP", sourceSegmentIds: ["s1"], accepted: true },
      { id: "p2", field: "pain", value: "manquez de temps", sourceSegmentIds: ["s2"], accepted: true },
      { id: "p3", field: "deadline", value: "demain", sourceSegmentIds: ["missing"], accepted: true },
    ] }, current);
    expect(review.proposals).toHaveLength(1);
    expect(review.proposals[0]).toMatchObject({ field: "tools", value: "SAP", accepted: false });
    current.segments[0].speakerRole = "unknown";
    expect(validateCallReview({ ...review, proposals: [{ ...review.proposals[0], accepted: true }] }, current).proposals).toEqual([]);
  });
});

it.skipIf(process.env.RUN_COLD_CALL_CONNECTED_AI !== "1")("connected provider smoke uses simulated data only", async () => {
  const previous = process.env.COLD_CALL_AI_ENABLED;
  process.env.COLD_CALL_AI_ENABLED = "1";
  const started = Date.now();
  try {
    const current = session("CONVERSATION SIMULÉE : Quel est votre prix ?");
    const response = await runCodexCallModel("suggest", { simulated: true, playbook: current.playbook, scenarioId: "right_person", transcript: current.segments });
    console.info(JSON.stringify({ provider: "codex_cli", simulated: true, latencyMs: Date.now() - started, response }));
    expect(response).toHaveProperty("scenarioId", "budget");
  } finally {
    if (previous === undefined) delete process.env.COLD_CALL_AI_ENABLED;
    else process.env.COLD_CALL_AI_ENABLED = previous;
  }
}, 30_000);
