import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getProspectCrmDatabase } from "./prospect-factory-crm-db";
import { KNOWLEDGE_BLOCK_DEFINITIONS, knowledgeBlockDraftSchema, knowledgeBlockPatchSchema, type CommercialChannel, type KnowledgeBlock, type KnowledgeBlockDraft, type KnowledgeBlockRef, type KnowledgeDocument, type KnowledgeDocumentSummary, type KnowledgeLibrary, type KnowledgeReview } from "./commercial-knowledge-contract";

export class CommercialKnowledgeError extends Error { constructor(message: string, public status = 422) { super(message); } }
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
type Row = { payload_json: string; version?: number; archived?: number; request_hash?: string };
function db() {
  const d = getProspectCrmDatabase();
  d.exec(`CREATE TABLE IF NOT EXISTS commercial_knowledge_documents(id TEXT PRIMARY KEY,version INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS commercial_knowledge_document_versions(document_id TEXT NOT NULL REFERENCES commercial_knowledge_documents(id) ON DELETE CASCADE,version INTEGER NOT NULL,payload_json TEXT NOT NULL,PRIMARY KEY(document_id,version));
    CREATE TABLE IF NOT EXISTS commercial_knowledge_blocks(id TEXT PRIMARY KEY,version INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0,request_key TEXT UNIQUE,request_hash TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS commercial_knowledge_block_versions(block_id TEXT NOT NULL REFERENCES commercial_knowledge_blocks(id) ON DELETE CASCADE,version INTEGER NOT NULL,payload_json TEXT NOT NULL,PRIMARY KEY(block_id,version));`);
  return d;
}
const normalized = (value: string) => value.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").trim();
export function getKnowledgeDocumentVersion(id: string, version?: number): KnowledgeDocument | null {
  const row = db().prepare(`SELECT v.payload_json,d.archived FROM commercial_knowledge_documents d JOIN commercial_knowledge_document_versions v ON v.document_id=d.id AND v.version=COALESCE(?,d.version) WHERE d.id=?`).get(version ?? null, id) as Row | undefined;
  return row ? { ...JSON.parse(row.payload_json), status: row.archived ? "archived" : "active" } : null;
}
function summary(document: KnowledgeDocument): KnowledgeDocumentSummary { const { text: _text, ...result } = document; void _text; return result; }
export function listKnowledgeDocumentVersions(id: string): KnowledgeDocumentSummary[] {
  return (db().prepare("SELECT payload_json FROM commercial_knowledge_document_versions WHERE document_id=? ORDER BY version DESC").all(id) as Row[]).map(r => summary(JSON.parse(r.payload_json)));
}
export function saveKnowledgeDocument(input: { title: string; text: string; documentId?: string; expectedVersion?: number; format?: KnowledgeDocument["format"]; fileName?: string | null; sourceDate?: string | null; warnings?: string[]; hash?: string }): KnowledgeDocument {
  const text = normalized(input.text), title = input.title.trim();
  if (!title || title.length > 240 || text.length < 20 || text.length > 100000) throw new CommercialKnowledgeError("Le document doit contenir un titre et entre 20 et 100 000 caractères exploitables.");
  if (input.sourceDate && (!/^\d{4}-\d{2}-\d{2}$/.test(input.sourceDate) || !Number.isFinite(Date.parse(input.sourceDate)) || new Date(input.sourceDate).toISOString().slice(0, 10) !== input.sourceDate)) throw new CommercialKnowledgeError("Date de référence invalide.");
  const d = db(); d.exec("BEGIN IMMEDIATE");
  try {
    const current = input.documentId ? getKnowledgeDocumentVersion(input.documentId) : null;
    if (input.documentId && !current) throw new CommercialKnowledgeError("Ce document est introuvable.", 404);
    if (current?.status === "archived") throw new CommercialKnowledgeError("Ce document est archivé.", 409);
    const hash = input.hash || digest(text);
    if (current && current.text === text && current.title === title && current.sourceDate === (input.sourceDate ?? null) && current.hash === hash) { d.exec("COMMIT"); return current; }
    if (!current) {
      const duplicate = d.prepare("SELECT v.payload_json FROM commercial_knowledge_documents h JOIN commercial_knowledge_document_versions v ON v.document_id=h.id AND v.version=h.version WHERE h.archived=0 AND json_extract(v.payload_json,'$.hash')=? AND json_extract(v.payload_json,'$.title')=? AND COALESCE(json_extract(v.payload_json,'$.sourceDate'),'')=? LIMIT 1").get(hash, title, input.sourceDate || "") as Row | undefined;
      if (duplicate) { d.exec("COMMIT"); return JSON.parse(duplicate.payload_json) as KnowledgeDocument; }
    }
    if (current && current.version !== input.expectedVersion) throw new CommercialKnowledgeError("Ce document a changé. Rechargez sa dernière version.", 409);
    const timestamp = new Date().toISOString(), id = current?.id || randomUUID(), version = (current?.version || 0) + 1;
    const document: KnowledgeDocument = { id, version, title, text, format: input.format || "text", fileName: input.fileName || null, hash, characterCount: text.length, sourceDate: input.sourceDate || null, status: "active", warnings: [...new Set(input.warnings || [])].slice(0, 12), createdAt: current?.createdAt || timestamp, updatedAt: timestamp };
    if (!current) d.prepare("INSERT INTO commercial_knowledge_documents(id,version,created_at,updated_at) VALUES(?,?,?,?)").run(id, version, timestamp, timestamp);
    else d.prepare("UPDATE commercial_knowledge_documents SET version=?,updated_at=? WHERE id=?").run(version, timestamp, id);
    d.prepare("INSERT INTO commercial_knowledge_document_versions(document_id,version,payload_json) VALUES(?,?,?)").run(id, version, JSON.stringify(document));
    d.exec("COMMIT"); return document;
  } catch (error) { d.exec("ROLLBACK"); throw error; }
}
export function archiveKnowledgeDocument(id: string, expectedVersion: number) {
  const current = getKnowledgeDocumentVersion(id);
  if (!current) throw new CommercialKnowledgeError("Document introuvable.", 404);
  if (current.version !== expectedVersion) throw new CommercialKnowledgeError("Le document a changé.", 409);
  db().prepare("UPDATE commercial_knowledge_documents SET archived=1,updated_at=? WHERE id=?").run(new Date().toISOString(), id);
  return getKnowledgeDocumentVersion(id)!;
}
function hasAffirmativeStrongClaim(value: string): boolean {
  // Keep negation local: a later sentence or contrasting clause can still make
  // an absolute promise, including inside an exclusions/limits field.
  const clauses = value.split(/[\n.!?;]+|\b(?:mais|pourtant|cependant|toutefois|en revanche)\b|,\s*(?=(?:nous|notre|nos|vous|il|elle|ils|elles)\b)/iu);
  return clauses.some(clause => [...clause.matchAll(/garanti\p{L}*|100\s*%|sans risque|toujours|engagement ferme/giu)].some(match => {
    const before = clause.slice(0, match.index).toLowerCase(), after = clause.slice(match.index! + match[0].length).toLowerCase();
    const prohibition = /\b(?:ne\s+(?:pas|jamais)|[eé]viter|interdire|interdiction|proscrire|exclure)\b/u.test(before);
    const negated = /\baucun(?:e|es|s)?\b|\b(?:pas|jamais|non|sans|ni)\s+(?:[\p{L}’'-]+\s+){0,4}$/u.test(before);
    const negatedVerb = /(?:\bne\s+|\bn[’']\s*)$/u.test(before) && /^\s*(?:pas|jamais)\b/u.test(after);
    const forbiddenAfter = /^\s*(?:(?:est|sont|reste|restent)\s+)?(?:interdit\p{L}*|proscrit\p{L}*|exclu\p{L}*|à éviter)\b/u.test(after);
    return !(prohibition || negated || negatedVerb || forbiddenAfter);
  }));
}
export function reviewKnowledgeBlock(block: KnowledgeBlockDraft): KnowledgeReview {
  const blockers: KnowledgeReview["blockers"] = [], warnings: KnowledgeReview["warnings"] = [], questions: string[] = [];
  const definition = KNOWLEDGE_BLOCK_DEFINITIONS.find(item => item.kind === block.kind)!;
  for (const field of definition.fields) {
    const value = block.fields[field.key]?.trim();
    if (field.required && !value) { blockers.push({ code: "MISSING_FIELD", field: field.key, message: `À compléter : ${field.label}.` }); questions.push(field.placeholder || field.label); }
    if (field.required && value && (/(?:\[|<)\s*(?:à|a)\s+(?:compl[eé]ter|renseigner|d[eé]finir)\s*(?:\]|>)/i.test(value) || /^(?:TODO|TBD)(?:\b|$)/i.test(value))) blockers.push({ code: "PLACEHOLDER_FIELD", field: field.key, message: `Remplacez la trame par une information réelle : ${field.label}.` });
    if (value && field.options && !field.options.some(option => option.value === value)) blockers.push({ code: "INVALID_CHOICE", field: field.key, message: `Choix invalide : ${field.label}.` });
  }
  for (const key of Object.keys(block.fields)) if (!definition.fields.some(field => field.key === key)) blockers.push({ code: "UNKNOWN_FIELD", field: key, message: `Champ non prévu pour ce bloc : ${key}.` });
  if (block.sourceMode === "document" && !block.sourceRefs?.length) blockers.push({ code: "SOURCE_REQUIRED", message: "Reliez au moins un extrait du document utilisé." });
  if (block.sourceMode === "manual") warnings.push({ code: "MANUAL_SOURCE", message: "Saisie manuelle : la validation confirme que vous assumez ces informations." });
  for (const reference of block.sourceRefs || []) {
    const document = getKnowledgeDocumentVersion(reference.documentId, reference.version), latest = getKnowledgeDocumentVersion(reference.documentId);
    if (!document) { blockers.push({ code: "SOURCE_NOT_FOUND", message: "Une version de document source est introuvable." }); continue; }
    if (document.status === "archived") blockers.push({ code: "SOURCE_ARCHIVED", message: `La source « ${document.title} » est archivée.` });
    if (latest?.version !== reference.version) blockers.push({ code: "SOURCE_CHANGED", message: `La source « ${document.title} » a une nouvelle version ; réexaminez ce bloc et ses extraits.` });
    if (!document.text.includes(reference.excerpt)) blockers.push({ code: "EXCERPT_MISMATCH", message: `L’extrait ne figure pas exactement dans « ${document.title} » v${reference.version}.` });
    if (document.sourceDate && Date.now() - Date.parse(document.sourceDate) > 365 * 86400000) warnings.push({ code: "OLD_SOURCE", message: `La référence « ${document.title} » date de plus d’un an ; confirmez sa validité actuelle.` });
  }
  if (block.kind === "proof" && block.fields.authorization !== "external_approved") blockers.push({ code: "PROOF_NOT_AUTHORIZED", field: "authorization", message: "L’usage externe de cette preuve doit être explicitement autorisé avant sa validation." });
  if (block.kind === "proof" && block.fields.authorization === "external_approved" && /usage\s+interne\s+uniquement|interne\s+uniquement|ne\s+(?:pas|jamais)\s+(?:diffuser|publier)|internal\s+only|not\s+for\s+external/i.test(block.fields.limits || "")) blockers.push({ code: "PROOF_PERMISSION_CONFLICT", field: "limits", message: "L’autorisation d’usage externe contredit les limites de cette preuve. Clarifiez ce qui peut réellement être publié." });
  const content = Object.values(block.fields).join("\n");
  if (Object.values(block.fields).some(hasAffirmativeStrongClaim)) { warnings.push({ code: "STRONG_CLAIM", message: "Une promesse absolue ou chiffrée doit être justifiée et limitée à ce qui est autorisé." }); questions.push("Quelle preuve et quelles conditions permettent cette affirmation ?"); }
  if (block.sourceMode === "document") {
    const numbers = [...new Set(content.match(/\d+(?:[.,]\d+)?\s*(?:%|€|euros?|jours?|semaines?|mois|ans?)/gi) || [])];
    const excerpts = (block.sourceRefs || []).map(r => r.excerpt).join("\n").replace(/\s/g, "").toLowerCase();
    if (numbers.some(number => !excerpts.includes(number.replace(/\s/g, "").toLowerCase()))) blockers.push({ code: "UNSUPPORTED_NUMBER", message: "Une valeur chiffrée ou un délai ne figure pas dans les extraits sélectionnés." });
  }
  if (/confidentiel|ne pas diffuser|internal only/i.test(content)) warnings.push({ code: "CONFIDENTIAL_CONTENT", message: "Ce bloc mentionne un contenu interne ou confidentiel : vérifiez sa formulation externe." });
  return { blockers, warnings, questions: [...new Set(questions)] };
}
function storedBlock(id: string, version?: number): KnowledgeBlock | null {
  const row = db().prepare("SELECT v.payload_json,b.archived FROM commercial_knowledge_blocks b JOIN commercial_knowledge_block_versions v ON v.block_id=b.id AND v.version=COALESCE(?,b.version) WHERE b.id=?").get(version ?? null, id) as Row | undefined;
  if (!row) return null;
  const block = JSON.parse(row.payload_json) as KnowledgeBlock;
  return { ...block, ...(row.archived && version === undefined ? { status: "archived" as const } : {}), review: reviewKnowledgeBlock(block) };
}
export function getKnowledgeBlockVersion(id: string, version?: number) { return storedBlock(id, version); }
export function createKnowledgeBlock(input: KnowledgeBlockDraft & { requestId?: string }, actorRole = "DATA_ADMIN") {
  const { requestId, ...rest } = input, draft = knowledgeBlockDraftSchema.parse(rest);
  const d = db(), requestHash = digest(JSON.stringify(draft)); d.exec("BEGIN IMMEDIATE");
  try {
    if (requestId) { const duplicate = d.prepare("SELECT id,request_hash FROM commercial_knowledge_blocks WHERE request_key=?").get(requestId) as { id: string; request_hash: string } | undefined; if (duplicate) { if (duplicate.request_hash !== requestHash) throw new CommercialKnowledgeError("Cette clé de création correspond à un autre contenu.", 409); const result = storedBlock(duplicate.id)!; d.exec("COMMIT"); return result; } }
    const timestamp = new Date().toISOString(), id = randomUUID();
    const block: KnowledgeBlock = { ...draft, offerKey: draft.offerKey?.trim() || null, fields: Object.fromEntries(Object.entries(draft.fields).map(([k, v]) => [k, normalized(v)])), allowedChannels: [...new Set(draft.allowedChannels)], id, version: 1, status: "draft", createdAt: timestamp, updatedAt: timestamp, validatedAt: null, review: reviewKnowledgeBlock(draft) };
    d.prepare("INSERT INTO commercial_knowledge_blocks(id,version,request_key,request_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(id, 1, requestId || null, requestHash, timestamp, timestamp);
    d.prepare("INSERT INTO commercial_knowledge_block_versions(block_id,version,payload_json) VALUES(?,?,?)").run(id, 1, JSON.stringify({ ...block, createdByRole: actorRole }));
    d.exec("COMMIT"); return storedBlock(id)!;
  } catch (error) { d.exec("ROLLBACK"); throw error; }
}
export function updateKnowledgeBlock(id: string, input: unknown, actorRole = "DATA_ADMIN", options: { withinTransaction?: boolean } = {}) {
  const patch = knowledgeBlockPatchSchema.parse(input), d = db();
  const begin = options.withinTransaction ? "SAVEPOINT commercial_knowledge_block_write" : "BEGIN IMMEDIATE";
  const commit = options.withinTransaction ? "RELEASE SAVEPOINT commercial_knowledge_block_write" : "COMMIT";
  const rollback = options.withinTransaction ? "ROLLBACK TO SAVEPOINT commercial_knowledge_block_write; RELEASE SAVEPOINT commercial_knowledge_block_write" : "ROLLBACK";
  d.exec(begin);
  try {
    const current = storedBlock(id); if (!current) throw new CommercialKnowledgeError("Bloc introuvable.", 404);
    if (current.version !== patch.expectedVersion) throw new CommercialKnowledgeError("Ce bloc a changé. Rechargez sa dernière version.", 409);
    if (current.status === "archived") { if (patch.action === "archive") { d.exec(commit); return current; } throw new CommercialKnowledgeError("Ce bloc est archivé.", 409); }
    const timestamp = new Date().toISOString();
    if (patch.action === "archive") { d.prepare("UPDATE commercial_knowledge_blocks SET archived=1,updated_at=? WHERE id=?").run(timestamp, id); d.exec(commit); return storedBlock(id)!; }
    if (patch.action === "validate") {
      const review = reviewKnowledgeBlock(current);
      if (review.blockers.length) throw new CommercialKnowledgeError(review.blockers.map(issue => issue.message).join(" "));
      if (current.status === "validated") { d.exec(commit); return current; }
      const next = { ...current, status: "validated" as const, validatedAt: timestamp, updatedAt: timestamp, review, validatedByRole: actorRole };
      d.prepare("UPDATE commercial_knowledge_block_versions SET payload_json=? WHERE block_id=? AND version=?").run(JSON.stringify(next), id, current.version);
      d.prepare("UPDATE commercial_knowledge_blocks SET updated_at=? WHERE id=?").run(timestamp, id); d.exec(commit); return next;
    }
    const draft = knowledgeBlockDraftSchema.parse({ kind: current.kind, title: patch.title, offerKey: patch.offerKey || null, fields: patch.fields, allowedChannels: patch.allowedChannels, sourceMode: patch.sourceMode, sourceRefs: patch.sourceRefs });
    const next: KnowledgeBlock = { ...current, ...draft, offerKey: draft.offerKey || null, version: current.version + 1, status: "draft", validatedAt: null, updatedAt: timestamp, review: reviewKnowledgeBlock(draft) };
    d.prepare("INSERT INTO commercial_knowledge_block_versions(block_id,version,payload_json) VALUES(?,?,?)").run(id, next.version, JSON.stringify(next));
    d.prepare("UPDATE commercial_knowledge_blocks SET version=?,updated_at=? WHERE id=?").run(next.version, timestamp, id); d.exec(commit); return next;
  } catch (error) { d.exec(rollback); throw error; }
}
/** Drafts are allowed only for a generation preview; this never changes approval. */
export function resolveGenerationKnowledgeBlocks(refs: KnowledgeBlockRef[], channel: CommercialChannel, options: { allowDrafts?: boolean } = {}): KnowledgeBlock[] {
  if (!refs.length || refs.length > 30) throw new CommercialKnowledgeError("Sélectionnez entre un et trente blocs.");
  if (new Set(refs.map(r => r.blockId)).size !== refs.length) throw new CommercialKnowledgeError("Un bloc ne peut être sélectionné qu’une fois.");
  const result = refs.map(reference => {
    const block = storedBlock(reference.blockId, reference.version), latest = storedBlock(reference.blockId);
    if (!block || !latest) throw new CommercialKnowledgeError("Un bloc sélectionné est introuvable.", 404);
    if (latest.status === "archived" || latest.version !== reference.version || (block.status !== "validated" && !(options.allowDrafts && block.status === "draft"))) throw new CommercialKnowledgeError(`Le bloc « ${block.title} » doit être validé dans sa version courante.`, 409);
    if (!block.allowedChannels.includes(channel)) throw new CommercialKnowledgeError(`Le bloc « ${block.title} » n’est pas autorisé pour ce canal.`);
    if (block.review.blockers.length) throw new CommercialKnowledgeError(`Le bloc « ${block.title} » demande une nouvelle vérification : ${block.review.blockers.map(i => i.message).join(" ")}`, 409);
    return block;
  });
  const offers = new Set(result.map(b => b.offerKey?.trim().toLowerCase()).filter(Boolean));
  if (offers.size > 1) throw new CommercialKnowledgeError("Ces blocs appartiennent à plusieurs offres. Choisissez une offre cohérente.");
  return result;
}
export function resolveValidatedKnowledgeBlocks(refs: KnowledgeBlockRef[], channel: CommercialChannel): KnowledgeBlock[] {
  return resolveGenerationKnowledgeBlocks(refs, channel);
}
export function listCommercialKnowledge(): KnowledgeLibrary {
  const d = db();
  return { documents: (d.prepare("SELECT id FROM commercial_knowledge_documents ORDER BY updated_at DESC LIMIT 200").all() as Array<{ id: string }>).map(r => summary(getKnowledgeDocumentVersion(r.id)!)), blocks: (d.prepare("SELECT id FROM commercial_knowledge_blocks ORDER BY updated_at DESC LIMIT 300").all() as Array<{ id: string }>).map(r => storedBlock(r.id)!), definitions: KNOWLEDGE_BLOCK_DEFINITIONS };
}
