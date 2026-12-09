import "server-only";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { foncierProjectRoot } from "./foncier-db";
import type { FoncierPriceComparable, FoncierPriceInput, FoncierPriceResult, FoncierPriceSource } from "./foncier-price-contract";
import { classifyFoncierPriceCandidate, estimateFoncierPrice, FONCIER_PRICE_METHOD } from "./foncier-price-valuation";

type Row = Record<string, unknown>;
const MAX_MUTATIONS = 25_000;
const TABLES = ["foncier_market_schema", "foncier_market_publications", "foncier_market_versions", "foncier_market_mutations", "foncier_market_commune_mutations", "foncier_market_deliveries"];
const text = (value: unknown): string | null => typeof value === "string" && value ? value : null;
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
function json<T>(value: unknown, fallback: T): T { if (typeof value !== "string") return fallback; try { return JSON.parse(value) as T; } catch { return fallback; } }
export function foncierMarketPath() { return resolve(process.env.FONCIER_MARKET_DB_PATH || resolve(foncierProjectRoot(), "data/foncier-market.sqlite")); }
function empty(input: FoncierPriceInput): FoncierPriceResult {
  const apartment = input.assetType === "apartment";
  return { status: "data_not_loaded", calculatedAt: new Date().toISOString(), subject: { communeCode: input.commune, assetType: input.assetType, surfaceM2: input.surfaceM2, landCulture: apartment ? null : input.landCulture ?? null },
    estimate: null, comparables: [], comparableCount: 0, totalCandidates: 0, excludedCounts: {}, minimumComparables: 5, limit: input.limit, offset: input.offset,
    method: { id: FONCIER_PRICE_METHOD, label: "Ventes comparables de la commune", priceBasis: "Prix global d’une vente mono-bien, compté une seule fois",
      comparableSurfaceBasis: apartment ? "surface_reelle_bati" : "surface_terrain",
      surfaceBand: { minM2: input.surfaceM2 * .5, maxM2: input.surfaceM2 * 2, minFactor: .5, maxFactor: 2 },
      quantileMethod: "linear-R7", geography: "commune", note: "Médiane et quartiles 25–75 % des prix au m² des ventes retenues ; projection sur la surface saisie, sans correction temporelle ni modèle de rentabilité." },
    coverage: { from: null, to: null, requestedYears: [], loadedYears: [], latestSaleDate: null, publicationId: null, importedAt: null },
    sources: [], message: "Les transactions nécessaires à ce calcul ne sont pas encore chargées pour cette commune.",
    limitations: ["La fourchette décrit les ventes retenues ; elle n’est ni un intervalle de confiance ni une expertise du bien.",
      "Les prix concernent des ventes passées et ne tiennent pas compte de l’état, de l’étage, de la vue, des travaux ou des conditions particulières de vente.",
      apartment ? "La surface réelle bâtie DVF est fiscale. Elle n’est pas assimilée automatiquement à une surface habitable ou Carrez certifiée. La surface saisie de l’appartement reste une hypothèse distincte de la parcelle."
        : "La culture fiscale sélectionnée est une hypothèse de comparaison. AB ne garantit pas la constructibilité ; le zonage GPU ne change pas automatiquement ce segment.",
      ...(!apartment ? ["Ce repère de terrain seul ne valorise pas les constructions, leur démolition ou un potentiel de promotion."] : [])] };
}
function unavailable(result: FoncierPriceResult, status: FoncierPriceResult["status"], message: string): FoncierPriceResult {
  return { ...result, status, estimate: null, message };
}
function sourcesForVersion(db: DatabaseSync, ids: string[]): FoncierPriceSource[] {
  if (!ids.length || ids.length > 100) return [];
  return (db.prepare(`SELECT * FROM foncier_market_deliveries WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY source_year,id`).all(...ids) as Row[]).map(row => ({ deliveryId: String(row.id), year: Number(row.source_year), vintage: text(row.vintage), resourceUrl: text(row.resource_url), importedAt: text(row.imported_at) }));
}
/** Public, read-only snapshot of a separately published market index. */
export function getFoncierPrice(input: FoncierPriceInput): FoncierPriceResult {
  let result = empty(input);
  const path = foncierMarketPath();
  if (!existsSync(path)) return result;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=3000; BEGIN");
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Row[]).map(row => row.name));
    if (TABLES.some(table => !tables.has(table))) return unavailable(result, "configuration_required", "Le stockage des prix doit être initialisé par son import dédié.");
    const marker = db.prepare("SELECT kind FROM foncier_market_schema WHERE version=1").get() as Row | undefined;
    if (marker?.kind !== "public-dvf-market") return unavailable(result, "configuration_required", "Le stockage des prix ne correspond pas à l’index public attendu.");
    const version = db.prepare(`SELECT v.* FROM foncier_market_publications p JOIN foncier_market_versions v ON v.id=p.version_id WHERE p.commune_code=?`).get(input.commune) as Row | undefined;
    if (!version) return result;
    if (version.status !== "published") return unavailable(result, "configuration_required", "La publication des prix n’est pas validée.");
    const metadata = json<Row>(version.metadata_json, {});
    const requested = json<unknown[]>(version.requested_years_json, []).filter((year): year is number => typeof year === "number" && Number.isInteger(year) && year >= 2000 && year <= 2100);
    const ids = Array.isArray(metadata.delivery_ids) ? [...new Set(metadata.delivery_ids.filter((id): id is string => typeof id === "string"))] : [];
    const sources = sourcesForVersion(db, ids);
    const loaded = [...new Set(sources.map(source => source.year))].sort();
    const from = text(version.coverage_from), to = text(version.coverage_to);
    result = { ...result, sources, coverage: { from, to, requestedYears: requested, loadedYears: loaded, latestSaleDate: null, publicationId: String(version.id), importedAt: text(version.published_at ?? version.created_at) } };
    if (!ids.length || sources.length !== ids.length || metadata.complete_requested_years !== true || !requested.length || requested.some(year => !loaded.includes(year)) || !from || !to) {
      return unavailable(result, "data_not_loaded", "L’historique demandé n’est pas entièrement chargé ; aucun prix n’est calculé à partir d’une livraison incomplète.");
    }
    if (loaded.some(year => sources.filter(source => source.year === year).length !== 1)) {
      return unavailable(result, "inconsistent_data", "Plusieurs livraisons couvrent une même année ; une publication cohérente est requise avant de calculer un prix.");
    }
    const rows = db.prepare(`SELECT m.delivery_id,m.mutation_key,m.source_year,m.sale_date,m.nature,m.value_eur,m.parcel_count,m.source_line_count,m.distinct_line_count,d.vintage,d.resource_url,
      CASE WHEN m.nature='Vente' AND m.parcel_count=1 AND m.source_line_count=1 AND m.distinct_line_count=1
           AND length(CAST(m.properties_json AS BLOB))<=65536 THEN m.properties_json ELSE NULL END AS bounded_properties_json
      FROM foncier_market_commune_mutations cm
      JOIN foncier_market_mutations m ON m.version_id=cm.version_id AND m.delivery_id=cm.delivery_id AND m.mutation_key=cm.mutation_key
      LEFT JOIN foncier_market_deliveries d ON d.id=m.delivery_id
      WHERE cm.version_id=? AND cm.commune_code=?
      ORDER BY m.sale_date DESC,m.delivery_id,m.mutation_key`).iterate(String(version.id), input.commune);
    const accepted: FoncierPriceComparable[] = [];
    const excluded: Record<string, number> = {};
    let total = 0, latestSaleDate: string | null = null;
    const declared = new Set(ids);
    const deliveryYears = new Map(sources.map(source => [source.deliveryId, source.year]));
    for (const item of rows) {
      const row = item as Row;
      if (++total > MAX_MUTATIONS) return unavailable(result, "configuration_required", "Le volume de transactions dépasse la limite de calcul de cette version.");
      if (!declared.has(String(row.delivery_id))) return unavailable(result, "inconsistent_data", "Une transaction dépend d’une livraison absente de la publication déclarée.");
      if (Number(row.source_year) !== deliveryYears.get(String(row.delivery_id))) return unavailable(result, "inconsistent_data", "Une transaction ne correspond pas à l’année de sa livraison déclarée.");
      const saleDate = text(row.sale_date);
      if (saleDate && (!latestSaleDate || saleDate > latestSaleDate)) latestSaleDate = saleDate;
      const classification = classifyFoncierPriceCandidate({ deliveryId: String(row.delivery_id), mutationKey: String(row.mutation_key), sourceYear: Number(row.source_year), saleDate,
        nature: text(row.nature), valueEur: number(row.value_eur), parcelCount: Number(row.parcel_count), sourceLineCount: Number(row.source_line_count), distinctLineCount: Number(row.distinct_line_count),
        properties: json<Row>(row.bounded_properties_json, {}), vintage: text(row.vintage), resourceUrl: text(row.resource_url) }, input, { from, to });
      if (classification.comparable) accepted.push(classification.comparable);
      else excluded[classification.reason] = (excluded[classification.reason] || 0) + 1;
    }
    const estimate = estimateFoncierPrice(accepted, input.surfaceM2);
    return { ...result, status: estimate ? "available" : accepted.length >= 5 ? "inconsistent_data" : "insufficient_data", estimate,
      comparables: accepted.slice(input.offset, input.offset + input.limit).map(comparable => ({ ...comparable, pricePerM2: Number(comparable.pricePerM2.toPrecision(3)) })),
      comparableCount: accepted.length, totalCandidates: total, excludedCounts: excluded,
      coverage: { ...result.coverage, latestSaleDate },
      message: estimate ? "Repère calculé sur les ventes comparables retenues de la commune." : accepted.length >= 5 ? "Les montants dépassent les limites de calcul fiable ; aucun prix n’est affiché." : `Seulement ${accepted.length} vente${accepted.length > 1 ? "s" : ""} comparable${accepted.length > 1 ? "s" : ""} ; cinq sont nécessaires pour afficher un repère de prix.` };
  } catch {
    return unavailable(result, "configuration_required", "Le stockage des prix est indisponible ou incompatible. Vérifier l’import dédié.");
  } finally { if (db) { try { db.exec("ROLLBACK"); } catch { /* Opening a damaged file can fail before BEGIN. */ } db.close(); } }
}
