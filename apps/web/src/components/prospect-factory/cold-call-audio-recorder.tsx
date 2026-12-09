"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Download, Pause, Play, Trash2 } from "lucide-react";
import { appendLocalCallAudioChunk, createLocalCallRecording, deleteLocalCallRecording, listLocalCallRecordings, LOCAL_CALL_AUDIO_CAPTURE_LOCK, markLocalCallRecordingsInterrupted, readLocalCallAudio, updateLocalCallRecording, type AudioRecording } from "@/lib/cold-call-audio-store";
import styles from "./cold-call-audio-recorder.module.css";
import { createColdCallPcmCapture, type ColdCallPcmBatch, type ColdCallPcmCapture } from "@/lib/cold-call-pcm-capture";

export type LocalCallCaptureState = "idle" | "requesting" | "recording" | "paused" | "saving" | "error";
export type ColdCallAudioRecorderHandle = { start: () => void; stop: () => void };
type CallAudioMode = AudioRecording["source"] | "phone_link";
const captureLock = LOCAL_CALL_AUDIO_CAPTURE_LOCK;
const sourcePreference = "caraaios-call-audio-source";
const labels: Record<LocalCallCaptureState, string> = { idle: "Capture audio inactive", requesting: "Autorisation audio en attente…", recording: "Enregistrement audio en cours", paused: "Enregistrement audio en pause", saving: "Sauvegarde de l’audio…", error: "Enregistrement audio interrompu" };
const bytes = (size: number) => size < 1024 * 1024 ? `${Math.ceil(size / 1024)} Ko` : `${(size / 1024 / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo`;

async function acquireCaptureLock(): Promise<() => void> {
  if (!navigator.locks) throw new Error("Utilisez une version récente de Chrome ou Edge pour enregistrer sur ce poste.");
  return new Promise((resolve, reject) => {
    void navigator.locks.request(captureLock, { ifAvailable: true }, async lock => {
      if (!lock) { reject(new Error("Un autre onglet du CRM utilise déjà l’enregistreur. Arrêtez-le avant de commencer cet appel.")); return; }
      await new Promise<void>(release => resolve(release));
    }).catch(reject);
  });
}

function audioError(caught: unknown) {
  const name = caught instanceof Error ? caught.name : "";
  if (name === "NotAllowedError") return "Autorisation refusée ou partage annulé. Autorisez le microphone et, pour les deux voix, partagez aussi l’audio de l’appel.";
  if (name === "NotFoundError") return "Aucun microphone disponible. Branchez ou sélectionnez un microphone dans les réglages du navigateur.";
  if (name === "NotReadableError") return "Le périphérique audio ne peut pas être ouvert. Vérifiez son utilisation par une autre application.";
  return caught instanceof Error ? caught.message : "L’enregistrement n’a pas abouti. Vérifiez les sources audio et réessayez.";
}

function LocalAudioItem({ item, onDelete }: { item: AudioRecording; onDelete: () => Promise<void> }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    let canceled = false, objectUrl = "";
    if (item.byteLength) void readLocalCallAudio(item.id).then(blob => { if (!canceled) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); } }).catch(caught => { if (!canceled) setError(audioError(caught)); });
    return () => { canceled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [item.id, item.byteLength]);
  const extension = item.mimeType.includes("mp4") ? "m4a" : item.mimeType.includes("ogg") ? "ogg" : "webm";
  const filename = `caraaios-${item.contactLabel.replace(/[^\p{L}\p{N}-]+/gu, "-").slice(0, 55)}-${item.createdAt.slice(0, 10)}-${item.id.slice(0, 8)}.${extension}`;
  return <article className={styles.audioItem} data-testid="call-local-audio-item" data-recording-id={item.id} data-session-id={item.sessionId} data-bytes={item.byteLength} data-source={item.source}>
    <div className={styles.itemHeading}><strong>{new Date(item.createdAt).toLocaleString("fr-FR")}</strong><span>{bytes(item.byteLength)} · {item.source === "microphone" ? "Microphone" : "Microphone et audio partagé"} · {item.status === "complete" ? "Terminé" : "Capture interrompue"}</span></div>
    {url ? <audio controls preload="metadata" src={url} aria-label="Écouter l’enregistrement de cet appel" /> : <p>{item.byteLength ? "Chargement de l’audio local…" : "Aucun fragment audio récupérable."}</p>}
    {item.status !== "complete" ? <p className={styles.help}>Fragments récupérés après une interruption. Écoutez le fichier avant de l’utiliser ; sa fin et sa durée peuvent être incomplètes.</p> : null}
    <div className={styles.actions}>{url ? <a className={styles.secondary} download={filename} href={url}><Download size={14} aria-hidden="true" />Télécharger</a> : null}<button type="button" className={styles.deleteButton} onClick={() => { if (!armed) { setArmed(true); return; } void onDelete().catch(caught => setError(audioError(caught))); }}><Trash2 size={14} aria-hidden="true" />{armed ? "Confirmer la suppression de l’audio" : "Supprimer l’audio local"}</button>{armed ? <button type="button" className={styles.secondary} onClick={() => setArmed(false)}>Annuler</button> : null}</div>
    {error ? <p role="alert">{error}</p> : null}
  </article>;
}

/** Actual browser audio capture, independent of the Meetily edition. Never uploads audio. */
export function ColdCallAudioRecorder({ sessionId, contactLabel, visible, closed, stopRequest = 0, onStateChange, onSavedRecordingsChange, controlRef, onRecordingStarted, onAudioBatch, onRecordingFinished, onTranscriptionError, onNeedsAttention }: { sessionId: string; contactLabel: string; visible: boolean; closed: boolean; stopRequest?: number; onStateChange: (state: LocalCallCaptureState) => void; onSavedRecordingsChange?: (count: number) => void; controlRef?: Ref<ColdCallAudioRecorderHandle>; onRecordingStarted?: (recordingId: string) => void; onAudioBatch?: (recordingId: string, batch: ColdCallPcmBatch) => void; onRecordingFinished?: (recordingId: string) => void; onTranscriptionError?: (message: string, recordingId?: string) => void; onNeedsAttention?: () => void }) {
  const [state, setState] = useState<LocalCallCaptureState>("idle");
  const [source, setSource] = useState<CallAudioMode>("phone_link");
  const [supported, setSupported] = useState<boolean | null>(null);
  const [missingSharedAudio, setMissingSharedAudio] = useState(false);
  const [error, setError] = useState("");
  const [items, setItems] = useState<AudioRecording[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const recorder = useRef<MediaRecorder | null>(null);
  const streams = useRef<MediaStream[]>([]);
  const context = useRef<AudioContext | null>(null);
  const releaseLock = useRef<(() => void) | null>(null);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  const mounted = useRef(true);
  const generation = useRef(0);
  const problem = useRef("");
  const meterTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stateCallback = useRef(onStateChange);
  const savedCallback = useRef(onSavedRecordingsChange);
  const startedAt = useRef(0);
  const recordedMs = useRef(0);
  const stateRef = useRef<LocalCallCaptureState>("idle");
  const lastStopRequest = useRef(stopRequest);
  const pcmCapture = useRef<ColdCallPcmCapture | null>(null);
  const transcriptionCallbacks = useRef({ onRecordingStarted, onAudioBatch, onRecordingFinished, onTranscriptionError });
  useEffect(() => { transcriptionCallbacks.current = { onRecordingStarted, onAudioBatch, onRecordingFinished, onTranscriptionError }; }, [onRecordingStarted, onAudioBatch, onRecordingFinished, onTranscriptionError]);
  const chooseSource = (next: CallAudioMode) => {
    setSource(next); setMissingSharedAudio(false);
    try { localStorage.setItem(sourcePreference, next); } catch { /* The recording still works when preferences cannot be saved. */ }
  };
  useEffect(() => { stateCallback.current = onStateChange; }, [onStateChange]);
  useEffect(() => { savedCallback.current = onSavedRecordingsChange; }, [onSavedRecordingsChange]);
  const transition = useCallback((next: LocalCallCaptureState) => { stateRef.current = next; if (mounted.current) { setState(next); stateCallback.current(next); } }, []);
  const invalidateStart = useCallback(() => { generation.current++; }, []);
  const refresh = useCallback(async () => { const saved = await listLocalCallRecordings(sessionId); if (mounted.current) { setItems(saved); savedCallback.current?.(saved.filter(item => item.byteLength > 0 && !["recording", "paused"].includes(item.status)).length); } }, [sessionId]);
  const clearSources = useCallback(() => {
    for (const stream of streams.current) for (const track of stream.getTracks()) track.stop();
    streams.current = [];
    if (meterTimer.current) clearInterval(meterTimer.current);
    meterTimer.current = null;
    if (context.current) void context.current.close().catch(() => {});
    context.current = null;
    if (mounted.current) setLevels([]);
  }, []);

  useEffect(() => {
    mounted.current = true;
    let canceled = false;
    const recoverTimer = setTimeout(() => void (async () => {
      try { const preferred = localStorage.getItem(sourcePreference); if (preferred === "phone_link" || preferred === "microphone" || preferred === "microphone_and_call") setSource(preferred); } catch { /* Use the visible default when preferences are unavailable. */ }
      setSupported(Boolean(window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === "function" && typeof window.MediaRecorder === "function" && typeof navigator.locks?.request === "function" && typeof indexedDB !== "undefined"));
      await refresh();
      if (canceled) return;
      if (navigator.locks) await navigator.locks.request(captureLock, { ifAvailable: true }, async lock => { if (lock) await markLocalCallRecordingsInterrupted(sessionId); });
      if (!canceled) await refresh();
    })().catch(caught => { if (!canceled) setError(audioError(caught)); }), 0);
    const beforeUnload = (event: BeforeUnloadEvent) => { if (["requesting", "recording", "paused", "saving"].includes(stateRef.current)) event.preventDefault(); };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      canceled = true; mounted.current = false; invalidateStart();
      clearTimeout(recoverTimer);
      window.removeEventListener("beforeunload", beforeUnload);
      if (recorder.current && recorder.current.state !== "inactive") { problem.current = "La page a été quittée avant la fin de l’enregistrement."; recorder.current.stop(); }
      // onstop flushes PCM before closing its context, then releases the lock after durable writes.
      // A pending permission request has no recorder and is canceled by its generation guard.
      if (!recorder.current) { clearSources(); releaseLock.current?.(); releaseLock.current = null; }
    };
  }, [clearSources, invalidateStart, refresh, sessionId]);

  useEffect(() => {
    if (state !== "recording") return;
    const timer = setInterval(() => setElapsed(recordedMs.current + Date.now() - startedAt.current), 500);
    return () => clearInterval(timer);
  }, [state]);
  useEffect(() => {
    if (lastStopRequest.current === stopRequest) return;
    lastStopRequest.current = stopRequest;
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  }, [stopRequest]);

  const start = async (requestedSource = source) => {
    if (closed || !supported || ["requesting", "recording", "paused", "saving"].includes(stateRef.current)) return;
    const intent = ++generation.current;
    const activeTranscription = transcriptionCallbacks.current;
    chooseSource(requestedSource);
    problem.current = ""; setError(""); setElapsed(0); recordedMs.current = 0;
    transition("requesting");
    let metadata: AudioRecording | null = null;
    try {
      releaseLock.current = await acquireCaptureLock();
      const checkIntent = () => { if (!mounted.current || generation.current !== intent) throw new Error("Démarrage annulé : la session affichée a changé."); };
      checkIntent();
      if (requestedSource !== "microphone") {
        if (!navigator.mediaDevices.getDisplayMedia) throw new Error("Le partage audio n’est pas disponible. Utilisez Chrome ou Edge sur ordinateur, ou choisissez Microphone seul.");
        const shared = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: requestedSource === "phone_link" ? "monitor" : "browser" }, audio: true, systemAudio: "include", monitorTypeSurfaces: "include", selfBrowserSurface: "exclude", windowAudio: "system" } as DisplayMediaStreamOptions);
        streams.current.push(shared); checkIntent();
        if (!shared.getAudioTracks().length) { const missing = new Error("Le navigateur n’a pas transmis le son de l’appel."); missing.name = "NoSharedCallAudio"; throw missing; }
      }
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      streams.current.push(microphone); checkIntent();
      const audioContext = new AudioContext(); context.current = audioContext;
      await audioContext.resume(); checkIntent();
      if (audioContext.state !== "running") throw new Error("Le navigateur n’a pas activé le traitement audio. Réessayez depuis le bouton Enregistrer.");
      const destination = audioContext.createMediaStreamDestination();
      const ordered = [microphone, ...streams.current.filter(stream => stream !== microphone)];
      const analyzers = ordered.map(stream => {
        const audio = new MediaStream(stream.getAudioTracks());
        const input = audioContext.createMediaStreamSource(audio);
        const analyzer = audioContext.createAnalyser(); analyzer.fftSize = 256;
        input.connect(destination); input.connect(analyzer);
        return analyzer;
      });
      meterTimer.current = setInterval(() => {
        if (!mounted.current) return;
        setLevels(analyzers.map(analyzer => { const data = new Uint8Array(analyzer.fftSize); analyzer.getByteTimeDomainData(data); return Math.min(1, Math.sqrt(data.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / data.length) * 4); }));
      }, 200);
      const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type));
      const capture = new MediaRecorder(destination.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 96_000 });
      metadata = await createLocalCallRecording({ id: crypto.randomUUID(), sessionId, contactLabel: contactLabel.replace(/[\0\r\n]/g, " ").slice(0, 500), createdAt: new Date().toISOString(), endedAt: null, mimeType: capture.mimeType, source: requestedSource === "microphone" ? "microphone" : "microphone_and_call", status: "recording" });
      checkIntent();
      const active = metadata;
      if (activeTranscription.onAudioBatch) {
        try {
          pcmCapture.current = await createColdCallPcmCapture({ audioContext, stream: destination.stream, onBatch: batch => activeTranscription.onAudioBatch?.(active.id, batch), onError: message => activeTranscription.onTranscriptionError?.(String(message), active.id) });
          checkIntent();
        } catch (caught) { activeTranscription.onTranscriptionError?.(`Le texte n’a pas démarré : ${audioError(caught)}. L’audio reste enregistré.`, active.id); }
      }
      checkIntent();
      recorder.current = capture; writes.current = Promise.resolve();
      capture.ondataavailable = event => {
        if (!event.data.size) return;
        writes.current = writes.current.then(() => appendLocalCallAudioChunk(active.id, event.data)).catch(caught => {
          problem.current = `Sauvegarde audio interrompue : ${audioError(caught)}`;
          if (mounted.current) setError(problem.current);
          if (capture.state !== "inactive") capture.stop();
        });
      };
      capture.onstart = () => { startedAt.current = Date.now(); if (pcmCapture.current) { activeTranscription.onRecordingStarted?.(active.id); pcmCapture.current.start(); } transition("recording"); };
      const saveCaptureStatus = (status: "recording" | "paused") => { writes.current = writes.current.then(() => updateLocalCallRecording(active.id, { status })).catch(caught => { problem.current = audioError(caught); if (capture.state !== "inactive") capture.stop(); }); };
      capture.onpause = () => { pcmCapture.current?.pause(); recordedMs.current += Date.now() - startedAt.current; setElapsed(recordedMs.current); transition("paused"); saveCaptureStatus("paused"); };
      capture.onresume = () => { pcmCapture.current?.resume(); startedAt.current = Date.now(); transition("recording"); saveCaptureStatus("recording"); };
      capture.onerror = () => { problem.current = "Le navigateur a interrompu l’encodeur audio. Les fragments déjà sauvegardés sont conservés."; if (capture.state !== "inactive") capture.stop(); };
      capture.onstop = () => {
        transition("saving");
        void (async () => {
          try {
            try { await pcmCapture.current?.stop(); } catch (caught) { activeTranscription.onTranscriptionError?.(audioError(caught), active.id); }
            pcmCapture.current = null;
            activeTranscription.onRecordingFinished?.(active.id);
            clearSources();
            await writes.current;
            const finalized = await updateLocalCallRecording(active.id, { endedAt: new Date().toISOString(), status: problem.current ? "interrupted" : "complete" });
            if (!finalized.byteLength) { await updateLocalCallRecording(active.id, { status: "interrupted" }); throw new Error("Aucun audio n’a été sauvegardé. Vérifiez le microphone et recommencez."); }
            await refresh();
            if (mounted.current && problem.current) setError(problem.current);
            transition(problem.current ? "error" : "idle");
          } catch (caught) { if (mounted.current) setError(audioError(caught)); transition("error"); }
          finally { clearSources(); recorder.current = null; releaseLock.current?.(); releaseLock.current = null; }
        })();
      };
      for (const stream of streams.current) for (const track of stream.getTracks()) track.addEventListener("ended", () => { if (capture.state !== "inactive") { problem.current = "Une source audio ou son partage s’est arrêté. L’enregistrement a été arrêté pour conserver un état exact."; capture.stop(); } }, { once: true });
      if (streams.current.some(stream => !stream.getAudioTracks().length || stream.getTracks().some(track => track.readyState !== "live"))) throw new Error("Une source audio a été arrêtée pendant les autorisations. Recommencez en gardant le partage et le microphone actifs.");
      capture.start(1000);
    } catch (caught) {
      await pcmCapture.current?.stop().catch(() => {}); pcmCapture.current = null;
      clearSources();
      // start() has not succeeded on this path: no audio has been captured.
      if (metadata) await deleteLocalCallRecording(metadata.id).catch(() => {});
      recorder.current = null; releaseLock.current?.(); releaseLock.current = null;
      if (caught instanceof Error && caught.name === "NoSharedCallAudio") { if (mounted.current) { setMissingSharedAudio(true); onNeedsAttention?.(); } transition("idle"); return; }
      if (mounted.current) { setError(audioError(caught)); onNeedsAttention?.(); } transition("error");
    }
  };

  useImperativeHandle(controlRef, () => ({ start: () => { void start(); }, stop: () => { if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop(); } }));

  const running = ["requesting", "recording", "paused", "saving"].includes(state);
  return <section className={styles.recorder} style={{ display: visible ? undefined : "none" }} data-testid="local-call-recorder" aria-label="Enregistrement audio local">
    <header><h2>Audio de l’appel</h2><strong className={state === "recording" ? styles.recording : styles.status} data-testid="call-local-recording-status" data-state={state}>{labels[state]}{state === "recording" || state === "paused" ? <span data-testid="call-recording-active-source"> · {source === "microphone" ? "Microphone seul" : "Microphone et son de l’appel"}</span> : null}</strong></header>
    <details className={styles.audioSettings} data-testid="call-audio-settings"><summary>Source audio · {source === "phone_link" ? "Mobile connecté" : source === "microphone" ? "Téléphone en haut-parleur" : "Onglet du navigateur"}</summary><label className={styles.source}>Source de l’appel<select data-testid="call-recording-source" value={source} disabled={running || closed || supported === null} onChange={event => chooseSource(event.target.value as CallAudioMode)}><option value="phone_link">Mobile connecté / application PC</option><option value="microphone_and_call">Onglet du navigateur</option><option value="microphone">Au téléphone, en haut-parleur</option></select></label></details>
    <p className={styles.help}>{source === "phone_link" ? "Choisissez « Écran entier » puis activez le partage du son système. Seul l’audio est enregistré." : source === "microphone_and_call" ? "Choisissez l’onglet de l’appel et activez « Partager l’audio »." : "Le microphone enregistre les voix audibles sur le haut-parleur."}</p>
    {missingSharedAudio ? <div className={styles.sourceHelp} data-testid="call-shared-audio-help" role="status"><strong>Le son de l’appel n’a pas été partagé.</strong><p>{source === "phone_link" ? "Pour Mobile connecté, choisissez « Écran entier » avec le partage du son système activé." : "Choisissez l’onglet de l’appel avec « Partager l’audio », ou utilisez le microphone en haut-parleur."}</p></div> : null}
    <div className={styles.actions}>
      {!controlRef && !running && !missingSharedAudio ? <button type="button" className={styles.primary} data-testid="call-recording-start" disabled={closed || !supported} onClick={() => void start()}>Démarrer l’enregistrement audio</button> : null}
      {!running && missingSharedAudio ? <><button type="button" className={styles.primary} data-testid="call-recording-retry-shared" disabled={closed || !supported} onClick={() => void start(source === "phone_link" ? "phone_link" : "microphone_and_call")}>{source === "phone_link" ? "Partager le son du PC" : "Choisir un onglet avec le son"}</button><button type="button" className={styles.secondary} data-testid="call-recording-use-microphone" disabled={closed || !supported} onClick={() => void start("microphone")}>Enregistrer le microphone seul</button></> : null}
      {state === "recording" ? <button type="button" className={styles.secondary} data-testid="call-recording-pause" onClick={() => { if (recorder.current?.state === "recording") recorder.current.pause(); }}><Pause size={14} aria-hidden="true" />Mettre l’audio en pause</button> : null}
      {state === "paused" ? <button type="button" className={styles.secondary} data-testid="call-recording-resume" onClick={() => { if (recorder.current?.state === "paused") recorder.current.resume(); }}><Play size={14} aria-hidden="true" />Reprendre l’enregistrement audio</button> : null}
      {!controlRef && (state === "recording" || state === "paused") ? <button type="button" className={styles.stop} data-testid="call-recording-stop" onClick={() => { if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop(); }}>Arrêter et sauvegarder l’audio</button> : null}
      {running ? <span aria-label="Durée enregistrée">{Math.floor(elapsed / 60_000).toString().padStart(2, "0")}:{Math.floor(elapsed / 1000 % 60).toString().padStart(2, "0")}</span> : null}
    </div>
    {levels.length ? <div className={styles.levels}>{levels.map((level, index) => <label key={index}>{index === 0 ? "Microphone" : "Audio partagé"}<meter min={0} max={1} value={state === "paused" ? 0 : level} /></label>)}</div> : null}
    {supported === false ? <p className={styles.help}>Utilisez Chrome ou Edge sur HTTPS ou localhost pour enregistrer.</p> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    <div data-testid="call-local-audio-list">{items.some(item => !["recording", "paused"].includes(item.status)) ? <div className={styles.savedList}><h3>Enregistrements audio locaux</h3>{items.filter(item => !["recording", "paused"].includes(item.status)).map(item => <LocalAudioItem key={`${item.id}:${item.byteLength}:${item.status}`} item={item} onDelete={async () => { await deleteLocalCallRecording(item.id); await refresh(); }} />)}</div> : null}</div>
    <details className={styles.storage}><summary>Stockage et récupération</summary><p>L’audio reste dans ce navigateur, lié à cet appel. La transcription locale transmet ses fragments au connecteur de ce PC ; seul le texte est sauvegardé dans le CRM. Aucun audio n’est envoyé à un service cloud.</p><p>Effacer les données du site supprime aussi ses audios locaux. Meetily conserve ses propres enregistrements séparément.</p><div className={styles.actions}><button type="button" className={styles.secondary} disabled={running} onClick={() => { void (async () => { try { if (navigator.locks) await navigator.locks.request(captureLock, { ifAvailable: true }, async lock => { if (lock) await markLocalCallRecordingsInterrupted(sessionId); }); } finally { await refresh(); } })().catch(caught => setError(audioError(caught))); }}>Actualiser les audios locaux</button></div></details>
  </section>;
}
