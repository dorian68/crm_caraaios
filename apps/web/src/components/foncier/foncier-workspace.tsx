"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Map, MapLayerMouseEvent, GeoJSONSource } from "maplibre-gl";
import { ChevronDown, Crosshair, Filter, Layers3, MapPin, Moon, RefreshCw, Sun } from "lucide-react";
import type { FoncierCommune, FoncierParcelSearch, FoncierSource, FoncierBuildingState, FoncierCommercialVacancy } from "@/lib/foncier-contract";
import { FoncierParcelPanel } from "./foncier-parcel-panel";
import { FoncierVacancyDetail, FoncierVacancyWorkspace } from "./foncier-vacancy-workspace";
import { FoncierPriceEstimate } from "./foncier-price-estimate";
import { area, buildingNames, qualificationNames, sourceNames, sourceState, sourceDate, safePublicUrl } from "./foncier-presentation";
import styles from "./foncier-workspace.module.css";

type Props = { map: Map | null; mapReady: boolean; active: boolean; onSelectionChange: (selected: boolean) => void; theme: "light" | "dark"; onToggleTheme: () => void; onResetView: () => void };
type Filters = { commune: string; minArea: string; maxArea: string; buildingState: string; maxBuiltRatio: string; zone: string; risk: string; friche: string; authorization: string; qualification: string; coverage: string };
type Orthophoto = { available: boolean; tiles: string[]; attribution: string; millesime?: string | null; minZoom?: number; maxZoom?: number; limitation?: string | null };
const sourceId = "foncier-parcels";
const layerIds = ["foncier-parcels-fill", "foncier-parcels-outline"];
const empty = { type: "FeatureCollection" as const, features: [] };

function initialFilters(): Filters {
  const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  return Object.fromEntries(["commune", "minArea", "maxArea", "buildingState", "maxBuiltRatio", "zone", "risk", "friche", "authorization", "qualification", "coverage"].map(key => [key, params.get(`f_${key}`) ?? ""])) as Filters;
}
async function readJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store" });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "Connexion au suivi privé requise pour ce filtre." : payload?.error || "Chargement des données foncières impossible.");
  return payload as T;
}

export default function FoncierWorkspace({ map, mapReady, active, onSelectionChange, theme, onToggleTheme, onResetView }: Props) {
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [view, setView] = useState<"parcels" | "vacancy">(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("f_view") === "vacancy" ? "vacancy" : "parcels");
  const [vacancyCommune, setVacancyCommune] = useState(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("f_vacancyCommune") ?? initialFilters().commune);
  const [selectedVacancy, setSelectedVacancy] = useState<FoncierCommercialVacancy | null>(null);
  const [vacancyParcelId, setVacancyParcelId] = useState<string | null>(null);
  const selectedVacancyRef = useRef<FoncierCommercialVacancy | null>(selectedVacancy);
  useEffect(() => { selectedVacancyRef.current = selectedVacancy; }, [selectedVacancy]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [communes, setCommunes] = useState<FoncierCommune[]>([]);
  const [communeError, setCommuneError] = useState<string | null>(null);
  const [sources, setSources] = useState<FoncierSource[]>([]);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [orthophoto, setOrthophoto] = useState<Orthophoto | null>(null);
  const [photoEnabled, setPhotoEnabled] = useState(false);
  const [data, setData] = useState<FoncierParcelSearch | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ bbox: "", zoom: "" });
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search).get("f_parcel"));
  const [privateAccess, setPrivateAccess] = useState<boolean | null>(null);
  const dataRef = useRef<FoncierParcelSearch | null>(null);
  const activeRef = useRef(active);
  const parcelsActiveRef = useRef(active && view === "parcels");
  const photoRef = useRef(false);
  const orthophotoRef = useRef<Orthophoto | null>(null);
  const selectedRef = useRef<string | null>(selectedId);
  const requestRef = useRef<AbortController | null>(null);
  const initialCommuneViewRef = useRef(false);
  const toolbarRef = useRef<HTMLElement | null>(null);
  useEffect(() => { activeRef.current = active; parcelsActiveRef.current = active && view === "parcels"; dataRef.current = data; photoRef.current = photoEnabled; orthophotoRef.current = orthophoto; selectedRef.current = selectedId; }, [active, view, data, photoEnabled, orthophoto, selectedId]);
  const activeFilterCount = Object.values(filters).filter(Boolean).length;
  const displaySources = sources.length ? sources : data?.sources ?? [];
  const invalidArea = Boolean(filters.minArea && filters.maxArea && Number(filters.minArea) > Number(filters.maxArea));

  const captureViewport = useCallback(() => {
    if (!map || !mapReady || !activeRef.current) return;
    const bounds = map.getBounds();
    const next = { bbox: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].map(value => value.toFixed(6)).join(","), zoom: map.getZoom().toFixed(2) };
    setViewport(current => current.bbox === next.bbox && current.zoom === next.zoom ? current : next);
    setOffset(0);
  }, [map, mapReady]);

  useEffect(() => { onSelectionChange(active && Boolean(view === "parcels" ? selectedId : selectedVacancy || vacancyParcelId)); }, [active, view, selectedId, selectedVacancy, vacancyParcelId, onSelectionChange]);
  useEffect(() => {
    if (!active) return;
    const params = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(filters)) { if (value) params.set(`f_${key}`, value); else params.delete(`f_${key}`); }
    if (selectedId) params.set("f_parcel", selectedId); else params.delete("f_parcel");
    if (view === "vacancy") params.set("f_view", "vacancy"); else params.delete("f_view");
    params.set("f_vacancyCommune", vacancyCommune);
    params.set("mode", "terrains");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`);
  }, [active, filters, selectedId, view, vacancyCommune]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void readJson<{ communes: FoncierCommune[] }>("/api/foncier/communes", controller.signal).then(result => { setCommunes(result.communes); setCommuneError(null); }).catch(caught => { if (!controller.signal.aborted) setCommuneError(caught.message); });
    void readJson<{ sources: FoncierSource[]; orthophoto?: Orthophoto }>("/api/foncier/sources", controller.signal).then(result => { setSources(result.sources); setOrthophoto(result.orthophoto ?? null); setSourceError(null); }).catch(caught => { if (!controller.signal.aborted) setSourceError(caught.message); });
    void fetch("/api/foncier/prospection?limit=1", { signal: controller.signal, cache: "no-store" }).then(response => { if (!controller.signal.aborted) setPrivateAccess(response.ok); }).catch(() => { if (!controller.signal.aborted) setPrivateAccess(null); });
    return () => controller.abort();
  }, [active, refresh]);
  useEffect(() => {
    if (!map || !mapReady || !active) return;
    queueMicrotask(captureViewport);
    map.on("moveend", captureViewport);
    return () => { map.off("moveend", captureViewport); };
  }, [map, mapReady, active, captureViewport]);
  useEffect(() => {
    if (!active || !map || !mapReady || !communes.length || initialCommuneViewRef.current) return;
    initialCommuneViewRef.current = true;
    const bounds = communes.find(commune => commune.code === (view === "vacancy" ? vacancyCommune : filters.commune))?.bbox;
    if (bounds) map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { duration: 0, maxZoom: 14, padding: window.matchMedia("(min-width: 1101px)").matches ? { top: 92, left: 400, right: 80, bottom: 60 } : { top: 250, left: 24, right: 24, bottom: 70 } });
  }, [active, map, mapReady, communes, filters.commune, view, vacancyCommune]);

  useEffect(() => {
    if (!map || !mapReady) return;
    const installLayers = () => {
      if (!map.getLayer("guad-communes-fill")) return;
      if (!map.getSource(sourceId)) map.addSource(sourceId, { type: "geojson", data: dataRef.current ?? empty });
      if (!map.getLayer(layerIds[0])) map.addLayer({ id: layerIds[0], type: "fill", source: sourceId, paint: { "fill-color": ["match", ["get", "buildingState"], "none", "#bd8634", "present", "#317e72", "low", "#9a6d3e", "#74849a"], "fill-opacity": .3 }, layout: { visibility: parcelsActiveRef.current ? "visible" : "none" } });
      if (!map.getLayer(layerIds[1])) map.addLayer({ id: layerIds[1], type: "line", source: sourceId, paint: { "line-color": ["case", ["==", ["get", "id"], selectedRef.current ?? ""], "#125bbb", "#495c68"], "line-width": ["case", ["==", ["get", "id"], selectedRef.current ?? ""], 3, 1] }, layout: { visibility: parcelsActiveRef.current ? "visible" : "none" } });
      const photo = orthophotoRef.current;
      if (activeRef.current && photoRef.current && photo?.available && photo.tiles.length) {
        if (!map.getSource("foncier-orthophoto")) map.addSource("foncier-orthophoto", { type: "raster", tiles: photo.tiles, tileSize: 256, attribution: photo.attribution, minzoom: photo.minZoom ?? 0, maxzoom: photo.maxZoom ?? 20 });
        if (!map.getLayer("foncier-orthophoto")) map.addLayer({ id: "foncier-orthophoto", type: "raster", source: "foncier-orthophoto" }, map.getLayer("foncier-vacancy-fill") ? "foncier-vacancy-fill" : layerIds[0]);
      }
      const visibility = activeRef.current && photoRef.current ? "visible" : "none";
      if (map.getLayer("foncier-orthophoto") && map.getLayoutProperty("foncier-orthophoto", "visibility") !== visibility) map.setLayoutProperty("foncier-orthophoto", "visibility", visibility);
    };
    const select = (event: MapLayerMouseEvent) => { const id = event.features?.[0]?.properties?.id; if (parcelsActiveRef.current && typeof id === "string") setSelectedId(id); };
    const enter = () => { if (parcelsActiveRef.current) map.getCanvas().style.cursor = "pointer"; };
    const leave = () => { map.getCanvas().style.cursor = ""; };
    installLayers();
    map.on("style.load", installLayers); map.on("click", layerIds[0], select); map.on("mouseenter", layerIds[0], enter); map.on("mouseleave", layerIds[0], leave);
    return () => { map.off("style.load", installLayers); map.off("click", layerIds[0], select); map.off("mouseenter", layerIds[0], enter); map.off("mouseleave", layerIds[0], leave); };
  }, [map, mapReady, photoEnabled, orthophoto]);
  useEffect(() => {
    if (!map) return;
    const visibility = active && view === "parcels" ? "visible" : "none";
    for (const id of layerIds) if (map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== visibility) map.setLayoutProperty(id, "visibility", visibility);
    const photoVisibility = active && photoEnabled ? "visible" : "none";
    if (map.getLayer("foncier-orthophoto") && map.getLayoutProperty("foncier-orthophoto", "visibility") !== photoVisibility) map.setLayoutProperty("foncier-orthophoto", "visibility", photoVisibility);
  }, [map, mapReady, active, view, photoEnabled]);
  useEffect(() => {
    if (!map?.getLayer(layerIds[1])) return;
    map.setPaintProperty(layerIds[1], "line-color", ["case", ["==", ["get", "id"], selectedId ?? ""], "#125bbb", "#495c68"]);
    map.setPaintProperty(layerIds[1], "line-width", ["case", ["==", ["get", "id"], selectedId ?? ""], 3, 1]);
  }, [map, selectedId, data]);
  useEffect(() => {
    if (!active || view !== "parcels" || !viewport.bbox) return;
    if (invalidArea) { queueMicrotask(() => setLoading(false)); (map?.getSource(sourceId) as GeoJSONSource | undefined)?.setData(empty); return; }
    const controller = new AbortController(); requestRef.current?.abort(); requestRef.current = controller;
    const params = new URLSearchParams({ bbox: viewport.bbox, zoom: viewport.zoom, limit: "100", offset: String(offset) });
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, key === "maxBuiltRatio" ? String(Number(value) / 100) : value);
    queueMicrotask(() => { if (!controller.signal.aborted) { setLoading(true); setError(null); } });
    const timer = window.setTimeout(() => { void readJson<FoncierParcelSearch>(`/api/foncier/parcels?${params}`, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setData(result);
      const source = map?.getSource(sourceId) as GeoJSONSource | undefined;
      source?.setData({ type: "FeatureCollection", features: result.features });
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); }); }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, view, viewport, filters, offset, refresh, invalidArea, map]);

  function field(key: keyof Filters, value: string) {
    setFilters(current => ({ ...current, [key]: value })); setOffset(0);
    if (key === "commune" && value && map && mapReady) {
      const bounds = communes.find(commune => commune.code === value)?.bbox;
      if (bounds) map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { duration: 500, maxZoom: 14, padding: window.matchMedia("(min-width: 1101px)").matches ? { top: 92, left: 400, right: 80, bottom: 60 } : { top: 250, left: 24, right: 24, bottom: 70 } });
    }
  }
  function showParcels() {
    if (!map || !mapReady || !data) return;
    const bounds = communes.find(commune => commune.code === filters.commune)?.bbox;
    const center: [number, number] | undefined = bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : undefined;
    map.easeTo({ zoom: Math.max(map.getZoom(), data.metadata.minZoom + .2), ...(center ? { center } : {}), duration: 450 });
  }
  function changeVacancyCommune(value: string) {
    setVacancyCommune(value); setSelectedVacancy(null); setVacancyParcelId(null);
    const bounds = communes.find(commune => commune.code === value)?.bbox;
    if (bounds && map && mapReady) map.fitBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { duration: 450, maxZoom: 14, padding: window.matchMedia("(min-width: 1101px)").matches ? { top: 92, left: 400, right: 80, bottom: 60 } : { top: 250, left: 24, right: 24, bottom: 70 } });
  }
  function openVacancyParcel(record: FoncierCommercialVacancy) {
    if (!record.parcelId) return;
    setVacancyParcelId(record.parcelId);
  }
  const selectVacancy = useCallback((record: FoncierCommercialVacancy | null) => { setSelectedVacancy(record); setVacancyParcelId(null); }, []);
  const refreshVacancySelection = useCallback((record: FoncierCommercialVacancy | null) => {
    const previous = selectedVacancyRef.current;
    setSelectedVacancy(record);
    if (previous?.id !== record?.id || previous?.parcelId !== record?.parcelId || previous?.matchQuality !== record?.matchQuality) setVacancyParcelId(null);
  }, []);
  function frameVacancyBounds(bounds: [number, number, number, number]) {
    if (!map || !mapReady || !activeRef.current || parcelsActiveRef.current) return;
    const mobile = window.matchMedia("(max-width: 760px)").matches;
    const container = map.getContainer().getBoundingClientRect();
    const panelBottom = toolbarRef.current?.getBoundingClientRect().bottom ?? container.top;
    const top = mobile ? Math.max(24, Math.min(panelBottom - container.top + 20, container.height - 130)) : 92;
    const padding = mobile ? { top, bottom: 40, left: 24, right: 24 } : { top, bottom: 60, left: 400, right: 80 };
    const camera = map.cameraForBounds([[bounds[0], bounds[1]], [bounds[2], bounds[3]]], { maxZoom: 17, padding });
    if (camera) {
      if ((camera.zoom ?? 0) >= 12.2) map.easeTo({ ...camera, duration: 450 });
      else map.easeTo({ center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2], zoom: 12.2, offset: [(padding.left - padding.right) / 2, (padding.top - padding.bottom) / 2], duration: 450 });
    }
  }
  function closeVacancyDetail() {
    const bounds = selectedVacancy?.parcelBbox;
    setSelectedVacancy(null); onSelectionChange(false);
    if (bounds && window.matchMedia("(max-width: 760px)").matches) window.requestAnimationFrame(() => frameVacancyBounds(bounds));
  }
  const noDataReason = data?.metadata.available === false ? "Aucun jeu cadastral publié pour ce périmètre. Consulter la couverture des sources." : data?.metadata.requiresZoom ? "Rapprocher la carte pour afficher les parcelles cadastrales." : "Aucune parcelle ne correspond aux filtres dans cette vue. La couverture des sources reste à vérifier.";
  const coverageWarning = displaySources.some(source => source.completeness === "partial" || ["partial", "stale", "error", "not_configured"].includes(source.status));

  return <>
    {active ? <>
      <aside ref={toolbarRef} className={`toolbar ${styles.toolbar}`} aria-label="Panneau de prospection foncière">
        <div className={`panel-section ${styles.intro}`}><div className="explorer-heading-row"><div><div className="panel-kicker"><MapPin size={15} aria-hidden="true" /> Sourcing foncier</div><h1 className="explorer-title">La carte du foncier</h1></div><button type="button" className="icon-button" aria-label={theme === "light" ? "Activer le mode sombre" : "Activer le mode clair"} onClick={onToggleTheme}>{theme === "light" ? <Moon size={17} /> : <Sun size={17} />}</button></div><p className="small muted">Parcelles, locaux signalés et informations publiques de Guadeloupe.</p></div>
        <div className="panel-section"><label className="filter-row"><span className="label">Commune</span><select className="input" value={view === "vacancy" ? vacancyCommune : filters.commune} onChange={event => view === "vacancy" ? changeVacancyCommune(event.target.value) : field("commune", event.target.value)}><option value="">Toutes les communes</option>{communes.map(commune => <option value={commune.code} key={commune.code}>{commune.nom}</option>)}</select></label>{communeError ? <p role="alert" className={styles.error}>{communeError}</p> : null}<div className="quick-actions"><button type="button" className={`icon-button ${styles.mobileTheme}`} aria-label={theme === "light" ? "Activer le mode sombre" : "Activer le mode clair"} onClick={onToggleTheme}>{theme === "light" ? <Moon size={17} /> : <Sun size={17} />}</button>{view === "parcels" ? <button type="button" className="button filter-trigger" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(value => !value)}><Filter size={15} /> Filtres terrains{activeFilterCount ? <span className="filter-count">{activeFilterCount}</span> : null}<ChevronDown size={14} /></button> : null}<button type="button" className="icon-button" aria-label="Voir toute la Guadeloupe" onClick={onResetView}><Crosshair size={17} /></button><button type="button" className="icon-button" aria-label={view === "vacancy" ? "Actualiser les locaux signalés" : "Actualiser les parcelles"} disabled={view === "parcels" && loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={17} /></button></div></div>
        <div className="panel-section"><div className={styles.viewSwitch} role="group" aria-label="Vue foncière"><button type="button" aria-pressed={view === "parcels"} onClick={() => setView("parcels")}>Parcelles</button><button type="button" aria-pressed={view === "vacancy"} onClick={() => setView("vacancy")}>Locaux signalés</button></div></div>
        <FoncierVacancyWorkspace map={map} mapReady={mapReady} active={active} commercialActive={view === "vacancy"} commune={view === "vacancy" ? vacancyCommune : filters.commune} viewport={viewport} refresh={refresh} selectedId={selectedVacancy?.id ?? null} onSelect={selectVacancy} onRefreshSelection={refreshVacancySelection} onClearCommune={() => changeVacancyCommune("")} onFrameBounds={frameVacancyBounds} />
        {view === "parcels" && filtersOpen ? <div className="panel-section"><h2 className="title">Filtres des parcelles</h2><div className="filter-grid">
          <div className="filter-row"><span className="label">Surface géométrique (m²)</span><div className={styles.pair}><input className="input" type="number" min="0" aria-label="Surface minimale en mètres carrés" placeholder="Minimum" value={filters.minArea} onChange={event => field("minArea", event.target.value)} /><input className="input" type="number" min="0" aria-label="Surface maximale en mètres carrés" placeholder="Maximum" value={filters.maxArea} onChange={event => field("maxArea", event.target.value)} /></div>{invalidArea ? <span className={styles.error} role="alert">La surface maximale doit être supérieure ou égale au minimum.</span> : null}</div>
          <label className="filter-row"><span className="label">Identification du bâti</span><select className="input" aria-label="Identification du bâti" aria-describedby="foncier-building-coverage-help" value={filters.buildingState} onChange={event => field("buildingState", event.target.value)}><option value="">Tous les états</option>{Object.entries(buildingNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><span className="small muted" id="foncier-building-coverage-help">L’absence de bâtiment n’est retenue que si les sources du bâti couvrent la parcelle.</span></label>
          <label className="filter-row"><span className="label">Emprise bâtie maximale (%)</span><input className="input" type="number" min="0" max="100" step="1" value={filters.maxBuiltRatio} onChange={event => field("maxBuiltRatio", event.target.value)} placeholder="Ex. 10" /></label>
          <label className="filter-row"><span className="label">Zonage d’urbanisme</span><input className="input" value={filters.zone} onChange={event => field("zone", event.target.value)} placeholder="Code ou libellé du zonage" maxLength={120} /></label>
          <label className="filter-row"><span className="label">Risques documentés</span><select className="input" value={filters.risk} onChange={event => field("risk", event.target.value)}><option value="">Tous les états</option><option value="intersecting">Périmètre intersectant la parcelle</option><option value="unknown">Couverture inconnue ou insuffisante</option></select></label>
          <label className="filter-row"><span className="label">Inventaire de friches</span><select className="input" value={filters.friche} onChange={event => field("friche", event.target.value)}><option value="">Toutes les parcelles</option><option value="true">Site inventorié associé</option></select></label>
          <label className="filter-row"><span className="label">Autorisation d’urbanisme</span><select className="input" value={filters.authorization} onChange={event => field("authorization", event.target.value)}><option value="">Toutes les parcelles</option><option value="true">Autorisation associée</option></select></label>
          <label className="filter-row"><span className="label">Qualification commerciale privée</span><select className="input" aria-label="Qualification commerciale privée" disabled={privateAccess !== true} value={filters.qualification} onChange={event => field("qualification", event.target.value)}><option value="">Toutes les parcelles</option><option value="followed">Dans mon suivi</option><option value="untracked">Hors de mon suivi</option>{Object.entries(qualificationNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>{privateAccess !== true ? <span className="small muted">Le suivi privé doit être disponible pour utiliser ce filtre.</span> : null}</label>
          <label className="filter-row"><span className="label">Couverture du cadastre</span><select className="input" value={filters.coverage} onChange={event => field("coverage", event.target.value)}><option value="">Tous les états</option><option value="available">Cadastre couvert</option><option value="unknown">Couverture inconnue ou insuffisante</option></select></label>
          <button type="button" className="button" onClick={() => { setFilters({ commune: "", minArea: "", maxArea: "", buildingState: "", maxBuiltRatio: "", zone: "", risk: "", friche: "", authorization: "", qualification: "", coverage: "" }); setOffset(0); }}>Réinitialiser les filtres terrains</button>
        </div></div> : null}
        {view === "parcels" ? <div className={`panel-section ${styles.results}`} aria-live="polite" aria-busy={loading}>
          <h2 className="title">Parcelles dans cette vue</h2>
          {loading ? <p className="small muted" role="status">Chargement des parcelles…</p> : null}
          {error ? <div className={styles.error} role="alert"><p>{error}</p><button className="button" type="button" onClick={() => setRefresh(value => value + 1)}>Réessayer le chargement</button></div> : null}
          {data && !error && !invalidArea ? <><p className="small muted">{data.metadata.returned.toLocaleString("fr-FR")} affichée{data.metadata.returned > 1 ? "s" : ""} sur {data.metadata.total.toLocaleString("fr-FR")}{coverageWarning ? " · sources partielles ou à compléter" : ""}</p>{!data.features.length ? <div><p className={styles.empty}>{noDataReason}</p>{data.metadata.available && data.metadata.requiresZoom ? <button className="button" type="button" disabled={!map || !mapReady || loading} onClick={showParcels}>Afficher les parcelles</button> : data.metadata.available && offset > 0 ? <button className="button" type="button" disabled={loading} onClick={() => setOffset(0)}>Revenir aux premières parcelles</button> : null}</div> : <ul className={styles.parcelList}>{data.features.map(feature => <li key={feature.properties.id}><button type="button" onClick={() => setSelectedId(feature.properties.id)} aria-current={selectedId === feature.properties.id ? "true" : undefined}><strong>{feature.properties.reference}</strong><span>{feature.properties.communeName} · {area(feature.properties.geometricAreaM2)}</span><small>{buildingNames[feature.properties.buildingState as FoncierBuildingState] ?? buildingNames.unknown}</small></button></li>)}</ul>}{data.features.length > 0 && !data.metadata.requiresZoom && data.metadata.total > data.metadata.limit ? <div className={styles.pagination}><button className="button" type="button" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - data.metadata.limit))}>Précédentes</button><span>{offset + 1}–{offset + data.metadata.returned}</span><button className="button" type="button" disabled={offset + data.metadata.returned >= data.metadata.total || loading} onClick={() => setOffset(offset + data.metadata.limit)}>Suivantes</button></div> : null}</> : null}
        </div> : null}
        <FoncierPriceEstimate key={(view === "vacancy" ? vacancyCommune : filters.commune) || "no-commune"} communeCode={view === "vacancy" ? vacancyCommune : filters.commune} communeName={communes.find(commune => commune.code === (view === "vacancy" ? vacancyCommune : filters.commune))?.nom || "la commune sélectionnée"} declaredAreaM2={null} geometricAreaM2={null} active={active} initialAssetType="apartment" />
        <details className={`panel-section ${styles.sources}`}><summary><Layers3 size={15} /> Sources et couverture</summary>{sourceError ? <p className={styles.error} role="alert">{sourceError}</p> : null}{displaySources.map(source => <article key={source.code}><strong>{source.name || sourceNames[source.code]}</strong><span>{sourceState(source.status, source.completeness)}</span><small>Millésime : {source.vintage || "non renseigné"} · import : {sourceDate(source.importedAt)}</small>{source.limitation ? <p>{source.limitation}</p> : null}{safePublicUrl(source.catalogUrl) ? <a href={source.catalogUrl} target="_blank" rel="noreferrer">Catalogue et provenance ↗</a> : null}<small>{source.publisher} · {source.license}</small></article>)}<label className={styles.photo}><input type="checkbox" checked={photoEnabled} disabled={!orthophoto?.available} onChange={event => setPhotoEnabled(event.target.checked)} /> Photographie aérienne</label><p className="small muted">{orthophoto?.available ? `Millésime : ${orthophoto.millesime || "non communiqué par le service"}.` : orthophoto?.limitation || "Service photographique non disponible dans cette configuration."}</p></details>
      </aside>
      {view === "parcels" ? <div className={`map-legend ${styles.legend}`} aria-label="Légende des parcelles"><span><i className={styles.unbuilt} /> Aucun bâtiment identifié</span><span><i className={styles.built} /> Bâtiment identifié</span><span><i className={styles.unknown} /> Couverture inconnue</span></div> : <div className={`map-legend ${styles.legend}`} aria-label="Légende des locaux signalés"><span><i className={styles.unbuilt} /> Parcelle associée à un signal fiscal</span></div>}
    </> : null}
    <FoncierVacancyDetail record={active && view === "vacancy" && !vacancyParcelId ? selectedVacancy : null} onClose={closeVacancyDetail} onOpenParcel={openVacancyParcel} />
    <FoncierParcelPanel parcelId={view === "vacancy" ? vacancyParcelId : selectedId} active={active} onClose={() => view === "vacancy" ? setVacancyParcelId(null) : setSelectedId(null)} onPrivateAccess={setPrivateAccess} onChanged={() => setRefresh(value => value + 1)} />
  </>;
}
