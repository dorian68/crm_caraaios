"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, CircleAlert, FileText, LoaderCircle, Phone, Play, RefreshCw, Save, SlidersHorizontal, Sparkles, Trash2, Upload, X } from "lucide-react";
import type { CallPlaybook, CallPreparation, CallReview, CallSession, CallSessionPatch, CallSuggestion, TranscriptImport } from "@/lib/cold-call-contract";
import { getCallPrompt } from "@/lib/cold-call-prompt";
import { listLocalCallRecordings, LOCAL_CALL_AUDIO_CAPTURE_LOCK } from "@/lib/cold-call-audio-store";
import type { ProspectActivity, TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import { MeetilyConnectorClient, meetilyDisconnectedStatus, meetilySyncInterval, meetilyTranscriptImport, type LocalAudioBatch, type LocalTranscriptionStatus, type MeetilyConnectorStatus, type MeetilyMeetings, type MeetilySyncSnapshot } from "@/lib/cold-call-meetily-client";
import { ColdCallLiveTranscription, type LiveTranscriptionProgress } from "@/lib/cold-call-live-transcription";
import { ColdCallDecisionTree } from "./cold-call-decision-tree";
import { ColdCallAudioRecorder, type ColdCallAudioRecorderHandle, type LocalCallCaptureState } from "./cold-call-audio-recorder";
import { ColdCallQueue } from "./cold-call-queue";
import { getCallAssistanceContextKey, isCallSuggestionFresh, useColdCallAssistance } from "./use-cold-call-assistance";
import styles from "./cold-call-cockpit.module.css";

const endpoint = "/api/prospect-factory/calls";
const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short" });
const outcomes: Record<CallReview["outcome"], string> = { reached: "Échange réalisé", no_answer: "Sans réponse", replied: "Réponse obtenue", interested: "Intérêt exprimé", follow_up: "Rappel convenu", meeting_booked: "Rendez-vous à organiser", not_interested: "Pas intéressé", wrong_contact: "Mauvais interlocuteur", other: "Autre", do_not_contact: "Ne plus contacter" };
const proposalLabels = { verifiedTitle: "Fonction du contact", email: "E-mail du contact", phone: "Téléphone du contact", organization: "Organisation du processus", tools: "Outils utilisés", pain: "Difficulté exprimée", responsible: "Responsable", deadline: "Échéance", phonePreference: "Préférence : ne plus appeler" };
type Details = { session: CallSession; prospect: TrackedProspect; activities: ProspectActivity[] };
type Drafts = { notes: string; preparation: CallPreparation; review: CallReview };
type ApiError = Error & { current?: CallSession };
type AIConfig = { configured: boolean; provider: string; message: string };
type WorkspaceView = "prepare" | "live" | "transcript" | "review" | "context" | "queue" | "playbook";
const callSpaces = [["prepare", "Préparation"], ["live", "Script & arbre"], ["transcript", "Audio & transcription"], ["review", "Suivi"], ["context", "Contexte"], ["queue", "File d’appels"], ["playbook", "Playbook"]] as const;
function when(value: string | null) { return value ? date.format(new Date(value)) : "—"; }
function localTime(value: string | null) { if (!value) return ""; const parsed = new Date(value); return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); }
function lines(value: string) { return value.split("\n"); }
function seconds(ms: number | null) { return ms === null ? "Horodatage absent" : `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`; }
async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, { method, cache: "no-store", ...(method !== "GET" ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) } : {}) });
  const result = await response.json().catch(() => null);
  if (!response.ok) { const error: ApiError = new Error(result?.error || "L’action n’a pas abouti. Réessayez."); error.current = result?.current; throw error; }
  return result as T;
}

export function ColdCallWorkspace({ initialSessionId, initialProspectId, initialContactId }: { initialSessionId: string; initialProspectId: string; initialContactId: string }) {
  const [session, setSession] = useState<CallSession | null>(null);
  const [prospect, setProspect] = useState<TrackedProspect | null>(null);
  const [activities, setActivities] = useState<ProspectActivity[]>([]);
  const [sessions, setSessions] = useState<CallSession[]>([]);
  const [playbooks, setPlaybooks] = useState<CallPlaybook[]>([]);
  const [contactId, setContactId] = useState(initialContactId);
  const [playbookId, setPlaybookId] = useState("");
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [view, setView] = useState<WorkspaceView>(initialSessionId || initialProspectId ? "prepare" : "queue");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saveState, setSaveState] = useState("Modifications sauvegardées");
  const [dirty, setDirty] = useState(false);
  const [scenarioId, setScenarioId] = useState("");
  const [suggestion, setSuggestion] = useState<CallSuggestion | null>(null);
  const [suggestionContextKey, setSuggestionContextKey] = useState<string | null>(null);
  const [ai, setAI] = useState<AIConfig | null>(null);
  const [aiBusy, setAIBusy] = useState(false);
  const [closingCall, setClosingCall] = useState(false);
  const [autoSuggest, setAutoSuggest] = useState(true);
  const [importText, setImportText] = useState("");
  const [importFormat, setImportFormat] = useState<TranscriptImport["format"]>("text");
  const [importSource, setImportSource] = useState("import-manuel");
  const [editor, setEditor] = useState<CallPlaybook | null>(null);
  const [bridgeUrl, setBridgeUrl] = useState("http://127.0.0.1:8791");
  const [bridgeToken, setBridgeToken] = useState("");
  const [bridge, setBridge] = useState<MeetilyConnectorClient | null>(null);
  const [meetily, setMeetily] = useState<MeetilyConnectorStatus | null>(null);
  const [connectingMeetily, setConnectingMeetily] = useState(false);
  const [bindingMeetily, setBindingMeetily] = useState(false);
  const bindingMeetilyRef = useRef(false);
  const [meetilySetupMessage, setMeetilySetupMessage] = useState("");
  const [meetings, setMeetings] = useState<MeetilyMeetings["meetings"]>([]);
  const [meetingId, setMeetingId] = useState("");
  const [localCaptureState, setLocalCaptureState] = useState<LocalCallCaptureState>("idle");
  const [localStopRequest, setLocalStopRequest] = useState(0);
  const [localAudioCount, setLocalAudioCount] = useState(0);
  const audioControl = useRef<ColdCallAudioRecorderHandle | null>(null);
  const [transcriptionClient, setTranscriptionClient] = useState<MeetilyConnectorClient | null>(null);
  const [localTranscription, setLocalTranscription] = useState<LocalTranscriptionStatus | null>(null);
  const [transcriptionProgress, setTranscriptionProgress] = useState<LiveTranscriptionProgress | null>(null);
  const liveTranscription = useRef<{ recordingId: string; queue: ColdCallLiveTranscription } | null>(null);
  const localCaptureRef = useRef<LocalCallCaptureState>("idle");
  const updateLocalCapture = useCallback((next: LocalCallCaptureState) => { localCaptureRef.current = next; setLocalCaptureState(next); }, []);
  const [syncState, setSyncState] = useState("Aucune synchronisation lancée.");
  const [transcriptSyncAt, setTranscriptSyncAt] = useState<string | null>(null);
  const [summaryState, setSummaryState] = useState("Aucun compte rendu généré.");
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const openTools = (panel: "context" | "transcript" | "queue" | "playbook") => { void navigate(panel); };
  useEffect(() => {
    if (view !== "transcript" || !window.location.hash.startsWith("#call-segment-")) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "center" });
  }, [view]);
  useEffect(() => {
    if (session?.status !== "active") return;
    const timer = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session?.id, session?.status]);
  const sessionRef = useRef<CallSession | null>(null);
  const draftsRef = useRef<Drafts | null>(null);
  const dirtyFields = useRef(new Set<keyof Drafts>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  const choiceEpoch = useRef(0);
  const navigationEpoch = useRef(0);
  const createRequestId = useRef("");
  const syncInFlight = useRef(false);
  const synchronizedMeetilyEvents = useRef(new Map<string, string>());
  const flushRef = useRef<() => Promise<void>>(async () => {});

  const resetCallPanels = useCallback((next: CallSession) => {
    setSaveState("Modifications sauvegardées");
    localCaptureRef.current = "idle"; setLocalCaptureState("idle"); setLocalStopRequest(0); setLocalAudioCount(0);
    liveTranscription.current = null; setTranscriptionProgress(null);
    setImportText(""); setImportSource("import-manuel"); setImportFormat("text"); setTranscriptSyncAt(null);
    setMeetingId(next.meetily?.meetingId || "");
    setSyncState(next.segments.length ? `Transcription sauvegardée · ${next.segments.length} segments.` : "Aucune synchronisation lancée.");
    setSummaryState(next.review.summary ? "Compte rendu sauvegardé." : "Aucun compte rendu généré.");
    setSuggestionContextKey(null);
  }, []);

  const commit = useCallback((next: CallSession) => {
    if (sessionRef.current?.id === next.id && next.revision < sessionRef.current.revision) return;
    sessionRef.current = next;
    if (!mounted.current) return;
    setSession(next);
    setSessions(current => [next, ...current.filter(item => item.id !== next.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    const nextDrafts = { notes: dirtyFields.current.has("notes") ? draftsRef.current!.notes : next.notes, preparation: dirtyFields.current.has("preparation") ? draftsRef.current!.preparation : next.preparation, review: dirtyFields.current.has("review") ? draftsRef.current!.review : next.review };
    draftsRef.current = nextDrafts; setDrafts(nextDrafts);
  }, []);

  const enqueue = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const run = async () => {
      if (mounted.current) { setBusy(value => value + 1); setError(""); }
      try { return await work(); }
      catch (caught) {
        const issue = caught as ApiError;
        if (issue.current) commit(issue.current);
        if (mounted.current) setError(issue.message || "Cette action n’a pas abouti.");
        throw caught;
      } finally { if (mounted.current) setBusy(value => Math.max(0, value - 1)); }
    };
    const next = queue.current.then(run, run);
    queue.current = next.catch(() => {});
    return next;
  }, [commit]);

  const flush = useCallback(() => enqueue(async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const current = sessionRef.current;
    const values = draftsRef.current;
    if (!current || !values || !dirtyFields.current.size) return;
    const fields = [...dirtyFields.current];
    const patch = Object.fromEntries(fields.map(field => [field, values[field]]));
    setSaveState("Sauvegarde…");
    try {
      let saved: CallSession;
      try {
        saved = (await api<{ session: CallSession }>(`${endpoint}/${current.id}`, "PATCH", { ...patch, expectedRevision: current.revision })).session;
      } catch (caught) {
        const latest = (caught as ApiError).current;
        const independentChange = latest && latest.id === current.id && latest.status !== "closed" && fields.every(field => JSON.stringify(latest[field]) === JSON.stringify(current[field]));
        if (!independentChange) throw caught;
        commit(latest);
        saved = (await api<{ session: CallSession }>(`${endpoint}/${current.id}`, "PATCH", { ...patch, expectedRevision: latest.revision })).session;
      }
      for (const field of fields) if (JSON.stringify(draftsRef.current?.[field]) === JSON.stringify(values[field])) dirtyFields.current.delete(field);
      setDirty(dirtyFields.current.size > 0);
      commit(saved);
      setSaveState(dirtyFields.current.size ? "Modifications en attente…" : `Modifications sauvegardées à ${new Date().toLocaleTimeString("fr-FR")}.`);
    } catch (caught) { setSaveState("Sauvegarde interrompue. Les modifications restent affichées ; réessayez."); throw caught; }
  }), [commit, enqueue]);
  useEffect(() => { flushRef.current = flush; }, [flush]);

  const changeDraft = <K extends keyof Drafts,>(key: K, value: Drafts[K]) => {
    const current = draftsRef.current;
    if (!current || sessionRef.current?.status === "closed") return;
    const next = { ...current, [key]: value };
    draftsRef.current = next; dirtyFields.current.add(key); setDrafts(next); setDirty(true); setSaveState("Modifications en attente…");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushRef.current().catch(() => {}), 650);
  };

  useEffect(() => {
    mounted.current = true;
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirtyFields.current.size) event.preventDefault(); };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { mounted.current = false; if (saveTimer.current) clearTimeout(saveTimer.current); window.removeEventListener("beforeunload", beforeUnload); };
  }, []);

  useEffect(() => {
    let canceled = false;
    void (async () => {
      try {
        const [catalog, config] = await Promise.all([api<{ playbooks: CallPlaybook[] }>(`${endpoint}/playbooks`), api<AIConfig>(`${endpoint}/ai`)]);
        if (canceled) return;
        setPlaybooks(catalog.playbooks); setPlaybookId(catalog.playbooks[0]?.id || ""); setAI(config);
        if (initialSessionId) {
          const detail = await api<Details>(`${endpoint}/${encodeURIComponent(initialSessionId)}`);
          if (canceled) return;
          commit(detail.session); resetCallPanels(detail.session); setScenarioId(detail.session.scenarioId); setProspect(detail.prospect); setActivities(detail.activities); setContactId(detail.session.contactId); setView(detail.session.status === "active" ? "live" : detail.session.status === "closed" ? "review" : "prepare");
          const history = await api<{ sessions: CallSession[] }>(`${endpoint}?prospectId=${encodeURIComponent(detail.prospect.id)}`); if (!canceled) setSessions(history.sessions);
        } else if (initialProspectId) {
          const [detail, history] = await Promise.all([api<{ prospect: TrackedProspect; activities: ProspectActivity[] }>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(initialProspectId)}`), api<{ sessions: CallSession[] }>(`${endpoint}?prospectId=${encodeURIComponent(initialProspectId)}`)]);
          if (canceled) return;
          setProspect(detail.prospect); setActivities(detail.activities); setSessions(history.sessions);
          if (!initialContactId && detail.prospect.contacts.length === 1) setContactId(detail.prospect.contacts[0].id);
        }
      } catch (caught) { if (!canceled) setError(caught instanceof Error ? caught.message : "Chargement impossible."); }
      finally { if (!canceled) setLoading(false); }
    })();
    return () => { canceled = true; };
  }, [commit, initialContactId, initialProspectId, initialSessionId, resetCallPanels]);

  const prepareSessionChange = async () => {
    if (["requesting", "recording", "paused", "saving"].includes(localCaptureRef.current)) {
      const message = "Arrêtez et sauvegardez l’enregistrement audio avant de changer de contact ou de session.";
      setError(message); throw new Error(message);
    }
    await liveTranscription.current?.queue.finish().catch(() => {});
    await flush();
  };

  const openSession = async (id: string) => {
    try {
      await prepareSessionChange();
      await enqueue(async () => {
        const detail = await api<Details>(`${endpoint}/${encodeURIComponent(id)}`);
        const history = await api<{ sessions: CallSession[] }>(`${endpoint}?prospectId=${encodeURIComponent(detail.prospect.id)}`);
        if (dirtyFields.current.size) throw new Error("Vos notes ont changé pendant l’ouverture. Enregistrez-les puis ouvrez à nouveau la session.");
        dirtyFields.current.clear(); choiceEpoch.current++; setSuggestion(null); commit(detail.session); resetCallPanels(detail.session); setScenarioId(detail.session.scenarioId); setProspect(detail.prospect); setActivities(detail.activities); setContactId(detail.session.contactId); setView(detail.session.status === "active" ? "live" : detail.session.status === "closed" ? "review" : "prepare"); setDirty(false); setNotice(""); setDeleteArmed(false);
        setSessions(history.sessions);
        window.history.replaceState(null, "", `/prospects/appels?sessionId=${encodeURIComponent(id)}`);
      });
    } catch {}
  };

  const createSession = async () => {
    try {
      await prepareSessionChange();
      await enqueue(async () => {
        if (!prospect || !contactId) throw new Error("Choisissez le contact à appeler.");
        if (!createRequestId.current) createRequestId.current = crypto.randomUUID();
        const { session: created } = await api<{ session: CallSession }>(endpoint, "POST", { prospectId: prospect.id, contactId, playbookId: playbookId || undefined, requestId: createRequestId.current });
        createRequestId.current = ""; dirtyFields.current.clear(); choiceEpoch.current++; setSuggestion(null); commit(created); resetCallPanels(created); setScenarioId(created.scenarioId); setView("prepare"); setNotice("Session préparée. L’ouverture du mode Appel ne démarre aucun enregistrement."); setDirty(false); setDeleteArmed(false);
        window.history.replaceState(null, "", `/prospects/appels?sessionId=${encodeURIComponent(created.id)}`);
      });
    } catch {}
  };

  const patch = async (values: Omit<CallSessionPatch, "expectedRevision">) => {
    const intendedSessionId = sessionRef.current?.id;
    await flush();
    return enqueue(async () => {
      const current = sessionRef.current; if (!current || current.id !== intendedSessionId) return;
      let saved: CallSession;
      try {
        saved = (await api<{ session: CallSession }>(`${endpoint}/${current.id}`, "PATCH", { ...values, expectedRevision: current.revision })).session;
      } catch (caught) {
        const latest = (caught as ApiError).current;
        // A suggestion or transcript may advance the revision while the user chooses.
        // Reapply the explicit manual intent once, keeping field-level edits protected by flush().
        const manualIntent = Object.keys(values).every(key => ["scenarioId", "goBack", "pinnedPhrase", "pinnedQuestion", "selectedPrompt", "askedQuestions", "status", "segmentRoles"].includes(key));
        if (!manualIntent || !latest || latest.id !== current.id || latest.status === "closed") throw caught;
        commit(latest);
        const intent = { ...values, ...(values.askedQuestions ? { askedQuestions: [...new Set([...latest.askedQuestions, ...values.askedQuestions])] } : {}) };
        saved = (await api<{ session: CallSession }>(`${endpoint}/${current.id}`, "PATCH", { ...intent, expectedRevision: latest.revision })).session;
      }
      commit(saved); return saved;
    });
  };

  const revealManuallyChosenScript = (sessionId: string, epoch: number) => {
    window.requestAnimationFrame(() => {
      if (!mounted.current || window.innerWidth > 900 || choiceEpoch.current !== epoch || sessionRef.current?.id !== sessionId) return;
      const workspace = document.querySelector('[data-testid="call-workspace"][data-view="live"]');
      if (!workspace || workspace.querySelector("dialog[open]")) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && (focused.matches("input,textarea,select") || focused.isContentEditable)) return;
      window.scrollTo({ top: 0, behavior: "auto" });
    });
  };

  const selectScenario = async (id?: string) => {
    const current = sessionRef.current;
    const contextual = id && suggestion?.scenarioId === id && isCallSuggestionFresh(suggestion, current, suggestionContextKey) ? { scenarioId: id, phrase: suggestion.phrase, question: suggestion.question } : null;
    const epoch = ++choiceEpoch.current; setSuggestion(null);
    // Apply the contextual phrase and scenario together after the atomic save,
    // rather than flashing the generic question while that choice is pending.
    if (id && !contextual) setScenarioId(id);
    try { const saved = await patch(id ? { scenarioId: id, ...(contextual ? { selectedPrompt: contextual } : {}) } : { goBack: true }); if (saved && epoch === choiceEpoch.current) { setScenarioId(saved.scenarioId); revealManuallyChosenScript(saved.id, epoch); } }
    catch { if (epoch === choiceEpoch.current) setScenarioId(sessionRef.current?.scenarioId || ""); }
  };

  const rewindScenario = async (historyIndex: number) => {
    const current = sessionRef.current;
    if (!current || historyIndex < 0 || historyIndex >= current.scenarioHistory.length) return;
    const epoch = ++choiceEpoch.current;
    const steps = current.scenarioHistory.length - historyIndex;
    setSuggestion(null);
    try {
      for (let step = 0; step < steps; step++) {
        if (epoch !== choiceEpoch.current || sessionRef.current?.id !== current.id) return;
        const saved = await patch({ goBack: true });
        if (saved && epoch === choiceEpoch.current) { setScenarioId(saved.scenarioId); if (step === steps - 1) revealManuallyChosenScript(saved.id, epoch); }
      }
    } catch { if (epoch === choiceEpoch.current) setScenarioId(sessionRef.current?.scenarioId || ""); }
  };

  const runAI = async (action: "prepare" | "suggest" | "review", mode: "rules" | "ai" = "ai") => {
    const epoch = choiceEpoch.current;
    const intendedSessionId = sessionRef.current?.id;
    if (aiBusy) return;
    setAIBusy(true);
    try {
      await flush();
      const current = sessionRef.current; if (!current || current.id !== intendedSessionId) return;
      const requestedContextKey = getCallAssistanceContextKey(current);
      const result = await api<{ session: CallSession; suggestion?: CallSuggestion | null; applied: boolean; latencyMs: number; message?: string }>(`${endpoint}/${current.id}/ai`, "POST", { action, expectedRevision: current.revision, choiceRevision: current.choiceRevision, mode });
      if (!mounted.current || sessionRef.current?.id !== current.id) return;
      commit(result.session);
      if (action === "suggest" && epoch === choiceEpoch.current && result.applied && isCallSuggestionFresh(result.suggestion || null, sessionRef.current, requestedContextKey)) {
        setSuggestion(result.suggestion || null); setSuggestionContextKey(requestedContextKey);
      }
      if (action === "review") setSummaryState(result.applied ? "Brouillon de compte rendu disponible, à valider." : result.message || "Votre compte rendu manuel a été conservé.");
      setNotice(result.message || (action === "suggest" ? result.suggestion ? `Suggestion proposée en ${Math.round(result.latencyMs)} ms. Sélectionnez-la pour l’utiliser.` : "Aucune situation suffisamment claire dans la transcription." : "Brouillon préparé : relisez les éléments avant utilisation."));
      return requestedContextKey || undefined;
    } catch (caught) {
      if (!mounted.current || sessionRef.current?.id !== intendedSessionId) return;
      const issue = caught as ApiError;
      if (issue.current && sessionRef.current?.id === issue.current.id) commit(issue.current);
      if (mounted.current) setError(issue.message || "La génération a échoué.");
    } finally { if (mounted.current) setAIBusy(false); }
  };

  useColdCallAssistance({ session, enabled: autoSuggest && session?.status === "active", busy: aiBusy || Boolean(busy), onSuggest: () => runAI("suggest", "rules") });

  const importTranscript = async () => {
    try {
      await flush();
      await enqueue(async () => {
        const current = sessionRef.current; if (!current) return;
        const { session: saved } = await api<{ session: CallSession }>(`${endpoint}/${current.id}/transcript`, "POST", { format: importFormat, text: importText, sourceId: importSource.trim() || "import-manuel", reconcile: true });
        commit(saved); setImportText(""); setTranscriptSyncAt(new Date().toISOString()); setSyncState(`Import rattaché à cette session · ${saved.segments.length} segments.`); setNotice("Transcription importée. Vérifiez les locuteurs avant l’extraction des informations.");
      });
    } catch {}
  };

  const syncMeetily = useCallback(async () => {
    if (!bridge || syncInFlight.current) return;
    const current = sessionRef.current;
    if (!current?.meetily) return;
    syncInFlight.current = true;
    let snapshot: MeetilySyncSnapshot;
    try {
      const status = await bridge.status(); if (mounted.current) setMeetily(status);
      if (status.connection !== "connected") { if (mounted.current) setSyncState("Synchronisation en attente du retour de la connexion."); syncInFlight.current = false; return; }
      snapshot = await bridge.sync(current.id);
    } catch (caught) {
      if (mounted.current) { setMeetily(previous => meetilyDisconnectedStatus(caught instanceof Error ? caught.message : "Connexion interrompue.", true, previous)); setSyncState("Connexion interrompue : état de capture inconnu. Une nouvelle synchronisation reprendra la réconciliation."); }
      syncInFlight.current = false;
      return;
    }
    try {
      if (sessionRef.current?.id !== current.id || sessionRef.current.meetily?.meetingId !== snapshot.meetingId) return;
      setSummaryState(`Résumé Meetily : ${snapshot.summary.status}${snapshot.summary.regenerationFailed ? " · génération interrompue" : ""}. Le compte rendu CRM reste à préparer puis valider.`);
      if (!snapshot.segments.length) {
        const previousImport = current.segments.some(segment => segment.sourceId === `meetily:${snapshot.meetingId}`);
        setSyncState(snapshot.transcriptState === "pending" ? "Réunion liée. En attente du premier segment de transcription Meetily." : previousImport ? "La source Meetily ne contient aucun segment actuellement. La transcription déjà importée est conservée." : "Réunion liée. Aucun segment disponible dans la source Meetily pour le moment.");
        return;
      }
      const eventKey = `${current.id}:${snapshot.meetingId}`;
      if (synchronizedMeetilyEvents.current.get(eventKey) === snapshot.eventId) return;
      await enqueue(async () => {
        if (sessionRef.current?.id !== current.id) return;
        const { session: saved } = await api<{ session: CallSession }>(`${endpoint}/${current.id}/transcript`, "POST", meetilyTranscriptImport(snapshot, current.id, current.meetily!.meetingId));
        synchronizedMeetilyEvents.current.set(eventKey, snapshot.eventId);
        commit(saved); setTranscriptSyncAt(snapshot.synchronizedAt); setSyncState(`Réconcilié le ${when(snapshot.synchronizedAt)} · ${saved.segments.length} segments.`);
      });
    } catch (caught) {
      if (mounted.current) setSyncState(`Source Meetily lue, mais enregistrement dans le CRM interrompu : ${caught instanceof Error ? caught.message : "réessayez la synchronisation."}`);
    } finally { syncInFlight.current = false; }
  }, [bridge, commit, enqueue]);

  const meetilyPollInterval = meetilySyncInterval(meetily);

  useEffect(() => {
    if (!bridge || !session?.meetily?.meetingId) return;
    const first = setTimeout(() => void syncMeetily(), 0);
    const timer = setInterval(() => void syncMeetily(), meetilyPollInterval);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [bridge, session?.id, session?.meetily?.meetingId, syncMeetily, meetilyPollInterval]);

  useEffect(() => {
    if (!bridge || session?.meetily?.meetingId) return;
    let canceled = false;
    const timer = setInterval(() => {
      void bridge.status().then(status => { if (!canceled) setMeetily(status); }).catch(caught => {
        if (!canceled) setMeetily(previous => meetilyDisconnectedStatus(caught instanceof Error ? caught.message : "Connexion interrompue.", true, previous));
      });
    }, meetilyPollInterval);
    return () => { canceled = true; clearInterval(timer); };
  }, [bridge, session?.meetily?.meetingId, meetilyPollInterval]);

  const connectWithCredentials = async (baseUrl: string, token: string) => {
    const client = new MeetilyConnectorClient(baseUrl, token);
    const status = await client.status();
    const availableMeetings = status.capabilities.meetings ? (await client.meetings()).meetings : [];
    const current = sessionRef.current;
    if (current?.meetily && status.connection === "connected") await client.bind(current.id, current.meetily.meetingId);
    setBridge(client); setMeetily(status); setMeetings(availableMeetings);
    try { const transcription = await client.transcriptionStatus(); setTranscriptionClient(client); setLocalTranscription(transcription); }
    catch { setLocalTranscription({ available: false, message: "Ce connecteur ne fournit pas la transcription audio locale. Relancez sa version courante sur ce PC." }); }
  };

  const connect = async () => {
    setConnectingMeetily(true); setMeetilySetupMessage("");
    try {
      await connectWithCredentials(bridgeUrl, bridgeToken);
    } catch (caught) { setMeetily(previous => meetilyDisconnectedStatus(caught instanceof Error ? caught.message : "Connecteur local inaccessible.", Boolean(bridge), previous)); }
    finally { setConnectingMeetily(false); }
  };

  const connectLocalMeetily = async () => {
    setConnectingMeetily(true); setMeetilySetupMessage("");
    try {
      const config = await api<{ available: boolean; baseUrl?: string; token?: string; message: string }>(`${endpoint}/connector-local`);
      if (!config.available || !config.baseUrl || !config.token) { setMeetilySetupMessage(config.message); return; }
      setBridgeUrl(config.baseUrl); setBridgeToken(config.token);
      await connectWithCredentials(config.baseUrl, config.token);
    } catch (caught) { setMeetilySetupMessage(caught instanceof Error ? caught.message : "Connexion locale impossible. Vérifiez l’installation du connecteur sur ce PC."); }
    finally { setConnectingMeetily(false); }
  };

  // Discover only the local ASR capability. Do not enumerate private meetings or start capture.
  useEffect(() => {
    if (!session?.id) return;
    let canceled = false;
    void (async () => {
      try {
        const config = await api<{ available: boolean; baseUrl?: string; token?: string; message: string }>(`${endpoint}/connector-local`);
        if (!config.available || !config.baseUrl || !config.token) throw new Error(config.message);
        const client = new MeetilyConnectorClient(config.baseUrl, config.token);
        const status = await client.transcriptionStatus();
        if (!canceled) { setTranscriptionClient(client); setLocalTranscription(status); }
      } catch {
        if (!canceled) setLocalTranscription({ available: false, message: "Transcription locale indisponible. Vérifiez le connecteur dans les réglages ; l’audio reste utilisable." });
      }
    })();
    return () => { canceled = true; };
  }, [session?.id]);

  const startLiveTranscription = (recordingId: string) => {
    const current = sessionRef.current;
    if (!current || current.meetily || !transcriptionClient || !localTranscription?.available) return;
    const sessionId = current.id;
    const offsetMs = current.startedAt ? Math.max(0, Date.now() - new Date(current.startedAt).getTime()) : 0;
    const processor = new ColdCallLiveTranscription({
      sessionId, recordingId,
      transcribe: batch => transcriptionClient.transcribe(sessionId, recordingId, { ...batch, startMs: offsetMs + batch.startMs, endMs: offsetMs + batch.endMs }),
      save: async result => {
        if (!result.segments.length) return;
        await enqueue(async () => {
          if (sessionRef.current?.id !== sessionId) return;
          const { session: saved } = await api<{ session: CallSession }>(`${endpoint}/${sessionId}/transcript`, "POST", { format: "json", text: JSON.stringify({ segments: result.segments }), sourceId: result.sourceId, eventId: result.eventId, reconcile: false });
          if (sessionRef.current?.id === sessionId) { commit(saved); setTranscriptSyncAt(new Date().toISOString()); }
        });
      },
      progress: next => {
        if (mounted.current && sessionRef.current?.id === sessionId && liveTranscription.current?.recordingId === recordingId) setTranscriptionProgress(next);
      }
    });
    liveTranscription.current = { recordingId, queue: processor };
    setTranscriptionProgress({ state: "running", pending: 0, message: "En attente des premières paroles…" });
  };
  const transcribeAudioBatch = (recordingId: string, batch: LocalAudioBatch) => {
    if (liveTranscription.current?.recordingId === recordingId) liveTranscription.current.queue.push(batch);
  };
  const finishLiveTranscription = (recordingId: string) => {
    if (liveTranscription.current?.recordingId === recordingId) void liveTranscription.current.queue.finish().catch(() => {});
  };

  const bindMeeting = async () => {
    const capturing = () => ["requesting", "recording", "paused", "saving"].includes(localCaptureRef.current) || transcriptionProgress?.state === "finishing" || Boolean(liveTranscription.current?.queue.processing);
    if (bindingMeetilyRef.current || capturing()) { setError("Terminez l’enregistrement et sa transcription avant de changer de source."); return; }
    if (!sessionRef.current?.meetily && sessionRef.current?.segments.some(segment => segment.sourceId.startsWith("audio:"))) { setError("Cet appel utilise déjà sa transcription audio locale. Gardez cette source pour éviter de doubler les paroles avec une réunion Meetily."); return; }
    bindingMeetilyRef.current = true; setBindingMeetily(true);
    try {
      const intended = sessionRef.current; if (!intended || !bridge || !meetingId) return;
      const selectedMeetingId = meetingId;
      await flush();
      await enqueue(async () => {
        const current = sessionRef.current;
        if (!current || current.id !== intended.id) throw new Error("La session a changé. Rattachez la réunion depuis la session voulue.");
        await bridge.bind(current.id, selectedMeetingId);
        if (capturing()) throw new Error("Une capture a commencé pendant le rattachement. Sa source de transcription est conservée.");
        if (sessionRef.current?.id !== current.id) throw new Error("La session a changé pendant le rattachement.");
        const { session: saved } = await api<{ session: CallSession }>(`${endpoint}/${current.id}`, "PATCH", { meetily: { meetingId: selectedMeetingId, recordingId: null }, expectedRevision: current.revision });
        if (sessionRef.current?.id === current.id) { commit(saved); setSyncState("Liaison explicite enregistrée. Synchronisation en cours…"); }
      });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Rattachement impossible."); }
    finally { bindingMeetilyRef.current = false; setBindingMeetily(false); }
  };

  const refreshMeetilyMeetings = async () => {
    if (!bridge) return;
    try { setMeetings((await bridge.meetings()).meetings); setMeetilySetupMessage(""); }
    catch (caught) { setMeetilySetupMessage(caught instanceof Error ? caught.message : "Actualisation des réunions impossible."); }
  };

  const controlRecording = async (action: "start" | "pause" | "resume" | "stop") => {
    try {
      const current = sessionRef.current; if (!current || !bridge) return;
      const observed = await bridge.recording(action, current.id, action === "start"); setMeetily(observed);
      if (observed.capabilities.meetings) setMeetings((await bridge.meetings()).meetings);
      if (action === "stop") await syncMeetily();
    } catch (caught) { setMeetily(previous => meetilyDisconnectedStatus(caught instanceof Error ? caught.message : "Commande non confirmée.", true, previous)); }
  };

  const closeCall = async () => {
    if (["requesting", "recording", "paused", "saving"].includes(localCaptureRef.current)) { setError("Arrêtez et sauvegardez l’enregistrement audio avant de clôturer cet appel."); return; }
    const intendedSessionId = sessionRef.current?.id;
    setClosingCall(true);
    try {
      await liveTranscription.current?.queue.finish().catch(() => {});
      await flush();
      await enqueue(async () => {
        const current = sessionRef.current; if (!current || current.id !== intendedSessionId) return;
        const review = structuredClone(draftsRef.current?.review || current.review);
        const baselineReview = JSON.stringify(current.review);
        const preserveManualReview = (caught: unknown): never => {
          const latest = (caught as ApiError).current;
          if (latest && (latest.id !== current.id || JSON.stringify(latest.review) !== baselineReview)) {
            // Do not let the generic queue error handler replace the operator's
            // form with a different review returned by another tab's write.
            throw new Error("Le compte rendu a été modifié ailleurs. Vos champs restent affichés ; comparez les versions avant de réessayer la clôture.");
          }
          throw caught;
        };
        let saved: CallSession | null = null;
        try {
          saved = (await api<{ session: CallSession }>(`${endpoint}/${current.id}/close`, "POST", { expectedRevision: current.revision, review })).session;
        } catch (caught) {
          const latest = (caught as ApiError).current;
          const independentChange = latest && latest.id === current.id && latest.revision > current.revision && latest.status !== "closed" && JSON.stringify(latest.review) === baselineReview;
          if (!independentChange) preserveManualReview(caught);
          if (sessionRef.current?.id !== intendedSessionId) return;
          // Only the CAS token changes. Notes, transcript and CRM fields remain
          // the server's current values; the reviewed form stays exactly ours.
          try {
            saved = (await api<{ session: CallSession }>(`${endpoint}/${current.id}/close`, "POST", { expectedRevision: latest!.revision, review })).session;
          } catch (retryError) { preserveManualReview(retryError); }
        }
        if (!saved) throw new Error("La clôture n’a pas pu être confirmée. Réessayez.");
        if (!mounted.current || sessionRef.current?.id !== intendedSessionId) return;
        commit(saved); setView("review"); setNotice("Appel clôturé et activité enregistrée. Le suivi validé est disponible dans le CRM.");
      });
      if (bridge && sessionRef.current?.id === intendedSessionId) await syncMeetily();
    } catch {} finally { if (mounted.current) setClosingCall(false); }
  };

  const savePlaybook = async () => {
    if (!editor) return;
    const cleaned = { ...editor, scenarios: editor.scenarios.map(scenario => ({ ...scenario, collect: scenario.collect.filter(value => value.trim()), transitions: scenario.transitions.map(value => value.trim()).filter(Boolean), outcomes: scenario.outcomes.filter(value => value.trim()), evidence: scenario.evidence.filter(value => value.trim()) })) };
    try { await enqueue(async () => { const { playbook } = await api<{ playbook: CallPlaybook }>(`${endpoint}/playbooks`, "POST", { expectedVersion: editor.version, playbook: cleaned }); setPlaybooks(current => [playbook, ...current.filter(item => item.id !== playbook.id)]); setEditor(playbook); setNotice(`Playbook enregistré en version ${playbook.version}. Les sessions existantes conservent leur version.`); }); } catch {}
  };

  const contact = prospect?.contacts.find(item => item.id === (session?.contactId || contactId));
  const { phrase, question } = session ? getCallPrompt({ ...session, preparation: drafts?.preparation || session.preparation }, scenarioId) : { phrase: "", question: "" };
  const closed = session?.status === "closed";
  const editingLocked = closed || closingCall;
  const recent = activities.filter(item => item.type !== "enrichment").slice(0, 3);
  const disabled = Boolean(busy || editingLocked);
  const setPreparation = (patchValue: Partial<CallPreparation>) => { if (draftsRef.current) changeDraft("preparation", { ...draftsRef.current.preparation, ...patchValue }); };
  const setReview = (patchValue: Partial<CallReview>) => { if (draftsRef.current) changeDraft("review", { ...draftsRef.current.review, ...patchValue }); };
  const title = prospect?.snapshot.commercialName || prospect?.snapshot.companyName || "File d’appels";


  const live = view === "live" && Boolean(session);
  const recordingObserved = meetily?.backend !== "community_local" && meetily?.connection === "connected" && ["recording", "active"].includes(meetily.recording.state);
  const freshSuggestion = isCallSuggestionFresh(suggestion, session, suggestionContextKey) ? suggestion : null;
  const durationMs = session?.startedAt ? Math.max(0, (session.closedAt ? new Date(session.closedAt).getTime() : clockNow) - new Date(session.startedAt).getTime()) : 0;
  const durationLabel = `${Math.floor(durationMs / 60000).toString().padStart(2, "0")}:${Math.floor(durationMs / 1000 % 60).toString().padStart(2, "0")}`;
  const latestTranscript = session?.segments.filter(segment => segment.speakerRole !== "salesperson").at(-1) || null;
  const readSuggestion = (value: CallSuggestion) => {
    const epoch = ++choiceEpoch.current; setScenarioId(value.scenarioId);
    void patch({ scenarioId: value.scenarioId, pinnedPhrase: value.phrase, pinnedQuestion: value.question }).then(saved => { if (epoch === choiceEpoch.current) { setSuggestion(null); if (saved) revealManuallyChosenScript(saved.id, epoch); } }).catch(() => {});
  };

  const connectionLabel = connectingMeetily ? "Vérification…" : !meetily ? "Non configurée" : ({ not_configured: "Non configurée", unavailable: "Application indisponible", connected: meetily.backend === "community_local" ? "Connectée · lecture seule" : "Connectée · API Pro", unsupported: "Édition non compatible", interrupted: "Connexion interrompue", error: "Erreur de connexion" } as const)[meetily.connection];
  const transcriptPanel = session ? <section className={styles.toolSection} id="call-transcript-panel"><h2>Transcription de l’appel</h2><p className={styles.transcriptHelp}>{contact?.name} · {title}. Les temps et les locuteurs non fournis restent inconnus.</p><details className={styles.details}><summary>Détails du rattachement</summary><p>Session CRM : {session.id}{session.meetily ? ` · Réunion Meetily : ${session.meetily.meetingId}` : " · Aucune réunion Meetily liée"}.</p></details><p className={styles.muted}>{syncState}</p><div className={styles.transcript}>{!session.segments.length ? <p className={styles.emptyTranscript}>Le texte apparaîtra ici pendant l’enregistrement si le moteur local est disponible.</p> : null}{session.segments.map(segment => <article className={styles.segment} id={`call-segment-${encodeURIComponent(segment.id)}`} key={segment.id}><div className={styles.segmentMeta}><span>{seconds(segment.startMs)} · {segment.speaker || "Locuteur inconnu"}</span><label>Attribution<select aria-label={`Attribution du segment ${segment.externalId}`} value={segment.speakerRole} disabled={editingLocked} onChange={event => void patch({ segmentRoles: { [segment.id]: event.target.value } } as Omit<CallSessionPatch, "expectedRevision">).catch(() => {})}><option value="unknown">Rôle inconnu</option><option value="prospect">Prospect</option><option value="salesperson">Commercial</option></select></label><span>{segment.final ? "Finalisé" : "Provisoire"}</span></div><p>{segment.text}</p>{segment.sourceTiming ? <details className={styles.segmentDetails}><summary>Repères source</summary><code>{JSON.stringify(segment.sourceTiming)}</code></details> : null}</article>)}</div><details className={styles.details} data-testid="call-transcript-import"><summary>Importer une transcription existante</summary><div className={styles.fields}><label>Format<select value={importFormat} onChange={event => setImportFormat(event.target.value as TranscriptImport["format"])}><option value="text">Texte / export TXT Meetily</option><option value="json">JSON structuré</option><option value="srt">SRT</option><option value="vtt">WebVTT</option></select></label><label>Source de l’import<input value={importSource} onChange={event => setImportSource(event.target.value)} /></label><label className={styles.full}>Fichier de transcription<input type="file" accept=".txt,.json,.srt,.vtt,text/plain,application/json" onChange={event => { const file = event.target.files?.[0]; if (!file) return; if (file.size > 700_000) { setError("Fichier trop volumineux : 700 Ko maximum."); return; } void file.text().then(text => { setImportText(text); const extension = file.name.split(".").pop()?.toLowerCase(); setImportFormat(extension === "json" || extension === "srt" || extension === "vtt" ? extension : "text"); }); }} /></label><label className={styles.full}>Texte à importer<textarea value={importText} onChange={event => setImportText(event.target.value)} placeholder="Collez un échange réel exporté par Meetily, ou des données de test clairement identifiées." /></label></div><div className={styles.actions}><button className={styles.primary} disabled={Boolean(busy || !importText.trim())} type="button" onClick={() => void importTranscript()}><Upload size={14} aria-hidden="true" /> Importer dans cette session</button><span className={styles.transcriptHelp}>Réimportez une correction avec la même source et les mêmes identifiants de segments.</span></div></details></section> : null;
  const meetilyMode = meetily?.backend === "community_local" ? "Fichiers locaux Meetily Community" : meetily?.backend === "pro_automation" ? "Automation API Meetily Pro" : "Source Meetily à détecter";
  const captureControlsAvailable = meetily?.connection === "connected" && meetily.backend !== "community_local";
  const captureState = meetily?.backend === "community_local" || meetily?.connection !== "connected" ? "unknown" : meetily.recording.state;
  const meetilyPanel = session ? <section className={styles.toolSection}>
    <h2>Source Meetily existante</h2>
    <div className={styles.actions}><button className={styles.primary} type="button" disabled={connectingMeetily} onClick={() => void connectLocalMeetily()}>{connectingMeetily ? <LoaderCircle size={14} className={styles.busy} aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />} Connecter Meetily sur ce PC</button></div>
    <p className={styles.muted}>Le connecteur lit les fichiers locaux de Meetily Community ou utilise l’Automation API Meetily Pro 1.11.0 ou ultérieur. La connexion ne démarre aucun enregistrement.</p>
    {meetilySetupMessage ? <p className={styles.connectionState} role="status">{meetilySetupMessage}</p> : null}
    <details className={styles.details} data-testid="call-meetily-advanced"><summary>Connexion avancée</summary>
    <div className={styles.connectGrid}><label>Connecteur local<input value={bridgeUrl} onChange={event => setBridgeUrl(event.target.value)} /></label><label>Jeton local · conservé en mémoire uniquement<input type="password" value={bridgeToken} onChange={event => setBridgeToken(event.target.value)} autoComplete="off" /></label></div>
    <div className={styles.actions}><button className={styles.secondary} type="button" disabled={connectingMeetily || !bridgeToken.trim()} onClick={() => void connect()}><RefreshCw size={14} aria-hidden="true" /> Vérifier la connexion</button></div>
    </details>
    <p className={styles.connectionState} data-testid="call-connection-status">{connectionLabel}</p><p className={styles.connectionState} data-testid="meetily-source-mode">{meetilyMode}{meetily?.version ? ` · Version ${meetily.version}` : ""}</p>
    <p className={styles.connectionState}>{meetily?.message || "Connecteur local non configuré. Connectez ce PC ou importez une transcription."}</p>
    <p className={styles.connectionState}><span className={`${styles.dot} ${recordingObserved ? styles.recording : captureState === "unknown" ? styles.unknown : ""}`} />Capture audio : {captureState === "unknown" ? "état inconnu" : captureState}{captureState !== "unknown" && meetily?.recording.observedAt ? ` · observé ${when(meetily.recording.observedAt)}` : ""}. Session CRM : {session.status === "active" ? "ouverte" : session.status === "closed" ? "clôturée" : "préparée"}.</p>
    {meetily?.backend === "community_local" ? <p className={styles.muted}>La capture se pilote dans l’application Meetily. La lecture des fichiers locaux ne permet pas de connaître l’état du microphone.</p> : null}
    {meetily?.capabilities.meetings ? <>
      <div className={styles.inlineFields}><label>Réunion à rattacher explicitement<select value={meetingId} onChange={event => setMeetingId(event.target.value)}><option value="">Sélectionner une réunion</option>{meetings.map((meeting, index) => <option key={meeting.id} value={meeting.id}>{meeting.title || `Réunion ${index + 1}`}{meeting.created_at || meeting.updated_at ? ` · ${when(meeting.created_at || meeting.updated_at || null)}` : ""}</option>)}</select></label><button type="button" className={styles.secondary} disabled={!meetingId || Boolean(busy) || bindingMeetily || ["requesting", "recording", "paused", "saving"].includes(localCaptureState) || transcriptionProgress?.state === "finishing"} onClick={() => void bindMeeting()}>Rattacher cette réunion</button><button type="button" className={styles.secondary} disabled={!session.meetily} onClick={() => void syncMeetily()}>Réconcilier maintenant</button></div>
      <details className={styles.details}><summary>Détails du rattachement</summary><p>Session CRM : {session.id}. Réunion liée : {session.meetily?.meetingId || "Aucune"}. Sélection en cours : {meetingId || "Aucune"}.</p></details>
      <button type="button" className={styles.secondary} data-testid="meetily-refresh-meetings" onClick={() => void refreshMeetilyMeetings()}><RefreshCw size={13} aria-hidden="true" /> Actualiser les réunions</button>
      {!meetings.length ? <p className={styles.muted}>Aucune réunion disponible dans la source sélectionnée.</p> : null}
    </> : null}
    <div className={styles.actions}>{captureControlsAvailable ? <>{meetily.capabilities.start ? <button type="button" className={styles.secondary} disabled={closed} onClick={() => void controlRecording("start")}>Démarrer l’enregistrement</button> : null}{meetily.capabilities.pause ? <button type="button" className={styles.secondary} disabled={!session.meetily} onClick={() => void controlRecording("pause")}>Pause</button> : null}{meetily.capabilities.resume ? <button type="button" className={styles.secondary} disabled={!session.meetily} onClick={() => void controlRecording("resume")}>Reprendre</button> : null}{meetily.capabilities.stop ? <button type="button" className={styles.danger} disabled={!session.meetily} onClick={() => void controlRecording("stop")}>Arrêter l’enregistrement</button> : null}</> : null}</div>
    <p className={styles.transcriptHelp}>La capture, la transcription et le résumé ont des états distincts. La liaison vise la réunion choisie ; aucune réunion récente n’est sélectionnée automatiquement. Le texte est synchronisé avec le CRM, sans transfert d’audio.</p>
  </section> : <p>Préparez un appel pour rattacher une réunion Meetily. La connexion ne lance aucun enregistrement.</p>;

  const playbookPanel = <section className={styles.toolSection}><h2>Playbooks de conversation</h2><p><a className={styles.secondary} href="/prospects/studio?channel=cold_call">Assembler un script depuis mes documents</a></p><p className={styles.muted}>Chaque appel conserve sa version du playbook. Les changements ci-dessous s’appliquent aux nouvelles sessions.</p><label>Version courante à éditer<select value={editor?.id || ""} onChange={event => setEditor(structuredClone(playbooks.find(item => item.id === event.target.value) || null))}><option value="">Choisir un playbook</option>{playbooks.map(item => <option value={item.id} key={item.id}>{item.name} · v{item.version}</option>)}</select></label>{editor ? <><div className={styles.fields}><label>Nom<input value={editor.name} onChange={event => setEditor({ ...editor, name: event.target.value })} /></label><label>Persona<input value={editor.persona} onChange={event => setEditor({ ...editor, persona: event.target.value })} /></label><label className={styles.full}>Objectif<input value={editor.objective} onChange={event => setEditor({ ...editor, objective: event.target.value })} /></label></div>{editor.scenarios.map((item, index) => { const update = (values: Partial<typeof item>) => setEditor({ ...editor, scenarios: editor.scenarios.map((scenario, at) => at === index ? { ...scenario, ...values } : scenario) }); return <details key={item.id} className={styles.editorScenario}><summary>{item.name}</summary><div className={styles.fields}><label>Nom du scénario<input value={item.name} onChange={event => update({ name: event.target.value })} /></label><label>Étape<input value={item.stage} onChange={event => update({ stage: event.target.value })} /></label><label className={styles.full}>Conditions de déclenchement<input value={item.conditions} onChange={event => update({ conditions: event.target.value })} /></label><label className={styles.full}>Formulation<textarea value={item.phrase} onChange={event => update({ phrase: event.target.value })} /></label><label className={styles.full}>Question complémentaire<input value={item.question} onChange={event => update({ question: event.target.value })} /></label><label>Informations à recueillir · une par ligne<textarea value={item.collect.join("\n")} onChange={event => update({ collect: lines(event.target.value) })} /></label><label>Transitions · identifiants séparés par des virgules<input value={item.transitions.join(", ")} onChange={event => update({ transitions: event.target.value.split(",").map(value => value.trim()) })} /><small>Identifiant de ce scénario : {item.id}</small></label><label>Résultats possibles · un par ligne<textarea value={item.outcomes.join("\n")} onChange={event => update({ outcomes: lines(event.target.value) })} /></label><label>Preuves et références autorisées · une par ligne<textarea value={item.evidence.join("\n")} onChange={event => update({ evidence: lines(event.target.value) })} /></label></div></details>; })}<button type="button" className={styles.primary} disabled={Boolean(busy)} onClick={() => void savePlaybook()}><Save size={14} aria-hidden="true" /> Enregistrer une nouvelle version</button></> : null}</section>;

  const reviewPanel = session && drafts ? <section className={styles.card}><div className={styles.sectionHeading}><h2>{closed ? "Compte rendu de l’appel" : "Clôture · valider avant d’enrichir le CRM"}</h2><button className={styles.secondary} type="button" disabled={disabled || aiBusy} onClick={() => void runAI("review", ai?.configured ? "ai" : "rules")}><FileText size={14} aria-hidden="true" /> Préparer le compte rendu</button></div><p className={styles.muted}>{summaryState} Une nouvelle génération conserve vos corrections manuelles.</p><div className={styles.fields}><label>Résultat de l’appel<select disabled={editingLocked} value={drafts.review.outcome} onChange={event => setReview({ outcome: event.target.value as CallReview["outcome"] })}>{Object.entries(outcomes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><label>Rappel éventuel<input disabled={editingLocked} type="datetime-local" value={localTime(drafts.review.callbackAt)} onChange={event => setReview({ callbackAt: event.target.value ? new Date(event.target.value).toISOString() : null })} /></label><label className={styles.full}>Résumé<textarea disabled={editingLocked} value={drafts.review.summary} onChange={event => setReview({ summary: event.target.value })} /></label><label>Informations apprises<textarea disabled={editingLocked} value={drafts.review.learned} onChange={event => setReview({ learned: event.target.value })} /></label><label>Points restant à confirmer<textarea disabled={editingLocked} value={drafts.review.toConfirm} onChange={event => setReview({ toConfirm: event.target.value })} /></label><label className={styles.full}>Prochaine action<input disabled={editingLocked} value={drafts.review.nextAction} onChange={event => setReview({ nextAction: event.target.value })} /></label></div><h3>Modifications proposées pour le CRM</h3><p className={styles.muted}>Cochez uniquement les informations validées. Les éléments de processus sont enregistrés avec le compte rendu et leurs références ; les coordonnées et la fonction mettent à jour le contact.</p><div className={styles.reviewList}>{drafts.review.proposals.length ? drafts.review.proposals.map(item => <div className={styles.proposal} key={item.id}><label className={styles.check}><input type="checkbox" disabled={editingLocked || !item.sourceSegmentIds.length} checked={item.accepted} onChange={event => setReview({ proposals: drafts.review.proposals.map(proposal => proposal.id === item.id ? { ...proposal, accepted: event.target.checked } : proposal) })} /><span><strong>{proposalLabels[item.field]}</strong> · {item.value}</span></label><p>{item.sourceSegmentIds.map(id => <a href={`#call-segment-${encodeURIComponent(id)}`} key={id} onClick={() => openTools("transcript")}>Voir l’extrait source</a>)}</p>{!item.sourceSegmentIds.length ? <p className={styles.muted}>Sans preuve : information à confirmer.</p> : null}</div>) : <p className={styles.muted}>Aucune modification proposée. Vous pouvez clôturer avec un compte rendu manuel.</p>}</div><label>Brouillon d’e-mail de suivi<textarea disabled={editingLocked} value={drafts.review.followUpDraft} onChange={event => setReview({ followUpDraft: event.target.value })} placeholder="Brouillon facultatif, aucun envoi automatique." /></label>{drafts.review.outcome === "do_not_contact" ? <p className={styles.hypothesis}>La clôture enregistrera la demande de ne plus être contacté et empêchera une nouvelle session pour ce contact.</p> : null}{closed ? <p className={styles.notice}>Clôturé le {when(session.closedAt)} · Activité CRM {session.activityId || "enregistrée"}. Le suivi et le brouillon sont conservés ; aucun message ni invitation externe n’a été envoyé.</p> : <div className={styles.actions}><button type="button" className={styles.primary} disabled={Boolean(busy)} onClick={() => void closeCall()}>Valider et clôturer l’appel</button><button type="button" className={styles.secondary} onClick={() => void flush().catch(() => {})}><Save size={14} aria-hidden="true" /> Enregistrer le brouillon</button></div>}</section> : null;


  const localCaptureLabels: Partial<Record<LocalCallCaptureState, string>> = { requesting: "Autorisation audio en attente", recording: "Enregistrement audio en cours", paused: "Enregistrement audio en pause", saving: "Sauvegarde de l’audio en cours", error: "Enregistrement audio interrompu" };
  const saveLabel = saveState.startsWith("Modifications sauvegardées") ? dirty ? "Modifications en attente…" : "Modifications sauvegardées" : saveState.startsWith("Sauvegarde interrompue") ? "Sauvegarde interrompue" : saveState;
  const captureLabel = localCaptureLabels[localCaptureState] || (localAudioCount ? "Audio sauvegardé" : "Prêt à enregistrer");
  const transcriptLabel = /interrompu/i.test(syncState) ? "Synchronisation interrompue" : !session?.segments.length ? session?.meetily ? "En attente du texte Meetily" : "Aucun texte disponible" : session.meetily && meetily?.connection !== "connected" ? `${session.segments.length} segments conservés · hors connexion` : transcriptSyncAt ? `Synchronisée ${new Date(transcriptSyncAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })} · ${session.segments.length} segments` : `${session.segments.length} segments sauvegardés`;
  const assistantLabel = aiBusy ? "Suggestion en cours…" : session?.pinnedPhrase ? "En pause · phrase épinglée" : !autoSuggest ? "Sélection manuelle" : session?.status !== "active" ? "Assistance manuelle disponible" : latestTranscript ? "À partir du dernier extrait" : "En attente de transcription";
  const navigate = async (next: WorkspaceView, focusTab = false) => {
    const epoch = ++navigationEpoch.current;
    const intendedSessionId = sessionRef.current?.id;
    const stillCurrent = () => mounted.current && navigationEpoch.current === epoch && sessionRef.current?.id === intendedSessionId;
    try {
      if (dirtyFields.current.size) await flush();
      if (!stillCurrent()) return;
      if (dirtyFields.current.size) {
        setError("La saisie a changé pendant la sauvegarde. Sauvegardez les modifications avant de changer d’espace.");
        return;
      }
      if (next === "live" && sessionRef.current?.status === "preparing") await patch({ status: "active" });
      if (!stillCurrent()) return;
      setView(next);
      if (focusTab) window.requestAnimationFrame(() => { if (stillCurrent()) document.getElementById(`call-tab-${next}`)?.focus(); });
    } catch { /* Keep the current panel and its unsaved edits on screen. */ }
  };
  const deleteSession = async () => {
    const current = sessionRef.current;
    if (!current) return;
    if (!deleteArmed) { setDeleteArmed(true); return; }
    try {
      await prepareSessionChange();
      await enqueue(async () => {
        const remove = async () => {
          const audio = await listLocalCallRecordings(current.id);
          if (audio.some(item => item.byteLength || item.status === "recording" || item.status === "paused")) throw new Error("Téléchargez et supprimez les audios locaux de cet appel avant de supprimer sa session.");
          await api(`${endpoint}/${current.id}`, "DELETE");
          window.location.assign(`/prospects/appels?prospectId=${encodeURIComponent(current.prospectId)}&contactId=${encodeURIComponent(current.contactId)}`);
        };
        if (navigator.locks) await navigator.locks.request(LOCAL_CALL_AUDIO_CAPTURE_LOCK, { ifAvailable: true }, async lock => {
          if (!lock) throw new Error("Un autre onglet utilise l’enregistreur. Arrêtez et sauvegardez sa capture avant de supprimer une session.");
          await remove();
        });
        else await remove();
      });
    } catch { setDeleteArmed(false); }
  };
  const contextPanel = <>

          <section className={styles.toolSection}><h2>Contact</h2><strong>{contact?.name || "À sélectionner"}</strong><p>{title} · {contact?.verifiedTitle || contact?.inputTitle || "Fonction à vérifier"}</p>{contact?.phone ? <p>{contact.phone}</p> : null}{contact?.email ? <p>{contact.email}</p> : null}</section>
          {prospect?.research.businessSummary ? <section className={styles.toolSection}><h2>Synthèse du dossier CRM · à relire</h2><p className={styles.sourceText}>{prospect.research.businessSummary}</p></section> : null}
          {drafts ? <><section className={styles.toolSection}><h2>Faits et sources</h2>{drafts.preparation.facts.length ? <ul className={styles.facts}>{drafts.preparation.facts.map((fact, index) => <li key={index}>{fact.text}<small>{fact.source}</small></li>)}</ul> : <p>Aucun fait vérifié disponible.</p>}</section><section className={styles.toolSection}><h2>Hypothèses à vérifier</h2><ul>{drafts.preparation.hypotheses.filter(Boolean).map((value, index) => <li key={index}>{value}</li>)}</ul><p>Ces hypothèses ne constituent pas des difficultés confirmées chez votre interlocuteur.</p></section><section className={styles.toolSection}><h2>Éléments de crédibilité</h2><ul>{[...new Set(session?.playbook.scenarios.flatMap(item => item.evidence))].map(value => <li key={value}>{value}</li>)}</ul></section></> : null}
          <section className={styles.toolSection}><h2>Historique récent</h2>{recent.length ? recent.map(item => <article key={item.id}><small>{when(item.occurredAt)}</small><p>{item.subject || item.body.slice(0, 500)}</p></article>) : <p>Aucun échange enregistré.</p>}</section>
          {sessions.length ? <section className={styles.toolSection}><h2>Sessions de ce compte</h2>{sessions.map(item => <button key={item.id} className={styles.historySession} type="button" onClick={() => void openSession(item.id)}>{prospect?.contacts.find(person => person.id === item.contactId)?.name || "Contact"}<span>{when(item.createdAt)} · {item.status === "closed" ? "Clôturé" : "À poursuivre"}</span></button>)}</section> : null}
          {session ? <section className={styles.toolSection}><h2>Conservation et suppression</h2><p>Échéance cible : {when(session.retentionUntil)}. La purge administrative reste explicite. La suppression conserve l’activité commerciale et l’opposition au contact. Les audios du navigateur se téléchargent et se suppriment dans Audio & transcription avant la suppression de la session. L’original Meetily reste géré séparément dans Meetily.</p><button type="button" className={styles.danger} onClick={() => { if (["requesting", "recording", "paused", "saving"].includes(localCaptureRef.current) || localAudioCount) { setDeleteArmed(false); setError("Avant de supprimer la session, arrêtez la capture puis téléchargez et supprimez ses audios locaux dans Audio & transcription."); void navigate("transcript"); return; } void deleteSession(); }}><Trash2 size={13} aria-hidden="true" />{deleteArmed ? "Confirmer la suppression" : "Supprimer la session"}</button>{deleteArmed ? <button type="button" className={styles.secondary} onClick={() => setDeleteArmed(false)}>Annuler</button> : null}</section> : null}

  </>;

  return <div className={styles.workspace} data-testid="call-workspace" data-view={view}>
    <div className={styles.workspaceChrome}>
      <header className={styles.header}>
        <div className={styles.identityGroup}>
          <a className={styles.backLink} href="/prospects" aria-label="Retour au CRM"><ArrowLeft size={17} aria-hidden="true" /></a>
          <div className={styles.avatar} aria-hidden="true">{(contact?.name || title).split(/\s+/).slice(0, 2).map(part => part[0]).join("")}</div>
          <div className={styles.callIdentity}>
            <div className={styles.eyebrow}>Caraaios · Espace d’appel</div>
            <h1>{contact?.name || title}</h1>
            {prospect ? <p title={`${title} · ${contact?.verifiedTitle || contact?.inputTitle || "Fonction à vérifier"}`}>{title}<span> · {contact?.verifiedTitle || contact?.inputTitle || "Fonction à vérifier"}</span></p> : <p>File d’appels et préparations commerciales</p>}
          </div>
        </div>
        <div className={styles.headerActions}>
          {contact?.phone ? <a className={styles.phoneChip} href={`tel:${contact.phone.replace(/[^+\d*#;,]/g, "")}`}><Phone size={14} aria-hidden="true" />{contact.phone}</a> : null}
          {session?.startedAt ? <span className={styles.sessionClock} title="Durée depuis l’ouverture du script">Script ouvert · {durationLabel}</span> : null}
          {session ? <div className={styles.sessionSignals}><span className={styles.playbookName}>{session.playbook.name} · v{session.playbook.version}</span><span className={styles.saveIndicator} role="status" aria-label="Sauvegarde des modifications" data-testid="call-save-status">{saveLabel}</span></div> : null}
        </div>
      </header>
      <nav className={styles.sessionBar} aria-label="Navigation de l’appel">
        <div className={styles.spaceTabs} role="tablist" aria-label="Espaces de l’appel">
          {callSpaces.map(([value, label], index) => <button key={value} id={`call-tab-${value}`} data-testid={`call-tab-${value}`} type="button" role="tab" aria-selected={view === value} aria-controls={`call-panel-${value}`} tabIndex={view === value ? 0 : -1} disabled={loading || (!session && ["live", "transcript", "review"].includes(value))} className={`${styles.tab} ${index >= 4 ? styles.resourceTab : ""} ${index === 4 ? styles.firstResource : ""} ${view === value ? styles.currentTab : ""}`} onClick={() => void navigate(value)} onKeyDown={event => {
            const enabled = callSpaces.filter(([key]) => session || !["live", "transcript", "review"].includes(key));
            const at = enabled.findIndex(([key]) => key === value);
            const next = event.key === "ArrowRight" ? enabled[(at + 1) % enabled.length] : event.key === "ArrowLeft" ? enabled[(at + enabled.length - 1) % enabled.length] : event.key === "Home" ? enabled[0] : event.key === "End" ? enabled.at(-1) : null;
            if (next) { event.preventDefault(); void navigate(next[0], true); }
          }}>{label}</button>)}
        </div>
      </nav>
      <section className={styles.statusStrip} data-testid="call-status-strip" aria-label="États de l’appel">
        <div className={styles.statusCell} data-testid="call-status-capture"><div data-testid="call-recording-status" role="status" aria-live="polite" aria-atomic="true" aria-label="État de l’enregistrement audio"><span className={styles.statusLabel}>Audio CRM</span><strong><span className={`${styles.dot} ${localCaptureState === "recording" ? styles.recording : ""}`} aria-hidden="true" />{captureLabel}</strong></div></div>
        <div className={styles.statusCell} data-testid="call-status-transcript"><div data-testid="call-transcript-status" title={session?.meetily ? syncState : localTranscription?.message}><span className={styles.statusLabel}>Transcription</span><strong data-testid="call-live-transcription-status" data-state={transcriptionProgress?.state || (session?.meetily ? "meetily" : localTranscription?.available ? "ready" : "unavailable")}>{session?.meetily ? transcriptLabel : transcriptionProgress?.message || (localTranscription === null ? "Connexion au moteur local…" : localTranscription.available ? "Prête · sur ce PC" : "Indisponible · audio seul")}</strong></div></div>
        <div className={styles.statusCell} data-testid="call-status-assistant"><div data-testid="call-assistant-status"><span className={styles.statusLabel}>Assistant</span><strong>{assistantLabel}</strong><small>Règles locales · IA {ai?.configured ? "disponible" : "désactivée"}</small></div></div>
        <div className={styles.statusActions}>{localCaptureState === "recording" || localCaptureState === "paused" ? <button type="button" className={styles.danger} data-testid="call-recording-stop" onClick={() => audioControl.current?.stop()}>Terminer l’enregistrement audio</button> : <button type="button" className={styles.primary} data-testid="call-recording-start" disabled={loading || !session || Boolean(closed) || bindingMeetily || ["requesting", "saving"].includes(localCaptureState) || transcriptionProgress?.state === "finishing" || (!session.meetily && localTranscription === null)} onClick={() => { if (bindingMeetilyRef.current) return; audioControl.current?.start(); if (sessionRef.current?.status === "preparing") void navigate("live"); }}>{localCaptureState === "requesting" ? "Autorisation en attente…" : localCaptureState === "saving" || transcriptionProgress?.state === "finishing" ? "Finalisation de l’audio…" : !session?.meetily && localTranscription?.available ? "Démarrer l’audio et la transcription" : "Démarrer l’enregistrement audio"}</button>}</div>
      </section>
    </div>
    {error ? <div className={styles.error} role="alert"><CircleAlert size={15} aria-hidden="true" /><span>{error}</span><button type="button" onClick={() => setError("")} aria-label="Masquer l’erreur"><X size={14} aria-hidden="true" /></button></div> : null}
    {notice && !live ? <p className={styles.notice} role="status">{notice}</p> : null}

    <section className={styles.spacePanel} role="tabpanel" tabIndex={0} id={`call-panel-${view}`} data-testid={`call-panel-${view}`} aria-labelledby={`call-tab-${view}`}>
      {session ? <ColdCallAudioRecorder key={session.id} sessionId={session.id} contactLabel={`${contact?.name || "Contact"} — ${title}`} visible={view === "transcript"} closed={Boolean(closed)} stopRequest={localStopRequest} controlRef={audioControl} onStateChange={updateLocalCapture} onSavedRecordingsChange={setLocalAudioCount} onRecordingStarted={startLiveTranscription} onAudioBatch={!session.meetily && localTranscription?.available ? transcribeAudioBatch : undefined} onRecordingFinished={finishLiveTranscription} onTranscriptionError={(message, recordingId) => { const current = liveTranscription.current; if (current && current.recordingId === recordingId) current.queue.interrupt(message); setTranscriptionProgress({ state: "error", pending: 0, message }); }} onNeedsAttention={() => { void navigate("transcript"); }} /> : null}
      {loading ? <div className={styles.loading}><LoaderCircle size={20} className={styles.busy} aria-hidden="true" /> Chargement de l’appel…</div>
        : view === "queue" ? <main className={styles.queueHome}><ColdCallQueue onOpenSession={openSession} beforeLaunch={prepareSessionChange} activeSessionId={session?.id} prospectId={prospect?.id} contactId={contact?.id} /></main>
        : view === "transcript" ? <main className={styles.pageContent}>{transcriptionProgress?.state === "error" ? <p className={styles.error} role="status">{transcriptionProgress.message}{liveTranscription.current?.queue.canRetry ? <button type="button" className={styles.secondary} data-testid="call-transcription-retry" onClick={() => { void liveTranscription.current?.queue.retry().catch(() => {}); }}>Reprendre la transcription</button> : null}</p> : null}{transcriptPanel || <section className={styles.card}><h2>Audio & transcription</h2><p>Préparez un appel pour rattacher l’audio et le texte à son contact.</p></section>}<details className={styles.details} data-testid="call-meetily-section"><summary><SlidersHorizontal size={14} aria-hidden="true" /> Réglages de transcription</summary><p>{session?.meetily ? "Cette session conserve sa réunion Meetily liée. Aucun deuxième moteur ne retranscrit l’audio du CRM." : localTranscription?.message || "Vérification du moteur local…"}</p>{meetilyPanel}<details className={styles.details}><summary>Configuration IA</summary><p>{ai?.message || "Configuration indisponible."}</p></details></details></main>
        : view === "playbook" ? <main className={styles.pageContent}>{playbookPanel}</main>
        : view === "context" ? <main className={`${styles.pageContent} ${styles.contextContent}`}>{prospect ? contextPanel : <section className={styles.card}><h2>Contexte du contact</h2><p>Choisissez un contact depuis la file d’appels ou sa fiche CRM pour afficher son dossier.</p><button type="button" className={styles.primary} onClick={() => void navigate("queue")}>Choisir un contact</button></section>}</main>
        : !prospect ? <main className={styles.queueHome}><ColdCallQueue onOpenSession={openSession} beforeLaunch={prepareSessionChange} /></main>
        : live && session && drafts ? <main className={styles.liveFocus} data-testid="call-live-focus">
        <ColdCallDecisionTree session={session} scenarioId={scenarioId} phrase={phrase} question={question} locked={editingLocked}
          onSelect={id => void selectScenario(id)} onPrevious={() => void selectScenario()} onRewind={index => void rewindScenario(index)}
          onPin={() => { choiceEpoch.current++; setSuggestion(null); void patch(session.pinnedPhrase !== null ? { pinnedPhrase: null, pinnedQuestion: null } : { pinnedPhrase: phrase, pinnedQuestion: question }).catch(() => {}); }}
          onQuestionAsked={question => void patch({ askedQuestions: [...session.askedQuestions, question] }).catch(() => {})}
          onReview={() => void navigate("review")}
          suggestion={freshSuggestion} aiBusy={aiBusy} autoSuggest={autoSuggest} onAutoSuggestChange={setAutoSuggest}
          onRequestSuggestion={mode => void runAI("suggest", mode)} aiConfigured={Boolean(ai?.configured)} onReadSuggestion={readSuggestion}
          latestTranscript={latestTranscript}
          notesSlot={<div className={styles.quickNotes} data-testid="call-live-notes">
            <div className={styles.notesHeading}><label htmlFor="live-call-notes">Notes rapides</label><span role="status" aria-label="Sauvegarde des notes">{saveState}</span><button type="button" disabled={Boolean(busy) || editingLocked} onClick={() => void flush().catch(() => {})} aria-label="Sauvegarder les notes"><Save size={13} aria-hidden="true" /></button></div>
            <textarea id="live-call-notes" aria-label="Notes libres" disabled={editingLocked} value={drafts.notes} onChange={event => changeDraft("notes", event.target.value)} placeholder="Un nom, un besoin exprimé, un rappel…" />
          </div>} />

        </main>
        : <main className={styles.preparation}>

        {!session ? <section className={styles.entryCard}>
          <div className={styles.eyebrow}>Préparation</div><h2>Préparer l’appel</h2><p>Sélection du contact et du playbook de la session.</p>
          <div className={styles.inlineFields}><label>Contact à appeler<select value={contactId} onChange={event => setContactId(event.target.value)}><option value="">Sélectionner un contact</option>{prospect.contacts.map(person => <option key={person.id} value={person.id}>{person.name}{person.inputTitle ? ` · ${person.inputTitle}` : ""}</option>)}</select></label><label>Playbook<select value={playbookId} onChange={event => setPlaybookId(event.target.value)}>{playbooks.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.version}</option>)}</select></label></div>
          <button type="button" className={styles.primary} disabled={Boolean(busy || !contactId)} onClick={() => void createSession()}><Phone size={15} aria-hidden="true" /> Créer la session d’appel</button>
          {!prospect.contacts.length ? <p>Rattachez d’abord un contact dans la fiche CRM.</p> : null}
        </section> : view === "review" ? <>{reviewPanel}{closed ? <section className={styles.nextCall}><h2>Prochain appel</h2><button className={styles.primary} type="button" onClick={() => openTools("queue")}>Choisir le prochain contact</button><button className={styles.secondary} type="button" onClick={() => void createSession()}>Préparer un nouvel appel de ce contact</button></section> : null}</>
          : drafts ? <>
            <section className={styles.briefHero}>
              <div className={styles.briefTop}><span className={styles.eyebrow}>Préparation de l’appel</span><button className={styles.secondary} type="button" disabled={disabled || aiBusy || !ai?.configured} onClick={() => void runAI("prepare")}><Sparkles size={14} aria-hidden="true" /> Affiner avec l’IA</button></div>
              <h2>{drafts.preparation.objective || "Vérifier la pertinence d’un échange"}</h2>
              <div className={styles.openingPreview}><span>Accroche proposée</span><blockquote>{drafts.preparation.opening}</blockquote></div>
              <div className={styles.briefColumns}><div><h3>Questions prioritaires</h3><ol>{drafts.preparation.questions.filter(Boolean).slice(0, 3).map((question, index) => <li key={index}>{question}</li>)}</ol></div><aside><h3>Prochaine étape</h3><p>{drafts.preparation.nextStep}</p>{recent[0] ? <><h3>Dernière activité</h3><p>{recent[0].subject || recent[0].body.slice(0, 180)}<small>{when(recent[0].occurredAt)}</small></p></> : null}</aside></div>
              <div className={styles.startCall}><button className={styles.primary} type="button" disabled={Boolean(busy) || closed} onClick={() => { setNotice(""); void navigate("live"); }}><Play size={16} aria-hidden="true" /> Ouvrir le mode Appel</button><span>Le script s’ouvre. L’enregistrement se démarre séparément.</span></div>
            </section>
            <details className={styles.prepEditor}><summary>Ajuster la préparation</summary><section className={styles.card}><div className={styles.sectionHeading}><h2>Paramètres de préparation</h2><button className={styles.secondary} type="button" disabled={disabled || aiBusy || !ai?.configured} onClick={() => void runAI("prepare")}><Sparkles size={14} aria-hidden="true" /> Préparer avec l’IA</button></div><p className={styles.muted}>{ai?.message || "Vérification de la configuration IA…"}</p><div className={styles.fields}><label className={styles.full}>Objectif commercial<input disabled={editingLocked} value={drafts.preparation.objective} onChange={event => setPreparation({ objective: event.target.value })} /></label><label className={styles.full}>Accroche proposée<textarea disabled={editingLocked} value={drafts.preparation.opening} onChange={event => setPreparation({ opening: event.target.value })} /></label><label>Questions prioritaires · une par ligne<textarea disabled={editingLocked} value={drafts.preparation.questions.join("\n")} onChange={event => setPreparation({ questions: lines(event.target.value) })} /></label><label>Informations manquantes à vérifier · une par ligne<textarea disabled={editingLocked} value={drafts.preparation.missing.join("\n")} onChange={event => setPreparation({ missing: lines(event.target.value) })} /></label><label className={styles.full}>Prochaine étape recherchée<input disabled={editingLocked} value={drafts.preparation.nextStep} onChange={event => setPreparation({ nextStep: event.target.value })} /></label></div></section><label>Hypothèses commerciales · une par ligne<textarea value={drafts.preparation.hypotheses.join("\n")} onChange={event => setPreparation({ hypotheses: lines(event.target.value) })} /></label><button className={styles.secondary} type="button" onClick={() => void flush().catch(() => {})}><Save size={14} aria-hidden="true" /> Enregistrer la préparation</button></details>
            <div className={styles.briefFoot}><button type="button" onClick={() => openTools("context")}>Consulter les faits, hypothèses et sources</button><button type="button" onClick={() => openTools("playbook")}>Voir les scénarios du playbook</button><button type="button" onClick={() => openTools("transcript")}>Configurer la transcription</button></div>
          </> : null}

        </main>}
    </section>
  </div>;
}
