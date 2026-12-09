import type { CallSession, CallSuggestion } from "./cold-call-contract";

/** Content, attribution and manual intent identify the context. Server revision
 * and updatedAt are deliberately excluded: saving a note is not new speech. */
export function getCallAssistanceContextKey(session: CallSession | null): string | null {
  if (!session) return null;
  return JSON.stringify([
    session.id, session.status, session.choiceRevision, session.scenarioId,
    session.pinnedPhrase, session.pinnedQuestion ?? null, session.selectedPrompt ?? null, session.askedQuestions,
    session.segments.map(segment => [segment.id, segment.text, segment.speakerRole, segment.speaker]),
  ]);
}

export function isCallSuggestionFresh(suggestion: CallSuggestion | null, session: CallSession | null, sourceContextKey: string | null): boolean {
  return Boolean(suggestion && session && session.status === "active" && session.pinnedPhrase === null
    && suggestion.basedOnChoiceRevision === session.choiceRevision
    && sourceContextKey !== null && sourceContextKey === getCallAssistanceContextKey(session));
}

export type CallAssistanceScheduleState = {
  running: boolean;
  pending: boolean;
  paused: boolean;
  lastProcessedContextKey: string | null;
  error: string | null;
};
export const INITIAL_CALL_ASSISTANCE_STATE: CallAssistanceScheduleState = { running: false, pending: false, paused: false, lastProcessedContextKey: null, error: null };
export type CallAssistanceScheduleOptions = { session: CallSession | null; enabled: boolean; busy: boolean; debounceMs?: number };
/** The optional return value is the context actually requested after flushing
 * notes. Returning it prevents an unnecessary second request if speech arrived
 * during that flush. A void callback remains supported. */
export type CallAssistanceRunner = (snapshot: CallSession) => Promise<string | void>;

/** Serial latest-context scheduler. It never chooses a scenario, records audio,
 * uploads data or calls a provider by itself. The caller supplies rules-only work. */
export class CallAssistanceScheduler {
  private options: CallAssistanceScheduleOptions = { session: null, enabled: false, busy: false, debounceMs: 850 };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: { key: string; sessionId: string } | null = null;
  private handledKey: string | null = null;
  private processedKey: string | null = null;
  private error: string | null = null;
  private disposed = false;
  private forceAfterFlight = false;
  private published = INITIAL_CALL_ASSISTANCE_STATE;

  constructor(private readonly run: CallAssistanceRunner, private readonly onState: (state: CallAssistanceScheduleState) => void = () => {}) {}

  update(options: CallAssistanceScheduleOptions) {
    if (this.disposed) return;
    const previousKey = getCallAssistanceContextKey(this.options.session);
    this.options = { ...options, debounceMs: options.debounceMs ?? 850 };
    const key = getCallAssistanceContextKey(options.session);
    if (key !== previousKey) { this.cancelTimer(); this.error = null; }
    if (!this.runnable()) this.cancelTimer();
    this.schedule();
  }

  requestNow() {
    if (this.disposed) return;
    this.error = null;
    this.handledKey = null;
    this.cancelTimer();
    if (this.inFlight) this.forceAfterFlight = true;
    this.schedule(0);
  }

  dispose() { this.disposed = true; this.cancelTimer(); }

  private eligible() {
    const { session, enabled } = this.options;
    return Boolean(enabled && session && session.status === "active" && session.pinnedPhrase === null
      && session.segments.some(segment => segment.speakerRole !== "salesperson" && segment.text.trim()));
  }
  private runnable() { return this.eligible() && !this.options.busy && !this.inFlight; }
  private cancelTimer() { if (this.timer !== null) clearTimeout(this.timer); this.timer = null; }
  private publish() {
    if (this.disposed) return;
    const key = getCallAssistanceContextKey(this.options.session);
    const next: CallAssistanceScheduleState = {
      running: this.inFlight !== null,
      pending: this.eligible() && this.handledKey !== key,
      paused: this.options.enabled && Boolean(this.options.busy || !this.options.session || this.options.session.pinnedPhrase !== null || this.options.session.status !== "active"),
      lastProcessedContextKey: this.processedKey,
      error: this.error,
    };
    if (Object.keys(next).some(key => next[key as keyof typeof next] !== this.published[key as keyof typeof next])) {
      this.published = next; this.onState(next);
    }
  }
  private schedule(delay = this.options.debounceMs ?? 850) {
    if (this.disposed) return;
    const key = getCallAssistanceContextKey(this.options.session);
    if (this.runnable() && key !== this.handledKey && this.timer === null) {
      this.timer = setTimeout(() => { this.timer = null; void this.execute(); }, Math.max(0, delay));
    }
    this.publish();
  }
  private async execute() {
    const session = this.options.session;
    const key = getCallAssistanceContextKey(session);
    if (this.disposed || !session || !key || !this.runnable() || this.handledKey === key) { this.publish(); return; }
    this.inFlight = { key, sessionId: session.id };
    this.handledKey = key;
    this.error = null;
    this.publish();
    try {
      const processed = await this.run(session);
      if (this.disposed) return;
      const processedKey = processed || key;
      this.processedKey = processedKey;
      this.handledKey = processedKey;
    } catch (error) {
      if (!this.disposed && key === getCallAssistanceContextKey(this.options.session)) this.error = error instanceof Error ? error.message : "L’assistance n’a pas répondu.";
      // No automatic retry loop for the same failed context. requestNow() or a
      // genuinely new utterance can restart it, while manual guidance remains.
    } finally {
      this.inFlight = null;
      if (this.forceAfterFlight) { this.handledKey = null; this.forceAfterFlight = false; }
      if (!this.disposed) this.schedule();
    }
  }
}
