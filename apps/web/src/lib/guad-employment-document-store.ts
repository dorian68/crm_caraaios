import "server-only";

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MAGIC = Buffer.from("GUADCV01", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_METADATA_BYTES = 16 * 1024;
const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
const DOCUMENT_REF_PATTERN = /^cvdoc:v1:[0-9a-f-]{36}$/;

const runtime = process as unknown as { cwd(): string; env: Record<string, string | undefined> };

export type EmploymentDocumentScope = {
  tenantId: string;
  workspaceId: string;
  userId: string;
};

export type EmploymentDocumentMetadata = {
  version: 1;
  ref: string;
  kind: "text" | "rtf" | "pdf" | "docx";
  fileName: string;
  mimeType: string;
  byteLength: number;
  originalHash: string;
  contentHash: string;
  createdAt: string;
  retentionDeadline: string;
};

export class EmploymentDocumentStoreError extends Error {
  readonly code: "configuration" | "unavailable" | "not_found" | "corrupt";

  constructor(code: EmploymentDocumentStoreError["code"], message: string) {
    super(message);
    this.name = "EmploymentDocumentStoreError";
    this.code = code;
  }
}

function storageRoot() {
  const configured = runtime.env.EMPLOYMENT_DOCUMENT_STORE_PATH?.trim();
  if (!configured) return resolve(runtime.cwd(), "data", "private", "employment-documents");
  return resolve(/* turbopackIgnore: true */ runtime.cwd(), configured);
}

function decodeConfiguredKey(value: string) {
  const trimmed = value.trim();
  const decoded = /^[a-f0-9]{64}$/i.test(trimmed) ? Buffer.from(trimmed, "hex") : Buffer.from(trimmed, "base64");
  if (decoded.byteLength !== 32) throw new EmploymentDocumentStoreError("configuration", "La clé de chiffrement des CV doit contenir exactement 32 octets.");
  if (!/^[a-f0-9]{64}$/i.test(trimmed)) {
    const canonicalInput = trimmed.replace(/=+$/, "");
    const canonicalDecoded = decoded.toString("base64").replace(/=+$/, "");
    if (canonicalInput !== canonicalDecoded) throw new EmploymentDocumentStoreError("configuration", "La clé de chiffrement des CV doit être encodée en base64 ou en hexadécimal.");
  }
  return decoded;
}

function localMasterKey() {
  const root = storageRoot();
  mkdirSync(root, { recursive: true });
  const keyPath = join(root, ".local-master-key");
  try {
    const existing = readFileSync(keyPath);
    if (existing.byteLength !== 32) throw new EmploymentDocumentStoreError("configuration", "La clé locale du stockage CV est invalide.");
    return existing;
  } catch (error) {
    if (error instanceof EmploymentDocumentStoreError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new EmploymentDocumentStoreError("unavailable", "Le stockage privé des CV est indisponible.");
  }

  const generated = randomBytes(32);
  try {
    writeFileSync(keyPath, generated, { flag: "wx", mode: 0o600 });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      const existing = readFileSync(keyPath);
      if (existing.byteLength === 32) return existing;
    }
    throw new EmploymentDocumentStoreError("unavailable", "La clé locale du stockage CV n’a pas pu être créée.");
  }
}

function masterKey() {
  const configured = runtime.env.EMPLOYMENT_DOCUMENT_MASTER_KEY?.trim();
  if (configured) return decodeConfiguredKey(configured);
  const production = runtime.env.NODE_ENV === "production";
  const localPreview = runtime.env.GUAD_INSECURE_LOCAL_PREVIEW === "1";
  if (production && !localPreview) throw new EmploymentDocumentStoreError("configuration", "EMPLOYMENT_DOCUMENT_MASTER_KEY est obligatoire en production.");
  return localMasterKey();
}

function scopeAad(scope: EmploymentDocumentScope, ref: string) {
  return Buffer.from(`guad-employment-document\u0000${scope.tenantId}\u0000${scope.workspaceId}\u0000${scope.userId}\u0000${ref}`, "utf8");
}

function objectPath(scope: EmploymentDocumentScope, ref: string) {
  if (!DOCUMENT_REF_PATTERN.test(ref)) throw new EmploymentDocumentStoreError("not_found", "Document source introuvable.");
  const digest = createHash("sha256").update(scopeAad(scope, ref)).digest("hex");
  return join(storageRoot(), digest.slice(0, 2), digest.slice(2, 4), `${digest}.cvdoc`);
}

function mimeType(kind: EmploymentDocumentMetadata["kind"]) {
  if (kind === "pdf") return "application/pdf";
  if (kind === "docx") return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (kind === "rtf") return "application/rtf";
  return "text/plain;charset=utf-8";
}

function safeFileName(value: string | null, kind: EmploymentDocumentMetadata["kind"]) {
  const extension = kind === "text" ? "txt" : kind;
  const clean = basename(value || `cv-source.${extension}`).replace(/[\u0000-\u001f\u007f"<>:|?*]/g, "_").trim().slice(0, 160);
  return clean || `cv-source.${extension}`;
}

function encrypt(scope: EmploymentDocumentScope, metadata: EmploymentDocumentMetadata, bytes: Uint8Array) {
  const metadataBytes = Buffer.from(JSON.stringify(metadata), "utf8");
  if (metadataBytes.byteLength > MAX_METADATA_BYTES) throw new EmploymentDocumentStoreError("configuration", "Les métadonnées du document source sont trop volumineuses.");
  const plaintext = Buffer.allocUnsafe(4 + metadataBytes.byteLength + bytes.byteLength);
  plaintext.writeUInt32BE(metadataBytes.byteLength, 0);
  metadataBytes.copy(plaintext, 4);
  Buffer.from(bytes).copy(plaintext, 4 + metadataBytes.byteLength);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  cipher.setAAD(scopeAad(scope, metadata.ref));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  plaintext.fill(0);
  return Buffer.concat([MAGIC, iv, tag, ciphertext]);
}

function parseMetadata(value: unknown): EmploymentDocumentMetadata {
  const candidate = value as Partial<EmploymentDocumentMetadata> | null;
  if (!candidate || candidate.version !== 1 || typeof candidate.ref !== "string" || !DOCUMENT_REF_PATTERN.test(candidate.ref) || !["text", "rtf", "pdf", "docx"].includes(candidate.kind ?? "") || typeof candidate.fileName !== "string" || typeof candidate.mimeType !== "string" || typeof candidate.byteLength !== "number" || !Number.isSafeInteger(candidate.byteLength) || candidate.byteLength < 0 || candidate.byteLength > MAX_DOCUMENT_BYTES || typeof candidate.originalHash !== "string" || !/^[a-f0-9]{64}$/.test(candidate.originalHash) || typeof candidate.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(candidate.contentHash) || typeof candidate.createdAt !== "string" || !Number.isFinite(Date.parse(candidate.createdAt)) || typeof candidate.retentionDeadline !== "string" || !Number.isFinite(Date.parse(candidate.retentionDeadline))) {
    throw new EmploymentDocumentStoreError("corrupt", "Le document source chiffré est invalide.");
  }
  return candidate as EmploymentDocumentMetadata;
}

function decrypt(scope: EmploymentDocumentScope, ref: string, envelope: Buffer) {
  if (envelope.byteLength < MAGIC.byteLength + IV_BYTES + TAG_BYTES + 4 || !envelope.subarray(0, MAGIC.byteLength).equals(MAGIC)) throw new EmploymentDocumentStoreError("corrupt", "Le document source chiffré est invalide.");
  const ivStart = MAGIC.byteLength;
  const tagStart = ivStart + IV_BYTES;
  const ciphertextStart = tagStart + TAG_BYTES;
  try {
    const decipher = createDecipheriv("aes-256-gcm", masterKey(), envelope.subarray(ivStart, tagStart));
    decipher.setAAD(scopeAad(scope, ref));
    decipher.setAuthTag(envelope.subarray(tagStart, ciphertextStart));
    const plaintext = Buffer.concat([decipher.update(envelope.subarray(ciphertextStart)), decipher.final()]);
    const metadataLength = plaintext.readUInt32BE(0);
    if (metadataLength <= 0 || metadataLength > MAX_METADATA_BYTES || 4 + metadataLength > plaintext.byteLength) throw new EmploymentDocumentStoreError("corrupt", "Le document source chiffré est invalide.");
    const metadata = parseMetadata(JSON.parse(plaintext.subarray(4, 4 + metadataLength).toString("utf8")));
    if (metadata.ref !== ref) throw new EmploymentDocumentStoreError("corrupt", "La référence du document source est incohérente.");
    const bytes = Buffer.from(plaintext.subarray(4 + metadataLength));
    plaintext.fill(0);
    if (bytes.byteLength !== metadata.byteLength || createHash("sha256").update(bytes).digest("hex") !== metadata.contentHash) {
      bytes.fill(0);
      throw new EmploymentDocumentStoreError("corrupt", "L’intégrité du document source ne peut pas être vérifiée.");
    }
    return { metadata, bytes: new Uint8Array(bytes) };
  } catch (error) {
    if (error instanceof EmploymentDocumentStoreError) throw error;
    throw new EmploymentDocumentStoreError("corrupt", "Le document source ne peut pas être déchiffré.");
  }
}

export function isStoredEmploymentDocumentRef(ref: string) {
  return DOCUMENT_REF_PATTERN.test(ref);
}

export function employmentDocumentStorageIsReady() {
  try {
    masterKey();
    mkdirSync(storageRoot(), { recursive: true });
    return true;
  } catch {
    return false;
  }
}

export function storeEmploymentDocument(scope: EmploymentDocumentScope, input: { bytes: Uint8Array; kind: EmploymentDocumentMetadata["kind"]; fileName: string | null; originalHash: string; retentionDeadline: string }) {
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_DOCUMENT_BYTES) throw new EmploymentDocumentStoreError("configuration", "La taille du document source est invalide.");
  if (!/^[a-f0-9]{64}$/.test(input.originalHash) || !Number.isFinite(Date.parse(input.retentionDeadline)) || Date.parse(input.retentionDeadline) <= Date.now()) throw new EmploymentDocumentStoreError("configuration", "Les métadonnées de conservation du document source sont invalides.");
  const ref = `cvdoc:v1:${randomUUID()}`;
  const metadata: EmploymentDocumentMetadata = {
    version: 1,
    ref,
    kind: input.kind,
    fileName: safeFileName(input.fileName, input.kind),
    mimeType: mimeType(input.kind),
    byteLength: input.bytes.byteLength,
    originalHash: input.originalHash,
    contentHash: createHash("sha256").update(input.bytes).digest("hex"),
    createdAt: new Date().toISOString(),
    retentionDeadline: input.retentionDeadline
  };
  const envelope = encrypt(scope, metadata, input.bytes);
  const path = objectPath(scope, ref);
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(temporaryPath, envelope, { flag: "wx", mode: 0o600 });
    renameSync(temporaryPath, path);
  } catch {
    try { unlinkSync(temporaryPath); } catch { /* best effort for a private temporary object */ }
    throw new EmploymentDocumentStoreError("unavailable", "Le document source n’a pas pu être enregistré dans le stockage privé.");
  }
  return metadata;
}

export function readEmploymentDocument(scope: EmploymentDocumentScope, ref: string) {
  const path = objectPath(scope, ref);
  let envelope: Buffer;
  try {
    envelope = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new EmploymentDocumentStoreError("not_found", "Document source introuvable.");
    throw new EmploymentDocumentStoreError("unavailable", "Le stockage privé du document source est indisponible.");
  }
  if (envelope.byteLength > MAX_DOCUMENT_BYTES + MAX_METADATA_BYTES + 128) throw new EmploymentDocumentStoreError("corrupt", "Le document source chiffré dépasse sa taille autorisée.");
  const result = decrypt(scope, ref, envelope);
  if (Date.parse(result.metadata.retentionDeadline) <= Date.now()) {
    result.bytes.fill(0);
    try { unlinkSync(path); } catch { /* the object is already inaccessible after expiry */ }
    throw new EmploymentDocumentStoreError("not_found", "Le document source a expiré.");
  }
  return result;
}

export function deleteEmploymentDocument(scope: EmploymentDocumentScope, ref: string) {
  if (!isStoredEmploymentDocumentRef(ref)) return false;
  const path = objectPath(scope, ref);
  try {
    unlinkSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new EmploymentDocumentStoreError("unavailable", "Le document source n’a pas pu être supprimé du stockage privé.");
  }
}
