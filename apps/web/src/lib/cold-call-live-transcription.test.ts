import { describe, expect, it } from "vitest";
import { ColdCallLiveTranscription } from "./cold-call-live-transcription";
import type { LocalAudioBatch, LocalTranscriptionResult } from "./cold-call-meetily-client";

const batch = (sequence: number): LocalAudioBatch => ({ sequence, startMs: (sequence - 1) * 8000, endMs: sequence * 8000, sampleRate: 16000, pcmBase64: "AAAA", final: sequence === 2 });
const result = (sequence: number): LocalTranscriptionResult => ({ sessionId: "call-a", recordingId: "audio-a", sequence, sourceId: "audio:audio-a", eventId: `event-${sequence}`, segments: [], final: sequence === 2, skippedSilence: true, latencyMs: 10 });

describe("audio et transcription liés", () => {
  it("attend le dernier lot avant la fin et ignore un lot déjà soumis", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const saved: number[] = [];
    const queue = new ColdCallLiveTranscription({ sessionId: "call-a", recordingId: "audio-a", transcribe: async b => { if (b.sequence === 1) await gate; return result(b.sequence); }, save: async r => { saved.push(r.sequence); }, progress: () => {} });
    queue.push(batch(1)); queue.push(batch(1)); queue.push(batch(2));
    let finished = false;
    const done = queue.finish().then(() => { finished = true; });
    await Promise.resolve(); expect(finished).toBe(false);
    release(); await done;
    expect(saved).toEqual([1, 2]);
  });

  it("refuse une réponse appartenant à un autre appel avant toute écriture", async () => {
    let writes = 0;
    const queue = new ColdCallLiveTranscription({ sessionId: "call-a", recordingId: "audio-a", transcribe: async () => ({ ...result(1), sessionId: "call-b" }), save: async () => { writes++; }, progress: () => {} });
    queue.push(batch(1));
    await expect(queue.finish()).rejects.toThrow("ne correspond pas");
    expect(writes).toBe(0);
  });

  it("reprend le même lot après une coupure puis traite la suite dans l’ordre", async () => {
    let online = false;
    const attempts: number[] = [], saved: number[] = [];
    const queue = new ColdCallLiveTranscription({ sessionId: "call-a", recordingId: "audio-a", transcribe: async b => { attempts.push(b.sequence); if (!online) throw new Error("hors connexion"); return result(b.sequence); }, save: async r => { saved.push(r.sequence); }, progress: () => {} });
    queue.push(batch(1)); queue.push(batch(2));
    await expect(queue.finish()).rejects.toThrow("hors connexion");
    online = true; await queue.retry();
    expect(attempts).toEqual([1, 1, 2]); expect(saved).toEqual([1, 2]);
  });

  it("borne les données en attente et annonce un texte incomplet", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const queue = new ColdCallLiveTranscription({ sessionId: "call-a", recordingId: "audio-a", maxPending: 2, transcribe: async b => { await gate; return result(b.sequence); }, save: async () => {}, progress: () => {} });
    queue.push(batch(1)); queue.push(batch(2)); queue.push(batch(3));
    release(); await expect(queue.finish()).rejects.toThrow("texte est incomplet");
    await expect(queue.retry()).rejects.toThrow("texte est incomplet");
  });

  it("ne masque pas une perte PCM lorsque la dernière réponse ASR arrive", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const states: string[] = [];
    const queue = new ColdCallLiveTranscription({ sessionId: "call-a", recordingId: "audio-a", transcribe: async () => { await gate; return result(1); }, save: async () => {}, progress: p => { states.push(p.state); } });
    queue.push(batch(1));
    queue.interrupt("Dernier fragment PCM perdu, texte incomplet.");
    release();
    await expect(queue.finish()).rejects.toThrow("texte incomplet");
    await expect(queue.retry()).rejects.toThrow("texte incomplet");
    expect(states.at(-1)).toBe("error"); expect(states).not.toContain("complete");
  });
});
