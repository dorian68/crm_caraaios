/** Audio stays in this browser's IndexedDB. This module makes no network request. */
export type AudioRecording = {
  id: string;
  sessionId: string;
  contactLabel: string;
  createdAt: string;
  endedAt: string | null;
  mimeType: string;
  source: "microphone" | "microphone_and_call";
  status: "recording" | "paused" | "complete" | "interrupted";
  byteLength: number;
};
export type AudioRecordingMetadata = Omit<AudioRecording, "byteLength">;
export type AudioRecordingPatch = Partial<Pick<AudioRecording, "contactLabel" | "endedAt" | "mimeType" | "status">>;

export const LOCAL_CALL_AUDIO_DATABASE_NAME = "caraaios-cold-call-audio";
export const LOCAL_CALL_AUDIO_CAPTURE_LOCK = "caraaios-cold-call-audio-capture";
const recordingsStore = "recordings";
const chunksStore = "chunks";
type StoredRecording = AudioRecording & { nextSequence: number };
type StoredChunk = { recordingId: string; sequence: number; data: Blob };

export class LocalCallAudioError extends Error {
  constructor(message: string, public readonly code: "unavailable" | "not_found" | "conflict" | "invalid" | "storage") {
    super(message); this.name = "LocalCallAudioError";
  }
}

function checkedString(value: unknown, field: string, maximum = 200, empty = false): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || value.length > maximum || /[\0\r\n]/.test(value)) throw new LocalCallAudioError(`${field} invalide.`, "invalid");
  return value;
}
function checkedDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new LocalCallAudioError(`${field} invalide.`, "invalid");
  return value;
}
function checkedStatus(value: unknown): AudioRecording["status"] {
  if (!["recording", "paused", "complete", "interrupted"].includes(value as string)) throw new LocalCallAudioError("État de l’enregistrement invalide.", "invalid");
  return value as AudioRecording["status"];
}
function publicRecording(value: StoredRecording): AudioRecording {
  const { id, sessionId, contactLabel, createdAt, endedAt, mimeType, source, status, byteLength } = value;
  return { id, sessionId, contactLabel, createdAt, endedAt, mimeType, source, status, byteLength };
}
function storageError(error: unknown): LocalCallAudioError {
  if (error instanceof LocalCallAudioError) return error;
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  if (name === "QuotaExceededError") return new LocalCallAudioError("Stockage local plein. Téléchargez ou supprimez un ancien enregistrement avant de réessayer.", "storage");
  if (name === "ConstraintError") return new LocalCallAudioError("Cet enregistrement local existe déjà. Aucun audio existant n’a été remplacé.", "conflict");
  if (name === "SecurityError" || name === "InvalidStateError") return new LocalCallAudioError("Le stockage audio local est indisponible dans ce navigateur. Vérifiez ses autorisations de stockage.", "unavailable");
  return new LocalCallAudioError("L’enregistrement audio local n’a pas pu être sauvegardé. Vérifiez l’espace disponible et réessayez.", "storage");
}
function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { value.onsuccess = () => resolve(value.result); value.onerror = () => reject(value.error); });
}
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new LocalCallAudioError("Ce navigateur ne propose pas le stockage audio local IndexedDB.", "unavailable")); return; }
    let opened: IDBOpenDBRequest;
    try { opened = indexedDB.open(LOCAL_CALL_AUDIO_DATABASE_NAME, 1); } catch (error) { reject(storageError(error)); return; }
    opened.onupgradeneeded = () => {
      const db = opened.result;
      const recordings = db.createObjectStore(recordingsStore, { keyPath: "id" });
      recordings.createIndex("sessionId", "sessionId");
      const chunks = db.createObjectStore(chunksStore, { keyPath: ["recordingId", "sequence"] });
      chunks.createIndex("recordingId", "recordingId");
    };
    opened.onsuccess = () => { const db = opened.result; db.onversionchange = () => db.close(); resolve(db); };
    opened.onerror = () => reject(storageError(opened.error));
    opened.onblocked = () => reject(new LocalCallAudioError("Le stockage audio local attend la fermeture d’un ancien onglet. Fermez-le puis réessayez.", "unavailable"));
  });
}
async function transaction<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const db = await openDatabase();
  let tx: IDBTransaction;
  try { tx = db.transaction([recordingsStore, chunksStore], mode, mode === "readwrite" ? { durability: "strict" } : undefined); } catch (error) { db.close(); throw storageError(error); }
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error("Audio transaction aborted"));
    tx.onerror = () => { /* onabort supplies the final transaction error */ };
  });
  // A failed request may abort before the work continuation observes it.
  void finished.catch(() => {});
  try { const value = await work(tx); await finished; return value; }
  catch (error) { try { tx.abort(); } catch { /* already completed/aborted */ } await finished.catch(() => {}); throw storageError(error); }
  finally { db.close(); }
}
async function requireRecording(tx: IDBTransaction, id: string): Promise<StoredRecording> {
  const value = await request(tx.objectStore(recordingsStore).get(id)) as StoredRecording | undefined;
  if (!value) throw new LocalCallAudioError("Enregistrement audio local introuvable.", "not_found");
  return value;
}

export async function createLocalCallRecording(metadata: AudioRecordingMetadata): Promise<AudioRecording> {
  const id = checkedString(metadata.id, "Identifiant de l’enregistrement");
  const sessionId = checkedString(metadata.sessionId, "Session CRM");
  const contactLabel = checkedString(metadata.contactLabel, "Contact", 500, true);
  const createdAt = checkedDate(metadata.createdAt, "Date de début");
  const endedAt = metadata.endedAt === null ? null : checkedDate(metadata.endedAt, "Date de fin");
  const mimeType = checkedString(metadata.mimeType, "Format audio", 255, true);
  const status = checkedStatus(metadata.status);
  if (metadata.source !== "microphone" && metadata.source !== "microphone_and_call") throw new LocalCallAudioError("Source audio invalide.", "invalid");
  const value: StoredRecording = { id, sessionId, contactLabel, createdAt, endedAt, mimeType, status, source: metadata.source, byteLength: 0, nextSequence: 0 };
  return transaction("readwrite", async tx => { await request(tx.objectStore(recordingsStore).add(value)); return publicRecording(value); });
}

/** Sequence allocation, Blob write and byte counter commit in one transaction. */
export async function appendLocalCallAudioChunk(recordingId: string, blob: Blob): Promise<AudioRecording> {
  checkedString(recordingId, "Identifiant de l’enregistrement");
  if (!(blob instanceof Blob)) throw new LocalCallAudioError("Fragment audio invalide.", "invalid");
  return transaction("readwrite", async tx => {
    const current = await requireRecording(tx, recordingId);
    if (!blob.size) return publicRecording(current);
    const byteLength = current.byteLength + blob.size;
    if (!Number.isSafeInteger(byteLength)) throw new LocalCallAudioError("Enregistrement trop volumineux pour ce navigateur.", "storage");
    const chunk: StoredChunk = { recordingId, sequence: current.nextSequence, data: blob };
    await request(tx.objectStore(chunksStore).add(chunk));
    const next = { ...current, byteLength, nextSequence: current.nextSequence + 1 };
    await request(tx.objectStore(recordingsStore).put(next));
    return publicRecording(next);
  });
}

export async function updateLocalCallRecording(id: string, patch: AudioRecordingPatch): Promise<AudioRecording> {
  checkedString(id, "Identifiant de l’enregistrement");
  if (Object.keys(patch).some(key => !["contactLabel", "endedAt", "mimeType", "status"].includes(key))) throw new LocalCallAudioError("L’identité, la source et la taille de l’enregistrement ne sont pas modifiables.", "invalid");
  const changes: AudioRecordingPatch = {};
  if (patch.contactLabel !== undefined) changes.contactLabel = checkedString(patch.contactLabel, "Contact", 500, true);
  if (patch.endedAt !== undefined) changes.endedAt = patch.endedAt === null ? null : checkedDate(patch.endedAt, "Date de fin");
  if (patch.mimeType !== undefined) changes.mimeType = checkedString(patch.mimeType, "Format audio", 255, true);
  if (patch.status !== undefined) changes.status = checkedStatus(patch.status);
  return transaction("readwrite", async tx => {
    const current = await requireRecording(tx, id);
    if (changes.mimeType !== undefined && changes.mimeType !== current.mimeType && current.byteLength > 0) throw new LocalCallAudioError("Le format d’un audio déjà enregistré ne peut pas être remplacé.", "invalid");
    const next = { ...current, ...changes };
    await request(tx.objectStore(recordingsStore).put(next));
    return publicRecording(next);
  });
}

export async function listLocalCallRecordings(sessionId: string): Promise<AudioRecording[]> {
  checkedString(sessionId, "Session CRM");
  return transaction("readonly", async tx => {
    const values = await request(tx.objectStore(recordingsStore).index("sessionId").getAll(sessionId)) as StoredRecording[];
    return values.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).map(publicRecording);
  });
}

export async function readLocalCallAudio(id: string): Promise<Blob> {
  checkedString(id, "Identifiant de l’enregistrement");
  return transaction("readonly", async tx => {
    const current = await requireRecording(tx, id);
    const chunks = await request(tx.objectStore(chunksStore).index("recordingId").getAll(id)) as StoredChunk[];
    chunks.sort((a, b) => a.sequence - b.sequence);
    return new Blob(chunks.map(chunk => chunk.data), { type: current.mimeType });
  });
}

export async function deleteLocalCallRecording(id: string): Promise<void> {
  checkedString(id, "Identifiant de l’enregistrement");
  return transaction("readwrite", async tx => {
    const chunks = tx.objectStore(chunksStore);
    const keys = await request(chunks.index("recordingId").getAllKeys(id));
    for (const key of keys) await request(chunks.delete(key));
    await request(tx.objectStore(recordingsStore).delete(id));
  });
}

/**
 * Explicit crash recovery only. The caller must first exclude an active capture
 * in another tab (e.g. with a Web Lock). Listing/reading never changes statuses.
 * A crash has no observed stop time: endedAt remains unknown when it was null.
 */
export async function markLocalCallRecordingsInterrupted(sessionId: string): Promise<AudioRecording[]> {
  checkedString(sessionId, "Session CRM");
  return transaction("readwrite", async tx => {
    const store = tx.objectStore(recordingsStore);
    const values = await request(store.index("sessionId").getAll(sessionId)) as StoredRecording[];
    const changed: AudioRecording[] = [];
    for (const current of values) {
      if (current.status !== "recording" && current.status !== "paused") continue;
      const next = { ...current, status: "interrupted" as const };
      await request(store.put(next)); changed.push(publicRecording(next));
    }
    return changed;
  });
}
