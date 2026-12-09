import "server-only";
import type { DatabaseSync } from "node:sqlite";
import type { Geometry } from "geojson";
import type { FoncierCommercialVacancy, FoncierHousingVacancy, FoncierVacancyMapProperties, FoncierVacancySearch } from "./foncier-contract";
import { FoncierDataError, parseFoncierJson, sourcesIn, withFoncierPublic } from "./foncier-db";

type Row = Record<string, unknown>;
type Value = string | number | null;
export type FoncierVacancyInput = {
  commune?: string; year?: number; search?: string; bbox?: [number, number, number, number]; zoom: number;
  limit: number; offset: number;
};
const MIN_ZOOM = 12;
const HOUSING_LIMITATION = "Statistique communale du parc privé : elle ne localise aucun logement et ne décrit pas l’occupation de cette parcelle. Les millésimes fiscaux ne constituent pas une observation en temps réel.";
const COMMERCIAL_LIMITATION = "Signal fiscal publié par la CANGT : une absence d’imposition à la CFE ne prouve ni l’inoccupation physique actuelle, ni la disponibilité à la vente. Le rapprochement porte sur la parcelle, pas sur l’emprise exacte du local.";
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const integer = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

function assertCommune(db: DatabaseSync, commune?: string) {
  if (commune && !db.prepare("SELECT code FROM foncier_communes WHERE code=? AND department='971'").get(commune)) {
    throw new FoncierDataError("Commune hors du référentiel administratif de Guadeloupe.", "INVALID_COMMUNE", 422);
  }
}
function provenance(row: Row, properties: Row, fallback: string) {
  return { versionId: String(row.version_id), vintage: text(row.vintage), importedAt: text(row.imported_at),
    resourceUrl: text(row.resource_url), limitation: [fallback, text(properties.limitation)].filter(Boolean).join(" ") };
}
function housingIn(db: DatabaseSync, commune?: string): FoncierHousingVacancy[] {
  const rows = db.prepare(`WITH ranked AS (
    SELECT o.*,c.name AS commune_name,v.vintage,v.imported_at,v.resource_url,
      ROW_NUMBER() OVER(PARTITION BY o.commune_code ORDER BY CAST(json_extract(o.properties_json,'$.year') AS INTEGER) DESC,o.id) AS position
    FROM foncier_objects o
    JOIN foncier_publications pub ON pub.source='lovac' AND pub.commune_code=o.commune_code AND pub.version_id=o.version_id
    JOIN foncier_versions v ON v.id=o.version_id
    JOIN foncier_communes c ON c.code=o.commune_code AND c.department='971'
    WHERE o.source='lovac' AND o.kind='lovac_commune' ${commune ? "AND o.commune_code=?" : ""}
  ) SELECT * FROM ranked WHERE position=1 ORDER BY commune_name,commune_code`).all(...(commune ? [commune] : [])) as Row[];
  return rows.map(row => {
    const properties = parseFoncierJson<Row>(row.properties_json, {});
    const secrecy = typeof properties.secrecy === "object" && properties.secrecy ? properties.secrecy as Row : {};
    const hidden = { vacantCount: secrecy.vacant_count === true, longVacantCount: secrecy.long_vacant_count === true, privateHousingCount: secrecy.private_housing_count === true };
    return { communeCode: String(row.commune_code), communeName: String(row.commune_name), year: integer(properties.year) ?? 0,
      vacantCount: hidden.vacantCount ? null : integer(properties.vacant_count),
      longVacantCount: hidden.longVacantCount ? null : integer(properties.long_vacant_count),
      privateHousingCount: hidden.privateHousingCount ? null : integer(properties.private_housing_count),
      privateHousingYear: integer(properties.private_housing_year), secrecy: hidden,
      ...provenance(row, properties, HOUSING_LIMITATION) };
  });
}

/** Match current published references on every read; never fabricate the missing cadastral prefix. */
function commercialQuery(commune?: string, year?: number, search?: string) {
  const values: Value[] = [];
  const where = ["o.source='cangt_vacancy'", "o.kind='commercial_vacancy'"];
  if (commune) { where.push("o.commune_code=?"); values.push(commune); }
  if (year !== undefined) { where.push("CAST(json_extract(o.properties_json,'$.year') AS INTEGER)=?"); values.push(year); }
  if (search) {
    where.push("instr(lower(COALESCE(json_extract(o.properties_json,'$.address'),'')||' '||COALESCE(json_extract(o.properties_json,'$.invariant'),'')||' '||COALESCE(json_extract(o.properties_json,'$.category_code'),'')),lower(?))>0"); values.push(search);
  }
  const cte = `WITH base AS MATERIALIZED (
    SELECT o.*,c.name AS commune_name,v.vintage,v.imported_at,v.resource_url
    FROM foncier_objects o
    JOIN foncier_publications pub ON pub.source=o.source AND pub.commune_code=o.commune_code AND pub.version_id=o.version_id
    JOIN foncier_versions v ON v.id=o.version_id
    JOIN foncier_communes c ON c.code=o.commune_code AND c.department='971'
    WHERE ${where.join(" AND ")}
  ), reference_rows AS MATERIALIZED (
    SELECT b.uid,b.commune_code,refs.value AS reference
    FROM base b JOIN json_each(COALESCE(json_extract(b.properties_json,'$.parcel_references'),b.parcel_ids_json)) refs
    WHERE refs.type='text'
  ), candidates AS (
    SELECT refs.uid,p.id,0 AS partial
    FROM reference_rows refs
    JOIN foncier_publications cad ON cad.source='cadastre' AND cad.commune_code=refs.commune_code
    JOIN foncier_parcels p ON p.version_id=cad.version_id AND p.id=refs.reference AND p.commune_code=refs.commune_code
    WHERE length(refs.reference)=14 AND substr(refs.reference,1,5)=refs.commune_code
    UNION
    SELECT refs.uid,p.id,1 AS partial
    FROM reference_rows refs
    JOIN foncier_publications cad ON cad.source='cadastre' AND cad.commune_code=refs.commune_code
    JOIN foncier_parcels p ON p.version_id=cad.version_id AND p.section=substr(refs.reference,7,2) AND p.number=substr(refs.reference,10,4) AND p.commune_code=refs.commune_code
    WHERE refs.reference=refs.commune_code||':'||p.section||':'||p.number
  ), matches AS (
    SELECT uid,COUNT(DISTINCT id) AS match_count,MIN(id) AS candidate_id,MIN(partial) AS partial FROM candidates GROUP BY uid
  ), results AS (
    SELECT b.*,COALESCE(m.match_count,0) AS match_count,
      CASE WHEN m.match_count=1 THEN m.candidate_id ELSE NULL END AS parcel_id,
      CASE WHEN m.match_count=1 THEN CASE WHEN m.partial=0 THEN 'exact' ELSE 'partial_unique' END
           WHEN m.match_count>1 THEN 'ambiguous' ELSE 'unmatched' END AS match_quality
    FROM base b LEFT JOIN matches m ON m.uid=b.uid
  )`;
  return { cte, values };
}
function commercialRecord(row: Row): FoncierCommercialVacancy {
  const properties = parseFoncierJson<Row>(row.properties_json, {});
  const parcelId = text(row.parcel_id);
  const coordinates = [row.min_lon, row.min_lat, row.max_lon, row.max_lat];
  const parcelBbox: FoncierCommercialVacancy["parcelBbox"] = parcelId && coordinates.every(value => typeof value === "number" && Number.isFinite(value)) ? coordinates as [number, number, number, number] : null;
  return { id: String(row.id), communeCode: String(row.commune_code), communeName: String(row.commune_name),
    year: integer(properties.year) ?? 0, address: text(properties.address), invariant: text(properties.invariant),
    categoryCode: text(properties.category_code), categoryLabel: text(properties.category_label),
    section: text(properties.section), planNumber: text(properties.plan_number), parcelId, parcelBbox,
    parcelReference: parcelId ? `${row.prefix} ${row.section} ${row.number}` : null,
    parcelVersionId: text(row.parcel_version_id), parcelVintage: text(row.parcel_vintage),
    matchingMethod: `current-cadastre/${String(row.match_quality)}/v1`, matchingCheckedAt: new Date().toISOString(),
    matchQuality: row.match_quality as FoncierCommercialVacancy["matchQuality"], matchCount: Number(row.match_count),
    ...provenance(row, properties, COMMERCIAL_LIMITATION) };
}
const PARCEL_COLUMNS = "p.prefix,p.section,p.number,p.display_geometry_json,p.min_lon,p.min_lat,p.max_lon,p.max_lat,p.version_id AS parcel_version_id,parcel_version.vintage AS parcel_vintage";
function commercialRows(db: DatabaseSync, query: ReturnType<typeof commercialQuery>, limit: number, offset: number, parcelId?: string) {
  return db.prepare(`${query.cte} SELECT r.*,${PARCEL_COLUMNS}
    FROM results r
    LEFT JOIN foncier_publications cadastre_pub ON cadastre_pub.source='cadastre' AND cadastre_pub.commune_code=r.commune_code
    LEFT JOIN foncier_parcels p ON p.version_id=cadastre_pub.version_id AND p.id=r.parcel_id
    LEFT JOIN foncier_versions parcel_version ON parcel_version.id=p.version_id
    ${parcelId ? "WHERE r.parcel_id=?" : ""}
    ORDER BY r.commune_name,COALESCE(json_extract(r.properties_json,'$.address'),''),r.id LIMIT ? OFFSET ?`)
    .all(...query.values, ...(parcelId ? [parcelId] : []), limit, offset) as Row[];
}
function availableYearsIn(db: DatabaseSync, commune?: string): number[] {
  return (db.prepare(`SELECT DISTINCT CAST(json_extract(o.properties_json,'$.year') AS INTEGER) AS year
    FROM foncier_objects o JOIN foncier_publications pub ON pub.source=o.source AND pub.commune_code=o.commune_code AND pub.version_id=o.version_id
    JOIN foncier_communes c ON c.code=o.commune_code AND c.department='971'
    WHERE o.source='cangt_vacancy' AND o.kind='commercial_vacancy' ${commune ? "AND o.commune_code=?" : ""} ORDER BY year DESC`)
    .all(...(commune ? [commune] : [])) as Row[]).map(row => integer(row.year)).filter((year): year is number => year !== null && year >= 1900 && year <= 2200);
}
export function vacancyForParcelIn(db: DatabaseSync, parcel: { id: string; communeCode: string }) {
  const years = availableYearsIn(db, parcel.communeCode);
  const year = years[0];
  const query = commercialQuery(parcel.communeCode, year);
  // The detail is bounded independently of the search page. All source objects remain searchable by commune.
  const rows = year === undefined ? [] : commercialRows(db, query, 100, 0, parcel.id);
  const total = year === undefined ? 0 : Number((db.prepare(`${query.cte} SELECT COUNT(*) AS total FROM results WHERE parcel_id=?`).get(...query.values, parcel.id) as Row).total);
  return { housing: housingIn(db, parcel.communeCode), commercial: rows.map(commercialRecord), commercialTotal: total, commercialTruncated: total > rows.length };
}
export function searchFoncierVacancy(input: FoncierVacancyInput): FoncierVacancySearch {
  const empty = (): FoncierVacancySearch => ({ housing: [], commercial: {
    records: [], map: { type: "FeatureCollection", features: [] }, total: 0, limit: input.limit, offset: input.offset,
    matchedTotal: 0, unmatchedTotal: 0, year: input.year ?? null, availableYears: [], available: false,
    requiresZoom: input.zoom < MIN_ZOOM, listScope: input.commune ? "commune" : "department", mapScope: "page_in_viewport", mapVisible: 0
  }, sources: sourcesIn(null).filter(source => source.code === "lovac" || source.code === "cangt_vacancy") });
  return withFoncierPublic(db => {
    assertCommune(db, input.commune);
    const availableYears = availableYearsIn(db, input.commune);
    const year = input.year ?? availableYears[0];
    const query = commercialQuery(input.commune, year, input.search);
    const counts = year === undefined ? { total: 0, matched: 0 } : db.prepare(`${query.cte} SELECT COUNT(*) AS total,COALESCE(SUM(match_count=1),0) AS matched FROM results`).get(...query.values) as Row;
    const rows = year === undefined ? [] : commercialRows(db, query, input.limit, input.offset);
    const records = rows.map(commercialRecord);
    const features = new Map<string, { type: "Feature"; geometry: Geometry; properties: FoncierVacancyMapProperties }>();
    if (input.bbox && input.zoom >= MIN_ZOOM) {
      for (const row of rows) {
        const id = text(row.parcel_id);
        if (!id || Number(row.max_lon) < input.bbox[0] || Number(row.min_lon) > input.bbox[2] || Number(row.max_lat) < input.bbox[1] || Number(row.min_lat) > input.bbox[3]) continue;
        const existing = features.get(id);
        if (existing) { existing.properties.localCount++; existing.properties.recordIds.push(String(row.id)); continue; }
        const geometry = parseFoncierJson<Geometry | null>(row.display_geometry_json, null);
        if (!geometry || !["Polygon", "MultiPolygon"].includes(geometry.type)) continue;
        features.set(id, { type: "Feature", geometry, properties: { id, parcelId: id, reference: `${row.prefix} ${row.section} ${row.number}`, localCount: 1, recordIds: [String(row.id)] } });
      }
    }
    const total = Number(counts.total), matchedTotal = Number(counts.matched);
    const sources = sourcesIn(db, input.commune).filter(source => source.code === "lovac" || source.code === "cangt_vacancy");
    return { housing: housingIn(db, input.commune), commercial: {
      records, map: { type: "FeatureCollection", features: [...features.values()] },
      total, limit: input.limit, offset: input.offset, matchedTotal, unmatchedTotal: total - matchedTotal,
      year: year ?? null, availableYears, available: sources.some(source => source.code === "cangt_vacancy" && source.resourceUrl !== null),
      requiresZoom: input.zoom < MIN_ZOOM, listScope: input.commune ? "commune" : "department", mapScope: "page_in_viewport", mapVisible: features.size
    }, sources };
  }, empty);
}
