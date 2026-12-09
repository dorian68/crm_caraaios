import "server-only";
import { createHash } from "node:crypto";
import { fetchOfficialPublicData } from "@/lib/public-data-http";

export const DECP_CURRENT_URL = "https://data.economie.gouv.fr/explore/dataset/decp-2022-marches-valides/";
const DECP_RECORDS_URL = "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/decp-2022-marches-valides/records";
export const DECP_PARSER_VERSION = "decp-2022-v1";
export type DecpMode = "off" | "shadow" | "pilot" | "serve";
export type DecpRuntimeConfig = Readonly<{ mode: DecpMode; generation: string; namespace: string }>;
let lastRuntimeSignature = "";
let runtimeRevision = 0;

export function getDecpRuntimeConfig(): DecpRuntimeConfig {
  const configured = process.env.PUBLIC_DATA_DECP_MODE;
  const mode: DecpMode = configured === "shadow" || configured === "pilot" || configured === "serve" ? configured : "off";
  const rawGeneration = process.env.PUBLIC_DATA_DECP_GENERATION ?? DECP_PARSER_VERSION;
  const generation = /^[A-Za-z0-9._-]{1,100}$/.test(rawGeneration) ? rawGeneration : DECP_PARSER_VERSION;
  const signature = `${mode}:${generation}:${DECP_PARSER_VERSION}`;
  if (signature !== lastRuntimeSignature) { lastRuntimeSignature = signature; runtimeRevision++; }
  return Object.freeze({ mode, generation, namespace: `${signature}:${runtimeRevision}` });
}

export type DecpHolder = { identifier: string; identifierType: string; siren: string | null; matchesRequestedCompany: boolean };
export type DecpModification = { id: string; date: string | null; publicationDate: string | null; publishedAmount: number | null; durationMonths: number | null };
export type PublicContract = {
  id: string; title: string; date: string | null; amount: number | null; durationMonths: number | null;
  buyer: string | null; procedure: string | null; nature: string | null; cpv: string | null;
  cpvLabel: string | null; executionPlace: string | null; source: string; sourceUrl: string; confidence: number;
  buyerIdentifier?: string; nativeId?: string; publicationDate?: string | null; publishedAmount?: number | null;
  isJointAward?: boolean; amountScope?: "sole_holder_contract" | "joint_contract_total";
  holders?: DecpHolder[]; modifications?: DecpModification[]; modificationCount?: number;
};
export type DecpDiagnostics = {
  rowsRead: number; matchedRows: number; duplicateRows: number; rejectedRows: number; conflictingMarkets: number;
  invalidModifications: number; unknownGroupingRows: number; sourceTotalRows: number; pagesRead: number; sourceChanged: boolean;
};
export type PublicContractsResult = {
  total: number; totalAmount: number | null; latestDate: string | null; contracts: PublicContract[];
  provider?: "decp-2022"; parserVersion?: string; generation?: string; sourceUrl?: string;
  publishedTotalAmount?: number | null; sharedContractCount?: number;
  amountScope?: "sole_holder_contracts_only"; truncated?: boolean;
  diagnostics?: DecpDiagnostics; sourceStatus?: "ok" | "empty" | "unavailable"; sourceDetail?: string;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function text(value: unknown): string | null { return typeof value === "string" && value.trim() ? value.trim() : null; }
function canonical(value: string) { return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim(); }
const MISSING_FIELDS = new Set(["CDL", "NC", "N/A", "NA", "ND", "N.D.", "-", "NON RENSEIGNE", "NON APPLICABLE", "SANS OBJET", "NEANT"]);
function missingField(value: string | null) { return value === null || MISSING_FIELDS.has(canonical(value)); }
function nonnegative(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
function isoDay(value: unknown): string | null {
  const raw = text(value);
  if (!raw || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(raw)) return null;
  const day = raw.slice(0, 10);
  const stamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day ? day : null;
}
function hash(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function validateSiren(siren: string) { if (!/^\d{9}$/.test(siren)) throw new Error("SIREN invalide"); }

type NormalizedRow = { contract: PublicContract; baseSignature: string; modification: DecpModification | null };
function normalizeRow(raw: unknown, siren: string, today: string, diagnostics: DecpDiagnostics): NormalizedRow | null {
  const row = record(raw);
  if (!row) { diagnostics.rejectedRows++; return null; }
  const holders: DecpHolder[] = [];
  for (const rank of [1, 2, 3]) {
    const identifier = text(row[`titulaire_id_${rank}`]);
    if (missingField(identifier)) continue;
    const rawType = text(row[`titulaire_typeidentifiant_${rank}`]);
    const identifierType = missingField(rawType) ? "UNKNOWN" : canonical(rawType!);
    if (!identifier) continue;
    const holderSiren = identifierType === "SIRET" && /^\d{14}$/.test(identifier) ? identifier.slice(0, 9) : null;
    if (!holders.some((holder) => holder.identifierType === identifierType && holder.identifier === identifier)) {
      holders.push({ identifier, identifierType, siren: holderSiren, matchesRequestedCompany: holderSiren === siren });
    }
  }
  if (!holders.some((holder) => holder.matchesRequestedCompany)) { diagnostics.rejectedRows++; return null; }
  const nativeId = text(row.id);
  const buyerIdentifier = text(row.acheteur_id);
  const date = isoDay(row.datenotification);
  const publicationDate = isoDay(row.datepublicationdonnees);
  if (!nativeId || nativeId.length > 256 || !buyerIdentifier || !/^\d{14}$/.test(buyerIdentifier)
    || !date || date > today || (row.datepublicationdonnees != null && (!publicationDate || publicationDate > today || date > publicationDate))) {
    diagnostics.rejectedRows++; return null;
  }
  holders.sort((a, b) => `${a.identifierType}:${a.identifier}`.localeCompare(`${b.identifierType}:${b.identifier}`));
  const publishedAmount = nonnegative(row.montant);
  const rawGrouping = text(row.typegroupementoperateurs);
  const grouping = missingField(rawGrouping) ? "PAS DE GROUPEMENT" : canonical(rawGrouping!);
  if (!["PAS DE GROUPEMENT", "CONJOINT", "SOLIDAIRE", "GROUPEMENT CONJOINT", "GROUPEMENT SOLIDAIRE"].includes(grouping)) {
    // An unfamiliar grouping value cannot establish a sole holder or a share of the published amount.
    diagnostics.unknownGroupingRows++; diagnostics.rejectedRows++; return null;
  }
  const isJointAward = holders.length > 1 || grouping !== "PAS DE GROUPEMENT";
  const contract: PublicContract = {
    id: `decp-2022:${hash([buyerIdentifier, nativeId]).slice(0, 32)}`, nativeId, buyerIdentifier,
    title: text(row.objet) ?? "Marché public", date, publicationDate,
    amount: isJointAward ? null : publishedAmount, publishedAmount,
    amountScope: isJointAward ? "joint_contract_total" : "sole_holder_contract", isJointAward,
    durationMonths: nonnegative(row.dureemois), buyer: null,
    procedure: text(row.procedure), nature: text(row.nature), cpv: text(row.codecpv), cpvLabel: null,
    executionPlace: text(row.lieuexecution_code), source: "DECP", sourceUrl: DECP_CURRENT_URL, confidence: 1, holders
  };
  let modification: DecpModification | null = null;
  const modificationId = text(row.idmodification);
  if (modificationId) {
    const modifiedAt = isoDay(row.datenotificationmodificationmodification);
    const modificationPublishedAt = isoDay(row.datepublicationdonneesmodificationmodification);
    if (!modifiedAt || modifiedAt < date || modifiedAt > today || (row.datepublicationdonneesmodificationmodification != null
      && (!modificationPublishedAt || modificationPublishedAt > today || modifiedAt > modificationPublishedAt))) diagnostics.invalidModifications++;
    else modification = {
      id: modificationId, date: modifiedAt, publicationDate: modificationPublishedAt,
      publishedAmount: nonnegative(row.montantmodification), durationMonths: nonnegative(row.dureemoismodification)
    };
  }
  diagnostics.matchedRows++;
  return { contract, modification, baseSignature: hash(contract) };
}

/** Normalize observations before counting. Published modifications are retained separately and never added to contract amounts. */
export function normalizeModernDecpRows(rows: unknown[], siren: string, options: { now?: Date; generation?: string; truncated?: boolean; sourceTotalRows?: number; pagesRead?: number; sourceChanged?: boolean } = {}): PublicContractsResult {
  validateSiren(siren);
  const today = (options.now ?? new Date()).toISOString().slice(0, 10);
  const diagnostics: DecpDiagnostics = { rowsRead: rows.length, matchedRows: 0, duplicateRows: 0, rejectedRows: 0,
    conflictingMarkets: 0, invalidModifications: 0, unknownGroupingRows: 0, sourceTotalRows: options.sourceTotalRows ?? rows.length,
    pagesRead: options.pagesRead ?? 0, sourceChanged: options.sourceChanged ?? false };
  const grouped = new Map<string, NormalizedRow[]>();
  for (const raw of rows) {
    const normalized = normalizeRow(raw, siren, today, diagnostics);
    if (!normalized) continue;
    const group = grouped.get(normalized.contract.id) ?? [];
    group.push(normalized); grouped.set(normalized.contract.id, group);
  }
  const contracts: PublicContract[] = [];
  for (const candidates of grouped.values()) {
    const latestPublication = candidates.map((row) => row.contract.publicationDate ?? row.contract.date ?? "").sort().at(-1);
    const latest = candidates.filter((row) => (row.contract.publicationDate ?? row.contract.date ?? "") === latestPublication);
    if (new Set(latest.map((row) => row.baseSignature)).size > 1) { diagnostics.conflictingMarkets++; continue; }
    const contract = { ...latest[0].contract };
    const modifications = new Map<string, DecpModification>();
    let modificationConflict = false;
    for (const candidate of candidates) {
      const modification = candidate.modification;
      if (!modification) continue;
      const previous = modifications.get(modification.id);
      if (previous && hash(previous) !== hash(modification)) modificationConflict = true;
      else modifications.set(modification.id, modification);
    }
    if (modificationConflict) { diagnostics.conflictingMarkets++; continue; }
    contract.modifications = [...modifications.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.id.localeCompare(b.id));
    contract.modificationCount = contract.modifications.length;
    diagnostics.duplicateRows += candidates.length - 1;
    contracts.push(contract);
  }
  contracts.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.id.localeCompare(b.id));
  const truncated = Boolean(options.truncated || diagnostics.sourceChanged);
  const soleAmounts = contracts.filter((row) => !row.isJointAward).map((row) => row.amount).filter((value): value is number => value !== null);
  const allAmounts = contracts.map((row) => row.publishedAmount).filter((value): value is number => value != null);
  const partial = truncated || diagnostics.rejectedRows > 0 || diagnostics.conflictingMarkets > 0 || diagnostics.invalidModifications > 0;
  const sourceStatus = contracts.length ? "ok" : (partial ? "unavailable" : "empty");
  return {
    total: contracts.length, totalAmount: !truncated && soleAmounts.length ? soleAmounts.reduce((a, b) => a + b, 0) : null,
    latestDate: contracts[0]?.date ?? null, contracts: contracts.slice(0, 20),
    provider: "decp-2022", parserVersion: DECP_PARSER_VERSION, generation: options.generation ?? DECP_PARSER_VERSION,
    sourceUrl: DECP_CURRENT_URL, publishedTotalAmount: !truncated && allAmounts.length ? allAmounts.reduce((a, b) => a + b, 0) : null,
    sharedContractCount: contracts.filter((row) => row.isJointAward).length, amountScope: "sole_holder_contracts_only", truncated, diagnostics,
    sourceStatus, sourceDetail: partial ? "Couverture partielle : consulter les lignes rejetées, conflits, modifications ou limites de pagination." : undefined
  };
}

const FIELDS = ["id", "nature", "objet", "codecpv", "procedure", "acheteur_id", "dureemois", "datenotification", "datepublicationdonnees", "montant", "typegroupementoperateurs", "lieuexecution_code", "lieuexecution_typecode",
  ...[1, 2, 3].flatMap((rank) => [`titulaire_id_${rank}`, `titulaire_typeidentifiant_${rank}`]),
  "idmodification", "montantmodification", "dureemoismodification", "datenotificationmodificationmodification", "datepublicationdonneesmodificationmodification"];

async function boundedJson(response: Response): Promise<unknown> {
  const limit = 2 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > limit) throw new Error("Réponse DECP trop volumineuse");
  if (!response.body) throw new Error("Réponse DECP vide");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); throw new Error("Réponse DECP trop volumineuse"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(buffer)); } catch { throw new Error("Schéma DECP invalide : JSON illisible"); }
}

/** Fixed public endpoint, exact typed SIRET matching, at most 300 rows/3 pages and an 8-second budget for the whole read. */
export async function loadModernDecpContracts(siren: string, options: { fetcher?: typeof fetch; now?: Date; pageSize?: number; maxPages?: number; generation?: string; signal?: AbortSignal } = {}): Promise<PublicContractsResult> {
  validateSiren(siren);
  const pageSize = Math.max(1, Math.min(100, Math.floor(options.pageSize ?? 100)));
  const maxPages = Math.max(1, Math.min(3, Math.floor(options.maxPages ?? 3)));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const rows: unknown[] = [];
  let total = 0, pagesRead = 0, sourceChanged = false, truncated = false;
  try {
    for (let page = 0; page < maxPages; page++) {
      const url = new URL(DECP_RECORDS_URL);
      url.searchParams.set("where", [1, 2, 3].map((rank) => `(titulaire_typeidentifiant_${rank}="SIRET" AND startswith(titulaire_id_${rank},"${siren}"))`).join(" OR "));
      url.searchParams.set("select", FIELDS.join(","));
      url.searchParams.set("order_by", "datepublicationdonnees DESC,id ASC,acheteur_id ASC");
      url.searchParams.set("limit", String(pageSize)); url.searchParams.set("offset", String(page * pageSize));
      const response = await (options.fetcher ?? fetchOfficialPublicData)(url, { signal, cache: "no-store", headers: { Accept: "application/json", "User-Agent": "Guadeloupe-Entreprises-DECP/1.0" } });
      if (!response.ok) throw new Error(`Fournisseur DECP indisponible (HTTP ${response.status})`);
      const payload = record(await boundedJson(response));
      if (!payload || !Array.isArray(payload.results) || payload.results.length > pageSize || !Number.isSafeInteger(payload.total_count) || Number(payload.total_count) < 0) throw new Error("Schéma DECP invalide");
      const pageTotal = Number(payload.total_count);
      if (pagesRead && total !== pageTotal) sourceChanged = true;
      total = pageTotal; pagesRead++; rows.push(...payload.results);
      if (rows.length >= total) break;
      if (payload.results.length < pageSize) { truncated = true; break; }
    }
    truncated ||= rows.length < total;
    return normalizeModernDecpRows(rows, siren, { now: options.now, generation: options.generation, truncated, sourceTotalRows: total, pagesRead, sourceChanged });
  } finally { clearTimeout(timer); }
}
