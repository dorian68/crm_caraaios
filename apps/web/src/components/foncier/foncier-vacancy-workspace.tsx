"use client";

import { useEffect, useRef, useState } from "react";
import type { GeoJSONSource, Map, MapLayerMouseEvent } from "maplibre-gl";
import { ExternalLink, X } from "lucide-react";
import type { FoncierCommercialVacancy, FoncierHousingVacancy, FoncierVacancySearch } from "@/lib/foncier-contract";
import { safePublicUrl, sourceDate, sourceState } from "./foncier-presentation";
import styles from "./foncier-workspace.module.css";

const sourceId = "foncier-commercial-vacancy";
const layerIds = ["foncier-vacancy-fill", "foncier-vacancy-outline"];
const empty = { type: "FeatureCollection" as const, features: [] };
const limit = 50;
export const vacancyMatchNames = { exact: "Référence cadastrale complète", partial_unique: "Référence partielle · correspondance unique", ambiguous: "Plusieurs parcelles possibles", unmatched: "Parcelle non rapprochée" };

function count(value: number | null, secret = false) { return secret ? "Secret statistique" : value == null ? "Non renseigné" : value.toLocaleString("fr-FR"); }

export function HousingVacancy({ rows, communeSelected, loading = false, error, onRetry }: { rows: FoncierHousingVacancy[]; communeSelected: boolean; loading?: boolean; error?: string | null; onRetry?: () => void }) {
  return <details className={`panel-section ${styles.sources}`}>
    <summary>Logements vacants{rows.length === 1 ? ` · ${rows[0].year}` : ""}</summary>
    <p className={styles.note}>Statistiques LOVAC par commune. Elles ne désignent pas les logements ou immeubles vacants.</p>
    {loading ? <p className="small muted" role="status">Chargement des statistiques LOVAC…</p> : error ? <div role="alert" className={styles.error}><p>{error}</p>{onRetry ? <button type="button" className="button" onClick={onRetry}>Réessayer le chargement</button> : null}</div> : !rows.length ? <p className={styles.empty}>{communeSelected ? "Données LOVAC non publiées pour cette commune." : "Données LOVAC non publiées sur ce périmètre."}</p> : rows.map(row => <article key={`${row.communeCode}-${row.year}`}>
      <strong>{row.communeName} · {row.year}</strong>
      <dl className={styles.facts}>
        <div><dt>Logements privés vacants</dt><dd>{count(row.vacantCount, row.secrecy.vacantCount)}</dd></div>
        <div><dt>Depuis plus de deux ans</dt><dd>{count(row.longVacantCount, row.secrecy.longVacantCount)}</dd></div>
        <div><dt>Parc privé{row.privateHousingYear ? ` · ${row.privateHousingYear}` : ""}</dt><dd>{count(row.privateHousingCount, row.secrecy.privateHousingCount)}</dd></div>
      </dl>
      <small>Millésime : {row.year} · import : {sourceDate(row.importedAt)}</small>
      {safePublicUrl(row.resourceUrl) ? <a href={row.resourceUrl!} target="_blank" rel="noreferrer">Consulter la source LOVAC ↗</a> : null}
    </article>)}
    {!loading && !error && rows[0]?.limitation ? <details className={styles.raw}><summary>Limites de la source LOVAC</summary><p>{rows[0].limitation}</p></details> : null}
  </details>;
}

export function FoncierVacancyDetail({ record, onClose, onOpenParcel }: { record: FoncierCommercialVacancy | null; onClose: () => void; onOpenParcel: (record: FoncierCommercialVacancy) => void }) {
  if (!record) return null;
  return <aside className={`detail-panel ${styles.detail}`} aria-label="Détail du local signalé">
    <div className="panel-section"><div className="detail-heading-actions"><span className="panel-kicker">Local professionnel</span><button type="button" className="icon-button" aria-label="Fermer le détail du local signalé" onClick={onClose}><X size={17} /></button></div><h2 className="explorer-title">{record.address || "Adresse non renseignée"}</h2><p className="small muted">{record.communeName}</p><p className={styles.vacancySignal}>Signal de vacance fiscale · {record.year}</p><p className={styles.note}>Occupation actuelle à vérifier.</p></div>
    <div className="panel-section"><h3 className="title">Rapprochement cadastral</h3><dl className={styles.facts}><div><dt>Correspondance</dt><dd>{vacancyMatchNames[record.matchQuality]}</dd></div>{record.parcelReference ? <div><dt>Parcelle associée</dt><dd>{record.parcelReference}</dd></div> : null}{record.matchQuality === "ambiguous" ? <div><dt>Parcelles possibles</dt><dd>{record.matchCount}</dd></div> : null}<div><dt>Section et numéro source</dt><dd>{record.section || "—"} {record.planNumber || "—"}</dd></div></dl>{record.matchQuality === "partial_unique" ? <p className={styles.note}>Le préfixe manque dans la source. Une seule parcelle du cadastre publié correspond à la commune, la section et au numéro.</p> : record.matchQuality === "ambiguous" ? <p className={styles.note}>Aucune parcelle n’est attribuée automatiquement à ce local.</p> : record.matchQuality === "unmatched" ? <p className={styles.note}>Aucune localisation cadastrale établie dans les données disponibles.</p> : null}{record.parcelId ? <button type="button" className="button" onClick={() => onOpenParcel(record)}>Ouvrir la parcelle associée</button> : null}</div>
    <details className={`panel-section ${styles.sources}`}><summary>Sources et méthode</summary><dl className={styles.facts}><div><dt>Source du signal</dt><dd>CANGT · {record.year}</dd></div><div><dt>Cadastre rapproché</dt><dd>{record.parcelVintage || "Non renseigné"}</dd></div><div><dt>Catégorie source</dt><dd>{record.categoryLabel || record.categoryCode || "Non renseignée"}</dd></div><div><dt>Import du signal</dt><dd>{sourceDate(record.importedAt)}</dd></div><div><dt>Rapprochement calculé le</dt><dd>{sourceDate(record.matchingCheckedAt)}</dd></div></dl><p className={styles.note}>Signal fiscal CFE, occupation et disponibilité à vérifier. La correspondance porte sur une parcelle, pas sur l’emprise du local.</p>{safePublicUrl(record.resourceUrl) ? <a className="small" href={record.resourceUrl!} target="_blank" rel="noreferrer">Consulter la source <ExternalLink size={12} aria-hidden="true" /></a> : null}<details className={styles.raw}><summary>Références source</summary><p>Local : {record.invariant || "non renseigné"}<br />Version du signal : {record.versionId}<br />Version cadastrale : {record.parcelVersionId || "Non rapprochée"}<br />Méthode : {record.matchingMethod}<br />Observation : {record.id}</p>{record.limitation ? <p>{record.limitation}</p> : null}</details></details>
  </aside>;
}

type Props = { map: Map | null; mapReady: boolean; active: boolean; commercialActive: boolean; commune: string; viewport: { bbox: string; zoom: string }; refresh: number; selectedId: string | null; onSelect: (record: FoncierCommercialVacancy | null) => void; onRefreshSelection: (record: FoncierCommercialVacancy | null) => void; onClearCommune: () => void; onFrameBounds: (bounds: [number, number, number, number]) => void };

export function FoncierVacancyWorkspace({ map, mapReady, active, commercialActive, commune, viewport, refresh, selectedId, onSelect, onRefreshSelection, onClearCommune, onFrameBounds }: Props) {
  const [year, setYear] = useState(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("f_vacancyYear") || "");
  const [search, setSearch] = useState(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("f_vacancySearch") || "");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<FoncierVacancySearch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeRef = useRef(active && commercialActive);
  const dataRef = useRef(data);
  const mapDataRef = useRef<FoncierVacancySearch["commercial"]["map"]>(empty);
  const selectRef = useRef(onSelect);
  const refreshSelectionRef = useRef(onRefreshSelection);
  const selectedRef = useRef(selectedId);
  useEffect(() => { activeRef.current = active && commercialActive; dataRef.current = data; selectRef.current = onSelect; refreshSelectionRef.current = onRefreshSelection; selectedRef.current = selectedId; }, [active, commercialActive, data, onSelect, onRefreshSelection, selectedId]);
  useEffect(() => { queueMicrotask(() => setOffset(0)); }, [commune]);

  useEffect(() => {
    if (!active) return;
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of [["f_vacancyYear", year], ["f_vacancySearch", search]]) { if (value) params.set(key, value); else params.delete(key); }
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`);
  }, [active, year, search]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset), zoom: viewport.bbox ? viewport.zoom : "0" });
    if (viewport.bbox) params.set("bbox", viewport.bbox);
    if (commune) params.set("commune", commune);
    if (year) params.set("year", year);
    if (search.trim()) params.set("search", search.trim());
    queueMicrotask(() => { if (!controller.signal.aborted) { setLoading(true); setError(null); } });
    mapDataRef.current = empty;
    (map?.getSource(sourceId) as GeoJSONSource | undefined)?.setData(empty);
    const timer = window.setTimeout(() => { void fetch(`/api/foncier/vacancy?${params}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || "Chargement des données de vacance impossible.");
      if (controller.signal.aborted) return;
      setData(payload as FoncierVacancySearch);
      mapDataRef.current = (payload as FoncierVacancySearch).commercial.map;
      if (selectedRef.current) refreshSelectionRef.current((payload as FoncierVacancySearch).commercial.records.find(record => record.id === selectedRef.current) ?? null);
      (map?.getSource(sourceId) as GeoJSONSource | undefined)?.setData((payload as FoncierVacancySearch).commercial.map);
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); }); }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, commune, year, search, offset, viewport, refresh, retry, map]);
  useEffect(() => {
    if (!map || !mapReady) return;
    const install = () => {
      if (!map.getLayer("guad-communes-fill")) return;
      if (!map.getSource(sourceId)) map.addSource(sourceId, { type: "geojson", data: mapDataRef.current });
      if (!map.getLayer(layerIds[0])) map.addLayer({ id: layerIds[0], type: "fill", source: sourceId, paint: { "fill-color": "#b47a2a", "fill-opacity": .32 }, layout: { visibility: activeRef.current ? "visible" : "none" } });
      if (!map.getLayer(layerIds[1])) map.addLayer({ id: layerIds[1], type: "line", source: sourceId, paint: { "line-color": "#9a5f1c", "line-width": 2 }, layout: { visibility: activeRef.current ? "visible" : "none" } });
    };
    const select = (event: MapLayerMouseEvent) => {
      if (!activeRef.current) return;
      const raw = event.features?.[0]?.properties?.recordIds;
      let ids: unknown = raw;
      try { if (typeof raw === "string") ids = JSON.parse(raw); } catch { ids = []; }
      const records = dataRef.current?.commercial.records ?? [];
      const record = records.find(record => Array.isArray(ids) && ids.includes(record.id));
      if (record) selectRef.current(record);
    };
    const enter = () => { if (activeRef.current) map.getCanvas().style.cursor = "pointer"; };
    const leave = () => { map.getCanvas().style.cursor = ""; };
    install(); map.on("style.load", install); map.on("click", layerIds[0], select); map.on("mouseenter", layerIds[0], enter); map.on("mouseleave", layerIds[0], leave);
    return () => { map.off("style.load", install); map.off("click", layerIds[0], select); map.off("mouseenter", layerIds[0], enter); map.off("mouseleave", layerIds[0], leave); if (map.getStyle()) for (const id of layerIds) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "none"); };
  }, [map, mapReady]);
  useEffect(() => {
    if (!map) return;
    const visibility = active && commercialActive ? "visible" : "none";
    for (const id of layerIds) if (map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== visibility) map.setLayoutProperty(id, "visibility", visibility);
  }, [map, mapReady, active, commercialActive]);
  useEffect(() => {
    if (!map?.getLayer(layerIds[1])) return;
    const parcelId = data?.commercial.records.find(record => record.id === selectedId)?.parcelId || "";
    map.setPaintProperty(layerIds[1], "line-color", ["case", ["==", ["get", "parcelId"], parcelId], "#125bbb", "#9a5f1c"]);
    map.setPaintProperty(layerIds[1], "line-width", ["case", ["==", ["get", "parcelId"], parcelId], 3, 2]);
  }, [map, data, selectedId]);

  function selectRecord(record: FoncierCommercialVacancy) {
    onSelect(record);
    if (map && mapReady && record.parcelBbox) {
      const [west, south, east, north] = record.parcelBbox;
      map.fitBounds([[west, south], [east, north]], { duration: 450, maxZoom: 17, padding: window.matchMedia("(min-width: 1101px)").matches ? { top: 90, left: 400, right: 420, bottom: 60 } : { top: 80, left: 35, right: 35, bottom: Math.round(window.innerHeight * .65) } });
    }
  }
  const commercial = data?.commercial;
  const cangt = data?.sources.find(source => source.code === "cangt_vacancy");
  const bounds = commercial?.records.flatMap(record => record.parcelBbox ? [record.parcelBbox] : []) ?? [];
  const frameBounds: [number, number, number, number] | null = bounds.length ? [Math.min(...bounds.map(box => box[0])), Math.min(...bounds.map(box => box[1])), Math.max(...bounds.map(box => box[2])), Math.max(...bounds.map(box => box[3]))] : null;
  const housingPanel = <HousingVacancy rows={data?.housing ?? []} communeSelected={Boolean(commune)} loading={loading || !data && !error} error={error} onRetry={() => setRetry(value => value + 1)} />;
  return <>
    {!commercialActive ? housingPanel : null}
    {commercialActive ? <>
      <details className={`panel-section ${styles.sources}`} open={filtersOpen} onToggle={event => setFiltersOpen(event.currentTarget.open)}><summary>Filtres des locaux{year || search ? ` · ${[year, search].filter(Boolean).length}` : ""}</summary><div className={styles.vacancyFilters}><div className={styles.pair}><label className="filter-row"><span className="label">Année du signal</span><select className="input" aria-label="Année du signal" value={year} onChange={event => { setYear(event.target.value); setOffset(0); onSelect(null); }}><option value="">{commercial?.availableYears.length ? `${Math.max(...commercial.availableYears)} · dernière` : "Dernière disponible"}</option>{commercial?.availableYears.map(value => <option key={value} value={value}>{value}</option>)}</select></label><label className="filter-row"><span className="label">Adresse ou identifiant</span><input className="input" aria-label="Rechercher un local signalé" value={search} maxLength={120} placeholder="Rechercher un local" onChange={event => { setSearch(event.target.value); setOffset(0); onSelect(null); }} /></label></div></div></details>
      <section className={`panel-section ${styles.results}`} aria-label="Locaux signalés" aria-live="polite" aria-busy={loading}>
        <h2 className="title">{commune ? "Locaux de la commune" : "Locaux des communes couvertes"}{commercial?.year ? ` · ${commercial.year}` : ""}</h2>
        <p className={styles.note}>Signal fiscal historique. Occupation actuelle à vérifier.</p>
        {loading ? <p className="small muted" role="status">Chargement des locaux signalés…</p> : null}
        {error ? <div className={styles.error} role="alert"><p>{error}</p><button type="button" className="button" onClick={() => setRetry(value => value + 1)}>Réessayer le chargement</button></div> : null}
        {!error && !loading && commercial ? <>
          {commercial.available && cangt?.status !== "out_of_coverage" ? <p className="small muted">{commercial.records.length.toLocaleString("fr-FR")} affiché{commercial.records.length > 1 ? "s" : ""} sur {commercial.total.toLocaleString("fr-FR")} · {commercial.matchedTotal.toLocaleString("fr-FR")} rapproché{commercial.matchedTotal > 1 ? "s" : ""} du cadastre</p> : null}
          {commercial.available && cangt?.status !== "out_of_coverage" && commercial.unmatchedTotal ? <p className={styles.note}>{commercial.unmatchedTotal.toLocaleString("fr-FR")} sans correspondance cadastrale unique.</p> : null}
          {!commercial.available || cangt?.status === "out_of_coverage" ? <><p className={styles.empty}>{cangt?.status === "out_of_coverage" ? "Cette commune est hors du périmètre publié par la CANGT." : "Données de locaux signalés non publiées pour ce périmètre."}</p>{commune ? <button type="button" className="button" onClick={onClearCommune}>Voir tous les locaux signalés</button> : null}</> : !commercial.records.length ? <p className={styles.empty}>Aucun local ne correspond à ces critères. L’absence de signal ne confirme pas l’occupation.</p> : <ul className={styles.parcelList}>{commercial.records.map(record => <li key={record.id}><button type="button" aria-current={selectedId === record.id ? "true" : undefined} onClick={() => selectRecord(record)}><strong>{record.address || "Adresse non renseignée"}</strong><span>{record.communeName} · {record.categoryLabel || record.categoryCode || "Catégorie non renseignée"}</span><small>{record.parcelReference ? `Parcelle ${record.parcelReference}` : vacancyMatchNames[record.matchQuality]}</small></button></li>)}</ul>}
          {commercial.available && cangt?.status !== "out_of_coverage" ? commercial.requiresZoom || !commercial.mapVisible ? <><p className={styles.note}>{!mapReady ? "Les locaux restent consultables sans affichage cartographique." : commercial.requiresZoom ? "Rapprocher la carte pour afficher les parcelles associées." : "Aucune parcelle associée aux locaux affichés dans cette vue."}</p>{frameBounds ? <button type="button" className="button" disabled={!map || !mapReady} onClick={() => onFrameBounds(frameBounds)}>Cadrer les locaux affichés</button> : null}</> : <p className={styles.note}>Carte : parcelles associées aux locaux affichés, dans cette vue.</p> : null}
          {commercial.total > commercial.limit ? <div className={styles.pagination}><button className="button" type="button" disabled={!offset} onClick={() => { onSelect(null); setOffset(Math.max(0, offset - limit)); }}>Précédents</button><span>{commercial.records.length ? `${offset + 1}–${offset + commercial.records.length}` : "0"}</span><button className="button" type="button" disabled={offset + commercial.records.length >= commercial.total} onClick={() => { onSelect(null); setOffset(offset + limit); }}>Suivants</button></div> : null}
          {cangt ? <p className={styles.note}>CANGT · {sourceState(cangt.status, cangt.completeness)} · import : {sourceDate(cangt.importedAt)}</p> : null}
        </> : null}
      </section>
    </> : null}
    {commercialActive ? housingPanel : null}
  </>;
}
