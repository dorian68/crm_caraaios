import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallSession, CallSuggestion } from "./cold-call-contract";
import { INITIAL_CALL_PLAYBOOK } from "./cold-call-playbook";
import { CallAssistanceScheduler, getCallAssistanceContextKey, isCallSuggestionFresh, type CallAssistanceScheduleState } from "./cold-call-assistance-scheduler";

function session(text = "Nous utilisons SAP.", id = "simulated-call"): CallSession {
  return {
    id, prospectId:"simulated-account",contactId:"simulated-contact",playbook:INITIAL_CALL_PLAYBOOK,
    preparation:{objective:"Vérifier la pertinence",opening:"Bonjour",questions:[],facts:[],hypotheses:[],missing:[],nextStep:"Convenir d’un rappel"},
    review:{outcome:"reached",summary:"",learned:"",toConfirm:"",nextAction:"",callbackAt:null,proposals:[],followUpDraft:""},
    reviewEdited:false,scenarioHistory:[],suggestions:[],meetily:null,activityId:null,createdAt:"2026-10-25T10:00:00.000Z",updatedAt:"2026-10-25T10:00:00.000Z",startedAt:"2026-10-25T10:00:00.000Z",closedAt:null,retentionUntil:"2027-04-23T10:00:00.000Z",
    revision: 1, status: "active", choiceRevision: 0, scenarioId: "right_person", pinnedPhrase: null, askedQuestions: [], notes: "",
    segments: [{ id: `${id}:1`, sourceId: "simulation", externalId: "1", text, speaker: "Sarah", speakerRole: "prospect", startMs: null, endMs: null, final: true, updatedAt: "2026-10-25T10:00:00.000Z" }],
  };
}
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
const options = (current: CallSession, busy = false) => ({ session: current, enabled: true, busy, debounceMs: 100 });
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("live rules scheduling", () => {
  it("does not lose a debounced utterance when note saves replace the session and segment arrays", async () => {
    const run = vi.fn(async () => {});
    const scheduler = new CallAssistanceScheduler(run);
    const initial = session();
    scheduler.update(options(initial));
    await vi.advanceTimersByTimeAsync(60);
    const noteSaved = { ...structuredClone(initial), revision: 2, notes: "Note manuelle enregistrée" };
    scheduler.update(options(noteSaved));
    await vi.advanceTimersByTimeAsync(40);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]).toEqual([noteSaved]);
    scheduler.update(options({ ...structuredClone(noteSaved), revision: 3 }));
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it("keeps the latest utterance pending while another assistant action is busy, then processes it once", async () => {
    const run = vi.fn(async () => {});
    const scheduler = new CallAssistanceScheduler(run);
    scheduler.update(options(session("Question antérieure"), true));
    await vi.advanceTimersByTimeAsync(200);
    const latest = session("Envoyez-moi un e-mail.");
    scheduler.update(options(latest, true));
    await vi.advanceTimersByTimeAsync(200);
    expect(run).not.toHaveBeenCalled();
    scheduler.update(options(latest));
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]).toEqual([latest]);
    scheduler.dispose();
  });

  it("serializes requests and consumes only the newest context that arrived during a pending response", async () => {
    const gate = deferred();
    const run = vi.fn(async () => { if (run.mock.calls.length === 1) await gate.promise; });
    const scheduler = new CallAssistanceScheduler(run);
    scheduler.update(options(session("Première phrase")));
    await vi.advanceTimersByTimeAsync(100);
    scheduler.update(options(session("Deuxième phrase provisoire")));
    scheduler.update(options(session("Correction finale : le budget n’est pas le problème.")));
    await vi.advanceTimersByTimeAsync(400);
    expect(run).toHaveBeenCalledTimes(1);
    gate.release();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(2);
    expect((run.mock.calls[1] as unknown as [CallSession])[0].segments[0].text).toContain("Correction finale");
    scheduler.dispose();
  });

  it("pauses for a pin, preserves manual state and automatically resumes after unpinning", async () => {
    const run = vi.fn(async () => {});
    const scheduler = new CallAssistanceScheduler(run);
    const pinned = { ...session(), pinnedPhrase: "Formulation en cours de lecture", choiceRevision: 1 };
    scheduler.update(options(pinned));
    await vi.advanceTimersByTimeAsync(300);
    expect(run).not.toHaveBeenCalled();
    expect(pinned.pinnedPhrase).toBe("Formulation en cours de lecture");
    const unpinned = { ...pinned, pinnedPhrase: null, choiceRevision: 2 };
    scheduler.update(options(unpinned));
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    expect(unpinned.scenarioId).toBe("right_person");
    scheduler.dispose();
  });

  it("does not send repeated work for updatedAt-only changes or suggestion persistence", async () => {
    const run = vi.fn(async () => {});
    const scheduler = new CallAssistanceScheduler(run);
    const initial = session();
    scheduler.update(options(initial));
    await vi.advanceTimersByTimeAsync(100);
    const reconciled = structuredClone(initial);
    reconciled.revision += 1;
    reconciled.segments[0].updatedAt = "2026-10-25T10:00:05.000Z";
    scheduler.update(options(reconciled));
    await vi.advanceTimersByTimeAsync(200);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it("can use the actually processed context after a notes flush to avoid a redundant second request", async () => {
    const gate = deferred();
    const latest = session("Nouvelle phrase arrivée pendant l’enregistrement des notes");
    const run = vi.fn(async () => { await gate.promise; return getCallAssistanceContextKey(latest)!; });
    const scheduler = new CallAssistanceScheduler(run);
    scheduler.update(options(session("Ancienne phrase")));
    await vi.advanceTimersByTimeAsync(100);
    scheduler.update(options(latest));
    gate.release();
    await vi.advanceTimersByTimeAsync(300);
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it("does not loop after an error, and allows an explicit retry of the same context", async () => {
    const states: CallAssistanceScheduleState[] = [];
    const run = vi.fn(async () => { if (run.mock.calls.length === 1) throw new Error("Erreur de transport simulée"); });
    const scheduler = new CallAssistanceScheduler(run, state => states.push(state));
    scheduler.update(options(session()));
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(states.at(-1)?.error).toContain("simulée");
    scheduler.requestNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(states.at(-1)?.error).toBeNull();
    scheduler.dispose();
  });

  it("cancels pending work on close or unmount, and never runs for salesperson-only speech", async () => {
    const run = vi.fn(async () => {});
    const scheduler = new CallAssistanceScheduler(run);
    const initial = session();
    scheduler.update(options(initial));
    scheduler.update(options({ ...initial, status: "closed" }));
    await vi.advanceTimersByTimeAsync(100);
    const commercial = structuredClone(initial);
    commercial.segments[0].speakerRole = "salesperson";
    scheduler.update(options(commercial));
    await vi.advanceTimersByTimeAsync(100);
    scheduler.update(options(initial));
    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).not.toHaveBeenCalled();
  });
  it("does not surface an old call’s delayed error on a newly selected call", async () => {
    const gate=deferred();
    const states:CallAssistanceScheduleState[]=[];
    const run=vi.fn(async()=>{if(run.mock.calls.length===1){await gate.promise;throw new Error("Erreur de l’ancien appel");}});
    const scheduler=new CallAssistanceScheduler(run,state=>states.push(state));
    scheduler.update(options(session("Premier appel", "first-call")));
    await vi.advanceTimersByTimeAsync(100);
    scheduler.update(options(session("Deuxième appel", "second-call")));
    const afterSwitch=states.length;
    gate.release();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(2);
    expect(states.slice(afterSwitch).every(state=>state.error===null)).toBe(true);
    scheduler.dispose();
  });
});

it("marks suggestions stale after a scenario change, pin, correction, speaker reassignment or session switch", () => {
  const initial = session();
  const suggestion = { basedOnChoiceRevision: initial.choiceRevision } as CallSuggestion;
  const source = getCallAssistanceContextKey(initial);
  expect(isCallSuggestionFresh(suggestion, initial, source)).toBe(true);
  expect(isCallSuggestionFresh(suggestion, { ...initial, revision: 4, notes: "Note indépendante" }, source)).toBe(true);
  for (const changed of [
    { ...initial, choiceRevision: 1, scenarioId: "meeting" },
    { ...initial, pinnedPhrase: "Phrase épinglée" },
    { ...initial, segments: [{ ...initial.segments[0], text: "La transcription a été corrigée." }] },
    { ...initial, segments: [{ ...initial.segments[0], speakerRole: "unknown" as const }] },
    { ...initial, id: "another-call" },
  ]) expect(isCallSuggestionFresh(suggestion, changed, source)).toBe(false);
});
