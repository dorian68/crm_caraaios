"use client";

import type { CSSProperties, KeyboardEvent } from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  BarChart3,
  BookOpenCheck,
  Building2,
  CheckCircle2,
  Check,
  ChevronRight,
  CircleAlert,
  Database,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Landmark,
  Layers3,
  Lightbulb,
  List,
  LoaderCircle,
  MapPin,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Eye,
  X,
} from "lucide-react";
import {
  PUBLIC_FINANCE_DIMENSIONS,
  PUBLIC_FINANCE_CATEGORY_LABELS,
  PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS,
  PUBLIC_FINANCE_FIELDS,
  PUBLIC_FINANCE_GROUPINGS,
  PUBLIC_FINANCE_MEASURES,
  PUBLIC_FINANCE_SELECT_FILTERS,
  PUBLIC_FINANCE_SOURCE,
  type PublicFinanceDimension,
  type PublicFinanceField,
  type PublicFinanceGrouping,
  type PublicFinanceMeasure,
  type PublicFinanceRawRow,
  type PublicFinanceRowLabels,
  type PublicFinanceTotals
} from "@/lib/public-finance-definitions";
import type { PublicFinanceCodeExplanation } from "@/lib/public-finance-nomenclature";
import {
  DrillthroughDrawer,
  DataPointButton,
  HelpDrawer,
  InfoHint,
  type DrillthroughSelection,
  type PublicFinanceFilters as OverlayFilters
} from "./public-finance-overlays";
import styles from "./public-finance-dashboard.module.css";

type Filters = OverlayFilters;
export type PublicFinanceDashboardInitialQuery = {
  filters: Filters;
  metric: PublicFinanceMeasure;
  groupBy: PublicFinanceGrouping;
  page: number;
  pageSize: number;
  detailFilters: DetailFilters;
  sortBy: PublicFinanceField | "id";
  sortDirection: "asc" | "desc";
};
type DetailFilter = { query?: string; minimum?: number; maximum?: number; presence?: "empty" | "notEmpty"; values?: string[] };
type DetailFilters = Partial<Record<PublicFinanceField, DetailFilter>>;
type GroupRow = Partial<PublicFinanceTotals> & { value: string; label?: string; row_count: number; budget_count: number };
type MatrixRow = Partial<PublicFinanceTotals> & { account_class: string; function_family: string; function_label?: string; row_count: number; budget_count?: number };
type DashboardOption = { value: string; count: number; label?: string };
type DashboardResponse = {
  metadata: Record<string, string | number | boolean> & { record_count: number; field_count: number; exhaustive: boolean };
  summary: PublicFinanceTotals & { row_count: number; budget_count: number; siren_count: number; department_count?: number };
  totals: PublicFinanceTotals;
  groups: GroupRow[];
  matrix: MatrixRow[];
  options: Record<string, DashboardOption[]>;
  rows: { items: PublicFinanceRawRow[]; labels: PublicFinanceRowLabels[]; explanations: Array<{ account: PublicFinanceCodeExplanation; function: PublicFinanceCodeExplanation }>; page: number; pageSize: number; total: number; totalPages: number };
};
type DetailRowsResponse = DashboardResponse["rows"];

const currencyCompact = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", notation: "compact", maximumFractionDigits: 1 });
const currencyExact = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const numberFormat = new Intl.NumberFormat("fr-FR");
const measureKeys = new Set(PUBLIC_FINANCE_MEASURES.map(({ key }) => key));
const dimensionDefinition = Object.fromEntries(PUBLIC_FINANCE_DIMENSIONS.map((definition) => [definition.key, definition]));
const simplifiedFieldKeys = ["lbudg", "compte", "fonction", "ndept", "insee", "nomen"] as const;
export type PublicFinanceDashboardView = "overview" | "analysis" | "details";
type DashboardView = PublicFinanceDashboardView;

function money(value: number | null | undefined, compact = true) {
  return compact ? currencyCompact.format(value ?? 0) : currencyExact.format(value ?? 0);
}

function friendlyCategory(value: string) {
  return PUBLIC_FINANCE_CATEGORY_LABELS[value] ?? value;
}

function optionText(option: { value: string; label?: string; count: number }, field?: PublicFinanceDimension) {
  const label = field === "categ" ? friendlyCategory(option.value) : option.label ?? option.value;
  return `${label} · ${numberFormat.format(option.count)}`;
}

function groupDisplay(group: GroupRow, groupBy: PublicFinanceGrouping) {
  if (groupBy === "categ") return { label: friendlyCategory(group.value), detail: group.value };
  if (groupBy === "compte_classe") return { label: PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS[group.value] ?? `Autre famille comptable`, detail: `Classe ${group.value}` };
  if (groupBy === "fonction_famille") return group.value === "∅"
    ? { label: "Non ventilé par politique publique", detail: "Code fonction absent" }
    : { label: group.label ?? `Politique publique ${group.value}`, detail: `Code fonction ${group.value} · lecture selon la nomenclature sélectionnée` };
  if (group.label) return { label: group.label, detail: group.value };
  return { label: group.value === "∅" ? "Non renseigné" : group.value, detail: "" };
}

function normalizedSearchValue(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr").replace(/[^a-z0-9]+/g, " ").trim();
}

function communeCodes(value: string) {
  const [department = "", localCode = ""] = value.split("::");
  return { department, localCode };
}

function CommuneFilter({
  options,
  value,
  department,
  onChange
}: {
  options: DashboardOption[];
  value: string;
  department?: string;
  onChange: (value: string) => void;
}) {
  const inputId = useId();
  const listId = useId();
  const [searchText, setSearchText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const selectedOption = useMemo(() => options.find((option) => option.value === value), [options, value]);
  const inputValue = searchText ?? selectedOption?.label ?? "";
  const scopedOptions = useMemo(() => {
    const prefix = department ? `${department}::` : "";
    return [...options]
      .filter((option) => !prefix || option.value.startsWith(prefix))
      .sort((left, right) => (left.label ?? left.value).localeCompare(right.label ?? right.value, "fr", { sensitivity: "base" }));
  }, [department, options]);
  const matchingOptions = useMemo(() => {
    const tokens = normalizedSearchValue(inputValue).split(" ").filter(Boolean);
    return scopedOptions.filter((option) => {
      if (!tokens.length) return true;
      const codes = communeCodes(option.value);
      const haystack = normalizedSearchValue(`${option.label ?? ""} ${codes.department} ${codes.localCode}`);
      return tokens.every((token) => haystack.includes(token));
    }).slice(0, 40);
  }, [inputValue, scopedOptions]);

  function selectCommune(option: DashboardOption) {
    setSearchText(null);
    setOpen(false);
    setActiveIndex(0);
    onChange(option.value);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => Math.min(current + 1, Math.max(0, matchingOptions.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => Math.max(0, current - 1));
    } else if (event.key === "Enter" && open && matchingOptions[activeIndex]) {
      event.preventDefault();
      selectCommune(matchingOptions[activeIndex]);
    } else if (event.key === "Escape") {
      setSearchText(null);
      setOpen(false);
    }
  }

  const scopedCount = scopedOptions.length;
  const resultCount = matchingOptions.length;
  return (
    <div className={`${styles.communeField} ${styles.fullField}`} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setSearchText(null);
        setOpen(false);
      }
    }}>
      <label htmlFor={inputId}><span>Commune</span></label>
      <div className={styles.communeCombobox}>
        <Search aria-hidden="true" />
        <input
          id={inputId}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && matchingOptions[activeIndex] ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          disabled={!options.length}
          placeholder={options.length ? "Rechercher un nom ou un code…" : "Chargement des communes…"}
          value={inputValue}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setSearchText(event.target.value);
            setOpen(true);
            setActiveIndex(0);
            if (value) onChange("");
          }}
          onKeyDown={handleKeyDown}
        />
        {inputValue || value ? <button type="button" className={styles.communeClear} aria-label="Effacer la commune" onClick={() => {
          setSearchText("");
          setOpen(true);
          setActiveIndex(0);
          onChange("");
        }}><X aria-hidden="true" /></button> : null}
        {open ? <div className={styles.communeResults} id={listId} role="listbox" aria-label="Communes proposées">
          {matchingOptions.length ? <>
            {matchingOptions.map((option, index) => {
              const codes = communeCodes(option.value);
              return <button
                type="button"
                id={`${listId}-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={option.value === value}
                className={index === activeIndex ? styles.communeResultActive : undefined}
                key={option.value}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => selectCommune(option)}
              >
                <MapPin aria-hidden="true" />
                <span><strong>{option.label ?? option.value}</strong><small>Codes {codes.department}/{codes.localCode} · {numberFormat.format(option.count)} lignes</small></span>
              </button>;
            })}
            {scopedCount > resultCount ? <p>Affinez la recherche pour parcourir les {numberFormat.format(scopedCount)} communes disponibles.</p> : null}
          </> : <p>Aucune commune ne correspond à cette recherche{department ? " dans ce département" : ""}.</p>}
        </div> : null}
      </div>
      <span className={styles.srOnly} role="status" aria-live="polite">{open ? `${numberFormat.format(resultCount)} commune${resultCount > 1 ? "s" : ""} proposée${resultCount > 1 ? "s" : ""}` : ""}</span>
      <small className={styles.communeHint}>{selectedOption ? `Sélection : ${selectedOption.label}` : department ? `${numberFormat.format(scopedCount)} communes dans le département sélectionné` : `${numberFormat.format(scopedCount)} communes disponibles`}</small>
    </div>
  );
}

function queryString(filters: Filters, metric: PublicFinanceMeasure, groupBy: PublicFinanceGrouping, page: number, pageSize: number, detailFilters: DetailFilters = {}, sortBy: PublicFinanceField | "id" = "id", sortDirection: "asc" | "desc" = "asc", view?: DashboardView) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value?.trim()) params.set(key, value.trim());
  params.set("metric", metric);
  params.set("groupBy", groupBy);
  params.set("page", String(page));
  params.set("pageSize", String(pageSize));
  for (const [field, filter] of Object.entries(detailFilters) as Array<[PublicFinanceField, DetailFilter]>) {
    if (filter.query?.trim()) params.set(`df_${field}`, filter.query.trim());
    if (filter.minimum !== undefined) params.set(`dfmin_${field}`, String(filter.minimum));
    if (filter.maximum !== undefined) params.set(`dfmax_${field}`, String(filter.maximum));
    if (filter.presence) params.set(`dfp_${field}`, filter.presence);
    for (const value of filter.values ?? []) params.append(`dfv_${field}`, value);
  }
  if (sortBy !== "id") params.set("sortBy", sortBy);
  if (sortDirection !== "asc") params.set("sortDirection", sortDirection);
  if (view && view !== "overview") params.set("view", view);
  return params.toString();
}

function cleanDetailFilters(filters: DetailFilters) {
  return Object.fromEntries((Object.entries(filters) as Array<[PublicFinanceField, DetailFilter]>).flatMap(([field, filter]) => {
    const cleaned = {
      query: filter.query?.trim() || undefined,
      minimum: Number.isFinite(filter.minimum) ? filter.minimum : undefined,
      maximum: Number.isFinite(filter.maximum) ? filter.maximum : undefined,
      presence: filter.presence,
      values: filter.values?.length ? [...new Set(filter.values)] : undefined,
    };
    return cleaned.query || cleaned.minimum !== undefined || cleaned.maximum !== undefined || cleaned.presence || cleaned.values?.length ? [[field, cleaned]] : [];
  })) as DetailFilters;
}

function detailFilterKey(filters: DetailFilters) {
  return JSON.stringify(Object.entries(cleanDetailFilters(filters)).sort(([left], [right]) => left.localeCompare(right)));
}

function cleanFilters(filters: Filters) {
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value?.trim()).map(([key, value]) => [key, value?.trim()])) as Filters;
}

function filterKey(filters: Filters) {
  return Object.entries(cleanFilters(filters)).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join("&");
}

function AccountingProfile({ totals }: { totals: PublicFinanceTotals }) {
  const families = [
    { label: "Situation au début de l’année", debit: totals.bedeb ?? 0, credit: totals.becre ?? 0 },
    { label: "Budget exécuté pendant l’année", debit: totals.obnetdeb ?? 0, credit: totals.obnetcre ?? 0 },
    { label: "Autres mouvements comptables", debit: totals.onbdeb ?? 0, credit: totals.onbcre ?? 0 },
    { label: "Écritures internes au budget", debit: totals.oobdeb ?? 0, credit: totals.oobcre ?? 0 },
    { label: "Situation à la fin de l’année", debit: totals.sd ?? 0, credit: totals.sc ?? 0 }
  ];
  const maximum = Math.max(1, ...families.flatMap(({ debit, credit }) => [Math.abs(debit), Math.abs(credit)]));
  return (
    <section className={styles.panel} aria-labelledby="profile-title">
      <div className={styles.sectionHeading}>
        <div><span className={styles.eyebrow}>Comprendre les flux</span><h2 id="profile-title">Le cycle comptable en un coup d’œil</h2></div>
        <p>De la situation d’ouverture aux soldes de clôture, les deux colonnes de la comptabilité restent comparables.</p>
      </div>
      <div className={styles.profileChart} role="list" aria-label="Comparaison des débits et crédits pour les cinq étapes du cycle comptable">
        {families.map((family) => (
          <div className={styles.profileRow} role="listitem" key={family.label}>
            <strong>{family.label}</strong>
            <div className={styles.profilePair}>
              <div><span>Colonne débit</span><b>{money(family.debit)}</b><i className={styles.debitBar} style={{ "--bar-width": `${Math.max(1, Math.abs(family.debit) / maximum * 100)}%` } as CSSProperties} /></div>
              <div><span>Colonne crédit</span><b>{money(family.credit)}</b><i className={styles.creditBar} style={{ "--bar-width": `${Math.max(1, Math.abs(family.credit) / maximum * 100)}%` } as CSSProperties} /></div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function RankingChart({
  groups,
  metric,
  groupBy,
  selectedId,
  disabled,
  onDrillthrough
}: {
  groups: GroupRow[];
  metric: PublicFinanceMeasure;
  groupBy: PublicFinanceGrouping;
  selectedId?: string;
  disabled?: boolean;
  onDrillthrough: (group: GroupRow) => void;
}) {
  const maximum = Math.max(1, ...groups.map((row) => Math.abs(row[metric] ?? 0)));
  const displayedTotal = groups.slice(0, 20).reduce((sum, row) => sum + Math.abs(row[metric] ?? 0), 0);
  const metricLabel = PUBLIC_FINANCE_MEASURES.find(({ key }) => key === metric)?.shortLabel ?? metric;
  const groupLabel = PUBLIC_FINANCE_GROUPINGS.find(({ key }) => key === groupBy)?.label ?? groupBy;
  return (
    <section className={styles.panel} aria-labelledby="ranking-title">
      <div className={styles.sectionHeading}>
        <div><span className={styles.eyebrow}>Comparer</span><h2 id="ranking-title">{metricLabel} par {groupLabel.toLocaleLowerCase("fr")} <InfoHint label="Comment lire ce classement">La longueur compare les montants en valeur absolue. Survolez une barre pour le détail, puis cliquez pour afficher toutes ses lignes source.</InfoHint></h2></div>
        <p>Les 20 contributions les plus importantes. Chaque barre est interactive.</p>
      </div>
      {groups.length ? <div className={styles.rankingChart}>
        {groups.slice(0, 20).map((group) => {
          const value = group[metric] ?? 0;
          const display = groupDisplay(group, groupBy);
          const share = displayedTotal ? Math.abs(value) / displayedTotal * 100 : 0;
          const drillId = `ranking:${groupBy}:${group.value}`;
          return <DataPointButton
            className={`${styles.rankRow} ${selectedId === drillId ? styles.visualSelected : ""}`}
            key={group.value}
            ariaLabel={`${display.label} : ${money(value, false)}, ${share.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} % du classement affiché. Ouvrir les lignes sous-jacentes.`}
            pressed={selectedId === drillId}
            disabled={disabled}
            onClick={() => onDrillthrough(group)}
            tooltip={{ value: money(value, false), label: `${display.label} · ${share.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} % du classement affiché`, detail: `${numberFormat.format(group.row_count)} lignes de balance · cliquez pour les explorer` }}
          >
            <div className={styles.rankLabel}><strong>{display.label}</strong><span>{display.detail ? `${display.detail} · ` : ""}{numberFormat.format(group.budget_count)} budgets couverts</span></div>
            <div className={styles.rankTrack}><i className={value < 0 ? styles.negativeBar : styles.positiveBar} style={{ "--bar-width": `${Math.max(1, Math.abs(value) / maximum * 100)}%` } as CSSProperties} /></div>
            <b className={value < 0 ? styles.negativeValue : undefined}>{money(value)}</b>
          </DataPointButton>;
        })}
      </div> : <p className={styles.empty}>Aucun groupe ne correspond aux filtres.</p>}
    </section>
  );
}

function NatureFunctionMatrix({
  rows,
  metric,
  selectedId,
  disabled,
  onDrillthrough
}: {
  rows: MatrixRow[];
  metric: PublicFinanceMeasure;
  selectedId?: string;
  disabled?: boolean;
  onDrillthrough: (row: MatrixRow) => void;
}) {
  const functionTotals = new Map<string, number>();
  const accountTotals = new Map<string, number>();
  const cells = new Map<string, MatrixRow>();
  const functionLabels = new Map<string, string>();
  for (const row of rows) {
    const value = row[metric] ?? 0;
    functionTotals.set(row.function_family, (functionTotals.get(row.function_family) ?? 0) + value);
    accountTotals.set(row.account_class, (accountTotals.get(row.account_class) ?? 0) + value);
    cells.set(`${row.account_class}::${row.function_family}`, row);
    if (row.function_label) functionLabels.set(row.function_family, row.function_label);
  }
  const functions = [...functionTotals].sort((left, right) => Math.abs(right[1]) - Math.abs(left[1])).map(([key]) => key);
  const accounts = [...accountTotals].sort((left, right) => Math.abs(right[1]) - Math.abs(left[1])).map(([key]) => key);
  const maximum = Math.max(1, ...accounts.flatMap((account) => functions.map((fn) => Math.abs(cells.get(`${account}::${fn}`)?.[metric] ?? 0))));
  return (
    <section className={styles.panel} aria-labelledby="matrix-title">
      <div className={styles.sectionHeading}>
        <div><span className={styles.eyebrow}>Explorer les priorités</span><h2 id="matrix-title">À quoi correspondent les mouvements ? <InfoHint label="Nature × fonction">Chaque cellule croise une grande famille de comptes avec un code de politique publique. Les codes fonction varient selon le référentiel : ils restent donc visibles sans interprétation hasardeuse.</InfoHint></h2></div>
        <p>Survolez une cellule pour son montant exact ; cliquez pour ouvrir toutes ses lignes.</p>
      </div>
      {functions.length && accounts.length ? <div className={styles.matrixScroll} role="region" aria-label="Matrice des familles comptables et politiques publiques, défilement horizontal" tabIndex={0}>
        <table className={styles.matrixTable}>
          <thead><tr><th>Famille comptable</th>{functions.map((fn) => <th key={fn}><strong>{fn === "∅" ? "Non ventilé" : functionLabels.get(fn) ?? `Politique ${fn}`}</strong>{fn !== "∅" ? <small>Code fonction {fn}</small> : null}</th>)}</tr></thead>
          <tbody>{accounts.map((account) => <tr key={account}><th><strong>{PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS[account] ?? "Autre famille"}</strong><small>Classe {account}</small></th>{functions.map((fn) => {
            const cell = cells.get(`${account}::${fn}`);
            const value = cell?.[metric] ?? 0;
            const intensity = Math.abs(value) / maximum;
            const drillId = `matrix:${account}:${fn}`;
            return <td key={fn} className={value < 0 ? styles.matrixNegative : styles.matrixPositive} style={{ "--cell-strength": String(intensity) } as CSSProperties}>
              {cell ? <DataPointButton
                className={`${styles.matrixCellButton} ${selectedId === drillId ? styles.visualSelected : ""}`}
                ariaLabel={`${PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS[account] ?? `Classe ${account}`}, ${fn === "∅" ? "non ventilé par politique publique" : `${functionLabels.get(fn) ?? "politique publique"}, code fonction ${fn}`} : ${money(value, false)}, ${cell ? numberFormat.format(cell.row_count) : "0"} lignes. Ouvrir le détail.`}
                pressed={selectedId === drillId}
                disabled={disabled}
                onClick={() => onDrillthrough(cell)}
                 tooltip={{ value: money(value, false), label: PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS[account] ?? `Classe ${account}`, detail: `${fn === "∅" ? "Sans fonction renseignée" : `${functionLabels.get(fn) ?? "Politique non documentée"} · code ${fn}`} · ${numberFormat.format(cell.row_count)} lignes${cell.budget_count === undefined ? "" : ` · ${numberFormat.format(cell.budget_count)} budgets`} · cliquez pour explorer` }}
              >
                <span>{money(value)}</span><small>{cell ? numberFormat.format(cell.row_count) : "0"} lignes</small>
              </DataPointButton> : <span className={styles.matrixEmpty}><span>—</span><small>Aucune ligne</small></span>}
            </td>;
          })}</tr>)}</tbody>
        </table>
      </div> : <p className={styles.empty}>Aucune cellule ne correspond aux filtres.</p>}
    </section>
  );
}

type ColumnValueOption = { value: string; label?: string; count: number };

function ColumnValuesDialog({
  field,
  baseQuery,
  initialValues,
  onClose,
  onApply,
}: {
  field: (typeof PUBLIC_FINANCE_FIELDS)[number];
  baseQuery: string;
  initialValues: string[];
  onClose: () => void;
  onApply: (values: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<ColumnValueOption[]>([]);
  const [selected, setSelected] = useState(() => new Set(initialValues));
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const numeric = measureKeys.has(field.key as PublicFinanceMeasure);

  const loadValues = useCallback(async (offset: number, append: boolean, signal?: AbortSignal) => {
    append ? setLoadingMore(true) : setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams(baseQuery);
      params.set("field", field.key);
      params.set("valueSearch", search.trim());
      params.set("valueOffset", String(offset));
      params.set("valueLimit", "100");
      const response = await fetch(`/api/finances-publiques/column-values?${params}`, { signal });
      const body = await response.json() as { items?: ColumnValueOption[]; hasMore?: boolean; error?: string };
      if (!response.ok) throw new Error(body.error ?? "Valeurs distinctes indisponibles.");
      setItems((current) => append ? [...current, ...(body.items ?? [])] : body.items ?? []);
      setHasMore(Boolean(body.hasMore));
    } catch (caught) {
      if (!(caught instanceof Error && caught.name === "AbortError")) setError(caught instanceof Error ? caught.message : "Valeurs distinctes indisponibles.");
    } finally {
      append ? setLoadingMore(false) : setLoading(false);
    }
  }, [baseQuery, field.key, search]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void loadValues(0, false, controller.signal), 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [loadValues]);

  useEffect(() => {
    searchRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function closeOnEscape(event: globalThis.KeyboardEvent) { if (event.key === "Escape") onClose(); }
    document.addEventListener("keydown", closeOnEscape);
    return () => { document.removeEventListener("keydown", closeOnEscape); document.body.style.overflow = previousOverflow; };
  }, [onClose]);

  function toggle(value: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(value)) next.delete(value); else next.add(value);
      return next;
    });
  }

  function optionTextValue(option: ColumnValueOption) {
    if (option.value === "∅") return "Cellules vides / non renseignées";
    if (numeric) return money(Number(option.value), false);
    return option.label ?? option.value;
  }

  function trapFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") return;
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? [])];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  return <div className={styles.valueFilterBackdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className={styles.valueFilterDialog} role="dialog" aria-modal="true" aria-labelledby="value-filter-title" onKeyDown={trapFocus}>
      <header><div><span>Filtre Excel · valeurs distinctes</span><h3 id="value-filter-title">{field.label}</h3><p>{selected.size ? `${numberFormat.format(selected.size)} valeur${selected.size > 1 ? "s" : ""} sélectionnée${selected.size > 1 ? "s" : ""}` : "Aucune sélection : toutes les valeurs sont affichées"}</p></div><button type="button" aria-label="Fermer la liste des valeurs" onClick={onClose}><X /></button></header>
      <div className={styles.valueFilterSearch}><Search /><input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder={field.key === "compte" || field.key === "fonction" ? "Rechercher un code ou un libellé…" : "Rechercher une valeur…"} aria-label={`Rechercher dans ${field.label}`} /></div>
      <div className={styles.valueFilterBulkActions}>
        <button type="button" onClick={() => setSelected(new Set())}><CheckCircle2 /> Toutes les valeurs</button>
        <button type="button" disabled={!items.length} onClick={() => setSelected((current) => new Set([...current, ...items.map(({ value }) => value)]))}><Check /> Sélectionner les {numberFormat.format(items.length)} affichées</button>
      </div>
      <div className={styles.valueFilterList} role="group" aria-label={`Valeurs de ${field.label}`}>
        {loading ? <div className={styles.valueFilterState}><LoaderCircle className={styles.spin} /> Recherche des valeurs présentes…</div> : error ? <div className={styles.valueFilterState} role="alert"><CircleAlert /> {error}</div> : items.length ? items.map((option) => <label key={option.value} className={selected.has(option.value) ? styles.valueFilterSelected : undefined}><input type="checkbox" checked={selected.has(option.value)} onChange={() => toggle(option.value)} /><span><strong>{optionTextValue(option)}</strong>{option.label && option.label !== option.value && option.value !== "∅" && !numeric ? <small>Code / valeur : {option.value}</small> : null}</span><em>{numberFormat.format(option.count)} lignes</em></label>) : <div className={styles.valueFilterState}>Aucune valeur ne correspond à cette recherche.</div>}
        {hasMore ? <button type="button" className={styles.loadMoreValues} disabled={loadingMore} onClick={() => void loadValues(items.length, true)}>{loadingMore ? <LoaderCircle className={styles.spin} /> : <ChevronRight />} Charger 100 valeurs supplémentaires</button> : null}
      </div>
      <footer><button type="button" onClick={onClose}>Annuler</button><button type="button" className={styles.applyValueFilter} onClick={() => onApply([...selected])}><Filter /> Appliquer {selected.size ? `(${numberFormat.format(selected.size)})` : "toutes les valeurs"}</button></footer>
    </section>
  </div>;
}

function RawTable({
  rows,
  metric,
  onPage,
  pageSize,
  onPageSize,
  draftFilters,
  appliedFilters,
  onFilterChange,
  onApplyFilters,
  onResetFilters,
  sortBy,
  sortDirection,
  onSort,
  loading,
  error,
  valueOptionsQuery,
  onApplyValues,
}: {
  rows: DetailRowsResponse;
  metric: PublicFinanceMeasure;
  onPage: (page: number) => void;
  pageSize: number;
  onPageSize: (size: number) => void;
  draftFilters: DetailFilters;
  appliedFilters: DetailFilters;
  onFilterChange: (field: PublicFinanceField, patch: DetailFilter) => void;
  onApplyFilters: () => void;
  onResetFilters: () => void;
  sortBy: PublicFinanceField | "id";
  sortDirection: "asc" | "desc";
  onSort: (field: PublicFinanceField) => void;
  loading: boolean;
  error: string;
  valueOptionsQuery: string;
  onApplyValues: (field: PublicFinanceField, values: string[]) => void;
}) {
  const [technicalMode, setTechnicalMode] = useState(false);
  const [valueFilterField, setValueFilterField] = useState<PublicFinanceField | null>(null);
  const selectedValueCount = Object.values(appliedFilters).reduce((total, filter) => total + (filter?.values?.length ?? 0), 0);
  const fields = technicalMode
    ? PUBLIC_FINANCE_FIELDS
    : [...simplifiedFieldKeys.slice(0, 3), metric, ...simplifiedFieldKeys.slice(3)]
      .map((key) => PUBLIC_FINANCE_FIELDS.find((field) => field.key === key))
      .filter((field): field is (typeof PUBLIC_FINANCE_FIELDS)[number] => Boolean(field));
  function closeValueFilter() {
    const field = valueFilterField;
    setValueFilterField(null);
    if (field) window.setTimeout(() => document.getElementById(`column-values-${field}`)?.focus(), 0);
  }
  return (
    <section className={styles.panel} aria-labelledby="raw-title">
      <div className={styles.sectionHeading}>
        <div><span className={styles.eyebrow}>Contrôler le détail</span><h2 id="raw-title">Lignes de balance de la sélection</h2></div>
        <p>La lecture simplifiée montre les informations utiles. Le mode expert restitue les 30 champs DGFiP.</p>
      </div>
      <div className={styles.tableToolbar}>
        <span><strong>{numberFormat.format(rows.total)}</strong> lignes après filtres{Object.keys(appliedFilters).length ? ` · ${Object.keys(appliedFilters).length} colonne${Object.keys(appliedFilters).length > 1 ? "s" : ""} filtrée${Object.keys(appliedFilters).length > 1 ? "s" : ""}${selectedValueCount ? ` · ${selectedValueCount} valeur${selectedValueCount > 1 ? "s" : ""} cochée${selectedValueCount > 1 ? "s" : ""}` : ""}` : ""}{loading ? " · actualisation…" : ""}</span>
        <div><button type="button" className={styles.modeToggle} aria-pressed={technicalMode} onClick={() => setTechnicalMode((current) => !current)}><Eye /> {technicalMode ? "Revenir à la lecture simplifiée" : "Afficher les 30 champs source"}</button><label>Lignes par page<select value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))}><option value="25">25</option><option value="50">50</option><option value="100">100</option></select></label></div>
      </div>
      <div className={styles.gridFilterBar}>
        <span><SlidersHorizontal /><strong>Filtres de colonnes</strong><small>Recherchez par code ou libellé ; les montants acceptent une borne minimale et maximale.</small></span>
        <div>
          {detailFilterKey(draftFilters) !== detailFilterKey(appliedFilters) ? <em>Modifications à appliquer</em> : null}
          <button type="button" onClick={onResetFilters} disabled={!Object.keys(draftFilters).length && sortBy === "id"}><RotateCcw /> Réinitialiser</button>
          <button type="button" className={styles.applyGridFilters} onClick={onApplyFilters} disabled={detailFilterKey(draftFilters) === detailFilterKey(appliedFilters)}><Filter /> Appliquer</button>
        </div>
      </div>
      {error ? <div className={styles.gridError} role="alert"><CircleAlert /> {error}</div> : null}
      <div className={styles.rawTableScroll} role="region" aria-label="Table des lignes de balance, défilement horizontal" tabIndex={0}>
        <table className={`${styles.rawTable} ${technicalMode ? styles.rawTableTechnical : styles.rawTableSimple}`}>
          <thead>
            <tr>{fields.map((field) => {
              const activeSort = sortBy === field.key;
              const fieldSelectedValueCount = draftFilters[field.key]?.values?.length ?? 0;
              return <th key={field.key} title={field.description}><div className={styles.columnHeading}><span>{field.label}<small>{technicalMode ? `Champ source : ${field.key.toUpperCase()}` : field.description}</small></span><div className={styles.columnHeaderActions}><button type="button" onClick={() => onSort(field.key)} aria-label={`Trier ${field.label}${activeSort ? sortDirection === "asc" ? " par ordre décroissant" : " par ordre croissant" : " par ordre croissant"}`} aria-pressed={activeSort}>{activeSort ? sortDirection === "asc" ? <ArrowUp /> : <ArrowDown /> : <SlidersHorizontal />}</button><button id={`column-values-${field.key}`} type="button" className={fieldSelectedValueCount ? styles.columnValueFilterActive : undefined} onClick={() => setValueFilterField(field.key)} aria-label={`Choisir les valeurs — ${field.label}`} aria-haspopup="dialog"><Filter />{fieldSelectedValueCount ? <b>{fieldSelectedValueCount}</b> : null}</button></div></div></th>;
            })}</tr>
            <tr className={styles.columnFilterRow}>{fields.map((field) => {
              const filter = draftFilters[field.key] ?? {};
              const numeric = measureKeys.has(field.key as PublicFinanceMeasure);
              return <th key={field.key}><div className={styles.columnFilterControls}>
                {numeric ? <span className={styles.numericFilter}><input type="number" inputMode="decimal" aria-label={`Minimum — ${field.label}`} placeholder="Min €" value={filter.minimum ?? ""} onChange={(event) => onFilterChange(field.key, { minimum: event.target.value === "" ? undefined : Number(event.target.value) })} /><input type="number" inputMode="decimal" aria-label={`Maximum — ${field.label}`} placeholder="Max €" value={filter.maximum ?? ""} onChange={(event) => onFilterChange(field.key, { maximum: event.target.value === "" ? undefined : Number(event.target.value) })} /></span> : <input aria-label={`Filtrer — ${field.label}`} placeholder={field.key === "compte" || field.key === "fonction" ? "Code ou libellé…" : "Contient…"} value={filter.query ?? ""} onChange={(event) => onFilterChange(field.key, { query: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") onApplyFilters(); }} />}
                <select aria-label={`Présence — ${field.label}`} value={filter.presence ?? ""} onChange={(event) => onFilterChange(field.key, { presence: event.target.value === "empty" || event.target.value === "notEmpty" ? event.target.value : undefined })}><option value="">Toutes</option><option value="notEmpty">Renseignées</option><option value="empty">Vides</option></select>
              </div></th>;
            })}</tr>
          </thead>
          <tbody>{rows.items.map((row, index) => <tr key={`${rows.page}-${index}-${row.ident ?? "row"}-${row.compte ?? "null"}`}>{fields.map((field) => {
            const value = row[field.key];
            const mappedLabel = rows.labels[index]?.[field.key as PublicFinanceDimension];
            const isMeasure = measureKeys.has(field.key as PublicFinanceMeasure);
            const displayValue = field.key === "categ" && typeof value === "string" ? friendlyCategory(value) : value;
            const codeKind = field.key === "compte" ? "Compte" : field.key === "fonction" ? "Fonction" : "Code";
            return <td key={field.key} className={isMeasure ? styles.numericCell : undefined}>{value === null ? <span className={styles.nullValue}>Non renseigné</span> : mappedLabel ? <span className={styles.mappedCell}><strong>{mappedLabel}</strong><small>{codeKind} {String(value)}{field.key === "compte" || field.key === "fonction" ? ` · ${String(row.nomen ?? "référentiel inconnu")}` : ""}</small></span> : isMeasure && typeof value === "number" ? money(value, false) : String(displayValue)}</td>;
          })}</tr>)}</tbody>
        </table>
      </div>
      <div className={styles.pagination}>
        <button type="button" onClick={() => onPage(rows.page - 1)} disabled={loading || rows.page <= 1}><ArrowLeft /> Précédent</button>
        <span>Page <strong>{numberFormat.format(rows.page)}</strong> sur {numberFormat.format(rows.totalPages)}</span>
        <button type="button" onClick={() => onPage(rows.page + 1)} disabled={loading || rows.page >= rows.totalPages}>Suivant <ChevronRight /></button>
      </div>
      {valueFilterField ? <ColumnValuesDialog key={valueFilterField} field={PUBLIC_FINANCE_FIELDS.find(({ key }) => key === valueFilterField)!} baseQuery={valueOptionsQuery} initialValues={draftFilters[valueFilterField]?.values ?? []} onClose={closeValueFilter} onApply={(values) => { onApplyValues(valueFilterField, values); closeValueFilter(); }} /> : null}
    </section>
  );
}

function FieldDictionary() {
  return <section className={styles.panel} aria-labelledby="dictionary-title"><details className={styles.dictionary}><summary><span><BookOpenCheck /> <strong id="dictionary-title">Comprendre les données source</strong></span><small>Voir le dictionnaire des 30 champs DGFiP</small></summary><div className={styles.dictionaryGrid}>{PUBLIC_FINANCE_FIELDS.map((field) => <article key={field.key}><strong>{field.label}</strong><code>{field.key.toUpperCase()}</code><p>{field.description}</p><span>{field.type === "number" ? "Montant en euros" : field.type === "integer" ? "Entier / code" : "Texte / code"}</span></article>)}</div></details></section>;
}

function ExecutiveInsights({ response, metric, groupBy }: { response: DashboardResponse; metric: PublicFinanceMeasure; groupBy: PublicFinanceGrouping }) {
  const selectedMeasure = PUBLIC_FINANCE_MEASURES.find(({ key }) => key === metric);
  const topGroup = response.groups[0];
  const topDisplay = topGroup ? groupDisplay(topGroup, groupBy) : null;
  const visibleGroups = response.groups.slice(0, 20);
  const visibleTotal = visibleGroups.reduce((sum, group) => sum + Math.abs(group[metric] ?? 0), 0);
  const topShare = topGroup && visibleTotal ? Math.abs(topGroup[metric] ?? 0) / visibleTotal * 100 : 0;
  return <section className={styles.insightPanel} aria-label="Points clés de la sélection">
    <div className={styles.insightTitle}><Lightbulb /><span><strong>Points clés</strong><small>Lecture automatique du périmètre affiché</small></span></div>
    <article><span>Indicateur suivi</span><strong>{selectedMeasure?.shortLabel ?? metric}</strong><p>{selectedMeasure?.help}</p></article>
    <article><span>Montant le plus important</span><strong>{topDisplay?.label ?? "Aucune donnée"}</strong><p>{topGroup ? `${money(topGroup[metric])} · ${topShare.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} % des montants absolus parmi les 20 groupes affichés` : "Aucun groupe dans la sélection"}</p></article>
    <article><span>Couverture du résultat</span><strong>{numberFormat.format(response.summary.budget_count)} budgets</strong><p>Répartis entre {numberFormat.format(response.summary.siren_count)} organismes publics identifiés.</p></article>
  </section>;
}

export function PublicFinanceDashboard({ initialQuery, initialView = "overview" }: { initialQuery: PublicFinanceDashboardInitialQuery; initialView?: PublicFinanceDashboardView }) {
  const [draftFilters, setDraftFilters] = useState<Filters>(() => ({ ...initialQuery.filters }));
  const [appliedFilters, setAppliedFilters] = useState<Filters>(() => ({ ...initialQuery.filters }));
  const [metric, setMetric] = useState<PublicFinanceMeasure>(initialQuery.metric);
  const [groupBy, setGroupBy] = useState<PublicFinanceGrouping>(initialQuery.groupBy);
  const [page, setPage] = useState(initialQuery.page);
  const [pageSize, setPageSize] = useState(initialQuery.pageSize);
  const [draftDetailFilters, setDraftDetailFilters] = useState<DetailFilters>(() => ({ ...initialQuery.detailFilters }));
  const [appliedDetailFilters, setAppliedDetailFilters] = useState<DetailFilters>(() => ({ ...initialQuery.detailFilters }));
  const [sortBy, setSortBy] = useState<PublicFinanceField | "id">(initialQuery.sortBy);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">(initialQuery.sortDirection);
  const [view, setView] = useState<DashboardView>(initialView);
  const [helpOpen, setHelpOpen] = useState(false);
  const [coachVisible, setCoachVisible] = useState(true);
  const [drillthrough, setDrillthrough] = useState<DrillthroughSelection | null>(null);
  const [response, setResponse] = useState<DashboardResponse | null>(null);
  const [detailRows, setDetailRows] = useState<DetailRowsResponse | null>(null);
  const [requestState, setRequestState] = useState<{ query: string; error: string } | null>(null);
  const [rowRequestState, setRowRequestState] = useState<{ query: string; error: string } | null>(null);
  const requestQuery = useMemo(() => queryString(appliedFilters, metric, groupBy, 1, pageSize), [appliedFilters, groupBy, metric, pageSize]);
  const rowRequestQuery = useMemo(() => queryString(appliedFilters, metric, groupBy, page, pageSize, appliedDetailFilters, sortBy, sortDirection), [appliedDetailFilters, appliedFilters, groupBy, metric, page, pageSize, sortBy, sortDirection]);
  const shareQuery = useMemo(() => queryString(appliedFilters, metric, groupBy, page, pageSize, appliedDetailFilters, sortBy, sortDirection, view), [appliedDetailFilters, appliedFilters, groupBy, metric, page, pageSize, sortBy, sortDirection, view]);
  const draftFilterKey = useMemo(() => filterKey(draftFilters), [draftFilters]);
  const appliedFilterKey = useMemo(() => filterKey(appliedFilters), [appliedFilters]);
  const loading = requestState?.query !== requestQuery;
  const error = requestState?.query === requestQuery ? requestState.error : "";
  const rowsLoading = rowRequestState?.query !== rowRequestQuery;
  const rowsError = rowRequestState?.query === rowRequestQuery ? rowRequestState.error : "";

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/finances-publiques/dashboard?${requestQuery}`, { signal: controller.signal })
      .then(async (result) => {
        const body = await result.json() as DashboardResponse & { error?: string; importCommand?: string };
        if (!result.ok) throw new Error(body.importCommand ? `${body.error} Lancez : ${body.importCommand}` : body.error ?? "Dashboard indisponible.");
        return body;
      })
      .then((body) => {
        setResponse(body);
        setRequestState({ query: requestQuery, error: "" });
      })
      .catch((caught) => {
        if (caught instanceof Error && caught.name !== "AbortError") setRequestState({ query: requestQuery, error: caught.message });
      });
    return () => controller.abort();
  }, [requestQuery]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/finances-publiques/rows?${rowRequestQuery}`, { signal: controller.signal })
      .then(async (result) => {
        const body = await result.json() as DetailRowsResponse & { error?: string };
        if (!result.ok) throw new Error(body.error ?? "Grille détaillée indisponible.");
        return body;
      })
      .then((body) => {
        setDetailRows(body);
        setRowRequestState({ query: rowRequestQuery, error: "" });
      })
      .catch((caught) => {
        if (caught instanceof Error && caught.name !== "AbortError") setRowRequestState({ query: rowRequestQuery, error: caught.message });
      });
    return () => controller.abort();
  }, [rowRequestQuery]);

  useEffect(() => {
    window.history.replaceState(null, "", `/finances-publiques?${shareQuery}`);
  }, [shareQuery]);

  useEffect(() => {
    if (draftFilterKey === appliedFilterKey) return;
    const delay = draftFilters.q !== appliedFilters.q ? 350 : 120;
    const timer = window.setTimeout(() => {
      setPage(1);
      setAppliedFilters(cleanFilters(draftFilters));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [appliedFilterKey, appliedFilters.q, draftFilterKey, draftFilters]);

  function setFilter(key: keyof Filters, value: string) {
    setDraftFilters((current) => {
      const next = { ...current, [key]: value };
      if (key === "cregi") {
        delete next.ndept;
        delete next.commune;
      }
      if (key === "ndept" && current.commune && value && !current.commune.startsWith(`${value}::`)) delete next.commune;
      return next;
    });
  }

  function resetFilters() {
    setDraftFilters({});
    setAppliedFilters({});
    setPage(1);
  }

  function changeDetailFilter(field: PublicFinanceField, patch: DetailFilter) {
    setDraftDetailFilters((current) => {
      const merged = { ...current[field], ...patch };
      const next = { ...current };
      if (merged.query?.trim() || merged.minimum !== undefined || merged.maximum !== undefined || merged.presence) next[field] = merged;
      else delete next[field];
      return next;
    });
  }

  function applyDetailFilters() {
    setAppliedDetailFilters(cleanDetailFilters(draftDetailFilters));
    setPage(1);
  }

  function applyDetailValues(field: PublicFinanceField, values: string[]) {
    setDraftDetailFilters((current) => {
      const next = { ...current };
      if (values.length) next[field] = { values };
      else delete next[field];
      return next;
    });
    setAppliedDetailFilters((current) => {
      const next = { ...current };
      if (values.length) next[field] = { values };
      else delete next[field];
      return next;
    });
    setPage(1);
  }

  function resetDetailGrid() {
    setDraftDetailFilters({});
    setAppliedDetailFilters({});
    setSortBy("id");
    setSortDirection("asc");
    setPage(1);
  }

  function sortDetailGrid(field: PublicFinanceField) {
    setSortDirection((currentDirection) => sortBy === field && currentDirection === "asc" ? "desc" : "asc");
    setSortBy(field);
    setPage(1);
  }

  function removeFilter(key: string) {
    setDraftFilters((current) => {
      const next = { ...current };
      delete next[key as keyof Filters];
      if (key === "cregi") {
        delete next.ndept;
        delete next.commune;
      }
      if (key === "ndept") delete next.commune;
      return next;
    });
    setAppliedFilters((current) => {
      const next = { ...current };
      delete next[key as keyof Filters];
      if (key === "cregi") {
        delete next.ndept;
        delete next.commune;
      }
      if (key === "ndept") delete next.commune;
      return next;
    });
    setPage(1);
  }

  const activeFilters = Object.entries(appliedFilters).filter(([, value]) => value);
  function activeFilterLabel(key: string, value: string) {
    const option = response?.options[key]?.find((candidate) => candidate.value === value);
    if (key === "categ") return friendlyCategory(value);
    return option?.label ?? value;
  }
  const selectedMetric = PUBLIC_FINANCE_MEASURES.find(({ key }) => key === metric);
  const selectedMetricLabel = selectedMetric?.shortLabel ?? metric;
  const exportUrl = `/api/finances-publiques/export?${queryString(appliedFilters, metric, groupBy, 1, pageSize, appliedDetailFilters, sortBy, sortDirection)}`;
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const closeDrillthrough = useCallback(() => setDrillthrough(null), []);

  function filterContext(filters: Filters) {
    return Object.entries(filters).filter(([, value]) => value).slice(0, 4).map(([key, value]) => ({
      label: key === "q" ? "Recherche" : key === "commune" ? "Commune" : dimensionDefinition[key]?.label ?? key,
      value: activeFilterLabel(key, value)
    }));
  }

  function prefixForDrillthrough(current: string | undefined, selected: string) {
    if (!current || selected === "∅") return selected;
    return current.startsWith(selected) ? current : selected;
  }

  function openMetricDrillthrough() {
    if (!response || loading || error) return;
    setDrillthrough({
      id: `indicator:${metric}:${appliedFilterKey || "all"}`,
      title: selectedMetricLabel,
      subtitle: "Toutes les lignes de balance qui composent le montant affiché dans le périmètre courant.",
      origin: "indicateur",
      filters: { ...appliedFilters },
      metric,
      total: response?.totals[metric] ?? 0,
      rowCount: response?.summary.row_count ?? 0,
      budgetCount: response?.summary.budget_count ?? 0,
      sirenCount: response?.summary.siren_count ?? 0,
      target: { kind: "selection" },
      context: filterContext(appliedFilters).length ? filterContext(appliedFilters) : [{ label: "Périmètre", value: "France entière" }]
    });
  }

  function openGroupDrillthrough(group: GroupRow) {
    if (!response || loading || error) return;
    const filters: Filters = { ...appliedFilters };
    if (groupBy === "compte_classe") filters.compte = prefixForDrillthrough(filters.compte, group.value);
    else if (groupBy === "fonction_famille") filters.fonction = prefixForDrillthrough(filters.fonction, group.value);
    else filters[groupBy as PublicFinanceDimension] = group.value;
    const display = groupDisplay(group, groupBy);
    setDrillthrough({
      id: `ranking:${groupBy}:${group.value}`,
      title: display.label,
      subtitle: `${selectedMetricLabel} : ${money(group[metric], false)}. Le panneau présente les lignes à l’origine de ce total.`,
      origin: "classement",
      filters,
      metric,
      total: group[metric] ?? 0,
      rowCount: group.row_count,
      budgetCount: group.budget_count,
      target: { kind: "group", groupBy, value: group.value },
      context: [{ label: PUBLIC_FINANCE_GROUPINGS.find(({ key }) => key === groupBy)?.label ?? groupBy, value: display.label }, ...filterContext(appliedFilters)].slice(0, 5)
    });
  }

  function openMatrixDrillthrough(row: MatrixRow) {
    if (!response || loading || error || row.row_count === 0) return;
    const filters: Filters = {
      ...appliedFilters,
      compte: prefixForDrillthrough(appliedFilters.compte, row.account_class),
      fonction: prefixForDrillthrough(appliedFilters.fonction, row.function_family)
    };
    const accountLabel = PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS[row.account_class] ?? `Classe ${row.account_class}`;
    const functionLabel = row.function_family === "∅" ? "Sans politique publique renseignée" : `Code fonction ${row.function_family}`;
    setDrillthrough({
      id: `matrix:${row.account_class}:${row.function_family}`,
      title: `${accountLabel} × ${functionLabel}`,
      subtitle: `${selectedMetricLabel} : ${money(row[metric], false)}. Ce croisement peut être parcouru ligne par ligne.`,
      origin: "matrice",
      filters,
      metric,
      total: row[metric] ?? 0,
      rowCount: row.row_count,
      budgetCount: row.budget_count,
      target: { kind: "matrix", accountClass: row.account_class, functionFamily: row.function_family },
      context: [{ label: "Famille comptable", value: accountLabel }, { label: "Politique publique", value: functionLabel }, ...filterContext(appliedFilters)].slice(0, 5)
    });
  }

  function openSelectionInDetails(filters: OverlayFilters) {
    setDraftFilters({ ...filters });
    setAppliedFilters({ ...filters });
    setPage(1);
    setView("details");
    setDrillthrough(null);
    window.setTimeout(() => document.getElementById("raw-title")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  }

  async function copyViewLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
    } catch {
      window.prompt("Copiez le lien de cette vue", window.location.href);
    }
  }

  function handleViewKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentView: DashboardView) {
    const views: DashboardView[] = ["overview", "analysis", "details"];
    const currentIndex = views.indexOf(currentView);
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % views.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + views.length) % views.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = views.length - 1;
    else return;
    event.preventDefault();
    const nextView = views[nextIndex];
    setView(nextView);
    document.getElementById(`public-finance-tab-${nextView}`)?.focus();
  }

  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <div className={styles.brand}><span><Landmark /></span><div><strong>Comptes publics locaux</strong><small>Tableau de bord décisionnel · France · 2025</small></div></div>
        <div className={styles.topbarActions}><button type="button" onClick={() => setHelpOpen(true)}><BookOpenCheck /> Aide à la lecture</button><a href={PUBLIC_FINANCE_SOURCE.url} target="_blank" rel="noreferrer">Données officielles DGFiP <ExternalLink /></a></div>
      </header>

      <section className={styles.hero}>
        <div><span className={styles.eyebrow}>Pilotage financier territorial</span><h1>Comprendre les comptes publics locaux.</h1><p>Comparez les territoires et les organismes, identifiez les principaux mouvements et descendez jusqu’aux lignes de balance qui expliquent chaque résultat.</p></div>
        <aside><Database /><span>Lignes de balance analysées</span><strong>{response ? numberFormat.format(response.metadata.record_count) : "5 326 293"}</strong><small>{response?.metadata.exhaustive ? "100 % des lignes du fichier importées · exercice 2025" : "Contrôle de l’import en cours"}</small></aside>
      </section>

      <div className={styles.workspace}>
        <aside className={styles.filters}>
          <div className={styles.filterTitle}><div><Filter /><span><strong>Affiner l’analyse</strong><small>{activeFilters.length ? `${activeFilters.length} filtre${activeFilters.length > 1 ? "s" : ""} actif${activeFilters.length > 1 ? "s" : ""}` : "France entière"}</small></span></div>{loading ? <LoaderCircle className={styles.spin} /> : null}</div>
          <form onSubmit={(event) => event.preventDefault()}>
            <label className={styles.fullField}><span>Rechercher un organisme ou un budget</span><div className={styles.searchField}><Search /><input value={draftFilters.q ?? ""} onChange={(event) => setFilter("q", event.target.value)} placeholder="Ex. Pointe-à-Pitre, nom ou SIREN…" /></div></label>
            <label><span>{dimensionDefinition.cregi.label}</span><select aria-label="Région" data-testid="public-finance-region-filter" value={draftFilters.cregi ?? ""} onChange={(event) => setFilter("cregi", event.target.value)}><option value="">Toutes les régions</option>{response?.options.cregi?.map((option) => <option key={option.value} value={option.value}>{optionText(option, "cregi")}</option>)}</select></label>
            <label><span>{dimensionDefinition.ndept.label}</span><select aria-label="Département" data-testid="public-finance-department-filter" value={draftFilters.ndept ?? ""} onChange={(event) => setFilter("ndept", event.target.value)}><option value="">Tous les départements</option>{response?.options.ndept?.map((option) => <option key={option.value} value={option.value}>{optionText(option, "ndept")}</option>)}</select></label>
            <CommuneFilter options={response?.options.commune ?? []} value={draftFilters.commune ?? ""} department={draftFilters.ndept} onChange={(value) => setFilter("commune", value)} />
            {(["categ", "nomen"] as PublicFinanceDimension[]).map((field) => <label key={field}><span>{dimensionDefinition[field].label}</span><select data-testid={`public-finance-${field}-filter`} value={draftFilters[field] ?? ""} onChange={(event) => setFilter(field, event.target.value)}><option value="">Toutes les valeurs</option>{response?.options[field]?.map((option) => <option key={option.value} value={option.value}>{optionText(option, field)}</option>)}</select></label>)}
            <details className={styles.advancedFilters}><summary><SlidersHorizontal /> Options avancées et codes source</summary><div>
              {PUBLIC_FINANCE_SELECT_FILTERS.filter((field) => !["ndept", "categ", "nomen", "cregi"].includes(field)).map((field) => <label key={field}><span>{dimensionDefinition[field].label}</span><select value={draftFilters[field] ?? ""} onChange={(event) => setFilter(field, event.target.value)}><option value="">Toutes les valeurs</option>{response?.options[field]?.map((option) => <option key={option.value} value={option.value}>{optionText(option, field)}</option>)}</select></label>)}
              {PUBLIC_FINANCE_DIMENSIONS.filter(({ control }) => control !== "select").map(({ key, label, control }) => <label key={key}><span>{label}{control === "prefix" ? " (préfixe)" : ""}</span><input value={draftFilters[key] ?? ""} onChange={(event) => setFilter(key, event.target.value)} placeholder={control === "prefix" ? "Ex. 65" : "Valeur exacte"} /></label>)}
            </div></details>
            <small className={styles.liveFilterNote}>Les résultats se mettent à jour automatiquement à chaque sélection.</small>
            <div className={styles.filterActions}><button type="button" onClick={resetFilters}><RotateCcw /> Effacer tous les filtres</button></div>
          </form>
          {activeFilters.length ? <div className={styles.activeFilters}>{activeFilters.map(([key, value]) => <span key={key}><span><b>{key === "q" ? "Recherche" : key === "commune" ? "Commune" : dimensionDefinition[key]?.label ?? key}</b>{activeFilterLabel(key, value)}</span><button type="button" aria-label={`Retirer le filtre ${key === "q" ? "Recherche" : key === "commune" ? "Commune" : dimensionDefinition[key]?.label ?? key}`} onClick={() => removeFilter(key)}><X /></button></span>)}</div> : null}
          <div className={styles.sourceNote}><CheckCircle2 /><p><strong>Import exhaustif du fichier.</strong> Les vues simplifient la lecture sans supprimer de lignes. Cela vérifie l’intégrité de l’import, pas la justesse comptable de chaque organisme.</p></div>
        </aside>

        <div className={styles.content}>
          <div className={styles.controlBar}>
            <label><span>Indicateur financier à suivre <InfoHint label="Qu’est-ce qu’un indicateur ici ?">Il s’agit d’une colonne officielle de la balance. Débit et crédit restent séparés : aucun solde métier n’est inventé.</InfoHint></span><select value={metric} onChange={(event) => { setMetric(event.target.value as PublicFinanceMeasure); setPage(1); }}>{[...new Set(PUBLIC_FINANCE_MEASURES.map(({ family }) => family))].map((family) => <optgroup key={family} label={family}>{PUBLIC_FINANCE_MEASURES.filter((measure) => measure.family === family).map((measure) => <option key={measure.key} value={measure.key}>{measure.side} — {measure.shortLabel}</option>)}</optgroup>)}</select><small>{selectedMetric?.help}</small></label>
            <label><span>Comparer les résultats par <InfoHint label="À quoi sert cet axe ?">Il découpe le montant total en groupes comparables : types d’organismes, territoires, comptes ou fonctions.</InfoHint></span><select value={groupBy} onChange={(event) => { setGroupBy(event.target.value as PublicFinanceGrouping); setPage(1); }}><optgroup label="Axes recommandés">{PUBLIC_FINANCE_GROUPINGS.filter(({ key }) => ["categ", "cregi", "ndept", "lbudg", "compte_classe", "fonction_famille"].includes(key)).map((group) => <option key={group.key} value={group.key}>{group.label}</option>)}</optgroup><optgroup label="Axes experts — champs source">{PUBLIC_FINANCE_GROUPINGS.filter(({ key }) => !["categ", "cregi", "ndept", "lbudg", "compte_classe", "fonction_famille"].includes(key)).map((group) => <option key={group.key} value={group.key}>{group.label}</option>)}</optgroup></select><small>Ce choix pilote le classement et les points clés.</small></label>
            <a href={exportUrl} aria-disabled={loading || Boolean(error)} onClick={(event) => { if (loading || error) event.preventDefault(); }}><Download /> Télécharger les données filtrées</a>
          </div>
          <section className={styles.analysisContext} aria-label="Contexte de l’analyse"><span><strong>Votre analyse</strong><small>{activeFilters.length ? activeFilters.slice(0, 3).map(([key, value]) => activeFilterLabel(key, value)).join(" · ") : "France entière"} · Exercice 2025 · {selectedMetricLabel}</small></span><button type="button" onClick={copyViewLink}>Copier le lien de cette vue</button></section>

          {error ? <div className={styles.error} role="alert"><CircleAlert /><div><strong>Impossible d’ouvrir les données</strong><p>{error}</p></div></div> : null}
          {!response && loading ? <div className={styles.loading}><LoaderCircle className={styles.spin} /><strong>Ouverture de l’index comptable…</strong><span>La première lecture peut prendre quelques secondes.</span></div> : null}
          {response ? <div className={loading ? styles.resultsRefreshing : undefined} aria-busy={loading}>
            {loading ? <div className={styles.refreshStatus} role="status" aria-live="polite"><LoaderCircle className={styles.spin} /> Mise à jour de l’analyse…</div> : null}
            <section className={styles.integrityBar}><CheckCircle2 /><span><strong>Import DGFiP complet</strong><em>{numberFormat.format(response.metadata.record_count)} lignes de balance · {response.metadata.field_count} champs source · exercice 2025</em></span><small>{activeFilters.length ? `${numberFormat.format(response.summary.row_count)} lignes dans votre sélection` : "Périmètre : France entière"}</small></section>

            <nav className={styles.viewTabs} aria-label="Vues du tableau de bord" role="tablist">
              <button id="public-finance-tab-overview" type="button" role="tab" aria-selected={view === "overview"} aria-controls="public-finance-panel-overview" tabIndex={view === "overview" ? 0 : -1} className={view === "overview" ? styles.viewTabActive : undefined} onKeyDown={(event) => handleViewKeyDown(event, "overview")} onClick={() => setView("overview")}><BarChart3 /><span><strong>Vue d’ensemble</strong><small>Les indicateurs essentiels</small></span></button>
              <button id="public-finance-tab-analysis" type="button" role="tab" aria-selected={view === "analysis"} aria-controls="public-finance-panel-analysis" tabIndex={view === "analysis" ? 0 : -1} className={view === "analysis" ? styles.viewTabActive : undefined} onKeyDown={(event) => handleViewKeyDown(event, "analysis")} onClick={() => setView("analysis")}><Layers3 /><span><strong>Analyse croisée</strong><small>Comparer et expliquer</small></span></button>
              <button id="public-finance-tab-details" type="button" role="tab" aria-selected={view === "details"} aria-controls="public-finance-panel-details" tabIndex={view === "details" ? 0 : -1} className={view === "details" ? styles.viewTabActive : undefined} onKeyDown={(event) => handleViewKeyDown(event, "details")} onClick={() => setView("details")}><List /><span><strong>Données détaillées</strong><small>Contrôler les lignes</small></span></button>
            </nav>

            {coachVisible ? <section className={styles.interactionCoach} aria-label="Conseil d’utilisation"><Eye /><div><strong>Explorez comme dans un rapport Power BI</strong><p>Survolez une barre ou une cellule pour obtenir son contexte. Cliquez dessus pour ouvrir les lignes de balance qui composent le résultat.</p></div><button type="button" onClick={() => setCoachVisible(false)}>Compris <X /></button></section> : null}

            {view === "overview" ? <section id="public-finance-panel-overview" role="tabpanel" aria-labelledby="public-finance-tab-overview" className={styles.viewPanel}>
              <section className={styles.kpis} aria-label="Indicateurs de la sélection">
                <article><span><FileText /> Budgets analysés</span><strong>{numberFormat.format(response.summary.budget_count)}</strong><small>budgets principaux et annexes</small></article>
                <article><span><Building2 /> Organismes publics</span><strong>{numberFormat.format(response.summary.siren_count)}</strong><small>collectivités et établissements identifiés</small></article>
                <article><span><Landmark /> Départements couverts</span><strong>{numberFormat.format(response.summary.department_count ?? 0)}</strong><small>dans le périmètre sélectionné</small></article>
                <DataPointButton className={`${styles.kpiCard} ${styles.kpiAccent} ${drillthrough?.id.startsWith("indicator:") ? styles.visualSelected : ""}`} ariaLabel={`${selectedMetricLabel} : ${money(response.totals[metric], false)}. Ouvrir les lignes sous-jacentes.`} pressed={Boolean(drillthrough?.id.startsWith("indicator:"))} disabled={loading || Boolean(error)} onClick={openMetricDrillthrough} tooltip={{ value: money(response.totals[metric], false), label: selectedMetricLabel, detail: `${numberFormat.format(response.summary.row_count)} lignes de balance · cliquez pour ouvrir le détail` }}><span><BarChart3 /> {selectedMetricLabel}</span><strong>{money(response.totals[metric])}</strong><small>Voir les lignes qui composent ce total <ChevronRight /></small></DataPointButton>
              </section>
              <ExecutiveInsights response={response} metric={metric} groupBy={groupBy} />
              <AccountingProfile totals={response.totals} />
              <RankingChart groups={response.groups} metric={metric} groupBy={groupBy} selectedId={drillthrough?.id} disabled={loading || Boolean(error)} onDrillthrough={openGroupDrillthrough} />
            </section> : null}

            {view === "analysis" ? <section id="public-finance-panel-analysis" role="tabpanel" aria-labelledby="public-finance-tab-analysis" className={styles.viewPanel}>
              <div className={styles.viewIntroduction}><Layers3 /><div><strong>Analyse croisée</strong><p>Utilisez l’indicateur et l’axe de comparaison ci-dessus pour explorer les écarts. La matrice relie ensuite la nature comptable à la politique publique.</p></div></div>
              <ExecutiveInsights response={response} metric={metric} groupBy={groupBy} />
              <RankingChart groups={response.groups} metric={metric} groupBy={groupBy} selectedId={drillthrough?.id} disabled={loading || Boolean(error)} onDrillthrough={openGroupDrillthrough} />
              <NatureFunctionMatrix rows={response.matrix} metric={metric} selectedId={drillthrough?.id} disabled={loading || Boolean(error)} onDrillthrough={openMatrixDrillthrough} />
            </section> : null}

            {view === "details" ? <section id="public-finance-panel-details" role="tabpanel" aria-labelledby="public-finance-tab-details" className={styles.viewPanel}>
              <div className={styles.viewIntroduction}><Eye /><div><strong>Traçabilité complète</strong><p>Chaque résultat peut être vérifié dans les lignes source. Commencez par la lecture simplifiée, puis activez les 30 champs DGFiP si nécessaire.</p></div></div>
              <RawTable rows={detailRows ?? response.rows} metric={metric} pageSize={pageSize} onPage={(nextPage) => { setPage(nextPage); document.getElementById("raw-title")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} onPageSize={(size) => { setPageSize(size); setPage(1); }} draftFilters={draftDetailFilters} appliedFilters={appliedDetailFilters} onFilterChange={changeDetailFilter} onApplyFilters={applyDetailFilters} onResetFilters={resetDetailGrid} sortBy={sortBy} sortDirection={sortDirection} onSort={sortDetailGrid} loading={rowsLoading} error={rowsError} valueOptionsQuery={rowRequestQuery} onApplyValues={applyDetailValues} />
              <FieldDictionary />
            </section> : null}
          </div> : null}
        </div>
      </div>

      <footer className={styles.footer}><div><Landmark /><span><strong>{PUBLIC_FINANCE_SOURCE.publisher}</strong><small>{PUBLIC_FINANCE_SOURCE.updatedAt} · {PUBLIC_FINANCE_SOURCE.license}</small></span></div><p>Une balance comptable regroupe les mouvements et les soldes de tous les comptes d’un organisme. La lecture simplifiée de ce tableau de bord ne modifie jamais les données officielles.</p></footer>
      <HelpDrawer open={helpOpen} onClose={closeHelp} />
      <DrillthroughDrawer key={drillthrough?.id ?? "closed"} selection={drillthrough} onClose={closeDrillthrough} onOpenDetails={openSelectionInDetails} />
    </main>
  );
}
