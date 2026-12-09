import type { CallSession } from "./cold-call-contract";

type CallPromptSource = Pick<CallSession, "playbook" | "scenarioId" | "pinnedPhrase" | "pinnedQuestion" | "selectedPrompt"> & Partial<Pick<CallSession, "preparation">>;

/** One read model for the API, CLI and cockpit. A selected response remains
 * readable while later speech only updates suggestions. A pin has priority. */
export function getCallPrompt(session: CallPromptSource, scenarioId = session.scenarioId): { phrase: string; question: string } {
  const scenario = session.playbook.scenarios.find(item => item.id === scenarioId);
  const selected = session.selectedPrompt?.scenarioId === scenarioId ? session.selectedPrompt : null;
  const fallbackPhrase = scenarioId === "reception" && session.preparation?.opening ? session.preparation.opening : scenario?.phrase || "";
  const phrase = session.pinnedPhrase !== null ? session.pinnedPhrase : selected?.phrase ?? fallbackPhrase;
  const question = session.pinnedPhrase !== null && typeof session.pinnedQuestion === "string" ? session.pinnedQuestion : selected?.question ?? scenario?.question ?? "";
  return { phrase, question };
}

/** Read the same question after a reload, including the intentional absence of
 * a next question. Historical phrase-only pins keep their previous fallback. */
export function getCallPromptQuestion(session: CallPromptSource, scenarioId = session.scenarioId) {
  return getCallPrompt(session, scenarioId).question;
}
