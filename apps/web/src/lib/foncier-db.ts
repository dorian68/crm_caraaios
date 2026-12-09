import "server-only";
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Geometry } from "geojson";
import { FONCIER_SOURCES, FONCIER_SOURCE_STATUSES, type FoncierCommune, type FoncierCoverage, type FoncierObservation, type FoncierParcelDetail, type FoncierParcelFeature, type FoncierParcelSearch, type FoncierSource, type FoncierSourceCode, type FoncierSourceStatus, type FoncierTransaction } from "./foncier-contract";
import { vacancyForParcelIn } from "./foncier-vacancy-db";

export function foncierProjectRoot() {
  const cwd = process.cwd();
  return basename(cwd) === "web" && basename(dirname(cwd)) === "apps" ? resolve(cwd, "../..") : cwd;
}
export function foncierPublicPath() { return resolve(process.env.FONCIER_DB_PATH || resolve(foncierProjectRoot(), "data/foncier.sqlite")); }
export function foncierPrivatePath() { return resolve(process.env.FONCIER_PRIVATE_DB_PATH || resolve(foncierProjectRoot(), "data/private/foncier-prospection.sqlite")); }
export class FoncierDataError extends Error {
  constructor(message: string, readonly code = "FONCIER_DATA_UNAVAILABLE", readonly status = 503) { super(message); }
}
type Row = Record<string, unknown>;
type Value = string | number | null;
export function parseFoncierJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}
function nullableNumber(value: unknown) { return typeof value === "number" && Number.isFinite(value) ? value : null; }
function text(value: unknown): string | null { return typeof value === "string" && value ? value : null; }
export function withFoncierPublic<T>(read: (db: DatabaseSync) => T, empty: () => T): T {
  const path = foncierPublicPath();
  if (!existsSync(path)) return empty();
  const db = new DatabaseSync(path, { readOnly: true });
  let snapshot = false;
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=3000;");
    db.exec("BEGIN"); snapshot = true;
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='foncier_current_parcels'").get()) throw new FoncierDataError("Le stockage foncier doit être initialisé par la commande d’import.");
    return read(db);
  } finally { try { if (snapshot) db.exec("ROLLBACK"); } finally { db.close(); } }
}

const sourceDefaults: Record<FoncierSourceCode, [string, string, string]> = {
  cadastre: ["Cadastre", "DGFiP / Etalab", "https://cadastre.data.gouv.fr/datasets/cadastre-etalab"],
  rnb: ["Référentiel national des bâtiments", "RNB", "https://rnb.beta.gouv.fr/"],
  gpu: ["Urbanisme", "IGN / Géoportail de l’urbanisme", "https://www.geoportail-urbanisme.gouv.fr/services/"],
  georisques: ["Risques recensés", "Géorisques / BRGM", "https://www.georisques.gouv.fr/"],
  deal_pprn: ["Périmètres réglementaires PPRN", "DEAL Guadeloupe", "https://pprn971guadeloupe.fr/"],
  dvf: ["Transactions immobilières", "DGFiP / Etalab", "https://www.data.gouv.fr/datasets/demandes-de-valeurs-foncieres-geolocalisees"],
  cartofriches: ["Friches inventoriées", "Cerema", "https://cartofriches.cerema.fr/"],
  sitadel: ["Autorisations d’urbanisme", "SDES", "https://www.data.gouv.fr/datasets/liste-des-permis-de-construire-et-autres-autorisations-durbanisme"],
  orthophoto: ["Photographies aériennes", "IGN", "https://cartes.gouv.fr/"],
  lovac: ["Logements vacants par commune", "DGALN / Cerema", "https://www.data.gouv.fr/datasets/logements-vacants-du-parc-prive-par-commune-departement-region-france-de-2020-a-2026"],
  cangt_vacancy: ["Locaux commerciaux signalés", "CANGT / DGFiP", "https://opendata.cangt.fr/explore/assets/locaux-commerciaux-vacants-cangt/"]
};
function sourceStatus(value: unknown): FoncierSourceStatus { return (FONCIER_SOURCE_STATUSES as readonly unknown[]).includes(value) ? value as FoncierSourceStatus : "pending"; }
export function sourcesIn(db: DatabaseSync | null, commune?: string): FoncierSource[] {
  if (db && commune && !db.prepare("SELECT code FROM foncier_communes WHERE code=? AND department='971'").get(commune)) throw new FoncierDataError("Commune hors du référentiel administratif de Guadeloupe.", "INVALID_COMMUNE", 422);
  const definitions = db?.prepare("SELECT * FROM foncier_sources").all() as Row[] | undefined;
  const rows = db?.prepare(`SELECT s.*,pub.version_id AS published_version_id,v.vintage,v.resource_url,v.imported_at,v.record_count,v.metadata_json AS published_metadata_json FROM foncier_source_status s LEFT JOIN foncier_publications pub ON pub.source=s.source AND pub.commune_code=s.commune_code LEFT JOIN foncier_versions v ON v.id=pub.version_id ${commune ? "WHERE s.commune_code=?" : ""} ORDER BY s.checked_at DESC`).all(...(commune ? [commune] : [])) as Row[] | undefined;
  const communeCount = db ? Number((db.prepare("SELECT COUNT(*) AS n FROM foncier_communes WHERE department='971'").get() as Row).n) : 0;
  return FONCIER_SOURCES.map(code => {
    const definition = definitions?.find(row => row.code === code);
    const matches = rows?.filter(row => row.source === code) ?? [];
    const latest = matches[0];
    // A later check outside a source's territory has no delivery. Department
    // provenance must describe an actual retained publication, not that check.
    const representative = commune ? latest : matches.find(row => text(row.published_version_id)) ?? latest;
    let status = sourceStatus(latest?.status);
    const available = matches.filter(row => ["available", "stale", "partial"].includes(String(row.status)));
    if (!commune && available.length && (available.length < communeCount || matches.some(row => !["available", "stale"].includes(String(row.status))))) status = "partial";
    const metadata = parseFoncierJson<Record<string, unknown>>(representative?.published_metadata_json, {});
    const originalCompleteness = metadata.completeness ?? metadata.coverage;
    const completeness = !commune && available.length && available.length < communeCount ? "partial" : originalCompleteness === "available" || originalCompleteness === "partial" ? originalCompleteness : "unknown";
    const limitation = [text(representative?.message), ...(Array.isArray(metadata.limitations) ? metadata.limitations.filter(item => typeof item === "string") : []), ...(completeness === "partial" ? ["Couverture partielle : les informations manquantes restent inconnues."] : [])].filter(Boolean).join(" ") || (!latest ? "Source non importée sur ce périmètre." : null);
    return { code, completeness, name: text(definition?.title) || sourceDefaults[code][0], publisher: text(definition?.publisher) || sourceDefaults[code][1], license: text(definition?.license) || "Licence à vérifier lors de la découverte de la ressource", catalogUrl: text(definition?.catalog_url) || sourceDefaults[code][2], resourceUrl: text(representative?.resource_url), status, vintage: text(representative?.vintage), importedAt: text(representative?.imported_at), recordCount: representative ? nullableNumber(representative.record_count) : null, limitation: !commune && available.length && available.length < communeCount ? `${available.length} commune(s) sur ${communeCount} couverte(s). ${limitation || ""}`.trim() : limitation };
  });
}
export function listFoncierSources(commune?: string) {
  return withFoncierPublic(db => {
    const sources = sourcesIn(db, commune);
    const row = db.prepare("SELECT v.metadata_json FROM foncier_publications p JOIN foncier_versions v ON v.id=p.version_id WHERE p.source='orthophoto' ORDER BY p.published_at DESC LIMIT 1").get() as Row | undefined;
    const metadata = parseFoncierJson<Record<string, unknown>>(row?.metadata_json, {});
    const layer = typeof metadata.orthophoto === "object" && metadata.orthophoto ? metadata.orthophoto as Record<string, unknown> : metadata;
    const tiles = Array.isArray(layer.tiles) ? layer.tiles.filter((url): url is string => typeof url === "string" && url.startsWith("https://data.geopf.fr/")) : [];
    return { sources, orthophoto: { available: tiles.length > 0, tiles, attribution: text(layer.attribution) || "IGN · Géoplateforme", millesime: text(layer.millesime), minZoom: nullableNumber(layer.minZoom) ?? 8, maxZoom: nullableNumber(layer.maxZoom) ?? 20, limitation: tiles.length ? text(layer.limitation) : "Couche orthophoto non importée ou non configurée." } };
  }, () => ({ sources: sourcesIn(null, commune), orthophoto: { available: false, tiles: [] as string[], attribution: "IGN · Géoplateforme", millesime: null, minZoom: 8, maxZoom: 20, limitation: "Source non importée." } }));
}
export function listFoncierCommunes(): FoncierCommune[] {
  return withFoncierPublic(db => (db.prepare("SELECT code,name,bbox_json FROM foncier_communes WHERE department='971' ORDER BY name").all() as Row[]).map(row => ({ code: String(row.code), nom: String(row.name), bbox: parseFoncierJson<FoncierCommune["bbox"]>(row.bbox_json, null) })), () => []);
}
export type FoncierSearchInput = {
  bbox: [number, number, number, number]; zoom: number; communes: string[]; minArea?: number; maxArea?: number;
  buildingState?: string; maxBuiltRatio?: number; zone?: string; risk?: "intersecting" | "unknown";
  friche?: boolean; authorization?: boolean; coverage?: FoncierSourceStatus | "unknown"; limit: number; offset: number;
  privateParcelIds?: string[];
  excludedPrivateParcelIds?: string[];
};
function parcelFeature(row: Row, display = true): FoncierParcelFeature {
  return { type: "Feature", geometry: parseFoncierJson<Geometry>(display ? row.display_geometry_json : row.geometry_json, { type: "GeometryCollection", geometries: [] }), properties: {
    id: String(row.id), reference: `${row.prefix || "000"} ${row.section} ${row.number}`, communeCode: String(row.commune_code), communeName: String(row.commune_name ?? row.commune_code), declaredAreaM2: nullableNumber(row.declared_area_m2), geometricAreaM2: Number(row.geometry_area_m2), buildingState: ["none", "present", "low"].includes(String(row.building_state)) ? row.building_state as "none" | "present" | "low" : "unknown", buildingCount: nullableNumber(row.building_count), builtAreaM2: nullableNumber(row.built_area_m2), builtRatio: nullableNumber(row.built_ratio), versionId: String(row.version_id), calculatedAt: text(row.computed_at)
  } };
}
export function searchFoncierParcels(input: FoncierSearchInput): FoncierParcelSearch {
  const minZoom = 12;
  const empty = (): FoncierParcelSearch => ({ type: "FeatureCollection", features: [], sources: sourcesIn(null), metadata: { total: 0, returned: 0, limit: input.limit, offset: input.offset, truncated: false, requiresZoom: input.zoom < minZoom, minZoom, available: false } });
  return withFoncierPublic(db => {
    const where = ["p.uid IN (SELECT uid FROM foncier_parcels_rtree WHERE max_lon>=? AND min_lon<=? AND max_lat>=? AND min_lat<=?)"];
    const values: Value[] = [input.bbox[0], input.bbox[2], input.bbox[1], input.bbox[3]];
    if (input.communes.length) {
      const known = new Set((db.prepare("SELECT code FROM foncier_communes WHERE department='971'").all() as Row[]).map(row => String(row.code)));
      if (input.communes.some(code => !known.has(code))) throw new FoncierDataError("Commune hors du référentiel administratif de Guadeloupe.", "INVALID_COMMUNE", 422);
      where.push(`p.commune_code IN (${input.communes.map(() => "?").join(",")})`); values.push(...input.communes);
    }
    if (input.minArea !== undefined) { where.push("p.geometry_area_m2>=?"); values.push(input.minArea); }
    if (input.maxArea !== undefined) { where.push("p.geometry_area_m2<=?"); values.push(input.maxArea); }
    if (input.buildingState) { where.push("p.building_state=?"); values.push(input.buildingState); }
    if (input.maxBuiltRatio !== undefined) { where.push("p.built_ratio IS NOT NULL AND p.built_ratio<=?"); values.push(input.maxBuiltRatio); }
    const relation = (condition: string) => `EXISTS (SELECT 1 FROM foncier_relations r WHERE r.calculation_id=p.calculation_id AND r.parcel_id=p.id AND ${condition})`;
    if (input.zone) { where.push(relation("r.source='gpu' AND r.kind='zone' AND (COALESCE(json_extract(r.properties_json,'$.label'),json_extract(r.properties_json,'$.libelle'))=? OR COALESCE(json_extract(r.properties_json,'$.zone_type'),json_extract(r.properties_json,'$.typezone'))=?)")); values.push(input.zone, input.zone); }
    if (input.risk === "intersecting") where.push(relation("r.source IN ('georisques','deal_pprn') AND r.method='intersection' AND (r.intersection_area_m2>0 OR r.overlap_ratio>0)"));
    if (input.risk === "unknown") where.push("COALESCE(json_extract(p.coverage_json,'$.deal_pprn.completeness'),CASE WHEN json_extract(p.coverage_json,'$.deal_pprn.status')='available' THEN 'available' ELSE 'unknown' END)!='available'");
    if (input.friche !== undefined) where.push(`${input.friche ? "" : "NOT "}${relation("r.source='cartofriches' AND r.method IN ('intersection','cadastral_reference')")}`);
    if (input.authorization !== undefined) where.push(`${input.authorization ? "" : "NOT "}${relation("r.source='sitadel' AND r.method IN ('cadastral_reference','partial_cadastral_reference','intersection')")}`);
    if (input.coverage === "unknown") where.push("NOT EXISTS(SELECT 1 FROM foncier_source_status s WHERE s.source='cadastre' AND s.commune_code=p.commune_code AND s.status IN ('available','stale'))");
    else if (input.coverage) { where.push("EXISTS(SELECT 1 FROM foncier_source_status s WHERE s.source='cadastre' AND s.commune_code=p.commune_code AND s.status=?)"); values.push(input.coverage); }
    if (input.privateParcelIds) { if (!input.privateParcelIds.length) where.push("0=1"); else { where.push(`p.id IN (${input.privateParcelIds.map(() => "?").join(",")})`); values.push(...input.privateParcelIds); } }
    if (input.excludedPrivateParcelIds?.length) { where.push(`p.id NOT IN (${input.excludedPrivateParcelIds.map(() => "?").join(",")})`); values.push(...input.excludedPrivateParcelIds); }
    const clause = where.join(" AND ");
    const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM foncier_current_parcels p WHERE ${clause}`).get(...values) as Row).n);
    const rows = input.zoom < minZoom ? [] : db.prepare(`SELECT p.* FROM foncier_current_parcels p WHERE ${clause} ORDER BY p.id LIMIT ? OFFSET ?`).all(...values, input.limit, input.offset) as Row[];
    const publications = db.prepare("SELECT pub.commune_code,c.bbox_json FROM foncier_publications pub JOIN foncier_communes c ON c.code=pub.commune_code WHERE pub.source='cadastre'").all() as Row[];
    const available = input.communes.length ? input.communes.every(code => publications.some(row => row.commune_code === code)) : publications.some(row => {
      const bbox = parseFoncierJson<number[] | null>(row.bbox_json, null);
      return bbox ? bbox[2] >= input.bbox[0] && bbox[0] <= input.bbox[2] && bbox[3] >= input.bbox[1] && bbox[1] <= input.bbox[3] : false;
    });
    return { type: "FeatureCollection", features: rows.map(row => parcelFeature(row)), sources: sourcesIn(db, input.communes.length === 1 ? input.communes[0] : undefined), metadata: { total, returned: rows.length, limit: input.limit, offset: input.offset, truncated: input.offset + rows.length < total, requiresZoom: input.zoom < minZoom, minZoom, available } };
  }, empty);
}
function observation(row: Row): FoncierObservation {
  const properties = parseFoncierJson<Record<string, unknown>>(row.properties_json, {});
  const dvf = row.source === "dvf";
  return { id: String(row.object_id ?? row.id), source: String(row.source) as FoncierSourceCode, kind: String(row.kind), method: String(row.method), scope: row.method === "commune" ? "commune" : "parcel", intersectionAreaM2: nullableNumber(row.intersection_area_m2), overlapRatio: nullableNumber(row.overlap_ratio), versionId: text(row.object_version_id ?? row.version_id), properties, ...(row.observation_geometry_json ? { geometry: parseFoncierJson<Geometry | null>(row.observation_geometry_json, null) } : {}), vintage: (dvf ? text(properties.delivery) : null) ?? text(row.vintage), importedAt: text(row.imported_at), resourceUrl: (dvf ? text(properties.source_url) : null) ?? text(row.resource_url), calculatedAt: text(row.computed_at) };
}
export function getFoncierParcel(id: string): FoncierParcelDetail | null {
  return withFoncierPublic(db => {
    const row = db.prepare("SELECT * FROM foncier_current_parcels WHERE id=?").get(id) as Row | undefined;
    if (!row) return null;
    const linked = db.prepare("SELECT r.*,v.vintage,v.resource_url,v.imported_at,c.computed_at,CASE WHEN json_extract(o.geometry_json,'$.type') IN ('Point','MultiPoint') THEN o.geometry_json ELSE NULL END AS observation_geometry_json FROM foncier_relations r LEFT JOIN foncier_versions v ON v.id=r.object_version_id LEFT JOIN foncier_calculations c ON c.id=r.calculation_id LEFT JOIN foncier_objects o ON r.source='rnb' AND o.version_id=r.object_version_id AND o.id=r.object_id WHERE r.calculation_id=? AND r.parcel_id=? ORDER BY r.source,r.object_id").all(String(row.calculation_id ?? ""), id) as Row[];
    const communal = db.prepare("SELECT o.*,v.vintage,v.resource_url,v.imported_at FROM foncier_objects o JOIN foncier_publications p ON p.version_id=o.version_id AND p.source=o.source AND p.commune_code=o.commune_code LEFT JOIN foncier_versions v ON v.id=o.version_id WHERE o.commune_code=? AND o.source='georisques' AND o.method='commune'").all(String(row.commune_code)) as Row[];
    const items = [...linked, ...communal].map(observation);
    const rawCoverage = parseFoncierJson<Record<string, unknown>>(row.coverage_json, {});
    const calculationRow = row.calculation_id ? db.prepare("SELECT * FROM foncier_calculations WHERE id=?").get(String(row.calculation_id)) as Row | undefined : undefined;
    const calculationMetadata = parseFoncierJson<Record<string, unknown>>(calculationRow?.metadata_json, {});
    const sources = sourcesIn(db, String(row.commune_code));
    const coverage: FoncierCoverage[] = sources.map(source => {
      if (source.code === "lovac" || source.code === "cangt_vacancy") {
        const publication = db.prepare("SELECT version_id FROM foncier_publications WHERE source=? AND commune_code=?").get(source.code, String(row.commune_code)) as Row | undefined;
        return { source: source.code, completeness: source.completeness ?? "unknown", status: source.status, versionId: text(publication?.version_id), vintage: source.vintage, importedAt: source.importedAt, method: source.code === "lovac" ? "communal-statistics" : "current-cadastre/unique-reference/v1", limitation: source.limitation };
      }
      const item = rawCoverage[source.code];
      const detail = typeof item === "object" && item ? item as Row : {};
      const completeness = detail.completeness === "available" || detail.completeness === "partial" ? detail.completeness : "unknown";
      return { source: source.code, completeness, status: sourceStatus(detail.status ?? item ?? source.status), versionId: text(detail.versionId ?? detail.version_id), vintage: text(detail.vintage) ?? source.vintage, importedAt: text(detail.importedAt ?? detail.imported_at) ?? source.importedAt, method: text(detail.method), limitation: text(detail.limitation) ?? (Array.isArray(detail.limitations) ? detail.limitations.filter(value => typeof value === "string").join(" ") : null) ?? source.limitation };
    });
    return { parcel: parcelFeature(row, false), vacancy: vacancyForParcelIn(db, { id, communeCode: String(row.commune_code) }), observations: { zones: items.filter(item => item.source === "gpu"), risks: items.filter(item => item.source === "georisques" || item.source === "deal_pprn"), transactions: items.filter(item => item.source === "dvf"), friches: items.filter(item => item.source === "cartofriches"), authorizations: items.filter(item => item.source === "sitadel"), buildings: items.filter(item => item.source === "rnb") }, coverage, sources, ...(calculationRow ? { calculation: { id: String(calculationRow.id), method: String(calculationRow.method), computedAt: text(calculationRow.computed_at), lowBuiltRatioThreshold: nullableNumber(calculationMetadata.low_threshold), sourceVersions: parseFoncierJson<Record<string, unknown>>(calculationRow.source_versions_json, {}) } } : {}) };
  }, () => null);
}
export function listFoncierTransactions(input: { commune?: string; parcelId?: string; bbox?: [number, number, number, number]; from?: string; to?: string; limit: number; offset: number }) {
  return withFoncierPublic(db => {
    const where = ["o.source='dvf'", "o.kind='dvf_mutation'"];
    const values: Value[] = [];
    if (input.commune) { where.push("o.commune_code=?"); values.push(input.commune); }
    if (input.parcelId) { where.push("EXISTS(SELECT 1 FROM json_each(o.parcel_ids_json) j WHERE j.value=?)"); values.push(input.parcelId); }
    if (input.from) { where.push("COALESCE(json_extract(o.properties_json,'$.date_mutation'),json_extract(o.properties_json,'$.date'))>=?"); values.push(input.from); }
    if (input.to) { where.push("COALESCE(json_extract(o.properties_json,'$.date_mutation'),json_extract(o.properties_json,'$.date'))<=?"); values.push(input.to); }
    if (input.bbox) {
      where.push("EXISTS(SELECT 1 FROM json_each(o.properties_json,'$.rows') j WHERE CAST(json_extract(j.value,'$.longitude') AS REAL) BETWEEN ? AND ? AND CAST(json_extract(j.value,'$.latitude') AS REAL) BETWEEN ? AND ?)");
      values.push(input.bbox[0], input.bbox[2], input.bbox[1], input.bbox[3]);
    }
    const candidates = `WITH candidates AS (SELECT o.*,ROW_NUMBER() OVER (PARTITION BY COALESCE(json_extract(o.properties_json,'$.delivery_id'),v.vintage||':'||v.resource_url),COALESCE(json_extract(o.properties_json,'$.mutation_key'),o.id) ORDER BY o.commune_code) AS occurrence FROM foncier_objects o JOIN foncier_publications p ON p.source='dvf' AND p.version_id=o.version_id AND p.commune_code=o.commune_code JOIN foncier_versions v ON v.id=o.version_id WHERE ${where.join(" AND ")})`;
    const editions = db.prepare(`${candidates} SELECT COALESCE(json_extract(properties_json,'$.source_year'),substr(COALESCE(json_extract(properties_json,'$.date_mutation'),json_extract(properties_json,'$.date')),1,4),'unknown') AS source_year,COUNT(DISTINCT COALESCE(json_extract(properties_json,'$.delivery_id'),version_id)) AS deliveries FROM candidates GROUP BY source_year`).all(...values) as Row[];
    const mixedDeliveries = editions.some(edition => Number(edition.deliveries) > 1);
    const total = Number((db.prepare(`${candidates} SELECT COUNT(*) AS n FROM candidates WHERE occurrence=1`).get(...values) as Row).n);
    const rows = db.prepare(`${candidates} SELECT * FROM candidates WHERE occurrence=1 ORDER BY COALESCE(json_extract(properties_json,'$.date_mutation'),json_extract(properties_json,'$.date')) DESC,id LIMIT ? OFFSET ?`).all(...values, input.limit, input.offset) as Row[];
    const transactions: FoncierTransaction[] = rows.map(row => { const properties = parseFoncierJson<Record<string, unknown>>(row.properties_json, {}); return { id: String(row.id), versionId: String(row.version_id), date: text(properties.date_mutation ?? properties.date), nature: text(properties.nature_mutation ?? properties.nature), valueEur: nullableNumber(properties.valeur_fonciere ?? properties.value_eur), parcelIds: parseFoncierJson<string[]>(row.parcel_ids_json, []), properties, matchQuality: text(properties.match_quality) || String(row.method) }; });
    return { transactions, total, countKind: mixedDeliveries ? "delivery_observations" : "mutations", mixedDeliveries, limitation: mixedDeliveries ? "Plusieurs livraisons couvrent la même année : doublons et corrections possibles. Le nombre de mutations distinctes n’est pas établi. Filtrer par commune pour consulter sa publication courante." : null, limit: input.limit, offset: input.offset, sources: sourcesIn(db, input.commune).filter(source => source.code === "dvf") };
  }, () => ({ transactions: [] as FoncierTransaction[], total: 0, countKind: "mutations", mixedDeliveries: false, limitation: null, limit: input.limit, offset: input.offset, sources: sourcesIn(null).filter(source => source.code === "dvf") }));
}
