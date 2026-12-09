import type { LocalAudioBatch, LocalTranscriptionResult } from "./cold-call-meetily-client";

export type LiveTranscriptionProgress = { state: "running" | "finishing" | "complete" | "error"; pending: number; message: string; latencyMs?: number };

/** One recording, one session, bounded PCM queue. Results never choose their CRM destination. */
export class ColdCallLiveTranscription {
  private pending: LocalAudioBatch[] = [];
  private running: Promise<void> | null = null;
  private failure: Error | null = null;
  private incomplete = false;
  private ending = false;
  private segmentCount = 0;
  private seen = new Set<number>();
  get processing() { return this.running !== null; }
  get canRetry() { return this.failure !== null && !this.incomplete; }
  constructor(private options: {
    sessionId: string;
    recordingId: string;
    transcribe: (batch: LocalAudioBatch) => Promise<LocalTranscriptionResult>;
    save: (result: LocalTranscriptionResult) => Promise<void>;
    progress: (progress: LiveTranscriptionProgress) => void;
    maxPending?: number;
  }) {}

  push(batch: LocalAudioBatch) {
    if (this.seen.has(batch.sequence)) return;
    this.seen.add(batch.sequence);
    if (this.pending.length >= (this.options.maxPending || 16)) {
      this.incomplete = true;
      this.failure = new Error("La transcription ne suit plus le rythme. L’audio reste enregistré ; le texte est incomplet.");
      this.report(); return;
    }
    this.pending.push(batch);
    if (!this.failure) this.pump();
  }

  private report(latencyMs?: number) {
    this.options.progress({
      state: this.failure ? "error" : this.ending ? this.pending.length ? "finishing" : "complete" : "running",
      pending: this.pending.length,
      message: this.failure?.message || (this.ending ? this.pending.length ? "Finalisation du texte…" : this.segmentCount ? "Transcription sauvegardée." : "Aucune parole détectée." : "Transcription locale en cours…"),
      ...(latencyMs === undefined ? {} : { latencyMs })
    });
  }

  private pump() {
    if (this.running || this.failure) return;
    this.running = this.process().finally(() => { this.running = null; });
  }

  private async process() {
    while (this.pending.length && !this.failure) {
      const batch = this.pending[0];
      this.report();
      try {
        const result = await this.options.transcribe(batch);
        if (result.sessionId !== this.options.sessionId || result.recordingId !== this.options.recordingId || result.sequence !== batch.sequence || result.sourceId !== `audio:${this.options.recordingId}`) throw new Error("Le texte reçu ne correspond pas à cet enregistrement. Il n’a pas été ajouté au CRM.");
        await this.options.save(result);
        this.segmentCount += result.segments.length;
        this.pending.shift();
        this.report(result.latencyMs);
      } catch (caught) {
        this.failure = new Error(`Transcription interrompue : ${caught instanceof Error ? caught.message : "connecteur local indisponible"}. L’audio est conservé.`);
        this.report();
      }
    }
  }

  async finish() {
    this.ending = true; this.report();
    await this.running;
    if (this.failure) throw this.failure;
    if (this.pending.length) { this.pump(); await this.running; }
    if (this.failure) throw this.failure;
    this.report();
  }

  async retry() {
    await this.running;
    if (this.incomplete) throw this.failure;
    this.failure = null; this.pump();
    await this.running;
    if (this.failure) throw this.failure;
    this.report();
  }

  interrupt(message: string) {
    this.incomplete = true;
    this.failure = new Error(message);
    this.report();
  }
}
