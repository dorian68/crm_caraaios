import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { chromium } from "@playwright/test";
import ts from "typescript";
import { describe, expect, it } from "vitest";

type Packet = { type: "batch"; sequence: number; startMs: number; endMs: number; sampleRate: number; final: boolean; pcm: ArrayBuffer } | { type: "stopped" };
type Processor = { port: { onmessage: (event: { data: { type: string } }) => void }; process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean };
const worklet = readFileSync(new URL("../../public/cold-call-pcm-worklet.js", import.meta.url), "utf8");

function simulation(rate: number) {
  const packets: Packet[] = [];
  let Constructor: (new () => Processor) | null = null;
  class FakeAudioWorkletProcessor { port = { onmessage: null, postMessage: (packet: Packet) => packets.push(packet) }; }
  runInNewContext(worklet, { AudioWorkletProcessor: FakeAudioWorkletProcessor, sampleRate: rate, registerProcessor: (name: string, value: new () => Processor) => { expect(name).toBe("caraaios-cold-call-pcm-v1"); Constructor = value; } });
  const instance = new (Constructor as unknown as new () => Processor)();
  let audibleOutput = false;
  const feedChannels = (channels: Float32Array[]) => {
    const output = new Float32Array(channels[0]?.length || 0).fill(1);
    instance.process([channels], [[output]]);
    audibleOutput ||= output.some(value => value !== 0);
  };
  const feed = (frames: number, tone = 1000, chunk = 128, amplitude = .5) => {
    for (let at = 0; at < frames; at += chunk) {
      const length = Math.min(chunk, frames - at);
      const input = Float32Array.from({ length }, (_, index) => amplitude * Math.sin(2 * Math.PI * tone * (at + index) / rate));
      feedChannels([input]);
    }
  };
  return { command: (type: string) => instance.port.onmessage({ data: { type } }), feed, feedChannels, packets, audible: () => audibleOutput, batches: () => packets.filter((packet): packet is Extract<Packet, { type: "batch" }> => packet.type === "batch") };
}
function samples(packets: Array<Extract<Packet, { type: "batch" }>>) {
  return packets.flatMap(packet => { const data = new DataView(packet.pcm); return Array.from({ length: data.byteLength / 2 }, (_, index) => data.getInt16(index * 2, true) / 32768); });
}
function rms(values: number[]) { return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length); }

describe("speech PCM worklet with synthetic input", () => {
  it.each([44100, 48000, 96000])("keeps exact 8 s boundaries at an actual context rate of %i Hz", rate => {
    const capture = simulation(rate);
    capture.command("start"); capture.feed(rate * 8); capture.command("stop");
    const batches = capture.batches();
    expect(batches).toHaveLength(2);
    expect(batches[0]).toMatchObject({ sequence: 1, startMs: 0, endMs: 8000, sampleRate: 16000, final: false });
    expect(batches[0].pcm.byteLength).toBe(256000);
    expect(batches[1]).toMatchObject({ sequence: 2, startMs: 8000, endMs: 8000, final: true });
    expect(batches[1].pcm.byteLength).toBe(0);
    expect(capture.packets.at(-1)).toEqual({ type: "stopped" });
    expect(capture.audible()).toBe(false);
  });

  it("flushes the final fragment and excludes all paused render time", () => {
    const capture = simulation(48000);
    capture.command("start"); capture.feed(48000); capture.command("pause");
    capture.feed(48000 * 20, 3000); // Twenty seconds of ignored context time.
    capture.command("resume"); capture.feed(48000 * 2); capture.command("stop");
    expect(capture.batches()).toHaveLength(1);
    expect(capture.batches()[0]).toMatchObject({ sequence: 1, startMs: 0, endMs: 3000, final: true });
    expect(capture.batches()[0].pcm.byteLength).toBe(96000);
    expect(capture.audible()).toBe(false);
  });

  it("preserves a speech-band tone while suppressing out-of-band aliasing", () => {
    const pass = simulation(48000), reject = simulation(48000);
    for (const [capture, tone] of [[pass, 1000], [reject, 12000]] as const) { capture.command("start"); capture.feed(48000, tone); capture.command("stop"); }
    expect(rms(samples(pass.batches()).slice(300, -300))).toBeGreaterThan(.33);
    expect(rms(samples(reject.batches()).slice(300, -300))).toBeLessThan(.005);
  });

  it("averages channels to mono and writes saturated signed PCM in little-endian order", () => {
    for (const [channels, expected] of [
      [[.25, .75], 16384], [[2], 32767], [[-2], -32768], [[Number.NaN], 0]
    ] as const) {
      const capture = simulation(48000); capture.command("start");
      capture.feedChannels(channels.map(value => new Float32Array(4096).fill(value)));
      capture.command("stop");
      const bytes = new Uint8Array(capture.batches()[0].pcm).slice(600, 602);
      const unsigned = bytes[0] + bytes[1] * 256;
      const signed = unsigned >= 32768 ? unsigned - 65536 : unsigned;
      // Float32 FIR coefficients can move a rounding boundary by one LSB.
      // Reversed byte order, wrong saturation or stereo summation cannot pass.
      expect(Math.abs(signed - expected)).toBeLessThanOrEqual(1);
    }
  });

  it("does not reset phase at render boundaries or invent a final batch before start", () => {
    const normal = simulation(44100), irregular = simulation(44100);
    normal.command("start"); normal.feed(44100, 900, 128); normal.command("stop");
    irregular.command("start"); irregular.feed(44100, 900, 317); irregular.command("stop");
    expect(samples(irregular.batches())).toEqual(samples(normal.batches()));
    const neverStarted = simulation(48000);
    neverStarted.feed(48000); neverStarted.command("stop");
    expect(neverStarted.batches()).toHaveLength(0);
    expect(neverStarted.packets).toEqual([{ type: "stopped" }]);
  });

  it("uses the native browser AudioWorklet and delivers final PCM before stop resolves, with a silent graph", async () => {
    const browser = await chromium.launch({ headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] });
    try {
      const context = await browser.newContext();
      const helper = readFileSync(new URL("./cold-call-pcm-capture.ts", import.meta.url), "utf8");
      const program = ts.transpileModule(helper, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin !== "http://localhost") return route.abort();
        return route.fulfill({ contentType: url.pathname.endsWith(".js") ? "application/javascript" : "text/html", body: url.pathname.endsWith(".js") ? worklet : "<!doctype html><title>PCM SIMULATION — no microphone</title>" });
      });
      const page = await context.newPage(); await page.goto("http://localhost/");
      const result = await page.evaluate(async ({ code, moduleSource }) => {
        const container = { exports: {} as Record<string, unknown> };
        new Function("exports", "module", code)(container.exports, container);
        type Capture = typeof import("./cold-call-pcm-capture");
        const api = container.exports as Capture;
        const audioContext = new AudioContext({ sampleRate: 48000 }); await audioContext.resume();
        // Chromium's audio-thread module fetch bypasses Playwright routing.
        // Load the identical local worklet through a Blob, with no HTTP server.
        const nativeModule = audioContext.audioWorklet.addModule.bind(audioContext.audioWorklet);
        const moduleUrl = URL.createObjectURL(new Blob([moduleSource], { type: "application/javascript" }));
        let requestedModule = "";
        audioContext.audioWorklet.addModule = async url => { requestedModule = String(url); await nativeModule(moduleUrl); };
        const oscillator = audioContext.createOscillator(); oscillator.frequency.value = 1000;
        const input = audioContext.createMediaStreamDestination(); oscillator.connect(input); oscillator.start();
        const recorder = new MediaRecorder(input.stream); recorder.start(100);
        const packets: import("./cold-call-pcm-capture").ColdCallPcmBatch[] = [];
        const errors: string[] = [];
        const capture = await api.createColdCallPcmCapture({ audioContext, stream: input.stream, onBatch: batch => packets.push(batch), onError: error => errors.push(error.message) });
        capture.start(); await new Promise(done => setTimeout(done, 600));
        capture.pause(); await new Promise(done => setTimeout(done, 40)); capture.resume();
        await new Promise(done => setTimeout(done, 200)); await capture.stop();
        const stoppedCount = packets.length;
        await new Promise(done => setTimeout(done, 30));
        recorder.stop(); oscillator.stop(); await audioContext.close(); URL.revokeObjectURL(moduleUrl);
        const pcm = atob(packets[0]?.pcmBase64 || "");
        return { errors, requestedModule, packets: packets.map(({ pcmBase64, ...meta }) => ({ ...meta, bytes: atob(pcmBase64).length })), stoppedCount, afterCount: packets.length, hasSignal: [...pcm].some(char => char.charCodeAt(0) !== 0) };
      }, { code: program, moduleSource: worklet });
      expect(result.errors).toEqual([]);
      expect(result.requestedModule).toBe("http://localhost/cold-call-pcm-worklet.js");
      expect(result.hasSignal, JSON.stringify(result)).toBe(true);
      expect(result.packets).toHaveLength(1);
      expect(result.packets[0]).toMatchObject({ sequence: 1, startMs: 0, sampleRate: 16000, final: true });
      expect(result.packets[0].bytes).toBeGreaterThan(1000);
      expect(result.afterCount).toBe(result.stoppedCount);
      await context.close();
    } finally { await browser.close(); }
  }, 30_000);
});
