import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type * as Store from "./cold-call-audio-store";
import { listLocalCallRecordings } from "./cold-call-audio-store";

type AudioWindow = typeof window & { callAudioSimulation: typeof Store };
const metadata = { id: "recording-a", sessionId: "CRM-SIMULATION-A", contactLabel: "Camille — SIMULATION", createdAt: "2026-10-26T10:00:00.000Z", endedAt: null, mimeType: "audio/webm", source: "microphone" as const, status: "recording" as const };
let browser: Browser;
let context: BrowserContext;
let page: Page;

// Native Chromium IndexedDB: no emulated database, web server, microphone, media
// permission, network API or operator profile. The only Blob data is test text.
beforeAll(async () => { browser = await chromium.launch({ headless: true }); }, 30_000);
beforeEach(async () => {
  context = await browser.newContext();
  const source = readFileSync(new URL("./cold-call-audio-store.ts", import.meta.url), "utf8");
  const program = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  await context.addInitScript(({ code }) => {
    const container = { exports: {} };
    new Function("exports", "module", code)(container.exports, container);
    Object.defineProperty(window, "callAudioSimulation", { value: container.exports });
  }, { code: program });
  await context.route("**/*", route => new URL(route.request().url()).hostname === "audio-store.simulation.test"
    ? route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>SIMULATION IndexedDB — aucun audio réel</title>" })
    : route.abort());
  page = await context.newPage();
  await page.goto("http://audio-store.simulation.test/");
});
afterEach(async () => { await context?.close(); });
afterAll(async () => { await browser?.close(); });

describe("durable browser-local call audio", () => {
  it("preserves ordered Blob bytes, MIME and metadata after a real page reload", async () => {
    const before = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      const created = await store.createLocalCallRecording(input);
      await store.appendLocalCallAudioChunk(input.id, new Blob(["SIMULATION — début|"], { type: input.mimeType }));
      await store.appendLocalCallAudioChunk(input.id, new Blob(["suite|fin"], { type: input.mimeType }));
      await store.updateLocalCallRecording(input.id, { status: "complete", endedAt: "2026-10-26T10:01:00.000Z" });
      return created;
    }, metadata);
    expect(before).toMatchObject({ ...metadata, byteLength: 0 });
    await page.reload();
    const saved = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      const blob = await store.readLocalCallAudio(input.id);
      return { recordings: await store.listLocalCallRecordings(input.sessionId), text: await blob.text(), size: blob.size, mimeType: blob.type };
    }, metadata);
    expect(saved.text).toBe("SIMULATION — début|suite|fin");
    expect(saved.mimeType).toBe("audio/webm");
    expect(saved.recordings).toEqual([{ ...metadata, endedAt: "2026-10-26T10:01:00.000Z", status: "complete", byteLength: Buffer.byteLength(saved.text) }]);
    expect(saved.size).toBe(saved.recordings[0].byteLength);
  });

  it("serializes concurrent appends without lost chunks or byte-counter updates", async () => {
    const result = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      await store.createLocalCallRecording(input);
      await Promise.all(Array.from({ length: 24 }, (_, index) => store.appendLocalCallAudioChunk(input.id, new Blob([`${String(index).padStart(2, "0")}|`]))));
      const blob = await store.readLocalCallAudio(input.id);
      return { text: await blob.text(), size: blob.size, records: await store.listLocalCallRecordings(input.sessionId) };
    }, metadata);
    expect(result.text.split("|").filter(Boolean).sort()).toEqual(Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0")));
    expect(result.size).toBe(72);
    expect(result.records[0].byteLength).toBe(72);
  });

  it("rolls back the actual Blob and counter together if metadata storage fails", async () => {
    const result = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      await store.createLocalCallRecording(input);
      await store.appendLocalCallAudioChunk(input.id, new Blob(["kept"]));
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        if (this.name === "recordings") throw new DOMException("SIMULATION quota exhaustion", "QuotaExceededError");
        return key === undefined ? original.call(this, value) : original.call(this, value, key);
      };
      let failure: { code?: string; message?: string } = {};
      try { await store.appendLocalCallAudioChunk(input.id, new Blob(["must-rollback"])); }
      catch (error) { const issue = error as { code?: string; message?: string }; failure = { code: issue.code, message: issue.message }; }
      finally { IDBObjectStore.prototype.put = original; }
      return { failure, text: await (await store.readLocalCallAudio(input.id)).text(), records: await store.listLocalCallRecordings(input.sessionId) };
    }, metadata);
    expect(result.failure).toMatchObject({ code: "storage", message: expect.stringContaining("Stockage local plein") });
    expect(result.text).toBe("kept");
    expect(result.records[0].byteLength).toBe(4);
  });

  it("keeps CRM sessions isolated and deletes both metadata and chunks idempotently", async () => {
    const result = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      await store.createLocalCallRecording(input);
      await store.createLocalCallRecording({ ...input, id: "recording-b", sessionId: "CRM-SIMULATION-B", contactLabel: "Bob — SIMULATION" });
      await store.appendLocalCallAudioChunk(input.id, new Blob(["A-SIMULATION"]));
      await store.appendLocalCallAudioChunk("recording-b", new Blob(["B-SIMULATION"]));
      const empty = await store.listLocalCallRecordings("CRM-SIMULATION-EMPTY");
      await store.deleteLocalCallRecording(input.id); await store.deleteLocalCallRecording(input.id);
      let readCode = "", appendCode = "";
      try { await store.readLocalCallAudio(input.id); } catch (error) { readCode = (error as { code: string }).code; }
      try { await store.appendLocalCallAudioChunk(input.id, new Blob(["late event"])); } catch (error) { appendCode = (error as { code: string }).code; }
      const raw = await new Promise<IDBDatabase>((resolve, reject) => { const opened = indexedDB.open(store.LOCAL_CALL_AUDIO_DATABASE_NAME); opened.onsuccess = () => resolve(opened.result); opened.onerror = () => reject(opened.error); });
      const orphanChunks = await new Promise<number>((resolve, reject) => { const count = raw.transaction("chunks", "readonly").objectStore("chunks").index("recordingId").count(input.id); count.onsuccess = () => resolve(count.result); count.onerror = () => reject(count.error); });
      raw.close();
      return { empty, recordsA: await store.listLocalCallRecordings(input.sessionId), recordsB: await store.listLocalCallRecordings("CRM-SIMULATION-B"), textB: await (await store.readLocalCallAudio("recording-b")).text(), readCode, appendCode, orphanChunks };
    }, metadata);
    expect(result.empty).toEqual([]); expect(result.recordsA).toEqual([]);
    expect(result.recordsB).toHaveLength(1); expect(result.recordsB[0].sessionId).toBe("CRM-SIMULATION-B");
    expect(result.textB).toBe("B-SIMULATION");
    expect(result.readCode).toBe("not_found"); expect(result.appendCode).toBe("not_found"); expect(result.orphanChunks).toBe(0);
  });

  it("does not infer a crash on list/reload and only interrupts explicitly selected dangling sessions", async () => {
    await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      await store.createLocalCallRecording(input);
      await store.createLocalCallRecording({ ...input, id: "paused-a", status: "paused" });
      await store.createLocalCallRecording({ ...input, id: "complete-a", status: "complete", endedAt: "2026-10-26T10:01:00Z" });
      await store.createLocalCallRecording({ ...input, id: "active-b", sessionId: "CRM-SIMULATION-B" });
      await store.appendLocalCallAudioChunk(input.id, new Blob(["partial audio SIMULATION"]));
    }, metadata);
    await page.close(); page = await context.newPage(); await page.goto("http://audio-store.simulation.test/");
    const result = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      const before = await store.listLocalCallRecordings(input.sessionId);
      const changed = await store.markLocalCallRecordingsInterrupted(input.sessionId);
      const repeated = await store.markLocalCallRecordingsInterrupted(input.sessionId);
      return { before, changed, repeated, other: await store.listLocalCallRecordings("CRM-SIMULATION-B"), text: await (await store.readLocalCallAudio(input.id)).text() };
    }, metadata);
    expect(result.before.find(record => record.id === metadata.id)?.status).toBe("recording");
    expect(result.changed.map(record => record.id).sort()).toEqual(["paused-a", metadata.id].sort());
    expect(result.changed.every(record => record.status === "interrupted" && record.endedAt === null)).toBeTruthy();
    expect(result.repeated).toEqual([]);
    expect(result.other[0].status).toBe("recording");
    expect(result.text).toBe("partial audio SIMULATION");
  });

  it("rejects identity/counter tampering and duplicate IDs without replacing an earlier audio", async () => {
    const result = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      await store.createLocalCallRecording(input);
      await store.appendLocalCallAudioChunk(input.id, new Blob(["original"]));
      const failures: string[] = [];
      for (const patch of [{ sessionId: "OTHER" }, { id: "OTHER" }, { byteLength: 0 }, { mimeType: "audio/mp4" }]) {
        try { await store.updateLocalCallRecording(input.id, patch as Store.AudioRecordingPatch); } catch (error) { failures.push((error as { code: string }).code); }
      }
      try { await store.createLocalCallRecording({ ...input, sessionId: "OTHER" }); } catch (error) { failures.push((error as { code: string }).code); }
      return { failures, records: await store.listLocalCallRecordings(input.sessionId), other: await store.listLocalCallRecordings("OTHER"), text: await (await store.readLocalCallAudio(input.id)).text() };
    }, metadata);
    expect(result.failures).toEqual(["invalid", "invalid", "invalid", "invalid", "conflict"]);
    expect(result.records[0]).toMatchObject({ sessionId: metadata.sessionId, byteLength: 8, mimeType: metadata.mimeType });
    expect(result.other).toEqual([]); expect(result.text).toBe("original");
  });

  it("preserves final status when a last queued chunk commits after stop, without network requests", async () => {
    const networkMutations: string[] = [];
    context.on("request", request => { if (["fetch", "xhr"].includes(request.resourceType())) networkMutations.push(request.url()); });
    const result = await page.evaluate(async input => {
      const store = (window as AudioWindow).callAudioSimulation;
      await store.createLocalCallRecording(input);
      await store.updateLocalCallRecording(input.id, { status: "paused" });
      await store.appendLocalCallAudioChunk(input.id, new Blob([]));
      await store.updateLocalCallRecording(input.id, { status: "complete", endedAt: "2026-10-26T10:01:00Z" });
      await store.appendLocalCallAudioChunk(input.id, new Blob(["last chunk SIMULATION"]));
      return { records: await store.listLocalCallRecordings(input.sessionId), size: (await store.readLocalCallAudio(input.id)).size };
    }, metadata);
    expect(result.records[0]).toMatchObject({ status: "complete", endedAt: "2026-10-26T10:01:00Z", byteLength: 21 });
    expect(result.size).toBe(21); expect(networkMutations).toEqual([]);
  });

  it("reports unavailable IndexedDB without making server-side module imports fail", async () => {
    expect(typeof indexedDB).toBe("undefined");
    await expect(listLocalCallRecordings("CRM-SIMULATION-A")).rejects.toMatchObject({ code: "unavailable" });
  });
});
