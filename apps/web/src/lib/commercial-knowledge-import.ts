import "server-only";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { extractPdfDocument } from "./prospect-web-reader";
import { CommercialKnowledgeError, getKnowledgeDocumentVersion } from "./commercial-knowledge-db";
import { KNOWLEDGE_BLOCK_DEFINITIONS, COMMERCIAL_CHANNELS, type KnowledgeBlockDraft, type KnowledgeDocument, type KnowledgeKind } from "./commercial-knowledge-contract";

export const KNOWLEDGE_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const KNOWLEDGE_MAX_TEXT_CHARS = 100000;
export type ImportedKnowledgeText = { text: string; format: KnowledgeDocument["format"]; fileName: string; hash: string; warnings: string[] };
function inspectDocx(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new CommercialKnowledgeError("Archive DOCX incomplète.");
  const count = view.getUint16(end + 10, true), directorySize = view.getUint32(end + 12, true); let cursor = view.getUint32(end + 16, true);
  if (!count || count > 500 || directorySize + cursor > end || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new CommercialKnowledgeError("Archive DOCX non prise en charge.");
  let expanded = 0, compressed = 0, hasDocument = false, hasTypes = false;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) throw new CommercialKnowledgeError("Structure DOCX invalide.");
    const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true), size = view.getUint32(cursor + 24, true), packed = view.getUint32(cursor + 20, true), nameLength = view.getUint16(cursor + 28, true), extra = view.getUint16(cursor + 30, true), comment = view.getUint16(cursor + 32, true);
    const next = cursor + 46 + nameLength + extra + comment;
    if (next > end || flags & 1 || ![0, 8].includes(method) || size > 12 * 1024 * 1024) throw new CommercialKnowledgeError("DOCX chiffré ou décompression excessive.");
    const name = new TextDecoder().decode(bytes.slice(cursor + 46, cursor + 46 + nameLength)).replaceAll("\\", "/");
    if (name.startsWith("/") || /^[a-z]:/i.test(name) || name.split("/").includes("..") || /vbaProject\.bin|embeddings\//i.test(name)) throw new CommercialKnowledgeError("Le DOCX contient un élément actif ou un chemin non autorisé.");
    hasDocument ||= name === "word/document.xml"; hasTypes ||= name === "[Content_Types].xml";
    expanded += size; compressed += packed; cursor = next;
  }
  if (!hasDocument || !hasTypes || expanded > 24 * 1024 * 1024 || expanded > Math.max(1, compressed) * 100) throw new CommercialKnowledgeError("Le DOCX dépasse les limites de lecture ou sa structure est incomplète.");
}
async function docxText(bytes: Uint8Array) {
  const base = process.cwd().replaceAll("\\", "/").endsWith("/apps/web") ? process.cwd() : resolve(process.cwd(), "apps/web");
  const worker = resolve(base, "scripts/commercial-knowledge-docx-worker.mjs");
  return new Promise<{ text: string; warnings: string[] }>((ok, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=192", worker], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, NODE_ENV: "production" } });
    let output = "", settled = false;
    const fail = (message: string) => { if (settled) return; settled = true; clearTimeout(timer); child.kill(); reject(new CommercialKnowledgeError(message)); };
    const timer = setTimeout(() => fail("La lecture du DOCX a dépassé dix secondes."), 10000);
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); if (output.length > 600000) fail("Le document contient trop de texte."); }); child.stderr.resume();
    child.once("error", () => fail("Le lecteur DOCX n’a pas pu démarrer."));
    child.once("close", code => { if (settled) return; clearTimeout(timer); if (code !== 0) return fail("Le DOCX ne peut pas être lu."); try { const value = JSON.parse(output); if (typeof value.text !== "string") return fail("Réponse du lecteur DOCX invalide."); settled = true; ok({ text: value.text, warnings: Array.isArray(value.warnings) ? value.warnings : [] }); } catch { fail("Le DOCX ne contient pas de texte exploitable."); } });
    child.stdin.on("error", () => {}); child.stdin.end(JSON.stringify({ bytesBase64: Buffer.from(bytes).toString("base64") }));
  });
}
export async function importKnowledgeFile(input: { bytes: Uint8Array; fileName: string; mimeType?: string }): Promise<ImportedKnowledgeText> {
  if (!input.bytes.length || input.bytes.length > KNOWLEDGE_MAX_FILE_BYTES) throw new CommercialKnowledgeError("Ajoutez un document de moins de 8 Mo.");
  const extension = input.fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  if (!extension || !["txt", "md", "pdf", "docx"].includes(extension)) throw new CommercialKnowledgeError("Formats acceptés : TXT, Markdown, PDF texte et DOCX.");
  const expected: Record<string, string[]> = { txt: ["text/plain"], md: ["text/plain", "text/markdown"], pdf: ["application/pdf"], docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"] };
  const mime = input.mimeType?.split(";")[0].trim().toLowerCase();
  if (mime && mime !== "application/octet-stream" && !expected[extension].includes(mime)) throw new CommercialKnowledgeError("Le format du fichier et son type annoncé ne correspondent pas.");
  let text = "", warnings: string[] = [];
  if (extension === "pdf") {
    let result: Awaited<ReturnType<typeof extractPdfDocument>>;
    try { result = await extractPdfDocument(input.bytes); } catch (error) { throw new CommercialKnowledgeError(error instanceof Error ? error.message : "Ce PDF ne peut pas être lu."); }
    text = result.text; warnings = result.warnings;
    if (result.pageCount > 30) warnings.push("Le PDF a été limité aux trente premières pages.");
  } else if (extension === "docx") {
    if (Buffer.from(input.bytes.slice(0, 4)).toString("hex") !== "504b0304") throw new CommercialKnowledgeError("Signature DOCX invalide.");
    inspectDocx(input.bytes); ({ text, warnings } = await docxText(input.bytes));
  } else {
    if (Buffer.from(input.bytes.slice(0, 5)).toString("ascii") === "%PDF-" || Buffer.from(input.bytes.slice(0, 4)).toString("hex") === "504b0304") throw new CommercialKnowledgeError("Ce fichier binaire ne correspond pas à un document texte.");
    const sample = input.bytes.slice(0, 4096), binary = [...sample].filter(value => value === 0 || value < 9 || value > 13 && value < 32).length;
    if (binary / sample.length > .02) throw new CommercialKnowledgeError("Le fichier texte contient des données binaires.");
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(input.bytes); } catch { throw new CommercialKnowledgeError("Enregistrez ce document texte en UTF-8."); }
  }
  text = text.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim();
  if (text.length > KNOWLEDGE_MAX_TEXT_CHARS) { text = text.slice(0, KNOWLEDGE_MAX_TEXT_CHARS); warnings.push("Le texte importé est limité à 100 000 caractères ; vérifiez les sections absentes avant de créer les blocs."); }
  if (text.length < 20) throw new CommercialKnowledgeError("Ce document ne contient pas assez de texte exploitable. Un PDF numérisé nécessite une version avec texte.");
  const format: KnowledgeDocument["format"] = extension === "md" ? "markdown" : extension === "txt" ? "text" : extension === "pdf" ? "pdf" : "docx";
  return { text, format, fileName: input.fileName.slice(0, 240), hash: createHash("sha256").update(input.bytes).digest("hex"), warnings: [...new Set(warnings)] };
}

const aliases: Record<string, string[]> = { scope: ["périmètre", "perimetre", "offre", "scope"], deliverables: ["livrables", "deliverables"], limits: ["limites", "exclusions", "conditions", "limits"], nextStep: ["prochaine étape", "prochaine etape", "next step"], problem: ["problème", "probleme", "douleur", "problem"], benefit: ["bénéfice", "benefice", "valeur", "benefit"], mechanism: ["mécanisme", "mecanisme", "comment", "mechanism"], roles: ["fonctions", "personas", "cibles", "roles"], context: ["contexte", "context"], triggers: ["signaux", "déclencheurs", "declencheurs", "triggers"], exclusions: ["exclusions", "à exclure", "a exclure"], claim: ["affirmation autorisée", "affirmation autorisee", "claim"], evidence: ["preuve", "source", "evidence"], authorization: ["autorisation", "authorization"], objection: ["objection"], response: ["réponse", "reponse", "response"], question: ["question"], tone: ["ton", "tone"], addressing: ["adresse", "vouvoiement", "addressing"], avoid: ["à éviter", "a eviter", "interdits", "avoid"], signature: ["signature"], steps: ["étapes", "etapes", "cadence", "steps"], stopRules: ["règles d’arrêt", "regles d'arret", "stop rules"], objective: ["objectif", "objective"], opening: ["accroche", "opening"], questions: ["questions"], branches: ["scénarios", "scenarios", "branches", "embranchements"] };
const cleanHeading = (value: string) => value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[’']/g, " ").replace(/^[#\s*_-]+|[#\s*_:—–-]+$/g, "").replace(/\s+/g, " ").trim();
export function proposeKnowledgeBlocks(documentId: string, version?: number, selectedKind?: KnowledgeKind) {
  const document = getKnowledgeDocumentVersion(documentId, version);
  if (!document || document.status === "archived") throw new CommercialKnowledgeError("Document source introuvable ou archivé.", 404);
  const lines = document.text.split("\n"), sections = new Map<string, string>(); let active: string | null = null, content: string[] = [];
  const known = new Set([...Object.values(aliases).flat(), ...KNOWLEDGE_BLOCK_DEFINITIONS.flatMap(d => d.fields.flatMap(f => [f.key, f.label]))].map(cleanHeading));
  const flush = () => { if (active && content.join("\n").trim()) sections.set(active, content.join("\n").trim()); };
  for (const line of lines) {
    const pair = line.match(/^\s*(?:#{1,6}\s*)?([^:\n]{2,70})\s*:\s*(.*)$/), heading = cleanHeading(pair?.[1] || line);
    if (known.has(heading)) { flush(); active = heading; content = pair?.[2] ? [pair[2]] : []; }
    else content.push(line);
  }
  flush();
  const proposals: KnowledgeBlockDraft[] = [];
  for (const definition of KNOWLEDGE_BLOCK_DEFINITIONS.filter(d => !selectedKind || d.kind === selectedKind)) {
    const fields: Record<string, string> = {}, excerpts: string[] = [];
    for (const field of definition.fields) {
      const values = [...(aliases[field.key] || []), field.key, field.label].map(cleanHeading).map(key => sections.get(key)).filter((s): s is string => Boolean(s));
      fields[field.key] = values[0]?.slice(0, 12000) || "";
      if (values[0]) excerpts.push(values[0]);
    }
    if (!selectedKind && Object.values(fields).filter(Boolean).length < 2) continue;
    // A document cannot approve its own use as an external client/reference claim.
    if (definition.kind === "proof") fields.authorization = "to_confirm";
    const refs = [...new Set(excerpts)].map(excerpt => ({ documentId: document.id, version: document.version, excerpt: excerpt.slice(0, 6000) })).slice(0, 20);
    proposals.push({ kind: definition.kind, title: `${definition.label} · ${document.title}`.slice(0, 240), offerKey: null, fields, allowedChannels: [...COMMERCIAL_CHANNELS], sourceMode: "document", sourceRefs: refs.length ? refs : [{ documentId: document.id, version: document.version, excerpt: document.text.slice(0, 2000) }] });
  }
  return { proposals, warnings: ["Propositions issues des rubriques explicites du document, sans validation automatique. Les champs absents restent à compléter.", ...(proposals.length ? [] : ["Aucune rubrique standard reconnue. Choisissez un type de bloc pour obtenir une trame à compléter avec ce document."])] };
}
