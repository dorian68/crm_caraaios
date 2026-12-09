import type { FoncierPriceComparable, FoncierPriceEstimate, FoncierPriceInput } from "./foncier-price-contract";

export const FONCIER_PRICE_METHOD = "dvf-single-source-row/commune/surface-0.5-2/median-R7/v1";
export const FONCIER_PRICE_MINIMUM_COMPARABLES = 5;
export type FoncierPriceCandidate = {
  deliveryId: string; mutationKey: string; sourceYear: number; saleDate: string | null; nature: string | null;
  valueEur: number | null; parcelCount: number; sourceLineCount: number; distinctLineCount: number;
  properties: Record<string, unknown>; vintage: string | null; resourceUrl: string | null;
};
type Classification = { comparable: FoncierPriceComparable; reason: null } | { comparable: null; reason: string };
const rejected = (reason: string): Classification => ({ comparable: null, reason });
const string = (value: unknown): string => typeof value === "string" ? value.trim() : "";
function number(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim() || !/^-?\d+(?:[.,]\d+)?$/.test(value.trim())) return null;
  const result = Number(value.trim().replace(",", "."));
  return Number.isFinite(result) ? result : null;
}
function date(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
export function classifyFoncierPriceCandidate(candidate: FoncierPriceCandidate, input: FoncierPriceInput, period: { from: string; to: string }): Classification {
  if (candidate.nature !== "Vente") return rejected("non_standard_sale");
  if (candidate.parcelCount !== 1) return rejected("multiple_or_missing_parcels");
  if (candidate.sourceLineCount !== 1 || candidate.distinctLineCount !== 1) return rejected("multiple_source_rows");
  if (!(typeof candidate.valueEur === "number" && Number.isFinite(candidate.valueEur) && candidate.valueEur > 0 && candidate.valueEur <= Number.MAX_SAFE_INTEGER)) return rejected("invalid_price");
  if (!date(candidate.saleDate) || candidate.saleDate < period.from || candidate.saleDate > period.to) return rejected("outside_period");
  if (candidate.sourceYear !== Number(candidate.saleDate.slice(0, 4))) return rejected("inconsistent_source_year");
  const properties = candidate.properties;
  if (!Array.isArray(properties.rows) || properties.rows.length !== 1 || !properties.rows[0] || typeof properties.rows[0] !== "object") return rejected("ambiguous_source_rows");
  const row = properties.rows[0] as Record<string, unknown>;
  const parcelIds = properties.parcel_ids;
  if (!Array.isArray(parcelIds) || parcelIds.length !== 1 || typeof parcelIds[0] !== "string" || !/^971\d{5}[A-Z0-9]{2}\d{4}$/.test(parcelIds[0]) || !parcelIds[0].startsWith(input.commune) || string(row.id_parcelle) !== parcelIds[0] || string(row.code_commune) !== input.commune) return rejected("invalid_parcel_reference");
  if (!string(row.numero_disposition) || string(row.nature_mutation) !== "Vente" || row.date_mutation !== candidate.saleDate) return rejected("inconsistent_disposition");
  const rowPrice = number(row.valeur_fonciere);
  const values = properties.value_candidates_eur;
  const declaredPrice = Array.isArray(values) && values.length === 1 ? number(values[0]) : null;
  if (rowPrice === null || Math.abs(rowPrice - candidate.valueEur) > 0.005 || declaredPrice === null || Math.abs(declaredPrice - candidate.valueEur) > 0.005) return rejected("conflicting_prices");
  if (number(properties.source_line_count) !== 1 || number(properties.distinct_line_count) !== 1 || number(properties.parcel_count) !== 1) return rejected("inconsistent_source_counts");
  const type = string(row.type_local), lotCount = number(row.nombre_lots);
  let surface: number | null;
  let segment: string;
  if (input.assetType === "apartment") {
    if (type !== "Appartement") return rejected("different_asset_type");
    // A single fiscal row can still bundle several legal lots. Keep the V1
    // deliberately narrower rather than allocate its whole price to one lot.
    if (lotCount === null || !Number.isInteger(lotCount) || lotCount < 0 || lotCount > 1 || Array.isArray(row.lots) && row.lots.length > 1) return rejected("multiple_or_unknown_lots");
    surface = number(row.surface_reelle_bati);
    segment = "apartment";
  } else {
    const built = number(row.surface_reelle_bati);
    if (string(row.surface_reelle_bati) && built === null) return rejected("invalid_surface");
    if (type || (built ?? 0) !== 0) return rejected("built_or_mixed_land");
    if (lotCount !== 0) return rejected("multiple_or_unknown_lots");
    if (!input.landCulture || string(row.code_nature_culture) !== input.landCulture) return rejected("different_land_culture");
    surface = number(row.surface_terrain);
    segment = `land_${input.landCulture}`;
  }
  if (surface === null || surface <= 0 || !Number.isSafeInteger(surface)) return rejected("invalid_surface");
  if (surface < input.surfaceM2 * .5 || surface > input.surfaceM2 * 2) return rejected("outside_surface_band");
  const pricePerM2 = candidate.valueEur / surface;
  if (!Number.isFinite(pricePerM2) || pricePerM2 <= 0) return rejected("invalid_unit_price");
  return { reason: null, comparable: { id: `${candidate.deliveryId}:${candidate.mutationKey}`, date: candidate.saleDate,
    priceEur: candidate.valueEur, surfaceM2: surface, pricePerM2, parcelId: parcelIds[0], segment,
    deliveryId: candidate.deliveryId, sourceYear: candidate.sourceYear, vintage: candidate.vintage, resourceUrl: candidate.resourceUrl } };
}
/** R7: linear interpolation at p * (n - 1), computed on full-precision ratios. */
export function foncierPriceQuantile(sorted: number[], probability: number): number {
  if (!sorted.length || sorted.some(value => !Number.isFinite(value)) || !Number.isFinite(probability) || probability < 0 || probability > 1) throw new RangeError("Quantile sans échantillon ou probabilité invalide.");
  const position = probability * (sorted.length - 1), low = Math.floor(position), high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}
export function estimateFoncierPrice(comparables: FoncierPriceComparable[], surfaceM2: number): FoncierPriceEstimate | null {
  if (!Number.isFinite(surfaceM2) || surfaceM2 <= 0 || comparables.length < FONCIER_PRICE_MINIMUM_COMPARABLES) return null;
  const sorted = comparables.map(item => item.pricePerM2).sort((a, b) => a - b);
  if (sorted.some(value => !Number.isFinite(value) || value <= 0)) return null;
  const median = foncierPriceQuantile(sorted, .5), low = foncierPriceQuantile(sorted, .25), high = foncierPriceQuantile(sorted, .75);
  if ([median, low, high, median * surfaceM2, low * surfaceM2, high * surfaceM2].some(value => !Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER || value < 0)) return null;
  // Whole euros for projected values; unit prices retain three significant
  // digits so agricultural land below 1 €/m² never becomes a false zero.
  const unit = (value: number) => Number(value.toPrecision(3));
  return { medianPricePerM2: unit(median), p25PricePerM2: unit(low), p75PricePerM2: unit(high),
    medianValueEur: Math.round(median * surfaceM2), lowValueEur: Math.round(low * surfaceM2), highValueEur: Math.round(high * surfaceM2) };
}
