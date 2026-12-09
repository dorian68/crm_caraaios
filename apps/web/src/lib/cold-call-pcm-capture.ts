/** PCM batches for the authenticated local transcription connector, never a cloud upload. */
export type ColdCallPcmBatch = {
  sequence: number;
  startMs: number;
  endMs: number;
  sampleRate: 16000;
  pcmBase64: string;
  final: boolean;
};

export type ColdCallPcmCapture = {
  start(): void;
  pause(): void;
  resume(): void;
  /** Resolves after the final batch has synchronously reached onBatch. */
  stop(): Promise<void>;
};

type Options = {
  audioContext: AudioContext;
  stream: MediaStream;
  onBatch: (batch: ColdCallPcmBatch) => void;
  onError?: (error: Error) => void;
  workletUrl?: string;
};
type Packet = Omit<ColdCallPcmBatch, "pcmBase64"> & { type: "batch"; pcm: ArrayBuffer };
const moduleLoads = new WeakMap<AudioContext, Promise<void>>();

function base64(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let offset = 0; offset < view.length; offset += 8192) binary += String.fromCharCode(...view.subarray(offset, offset + 8192));
  return btoa(binary);
}

/**
 * Attach to the SAME mixed stream used by MediaRecorder, before its onstart.
 * No device request, fetch to a transcription service or asynchronous queue is
 * hidden here. onBatch must synchronously enqueue into the caller's bounded queue.
 */
export async function createColdCallPcmCapture({ audioContext, stream, onBatch, onError, workletUrl = "/cold-call-pcm-worklet.js" }: Options): Promise<ColdCallPcmCapture> {
  if (!audioContext.audioWorklet || typeof AudioWorkletNode === "undefined") throw new Error("AudioWorklet n’est pas disponible pour la transcription locale dans ce navigateur.");
  if (audioContext.state === "closed") throw new Error("Le contexte audio est déjà fermé.");
  if (!Number.isFinite(audioContext.sampleRate) || audioContext.sampleRate < 8000 || audioContext.sampleRate > 384000) throw new Error("Fréquence audio non prise en charge pour la transcription locale.");
  const local = new URL(workletUrl, window.location.href);
  if (local.origin !== window.location.origin) throw new Error("Le processeur audio doit être chargé depuis la même origine que le CRM.");
  let loading = moduleLoads.get(audioContext);
  if (!loading) {
    loading = audioContext.audioWorklet.addModule(local.href);
    moduleLoads.set(audioContext, loading);
    void loading.catch(() => { moduleLoads.delete(audioContext); });
  }
  await loading;
  if (String(audioContext.state) === "closed") throw new Error("Le contexte audio a été fermé pendant l’initialisation.");
  const source = audioContext.createMediaStreamSource(stream);
  const processor = new AudioWorkletNode(audioContext, "caraaios-cold-call-pcm-v1", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit" });
  const silent = audioContext.createGain();
  silent.gain.value = 0;
  let state: "ready" | "recording" | "paused" | "stopping" | "stopped" | "failed" = "ready";
  let failure: Error | null = null;
  let stopPromise: Promise<void> | null = null;
  let resolveStop: (() => void) | null = null;
  let rejectStop: ((error: Error) => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextSequence = 1;
  let previousEnd = 0;

  const disconnect = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    audioContext.removeEventListener("statechange", contextChanged);
    processor.port.onmessage = null;
    processor.onprocessorerror = null;
    try { source.disconnect(); } catch { /* Already disconnected. */ }
    try { processor.disconnect(); } catch { /* Already disconnected. */ }
    try { silent.disconnect(); } catch { /* Already disconnected. */ }
    processor.port.close();
  };
  const fail = (error: Error) => {
    if (state === "failed" || state === "stopped") return;
    failure = error; state = "failed";
    disconnect();
    rejectStop?.(error);
    try { onError?.(error); } catch { /* A UI error callback cannot leak audio nodes. */ }
  };
  function contextChanged() { if (audioContext.state === "closed") fail(new Error("Le contexte audio a été fermé avant la fin de la transcription locale.")); }
  processor.port.onmessage = event => {
    if (state === "failed" || state === "stopped") return;
    const data = event.data as Packet | { type: "stopped" };
    if (data.type === "stopped") {
      state = "stopped"; disconnect(); resolveStop?.(); return;
    }
    if (data.type !== "batch") return;
    try {
      if (data.sequence !== nextSequence || data.sampleRate !== 16000 || !(data.pcm instanceof ArrayBuffer) || data.pcm.byteLength % 2 || data.pcm.byteLength > 256000 || data.startMs !== previousEnd || data.endMs !== data.startMs + data.pcm.byteLength / 32 || !Number.isFinite(data.endMs) || data.endMs < data.startMs || (!data.pcm.byteLength && !data.final)) throw new Error("Le flux PCM local est incomplet ou désordonné.");
      nextSequence++; previousEnd = data.endMs;
      onBatch({ sequence: data.sequence, startMs: data.startMs, endMs: data.endMs, sampleRate: 16000, pcmBase64: base64(data.pcm), final: data.final });
    } catch (caught) { fail(caught instanceof Error ? caught : new Error("La file de transcription locale a refusé le fragment audio.")); }
  };
  processor.onprocessorerror = () => fail(new Error("Le processeur PCM local a été interrompu. L’audio sauvegardé reste indépendant."));
  audioContext.addEventListener("statechange", contextChanged);
  try { source.connect(processor); processor.connect(silent); silent.connect(audioContext.destination); }
  catch (caught) { disconnect(); throw caught; }

  return {
    start() { if (state === "ready") { state = "recording"; processor.port.postMessage({ type: "start" }); } },
    pause() { if (state === "recording") { state = "paused"; processor.port.postMessage({ type: "pause" }); } },
    resume() { if (state === "paused") { state = "recording"; processor.port.postMessage({ type: "resume" }); } },
    stop() {
      if (failure) return Promise.reject(failure);
      if (stopPromise) return stopPromise;
      if (state === "stopped") return Promise.resolve();
      if (audioContext.state === "closed") { const error = new Error("Le contexte audio est fermé ; le dernier fragment PCM n’a pas pu être récupéré."); fail(error); return Promise.reject(error); }
      state = "stopping";
      stopPromise = new Promise<void>((resolve, reject) => { resolveStop = resolve; rejectStop = reject; });
      timer = setTimeout(() => fail(new Error("Le processeur audio ne répond plus pendant la récupération du dernier fragment.")), 3000);
      processor.port.postMessage({ type: "stop" });
      return stopPromise;
    }
  };
}
