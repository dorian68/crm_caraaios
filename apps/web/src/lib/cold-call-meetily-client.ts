/** Browser talks to a loopback bridge; the Meetily credential never leaves the PC. */
export type MeetilyConnectionState = "not_configured" | "unavailable" | "connected" | "unsupported" | "interrupted" | "error";
export type MeetilyBackend = "pro_automation" | "community_local";
export type MeetilyRecordingState = { state: string; activeMeetingId: string | null; observedAt: string | null };
export type MeetilyConnectorStatus = {
  connection: MeetilyConnectionState; message: string; backend?: MeetilyBackend; version?: string; licenseTier?: string; syncIntervalMs?: number;
  capabilities: Record<"meetings" | "transcript" | "summary" | "start" | "pause" | "resume" | "stop", boolean>;
  recording: MeetilyRecordingState; observedAt: string;
};
export type MeetilySyncSnapshot = {
  sessionId: string; meetingId: string; eventId: string; fullSnapshot: true;
  segments: Array<{ id: string; text: string; startMs: number | null; endMs: number | null; sourceTiming?: Record<string, string | number>; speaker: string | null; speakerRole: "unknown" }>;
  recording: MeetilyRecordingState;
  summary: { status: string; result: unknown; regenerationFailed: boolean };
  synchronizedAt: string;
  transcriptState?: "pending" | "empty" | "available";
  /** Local document metadata; this must never be treated as observed audio capture. */
  metadataStatus?: string;
};
export type MeetilyMeetings = { meetings: Array<{ id: string; title: string; created_at?: string; updated_at?: string }>; total: number; limit: number; offset: number };
export type LocalTranscriptionStatus = { available: boolean; message: string; model?: string; provider?: string; maxDurationMs?: number };
export type LocalAudioBatch = { sequence: number; startMs: number; endMs: number; sampleRate: 16000; pcmBase64: string; final: boolean };
export type LocalTranscriptionResult = {
  sessionId: string; recordingId: string; sequence: number; eventId: string; sourceId: string;
  segments: Array<{ id: string; text: string; startMs: number | null; endMs: number | null; speaker: null; speakerRole: "unknown"; final: boolean }>;
  final: boolean; skippedSilence: boolean; latencyMs: number;
};
export function meetilyDisconnectedStatus(message: string, wasConnected = false, previous?: MeetilyConnectorStatus | null): MeetilyConnectorStatus {
  const actionableMessage = /failed to fetch|fetch failed|networkerror|load failed|timed? ?out|timeout|aborted/i.test(message) ? "Connexion au connecteur local interrompue. Vérifiez qu’il est démarré sur ce PC et que le navigateur autorise l’accès au réseau local. La synchronisation reprendra à son retour." : message;
  return { ...(previous ? { backend: previous.backend, version: previous.version, licenseTier: previous.licenseTier, syncIntervalMs: previous.syncIntervalMs } : {}), connection: wasConnected ? "interrupted" : "unavailable", message: actionableMessage, capabilities: { meetings: false, transcript: false, summary: false, start: false, pause: false, resume: false, stop: false }, recording: { state: "unknown", activeMeetingId: null, observedAt: null }, observedAt: new Date().toISOString() };
}
/** A bridge hint cannot make the browser busy-loop or suspend recovery indefinitely. */
export function meetilySyncInterval(status?: Pick<MeetilyConnectorStatus, "backend" | "syncIntervalMs"> | null) {
  const fallback = status?.backend === "community_local" ? 1_000 : 5_000;
  const configured = status?.syncIntervalMs;
  return typeof configured === "number" && Number.isFinite(configured) ? Math.max(1_000, Math.min(30_000, Math.round(configured))) : fallback;
}
export class MeetilyConnectorClient {
  private readonly baseUrl: string;
  constructor(baseUrl = "http://127.0.0.1:8791", private readonly token: string) {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Le connecteur doit être une origine HTTP sur 127.0.0.1.");
    this.baseUrl = url.origin;
  }
  private async request<T>(path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST", cache: "no-store", credentials: "omit", redirect: "error",
      headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeoutMs)
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error ?? `Connecteur : HTTP ${response.status}`);
    return value as T;
  }
  status() { return this.request<MeetilyConnectorStatus>("/status"); }
  transcriptionStatus() { return this.request<LocalTranscriptionStatus>("/transcription/status"); }
  transcribe(sessionId: string, recordingId: string, batch: LocalAudioBatch) {
    return this.request<LocalTranscriptionResult>("/transcription/transcribe", { sessionId, recordingId, ...batch, channels: 1, encoding: "pcm_s16le" }, 120_000);
  }
  meetings(limit = 50, offset = 0) { return this.request<MeetilyMeetings>(`/meetings?limit=${limit}&offset=${offset}`); }
  bind(sessionId: string, meetingId: string) { return this.request<{ sessionId: string; meetingId: string }>("/bind", { sessionId, meetingId }); }
  sync(sessionId: string) { return this.request<MeetilySyncSnapshot>("/sync", { sessionId }); }
  recording(action: "start" | "pause" | "resume" | "stop", sessionId: string, consentAttested = false) {
    return this.request<MeetilyConnectorStatus>(`/recording/${action}`, { sessionId, consentAttested });
  }
}

/** Explicit session/meeting check before sending an authenticated CRM import. */
export function meetilyTranscriptImport(snapshot: MeetilySyncSnapshot, sessionId: string, meetingId: string) {
  if (snapshot.sessionId !== sessionId || snapshot.meetingId !== meetingId) throw new Error("La transcription appartient à une autre session ou réunion.");
  return { format: "json" as const, text: JSON.stringify({ segments: snapshot.segments }), sourceId: `meetily:${meetingId}`, eventId: snapshot.eventId, meetingId, reconcile: true };
}
