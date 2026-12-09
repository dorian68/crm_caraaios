"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { Building2, ChevronDown, Crosshair, Database, ExternalLink, Filter, Globe2, Landmark, Layers3, List, MapPin, Moon, PanelLeftClose, PanelLeftOpen, Search, ShieldCheck, SlidersHorizontal, Sun, Users, X } from "lucide-react";
import maplibregl, { Map, MapGeoJSONFeature } from "maplibre-gl";
import Link from "next/link";
import dynamic from "next/dynamic";
import type { Route } from "next";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { activeDatasetKind, datasetMetadata, establishments } from "@/data/establishment-store";
import { MapProspectingAssistant } from "./map-prospecting-assistant";
import { MapProspectActions } from "./prospect-factory/map-prospect-actions";
import foncierStyles from "./foncier/foncier-mode.module.css";
import { MAP_TERRITORIES, mapDepartment, type MapDepartment, type TerritoryCoverage } from "@/lib/map-territories";

type ProspectingMode = "entreprises" | "terrains";
const FoncierWorkspace = dynamic(() => import("./foncier/foncier-workspace"), { ssr: false });

type MapFeatureProperties = {
  kind: "cluster" | "establishment";
  count?: number;
  label?: string;
  id?: string;
  siren?: string;
  name?: string;
  sector?: string;
  commune?: string;
  description?: string;
  verified?: boolean;
  slug?: string;
  establishmentId?: string;
  siret?: string;
  legalName?: string;
  nafCode?: string;
  address?: string;
  url?: string;
  websitePresence?: boolean;
  socialPresence?: boolean;
  websiteCount?: number;
  socialCount?: number;
};

type ExplorerEntry = {
  establishmentId: string;
  siren: string;
  siret: string;
  name: string;
  legalName: string;
  commune: string;
  sector: string;
  nafCode: string;
  address: string;
  description: string;
  latitude: number | null;
  longitude: number | null;
  verified: boolean;
  slug: string;
  url: string;
  matchType?: "entreprise" | "dirigeant";
  matchedOfficer?: { name: string; role: string } | null;
  source?: string;
  sourceUpdatedAt?: string | null;
  websitePresence?: boolean;
  socialPresence?: boolean;
  websiteCount?: number;
  socialCount?: number;
};

type SearchSuggestion = {
  id: string;
  kind: "company" | "director" | "commune" | "sector";
  title: string;
  subtitle: string;
  source: string;
  result?: ExplorerEntry;
};

type SearchRetrieval = {
  answer: string;
  interpretation: { explanation: string; concepts: string[]; terms: string[] };
  evidence: Array<{ siren: string; passages: Array<{ text: string; source: string; confidence: string }> }>;
  limitations: string[];
};

const formatNumber = new Intl.NumberFormat("fr-FR").format;
const baseMapStyles = {
  light: "https://tiles.openfreemap.org/styles/liberty",
  dark: "https://tiles.openfreemap.org/styles/fiord"
} as const;
function isAbortError(error: unknown) {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightText(value: string, rawQuery: string) {
  const token = rawQuery.replace(/^(dirigeant|mandataire|directeur)\s*:\s*/i, "").trim();
  if (!token) return value;
  const parts = value.split(new RegExp(`(${escapeRegExp(token)})`, "ig"));
  return parts.map((part, index) => part.toLocaleLowerCase("fr") === token.toLocaleLowerCase("fr") ? <mark key={`${part}-${index}`}>{part}</mark> : part);
}

export function MapExplorer({ foncierEnabled = false, territories = [], initialDepartment = "971" }: {
  foncierEnabled?: boolean;
  territories?: TerritoryCoverage[];
  initialDepartment?: MapDepartment;
}) {
  const mapRef = useRef<Map | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mapRequestRef = useRef<AbortController | null>(null);
  const searchRequestRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const suggestOnSearch = useRef(true);
  const appliedThemeRef = useRef<"light" | "dark">("light");
  const initialViewAppliedRef = useRef(false);
  const modeRef = useRef<ProspectingMode>("entreprises");
  const departmentRef = useRef(initialDepartment);
  const [department, setDepartment] = useState(initialDepartment);
  const territory = MAP_TERRITORIES[department];
  const coverage = territories.find((item) => item.department === department);
  const [mode, setMode] = useState<ProspectingMode>("entreprises");
  const [foncierVisited, setFoncierVisited] = useState(false);
  const [foncierDetailOpen, setFoncierDetailOpen] = useState(false);
  const filterStateRef = useRef({ sector: "", commune: "", verified: false, workforceBand: "", headOffice: false, employer: false, postalCode: "", recent: false, capitalMin: "", capitalMax: "" });
  const searchQueryRef = useRef("");
  const [selectedEntry, setSelectedEntry] = useState<ExplorerEntry | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [hovered, setHovered] = useState<{ properties: MapFeatureProperties; x: number; y: number } | null>(null);
  const [resultCount, setResultCount] = useState<number>(coverage?.geolocatedCount ?? Number((datasetMetadata as { geolocatedCount?: number }).geolocatedCount ?? establishments.length));
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ExplorerEntry[]>([]);
  const [searchRetrieval, setSearchRetrieval] = useState<SearchRetrieval | null>(null);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const stored = JSON.parse(window.localStorage.getItem("guad-search-history") ?? "[]") as unknown;
      return Array.isArray(stored) ? stored.filter((value): value is string => typeof value === "string").slice(0, 6) : [];
    } catch {
      return [];
    }
  });
  const [sector, setSector] = useState("");
  const [commune, setCommune] = useState("");
  const [verified, setVerified] = useState(false);
  const [workforceBand, setWorkforceBand] = useState("");
  const [headOffice, setHeadOffice] = useState(false);
  const [employer, setEmployer] = useState(false);
  const [postalCode, setPostalCode] = useState("");
  const [recent, setRecent] = useState(false);
  const [capitalMin, setCapitalMin] = useState("");
  const [capitalMax, setCapitalMax] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [mapStatus, setMapStatus] = useState<"loading" | "ready" | "error">("loading");
  const [theme, setTheme] = useState<"light" | "dark">("light");

  const sectors = useMemo(() => [...new Set(establishments.map((entry) => entry.secteurNormalise))].sort(), []);
  const seedCommunes = useMemo(() => [...new Set(establishments.map((entry) => entry.commune))].sort(), []);
  const communes = coverage?.communes ?? seedCommunes;
  const workforceOptions = useMemo(() => [
    ["NN", "Effectif non renseigné"], ["00", "0 salarié"], ["01", "1 à 2 salariés"], ["02", "3 à 5 salariés"], ["03", "6 à 9 salariés"], ["11", "10 à 19 salariés"], ["12", "20 à 49 salariés"], ["21", "50 à 99 salariés"], ["22", "100 à 199 salariés"], ["31", "200 à 249 salariés"], ["32", "250 à 499 salariés"], ["41", "500 à 999 salariés"], ["42", "1 000 à 1 999 salariés"], ["51", "2 000 à 4 999 salariés"], ["52", "5 000 à 9 999 salariés"], ["53", "10 000 salariés ou plus"]] as Array<[string, string]>, []);
  const selectedId = selectedEntry?.establishmentId ?? null;
  const activeFilterCount = Number(Boolean(sector)) + Number(Boolean(commune)) + Number(verified) + Number(Boolean(workforceBand)) + Number(headOffice) + Number(employer) + Number(Boolean(postalCode)) + Number(recent) + Number(Boolean(capitalMin || capitalMax));
  filterStateRef.current = { sector, commune, verified, workforceBand, headOffice, employer, postalCode, recent, capitalMin, capitalMax };
  searchQueryRef.current = query;

  function changeMode(next: ProspectingMode) {
    if (!foncierEnabled) return;
    modeRef.current = next;
    setMode(next);
    if (next === "terrains") setFoncierVisited(true);
    mapRequestRef.current?.abort();
    searchRequestRef.current?.abort();
    setHovered(null);
    setSuggestionsOpen(false);
    setSearchLoading(false);
  }

  function changeTerritory(next: MapDepartment) {
    if (departmentRef.current === next) return;
    departmentRef.current = next;
    setDepartment(next);
    setCommune("");
    setPostalCode("");
    setSelectedEntry(null);
    setHovered(null);
    setSearchResults([]);
    setSearchRetrieval(null);
    setSuggestions([]);
    setSuggestionsOpen(false);
    setActiveSuggestion(-1);
    setSearchLoading(false);
    setSearchError(null);
    mapRequestRef.current?.abort();
    searchRequestRef.current?.abort();
    const map = mapRef.current;
    if (map) {
      (map.getSource("establishments") as maplibregl.GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: [] });
      (map.getSource("guad-communes") as maplibregl.GeoJSONSource | undefined)?.setData(MAP_TERRITORIES[next].communesUrl);
      frameTerritory(map, next, 0);
    }
    setResultCount(territories.find((item) => item.department === next)?.geolocatedCount ?? 0);
  }

  async function requestSearch(rawQuery: string, withSuggestions: boolean) {
    searchRequestRef.current?.abort();
    const controller = new AbortController();
    searchRequestRef.current = controller;
    setSearchLoading(true);
    setSearchError(null);
    try {
      const params = new URLSearchParams({ q: rawQuery, departement: departmentRef.current });
      if (withSuggestions) params.set("suggest", "true");
      const filters = filterStateRef.current;
      if (filters.sector) params.set("sector", filters.sector);
      if (filters.commune) params.set("commune", filters.commune);
      if (filters.verified) params.set("verified", "true");
      if (filters.workforceBand) params.set("workforce", filters.workforceBand);
      if (filters.headOffice) params.set("headOffice", "true");
      if (filters.employer) params.set("employer", "true");
      if (filters.postalCode) params.set("postalCode", filters.postalCode);
      if (filters.recent) params.set("recent", "true");
      if (filters.capitalMin) params.set("capitalMin", filters.capitalMin);
      if (filters.capitalMax) params.set("capitalMax", filters.capitalMax);
      const response = await fetch(`/api/search?${params.toString()}`, { signal: controller.signal });
      if (!response.ok) throw new Error("Recherche indisponible");
      const data = await response.json() as { results: ExplorerEntry[]; suggestions?: SearchSuggestion[]; retrieval?: SearchRetrieval };
      if (controller.signal.aborted) return;
      setSearchResults(data.results);
      setSearchRetrieval(data.retrieval ?? null);
      if (withSuggestions) {
        setSuggestions(data.suggestions ?? []);
        setSuggestionsOpen(true);
        setActiveSuggestion(-1);
      } else {
        setSuggestions([]);
        setSuggestionsOpen(false);
        setActiveSuggestion(-1);
      }
    } catch (error) {
      if (!isAbortError(error)) setSearchError(error instanceof Error ? error.message : "Recherche indisponible");
    } finally {
      if (searchRequestRef.current === controller && !controller.signal.aborted) setSearchLoading(false);
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const restoreFilters = window.setTimeout(() => {
      if (foncierEnabled && params.get("mode") === "terrains") {
        modeRef.current = "terrains";
        setMode("terrains");
        setFoncierVisited(true);
      }
      setSector(params.get("sector") ?? "");
      setCommune(params.get("commune") ?? "");
      setVerified(params.get("verified") === "true");
      setWorkforceBand(params.get("workforce") ?? "");
      setHeadOffice(params.get("headOffice") === "true");
      setEmployer(params.get("employer") === "true");
      setPostalCode(params.get("postalCode") ?? "");
      setRecent(params.get("recent") === "true");
    }, 0);
    return () => {
      window.clearTimeout(restoreFilters);
      };
  }, [foncierEnabled]);

  useEffect(() => {
    const q = searchQueryRef.current.trim();
    if (q.length >= 2) {
      void requestSearch(q, false);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/search?departement=${department}`, { signal: controller.signal })
      .then((response) => response.json())
      .then((data: { results: ExplorerEntry[] }) => {
        if (!controller.signal.aborted && searchQueryRef.current.trim().length < 2) setSearchResults(data.results.slice(0, 8));
      })
      .catch((error: Error) => {
        if (error.name !== "AbortError") console.error("Initial search failed", error);
      });
    return () => controller.abort();
    // The request reads the current filter and query refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [department]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const start = MAP_TERRITORIES[departmentRef.current];
    const [[west, south], [east, north]] = start.bounds;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: baseMapStyles.light,
      center: [(west + east) / 2, (south + north) / 2],
      zoom: start.minZoom + 0.8,
      maxBounds: start.navigationBounds,
      minZoom: start.minZoom,
      maxZoom: 19,
      pitchWithRotate: false,
      dragRotate: false,
      attributionControl: { compact: true }
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
    map.addControl(new maplibregl.FullscreenControl(), "top-right");
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-right");
    map.on("error", (event) => {
      if (!isAbortError(event.error)) console.warn("Fond cartographique:", event.error?.message ?? event.error);
    });

    const addBusinessLayers = () => {
      if (!map.getSource("guad-communes")) {
        map.addSource("guad-communes", {
          type: "geojson",
          data: MAP_TERRITORIES[departmentRef.current].communesUrl
        });
      }
      if (!map.getLayer("guad-communes-fill")) {
        map.addLayer({
          id: "guad-communes-fill",
          type: "fill",
          source: "guad-communes",
          paint: {
            "fill-color": "#6bbf9c",
            "fill-opacity": 0.14
          }
        });
      }
      if (!map.getLayer("guad-communes-outline")) {
        map.addLayer({
          id: "guad-communes-outline",
          type: "line",
          source: "guad-communes",
          paint: {
            "line-color": "#006b5d",
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 12, 1.6],
            "line-opacity": 0.72
          }
        });
      }
      if (!map.getSource("establishments")) {
        map.addSource("establishments", {
          type: "geojson",
          data: `/api/map/establishments?departement=${departmentRef.current}&bbox=${MAP_TERRITORIES[departmentRef.current].mapExtent}&zoom=9`
        });
      }
      if (!map.getLayer("clusters")) {
        map.addLayer({
          id: "clusters",
          type: "circle",
          source: "establishments",
          filter: ["==", ["get", "kind"], "cluster"],
          paint: {
            "circle-color": "#006b5d",
            "circle-radius": ["interpolate", ["linear"], ["get", "count"], 2, 11, 50, 16, 1000, 22],
            "circle-opacity": 0.9,
            "circle-stroke-width": 2,
            "circle-stroke-color": ["case", ["==", ["get", "websitePresence"], true], "#1c9b70", ["==", ["get", "socialPresence"], true], "#805ad5", "#ffffff"]
          }
        });
      }
      if (!map.getLayer("cluster-labels")) {
        map.addLayer({
          id: "cluster-labels",
          type: "symbol",
          source: "establishments",
          filter: ["==", ["get", "kind"], "cluster"],
          layout: { "text-field": ["coalesce", ["get", "label"], ["to-string", ["get", "count"]]], "text-font": ["Noto Sans Bold"], "text-size": 12 },
          paint: { "text-color": "#ffffff" }
        });
      }
      if (!map.getLayer("points")) {
        map.addLayer({
          id: "points",
          type: "circle",
          source: "establishments",
          filter: ["==", ["get", "kind"], "establishment"],
          paint: {
            "circle-color": ["case", ["==", ["get", "verified"], true], "#2369d8", "#d75f32"],
            "circle-radius": ["case", ["==", ["get", "id"], selectedId ?? ""], 10, 7],
            "circle-stroke-width": 2,
            "circle-stroke-color": "#ffffff"
          }
        });
      }
      if (foncierEnabled) for (const layer of ["clusters", "cluster-labels", "points"]) {
        const visibility = modeRef.current === "entreprises" ? "visible" : "none";
        if (map.getLayer(layer) && map.getLayoutProperty(layer, "visibility") !== visibility) map.setLayoutProperty(layer, "visibility", visibility);
      }
      refreshMapData(map);
    };

    const handleStyleReady = () => {
      addBusinessLayers();
      if (!initialViewAppliedRef.current) {
        initialViewAppliedRef.current = true;
        frameTerritory(map, departmentRef.current, 0);
      }
      // Optional data modes can apply their camera only after the initial frame.
      setMapStatus("ready");
    };
    map.on("style.load", handleStyleReady);
    map.once("load", handleStyleReady);
    if (map.isStyleLoaded()) handleStyleReady();
    map.on("moveend", () => refreshMapData(map));

    map.on("click", "clusters", (event) => {
      const coordinates = (event.features?.[0].geometry as GeoJSON.Point).coordinates as [number, number];
      map.easeTo({ center: coordinates, zoom: Math.min(map.getZoom() + 2, 13) });
    });
    map.on("click", "points", (event) => {
      const feature = event.features?.[0] as MapGeoJSONFeature | undefined;
      if (!feature) return;
      const properties = feature.properties as MapFeatureProperties;
      const coordinates = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
      const establishmentId = properties.establishmentId ?? properties.id;
      if (establishmentId && properties.siren && properties.name) {
        setSelectedEntry({
          establishmentId,
          siren: properties.siren,
          siret: properties.siret ?? "Non renseigné",
          name: properties.name,
          legalName: properties.legalName ?? properties.name,
          commune: properties.commune ?? MAP_TERRITORIES[departmentRef.current].name,
          sector: properties.sector ?? "Secteur non renseigné",
          nafCode: properties.nafCode ?? "Non renseigné",
          address: properties.address ?? properties.commune ?? "Adresse non renseignée",
          description: properties.description ?? "Description non disponible.",
          latitude: coordinates[1],
          longitude: coordinates[0],
          verified: Boolean(properties.verified),
          websitePresence: Boolean(properties.websitePresence),
          socialPresence: Boolean(properties.socialPresence),
          websiteCount: Number(properties.websiteCount ?? 0),
          socialCount: Number(properties.socialCount ?? 0),
          slug: properties.slug ?? "etablissement",
          url: properties.url ?? `/entreprises/${(properties.commune ?? "guadeloupe").toLowerCase().replace(/[^a-z0-9]+/g, "-")}/${properties.slug ?? "etablissement"}-${properties.siren}`
        });
      }
      if (window.matchMedia("(max-width: 760px)").matches) {
        setHovered(null);
      }
    });
    map.on("mouseenter", "points", (event) => {
      map.getCanvas().style.cursor = "pointer";
      const feature = event.features?.[0] as MapGeoJSONFeature | undefined;
      if (!feature) return;
      const properties = feature.properties as MapFeatureProperties;
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      if (closeTimer.current) clearTimeout(closeTimer.current);
      const width = containerRef.current?.clientWidth ?? 0;
      const height = containerRef.current?.clientHeight ?? 0;
      const x = Math.max(12, Math.min(event.point.x + 16, width - 326));
      const y = Math.max(12, Math.min(event.point.y + 16, height - 250));
      hoverTimer.current = setTimeout(() => setHovered({ properties, x, y }), 120);
    });
    map.on("mouseleave", "points", () => {
      map.getCanvas().style.cursor = "";
      scheduleHoverClose();
    });

    mapRef.current = map;
    return () => {
      mapRequestRef.current?.abort();
      map.remove();
    };
    // MapLibre owns this DOM island; create it once and drive data updates through sources.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const params = foncierEnabled ? new URLSearchParams(window.location.search) : new URLSearchParams();
    if (foncierEnabled) {
      for (const key of ["sector", "commune", "verified", "workforce", "headOffice", "employer", "postalCode", "recent", "capitalMin", "capitalMax"]) params.delete(key);
      if (mode === "terrains") params.set("mode", "terrains"); else params.delete("mode");
    }
    if (department !== "971") params.set("departement", department); else params.delete("departement");
    if (sector) params.set("sector", sector);
    if (commune) params.set("commune", commune);
    if (verified) params.set("verified", "true");
    if (workforceBand) params.set("workforce", workforceBand);
    if (headOffice) params.set("headOffice", "true");
    if (employer) params.set("employer", "true");
    if (postalCode) params.set("postalCode", postalCode);
    if (recent) params.set("recent", "true");
    if (capitalMin) params.set("capitalMin", capitalMin);
    if (capitalMax) params.set("capitalMax", capitalMax);
    window.history.replaceState(null, "", params.size ? `?${params.toString()}` : "/");
    if (mapRef.current?.getSource("establishments")) refreshMapData(mapRef.current);
  }, [sector, commune, verified, workforceBand, headOffice, employer, postalCode, recent, capitalMin, capitalMax, foncierEnabled, mode, department]);

  useEffect(() => {
    if (!foncierEnabled) return;
    const map = mapRef.current;
    if (!map) return;
    const visibility = mode === "entreprises" ? "visible" : "none";
    for (const layer of ["clusters", "cluster-labels", "points"]) if (map.getLayer(layer) && map.getLayoutProperty(layer, "visibility") !== visibility) map.setLayoutProperty(layer, "visibility", visibility);
    if (mode === "entreprises") {
      frameTerritory(map, departmentRef.current, 0);
      void refreshMapData(map);
    } else {
      map.setMaxBounds(undefined);
      map.setMinZoom(6);
    }
  }, [mode, mapStatus, foncierEnabled]);

  useEffect(() => {
    const activeQuery = searchQueryRef.current.trim();
    if (activeQuery.length < 2) return;
    const timer = window.setTimeout(() => { void requestSearch(activeQuery, false); }, 160);
    return () => window.clearTimeout(timer);
    // requestSearch reads the current filters through filterStateRef.
  }, [sector, commune, verified, workforceBand, headOffice, employer, postalCode, recent, capitalMin, capitalMax]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map?.getLayer("points")) return;
    const emphasizedId = selectedId ?? highlightedId ?? "";
    map.setPaintProperty("points", "circle-radius", ["case", ["==", ["get", "id"], emphasizedId], 11, 7]);
    map.setPaintProperty("points", "circle-stroke-width", ["case", ["==", ["get", "id"], emphasizedId], 4, 2]);
  }, [highlightedId, selectedId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedThemeRef.current === theme) return;
    appliedThemeRef.current = theme;
    setMapStatus("loading");
    map.setStyle(baseMapStyles[theme], { diff: false });
  }, [theme]);

  useEffect(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("fr").normalize("NFD").replace(/\p{Diacritic}/gu, "");
    searchRequestRef.current?.abort();
    if (normalizedQuery.length < 2) {
      return undefined;
    }
    const timer = window.setTimeout(() => { void requestSearch(query, suggestOnSearch.current); }, 180);
    return () => {
      window.clearTimeout(timer);
    };
  }, [query]);

  function scheduleHoverClose() {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setHovered(null), 180);
  }

  function updateQuery(nextQuery: string) {
    suggestOnSearch.current = true;
    setQuery(nextQuery);
    setSuggestionsOpen(true);
    setActiveSuggestion(-1);
    const normalizedQuery = nextQuery.trim().toLocaleLowerCase("fr").normalize("NFD").replace(/\p{Diacritic}/gu, "");
    if (normalizedQuery.length < 2) {
      setSearchResults([]);
      setSuggestions([]);
      setSearchLoading(false);
      setSearchError(null);
    }
  }

  function searchFromAssistant(value: string) {
    suggestOnSearch.current = false;
    setQuery(value);
    setSuggestionsOpen(false);
    setActiveSuggestion(-1);
    rememberSearch(value);
    if (!panelOpen) toggleExplorer(true);
    if (query === value) void requestSearch(value, false);
  }

  function rememberSearch(value: string) {
    const clean = value.trim();
    if (clean.length < 2) return;
    setSearchHistory((current) => {
      const next = [clean, ...current.filter((item) => item.toLocaleLowerCase("fr") !== clean.toLocaleLowerCase("fr"))].slice(0, 6);
      window.localStorage.setItem("guad-search-history", JSON.stringify(next));
      return next;
    });
  }

  function selectSuggestion(suggestion: SearchSuggestion) {
    rememberSearch(query || suggestion.title);
    setSuggestionsOpen(false);
    setActiveSuggestion(-1);
    if (suggestion.result) {
      centerOn(suggestion.result);
      return;
    }
    if (suggestion.kind === "commune") setCommune(suggestion.title);
    if (suggestion.kind === "sector") setSector(suggestion.title);
    setQuery("");
    setSuggestions([]);
    setSearchError(null);
    setSearchLoading(false);
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const showingHistory = !query.trim() && searchHistory.length > 0;
    const count = showingHistory ? searchHistory.length : suggestions.length;
    if (event.key === "ArrowDown" && count > 0) {
      event.preventDefault();
      setActiveSuggestion((current) => (current + 1) % count);
      return;
    }
    if (event.key === "ArrowUp" && count > 0) {
      event.preventDefault();
      setActiveSuggestion((current) => (current <= 0 ? count - 1 : current - 1));
      return;
    }
    if (event.key === "Escape") {
      setSuggestionsOpen(false);
      setActiveSuggestion(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (showingHistory && activeSuggestion >= 0) {
        updateQuery(searchHistory[activeSuggestion]);
        setSuggestionsOpen(true);
        return;
      }
      if (!showingHistory && activeSuggestion >= 0 && suggestions[activeSuggestion]) {
        selectSuggestion(suggestions[activeSuggestion]);
        return;
      }
      rememberSearch(query);
      setSuggestionsOpen(false);
      if (query.trim().length >= 2) void requestSearch(query.trim(), false);
    }
  }

  async function refreshMapData(map: Map) {
    if (modeRef.current !== "entreprises" || !map.getSource("establishments")) return;
    mapRequestRef.current?.abort();
    const controller = new AbortController();
    mapRequestRef.current = controller;
    const bounds = map.getBounds();
    const bbox = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].join(",");
    const params = new URLSearchParams({ bbox, zoom: map.getZoom().toFixed(2), departement: departmentRef.current });
    const filters = filterStateRef.current;
    if (filters.sector) params.set("sector", filters.sector);
    if (filters.commune) params.set("commune", filters.commune);
    if (filters.verified) params.set("verified", "true");
    if (filters.workforceBand) params.set("workforce", filters.workforceBand);
    if (filters.headOffice) params.set("headOffice", "true");
    if (filters.employer) params.set("employer", "true");
    if (filters.postalCode) params.set("postalCode", filters.postalCode);
    if (filters.recent) params.set("recent", "true");
    if (filters.capitalMin) params.set("capitalMin", filters.capitalMin);
    if (filters.capitalMax) params.set("capitalMax", filters.capitalMax);
    try {
      const response = await fetch(`/api/map/establishments?${params.toString()}`, { signal: controller.signal });
      if (!response.ok) throw new Error(`Map data request failed (${response.status})`);
      const data = await response.json();
      if (controller.signal.aborted || modeRef.current !== "entreprises") return;
      const source = map.getSource("establishments") as maplibregl.GeoJSONSource | undefined;
      source?.setData({ type: "FeatureCollection", features: data.features ?? [] });
      setResultCount(data.metadata?.resultCount ?? 0);
    } catch (error) {
      if (!isAbortError(error)) console.error(error);
    }
  }

  function centerOn(entry: ExplorerEntry) {
    setSelectedEntry(entry);
    if (entry.longitude === null || entry.latitude === null) return;
    mapRef.current?.easeTo({
      center: [entry.longitude, entry.latitude],
      zoom: 13,
      padding: window.matchMedia("(min-width: 1101px)").matches ? { top: 70, right: 420, bottom: 70, left: 400 } : { top: 70, right: 24, bottom: 70, left: 24 }
    });
  }

  function frameTerritory(map: Map, code: MapDepartment, duration: number, withDetails = false) {
    const current = MAP_TERRITORIES[code];
    const mobile = window.matchMedia("(max-width: 760px)").matches;
    map.setMaxBounds(undefined);
    map.setMinZoom(current.minZoom);
    map.setMaxBounds(current.navigationBounds);
    if (mobile) map.once("moveend", () => map.panBy([0, 85], { duration: 0 }));
    map.fitBounds(current.bounds, {
      padding: window.matchMedia("(min-width: 1101px)").matches ? { top: 54, right: withDetails ? 420 : 70, bottom: 62, left: 420 } : { top: mobile ? 190 : 54, right: 32, bottom: 70, left: 32 },
      duration
    });
  }

  function resetView() {
    const map = mapRef.current;
    if (map) frameTerritory(map, modeRef.current === "terrains" ? "971" : departmentRef.current, 700, Boolean(selectedEntry));
  }

  function toggleExplorer(nextOpen: boolean) {
    setPanelOpen(nextOpen);
    const map = mapRef.current;
    if (!map || !window.matchMedia("(min-width: 1101px)").matches) return;
    map.easeTo({
      padding: {
        top: 54,
        right: selectedEntry ? 420 : 70,
        bottom: 62,
        left: nextOpen ? 420 : 70
      },
      duration: 320
    });
  }

  const isSearching = query.trim().length >= 2;

  return (
    <section className={`map-layout ${foncierEnabled ? foncierStyles.withMode : ""}`} aria-label={mode === "terrains" ? "Exploration des terrains de Guadeloupe" : `Exploration des établissements · ${territory.name}`} data-detail-open={mode === "terrains" ? foncierDetailOpen : Boolean(selectedEntry)} data-searching={mode === "entreprises" && isSearching} data-panel-open={mode === "terrains" || panelOpen} data-prospecting-mode={foncierEnabled ? mode : undefined}>
      {foncierEnabled ? <div className={foncierStyles.switch} role="group" aria-label="Mode de prospection">
        <button type="button" aria-pressed={mode === "entreprises"} onClick={() => changeMode("entreprises")}><Building2 size={16} aria-hidden="true" /> Entreprises</button>
        <button type="button" aria-pressed={mode === "terrains"} onClick={() => changeMode("terrains")}><MapPin size={16} aria-hidden="true" /> Terrains</button>
      </div> : null}
      {mode === "entreprises" && (panelOpen ? <aside className="toolbar" aria-label="Panneau d'exploration">
        <div className="panel-section explorer-intro">
          <div className="explorer-heading-row">
            <div>
              <div className="panel-kicker">
                <MapPin size={15} aria-hidden="true" />
                {territory.name}
              </div>
              <h1 className="explorer-title">La carte des entreprises</h1>
            </div>
            <div className="explorer-heading-actions">
              <button className="icon-button" type="button" onClick={() => setTheme((value) => value === "light" ? "dark" : "light")} aria-label={theme === "light" ? "Activer le mode sombre" : "Activer le mode clair"} title={theme === "light" ? "Mode sombre" : "Mode clair"}>
                {theme === "light" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
              </button>
              <button className="icon-button desktop-only" type="button" onClick={() => toggleExplorer(false)} aria-label="Masquer le panneau" title="Masquer le panneau">
                <PanelLeftClose size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="metric-row explorer-summary" aria-live="polite">
            <span><strong>{formatNumber(resultCount)}</strong> visibles dans cette vue</span>
            <span>{formatNumber(coverage?.establishmentCount ?? datasetMetadata.establishmentCount)} référencés</span>
          </div>
          <Link className="explorer-finance-link" href="/finances-publiques">
            <Landmark size={16} aria-hidden="true" />
            <span><strong>Comptes publics locaux</strong><small>Explorer les balances comptables 2025</small></span>
            <ExternalLink size={14} aria-hidden="true" />
          </Link>
        </div>
        <div className="panel-section">
          {territories.length > 1 ? <label className="label territory-select">
            Territoire
            <select className="input" value={department} onChange={(event) => {
              const next = mapDepartment(event.target.value);
              if (next) changeTerritory(next);
            }}>
              {territories.map((item) => <option key={item.department} value={item.department}>{MAP_TERRITORIES[item.department].name}</option>)}
            </select>
          </label> : null}
          <div className="search-box">
            <label className="label sr-only" htmlFor="search">Recherche</label>
            <div className="search-input-wrap">
              <Search className="search-input-icon" size={19} aria-hidden="true" />
              <input
                ref={searchInputRef}
                id="search"
                className="input search-input"
                value={query}
                onChange={(event) => updateQuery(event.target.value)}
                onFocus={() => setSuggestionsOpen(true)}
                onBlur={() => window.setTimeout(() => setSuggestionsOpen(false), 120)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Entreprise, secteur, NAF, commune…"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={suggestionsOpen}
                aria-controls="search-suggestions"
                aria-activedescendant={activeSuggestion >= 0 ? query.trim() ? `search-suggestion-${activeSuggestion}` : `search-history-${activeSuggestion}` : undefined}
              />
              {query ? <button className="search-clear" type="button" onClick={() => updateQuery("")} aria-label="Effacer la recherche"><X size={16} /></button> : null}
              {suggestionsOpen && (searchLoading || searchError || suggestions.length > 0 || (!query.trim() && searchHistory.length > 0)) ? <div id="search-suggestions" className="search-suggestions" role="listbox" aria-label="Suggestions de recherche">
                {!query.trim() ? searchHistory.map((item, index) => <button
                  id={`search-history-${index}`}
                  className="search-suggestion"
                  type="button"
                  role="option"
                  aria-selected={activeSuggestion === index}
                  key={`history-${item}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveSuggestion(index)}
                  onClick={() => { updateQuery(item); setSuggestionsOpen(true); searchInputRef.current?.focus(); }}
                >
                  <Search size={16} aria-hidden="true" />
                  <span><strong>{item}</strong><small>Recherche récente</small></span>
                  <span className="search-suggestion-kind">récent</span>
                </button>) : null}
                {suggestions.map((suggestion, index) => <button
                  id={`search-suggestion-${index}`}
                  className="search-suggestion"
                  type="button"
                  role="option"
                  aria-selected={activeSuggestion === index}
                  key={suggestion.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveSuggestion(index)}
                  onClick={() => selectSuggestion(suggestion)}
                >
                  {suggestion.kind === "director" ? <Users size={16} aria-hidden="true" /> : suggestion.kind === "commune" ? <MapPin size={16} aria-hidden="true" /> : suggestion.kind === "sector" ? <Filter size={16} aria-hidden="true" /> : <Building2 size={16} aria-hidden="true" />}
                  <span><strong>{highlightText(suggestion.title, query)}</strong><small>{suggestion.subtitle}</small></span>
                  <span className="search-suggestion-kind">{suggestion.kind === "director" ? "mandat" : suggestion.kind === "commune" ? "commune" : suggestion.kind === "sector" ? "secteur" : "entreprise"}</span>
                </button>)}
                {searchLoading ? <div className="search-suggestion-status" role="status">Recherche en cours…</div> : null}
                {searchError ? <div className="search-suggestion-status search-suggestion-error" role="alert">{searchError}</div> : null}
                {isSearching && !searchLoading && !searchError && suggestions.length === 0 ? <div className="search-suggestion-status">Aucune suggestion pour cette recherche.</div> : null}
              </div> : null}
            </div>
          </div>
          <div className="quick-actions">
            <button className="button filter-trigger" type="button" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((value) => !value)}>
              <SlidersHorizontal size={16} aria-hidden="true" /> Filtres
              {activeFilterCount ? <span className="filter-count">{activeFilterCount}</span> : null}
              <ChevronDown size={15} aria-hidden="true" />
            </button>
            <button className="icon-button" type="button" onClick={resetView} aria-label={`Recentrer · ${territory.name}`}>
              <Crosshair size={17} aria-hidden="true" />
            </button>
            <button className="icon-button mobile-only" type="button" onClick={() => setTheme((value) => value === "light" ? "dark" : "light")} aria-label={theme === "light" ? "Activer le mode sombre" : "Activer le mode clair"}>
              {theme === "light" ? <Moon size={17} aria-hidden="true" /> : <Sun size={17} aria-hidden="true" />}
            </button>
          </div>
        </div>
        {filtersOpen ? <div className="panel-section filters-panel">
          <h2 className="title"><Filter size={17} aria-hidden="true" /> Affiner la carte et la liste</h2>
          <div className="filter-grid">
            <label className="filter-row">
              <span className="label">Secteur</span>
              <select className="input" value={sector} onChange={(event) => setSector(event.target.value)}>
                <option value="">Tous les secteurs</option>
                {sectors.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="filter-row">
              <span className="label">Commune</span>
              <select className="input" value={commune} onChange={(event) => setCommune(event.target.value)}>
                <option value="">Toutes les communes</option>
                {communes.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <label className="filter-row">
              <span className="label">Effectif salarié · tranche SIRENE</span>
              <select className="input" value={workforceBand} onChange={(event) => setWorkforceBand(event.target.value)}>
                <option value="">Toutes les tranches</option>
                {workforceOptions.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
              <span className="small muted">Effectif par tranches SIRENE, pas en nombre exact; les non renseignés peuvent être sélectionnés.</span>
            </label>
            <div className="filter-row">
              <span className="label">Capital social observé · €</span>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <input className="input" type="number" min="0" step="1" value={capitalMin} onChange={(event) => setCapitalMin(event.target.value)} placeholder="Minimum" aria-label="Capital social minimum en euros" />
                <input className="input" type="number" min="0" step="1" value={capitalMax} onChange={(event) => setCapitalMax(event.target.value)} placeholder="Maximum" aria-label="Capital social maximum en euros" />
              </div>
              <span className="small muted">Dernier compte annuel publié. Les entreprises sans montant publié sont exclues; la date du compte peut être ancienne.</span>
            </div>
            <label className="filter-row">
              <span className="label">Code postal</span>
              <input className="input" inputMode="numeric" pattern={`${department}[0-9]{2}`} maxLength={5} value={postalCode} onChange={(event) => setPostalCode(event.target.value.replace(/\D/g, "").slice(0, 5))} placeholder={`${department}00`} />
            </label>
            <label className="badge" style={{ justifyContent: "space-between" }}>
              <span><ShieldCheck size={15} aria-hidden="true" /> Fiches vérifiées</span>
              <input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} />
            </label>
            <label className="badge" style={{ justifyContent: "space-between" }}>
              <span><Building2 size={15} aria-hidden="true" /> Siège uniquement</span>
              <input type="checkbox" checked={headOffice} onChange={(event) => setHeadOffice(event.target.checked)} />
            </label>
            <label className="badge" style={{ justifyContent: "space-between" }}>
              <span><Users size={15} aria-hidden="true" /> Employeur déclaré</span>
              <input type="checkbox" checked={employer} onChange={(event) => setEmployer(event.target.checked)} />
            </label>
            <label className="badge" style={{ justifyContent: "space-between" }}>
              <span>Créé depuis 24 mois</span>
              <input type="checkbox" checked={recent} onChange={(event) => setRecent(event.target.checked)} />
            </label>
            <button className="button" onClick={() => { setSector(""); setCommune(""); setVerified(false); setWorkforceBand(""); setHeadOffice(false); setEmployer(false); setPostalCode(""); setRecent(false); setCapitalMin(""); setCapitalMax(""); }}>
              <X size={16} aria-hidden="true" /> Réinitialiser
            </button>
          </div>
        </div> : null}
        {isSearching ? <div className="panel-section results-section">
          <h2 className="title"><List size={17} aria-hidden="true" /> Résultats visibles</h2>
          <p className="small muted" aria-live="polite">{searchResults.length} correspondance{searchResults.length > 1 ? "s" : ""} pour « {query.trim()} »{activeFilterCount ? " · filtres appliqués" : ""}.</p>
          {searchRetrieval ? <details className="search-retrieval" open>
            <summary><strong>Recherche interprétée</strong><span>{searchRetrieval.interpretation.explanation}</span></summary>
            <p className="small">{searchRetrieval.answer}</p>
            {searchRetrieval.evidence.slice(0, 5).map((item) => <div className="search-evidence" key={item.siren}><strong>SIREN {item.siren}</strong>{item.passages.slice(0, 2).map((passage, index) => <span key={`${item.siren}-${index}`}>{passage.text} · {passage.source}</span>)}</div>)}
          </details> : null}
          <div className="company-list" role="list">
            {searchResults.map((entry) => (
              <button
                key={entry.establishmentId}
                className="company-card"
                data-selected={selectedId === entry.establishmentId}
                type="button"
                role="listitem"
                aria-label={`Sélectionner ${entry.name}`}
                onFocus={() => setHighlightedId(entry.establishmentId)}
                onBlur={() => setHighlightedId(null)}
                onMouseEnter={() => setHighlightedId(entry.establishmentId)}
                onMouseLeave={() => setHighlightedId(null)}
                onClick={() => centerOn(entry)}
              >
                <h3 className="title">{entry.name}</h3>
                <p className="small muted">{entry.commune} · {entry.sector}</p>
                {entry.matchedOfficer ? <p className="small search-match"><strong>{entry.matchedOfficer.name}</strong> · {entry.matchedOfficer.role}</p> : null}
                <div className="badge-row">
                  <span className="badge">{entry.nafCode}</span>
                  {entry.matchType === "dirigeant" ? <span className="badge officer-badge"><ShieldCheck size={14} /> mandat public</span> : null}
                  {entry.verified ? <span className="badge"><ShieldCheck size={14} /> vérifiée</span> : null}
                </div>
              </button>
            ))}
          </div>
        </div> : null}
      </aside> : <button className="open-explorer-button" type="button" onClick={() => toggleExplorer(true)} aria-label="Ouvrir la recherche et les filtres">
        <PanelLeftOpen size={18} aria-hidden="true" />
        <span>Explorer</span>
      </button>)}

      <div className="map-wrap">
        <div ref={containerRef} className="map-canvas" aria-label={`Carte interactive de la ${territory.name}`} />
        {mapStatus !== "ready" ? (
          <div className="map-loading" data-status={mapStatus} role="status">
            <Layers3 size={24} aria-hidden="true" />
            <span>{mapStatus === "loading" ? "Chargement du fond cartographique…" : "Le fond cartographique est temporairement indisponible."}</span>
          </div>
        ) : null}
        {mode === "entreprises" ? <div className="map-overlay">
          <Database size={15} aria-hidden="true" />
          <span title={datasetMetadata.source}><strong>{activeDatasetKind === "real" ? "Données publiques" : "Données locales"}</strong> · mise à jour {datasetMetadata.referenceDate}</span>
        </div> : null}
        {mode === "entreprises" ? <div className="map-legend" aria-label="Légende de la carte">
          <span><i className="legend-dot standard" aria-hidden="true" /> Établissement</span>
          <span><i className="legend-dot verified" aria-hidden="true" /> Fiche vérifiée</span>
          <span><i className="legend-dot cluster" aria-hidden="true" /> Regroupement</span>
          <span><i className="legend-dot web-presence" aria-hidden="true" /> Site public</span>
          <span><i className="legend-dot social-presence" aria-hidden="true" /> Réseau social</span>
        </div> : null}
        {mode === "entreprises" ? <MapProspectingAssistant onSearch={searchFromAssistant} /> : null}
        {mode === "entreprises" && hovered ? (
          <div
            className="preview-card"
            style={{ left: hovered.x, top: hovered.y }}
            onMouseEnter={() => closeTimer.current && clearTimeout(closeTimer.current)}
            onMouseLeave={scheduleHoverClose}
          >
            <h3 className="title">{hovered.properties.name}</h3>
            <p className="small muted">{hovered.properties.sector} · {hovered.properties.commune}</p>
            <p className="small">{hovered.properties.description}</p>
            <div className="badge-row">
              {hovered.properties.verified ? <span className="badge"><ShieldCheck size={14} /> fiche vérifiée</span> : <span className="badge">données publiques non vérifiées</span>}
              {hovered.properties.websitePresence ? <span className="badge"><Globe2 size={14} /> site identifié</span> : null}
              {hovered.properties.socialPresence ? <span className="badge">réseau social identifié</span> : null}
            </div>
            <Link className="button primary" href={`/entreprises/${encodeURIComponent((hovered.properties.commune ?? "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]+/g, "-"))}/${hovered.properties.slug}-${hovered.properties.siren}`} style={{ marginTop: 12 }}>
              Voir la fiche <ExternalLink size={15} aria-hidden="true" />
            </Link>
          </div>
        ) : null}
      </div>

      {mode === "entreprises" && selectedEntry ? <aside className="detail-panel" aria-label="Détail établissement">
          <CompanyPanel entry={selectedEntry} onClose={() => setSelectedEntry(null)} onCenter={() => centerOn(selectedEntry)} />
      </aside> : null}

      {mode === "entreprises" && selectedEntry ? <div className="sheet" role="dialog" aria-label="Détail établissement" aria-modal="false"><CompanyPanel entry={selectedEntry} onClose={() => setSelectedEntry(null)} onCenter={() => centerOn(selectedEntry)} /></div> : null}
      {foncierEnabled && foncierVisited ? <FoncierWorkspace map={mapRef.current} mapReady={mapStatus === "ready"} active={mode === "terrains"} onSelectionChange={setFoncierDetailOpen} theme={theme} onToggleTheme={() => setTheme(value => value === "light" ? "dark" : "light")} onResetView={resetView} /> : null}
    </section>
  );
}

function CompanyPanel({ entry, onClose, onCenter }: { entry: ExplorerEntry; onClose: () => void; onCenter: () => void }) {
  return (
    <>
      <div className="panel-section">
        <div className="detail-heading-actions">
          <span className="detail-eyebrow">Établissement</span>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Fermer le détail"><X size={17} aria-hidden="true" /></button>
        </div>
        <div className="badge-row">
          <span className="badge"><Building2 size={14} /> Établissement actif</span>
          {entry.verified ? <span className="badge"><ShieldCheck size={14} /> Fiche vérifiée</span> : null}
        </div>
        <h2 className="title" style={{ fontSize: "1.35rem", marginTop: 10 }}>{entry.name}</h2>
        {entry.legalName !== entry.name ? <p className="small muted">{entry.legalName}</p> : null}
        <p>{entry.description}</p>
        <MapProspectActions key={entry.siren} siren={entry.siren} siret={entry.siret} companyName={entry.name} />
      </div>
      <div className="panel-section">
        <h3 className="title">Adresse et activité</h3>
        <p className="small"><MapPin size={15} aria-hidden="true" /> {entry.address}</p>
        <p className="small">SIREN {entry.siren} · SIRET {entry.siret}</p>
        <p className="small">{entry.sector} · Code NAF {entry.nafCode}</p>
        <div className="badge-row">
          {entry.websitePresence ? <span className="badge"><Globe2 size={14} /> {(entry.websiteCount ?? 1) === 1 ? "1 site recensé" : `${entry.websiteCount} sites recensés`}</span> : <span className="badge">Aucun site recensé</span>}
          {entry.socialPresence ? <span className="badge">{(entry.socialCount ?? 1) === 1 ? "1 profil social recensé" : `${entry.socialCount} profils sociaux recensés`}</span> : <span className="badge">Aucun profil social recensé</span>}
        </div>
        <Link className="small" href={entry.url as Route}>Consulter la fiche de l’entreprise</Link>
      </div>
      <details className="panel-section">
        <summary className="small">Sources et localisation</summary>
        <p className="small muted">La fiche de l’entreprise indique les sources et permet de proposer une correction.</p>
        <div className="badge-row">
          <Link className="button" href={`${entry.url}#transparence` as Route}>Sources et corrections</Link>
          <button className="button" type="button" onClick={onCenter}><Crosshair size={15} aria-hidden="true" /> Recentrer sur l’établissement</button>
        </div>
      </details>
    </>
  );
}
