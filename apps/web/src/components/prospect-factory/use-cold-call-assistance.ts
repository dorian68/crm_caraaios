"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CallSession, CallSuggestion } from "@/lib/cold-call-contract";
import { CallAssistanceScheduler, INITIAL_CALL_ASSISTANCE_STATE, getCallAssistanceContextKey, isCallSuggestionFresh, type CallAssistanceScheduleState } from "@/lib/cold-call-assistance-scheduler";

export { getCallAssistanceContextKey, isCallSuggestionFresh } from "@/lib/cold-call-assistance-scheduler";

export function useColdCallAssistance({ session, enabled, busy, onSuggest, debounceMs = 850 }: {
  session: CallSession | null;
  enabled: boolean;
  busy: boolean;
  onSuggest: () => Promise<string | void>;
  debounceMs?: number;
}) {
  const [state, setState] = useState<CallAssistanceScheduleState>(INITIAL_CALL_ASSISTANCE_STATE);
  const scheduler = useRef<CallAssistanceScheduler | null>(null);
  const runner = useRef(onSuggest);

  useEffect(() => {
    const instance = new CallAssistanceScheduler(() => runner.current(), setState);
    scheduler.current = instance;
    return () => { instance.dispose(); if (scheduler.current === instance) scheduler.current = null; };
  }, []);
  useEffect(() => {
    runner.current = onSuggest;
    scheduler.current?.update({ session, enabled, busy, debounceMs });
  }, [session, enabled, busy, onSuggest, debounceMs]);

  const contextKey = useMemo(() => getCallAssistanceContextKey(session), [session]);
  const requestNow = useCallback(() => scheduler.current?.requestNow(), []);
  const isSuggestionFresh = useCallback((suggestion: CallSuggestion | null, sourceContextKey = state.lastProcessedContextKey) => isCallSuggestionFresh(suggestion, session, sourceContextKey), [session, state.lastProcessedContextKey]);
  return { ...state, contextKey, requestNow, isSuggestionFresh };
}
