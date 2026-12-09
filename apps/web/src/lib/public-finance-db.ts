import "server-only";

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  PUBLIC_FINANCE_DIMENSIONS,
  PUBLIC_FINANCE_CATEGORY_LABELS,
  PUBLIC_FINANCE_FIELDS,
  PUBLIC_FINANCE_GROUPINGS,
  PUBLIC_FINANCE_MEASURES,
  PUBLIC_FINANCE_SELECT_FILTERS,
  type PublicFinanceDimension,
  type PublicFinanceField,
  type PublicFinanceGrouping,
  type PublicFinanceMeasure,
  type PublicFinanceRawRow,
  type PublicFinanceRowLabels,
  type PublicFinanceTotals
} from "@/lib/public-finance-definitions";
import { PUBLIC_FINANCE_GEOGRAPHY } from "@/lib/public-finance-geography";
import {
  explainPublicFinanceFunction,
  publicFinanceAccountingLabels,
  publicFinanceDimensionLabel,
  publicFinanceRowExplanations,
  searchPublicFinanceCodePrefixes,
} from "@/lib/public-finance-nomenclature";

export type PublicFinanceFilters = Partial<Record<PublicFinanceDimension, string>> & { q?: string; commune?: string };

export type PublicFinanceDashboardQuery = {
  filters: PublicFinanceFilters;
  metric: PublicFinanceMeasure;
  groupBy: PublicFinanceGrouping;
  page: number;
  pageSize: number;
  detailFilters: PublicFinanceDetailFilters;
  sortBy: PublicFinanceField | "id";
  sortDirection: "asc" | "desc";
};

export type PublicFinanceDetailFilter = {
  query?: string;
  minimum?: number;
  maximum?: number;
  presence?: "empty" | "notEmpty";
  values?: string[];
};
export type PublicFinanceDetailFilters = Partial<Record<PublicFinanceField, PublicFinanceDetailFilter>>;

export type PublicFinanceDrillTarget =
  | { kind: "selection" }
  | { kind: "group"; groupBy: PublicFinanceGrouping; value: string }
  | { kind: "matrix"; accountClass: string; functionFamily: string };

export type PublicFinanceDrillthroughQuery = {
  filters: PublicFinanceFilters;
  target: PublicFinanceDrillTarget;
  cursor?: number;
  limit: number;
};

type SummaryRow = PublicFinanceTotals & {
  row_count: number;
  budget_count: number;
  siren_count: number;
  department_count?: number;
};

type GroupRow = Partial<PublicFinanceTotals> & {
  value: string;
  label?: string;
  row_count: number;
  budget_count: number;
};

type MatrixRow = Partial<PublicFinanceTotals> & {
  account_class: string;
  function_family: string;
  function_label?: string;
  row_count: number;
  budget_count?: number;
};

type PublicFinanceOption = { value: string; count: number; label?: string };
const geography = PUBLIC_FINANCE_GEOGRAPHY as unknown as {
  departments: Record<string, { label: string }>;
  regions: Record<string, { label: string }>;
  communes: Record<string, { label: string }>;
};
let cachedCommuneOptions: PublicFinanceOption[] | null = null;
let cachedSelectOptions: Record<string, PublicFinanceOption[]> | null = null;
const contextualSelectOptionsCache = new Map<string, Record<string, PublicFinanceOption[]>>();

const dimensionNames = new Set(PUBLIC_FINANCE_DIMENSIONS.map(({ key }) => key));
const budgetDimensionNames = new Set(PUBLIC_FINANCE_DIMENSIONS.filter(({ key }) => key !== "fonction" && key !== "compte").map(({ key }) => key));
const selectFilterNames = new Set<PublicFinanceDimension>(PUBLIC_FINANCE_SELECT_FILTERS);
const groupingNames = new Set(PUBLIC_FINANCE_GROUPINGS.map(({ key }) => key));
const measureNames = new Set(PUBLIC_FINANCE_MEASURES.map(({ key }) => key));
const fieldNames = new Set<PublicFinanceField>(PUBLIC_FINANCE_FIELDS.map(({ key }) => key));
const measureSelect = PUBLIC_FINANCE_MEASURES.map(({ key }) => `SUM(${key}) AS ${key}`).join(", ");
const measureColumns = PUBLIC_FINANCE_MEASURES.map(({ key }) => key).join(", ");
const rowColumns = PUBLIC_FINANCE_FIELDS.map(({ key }) => key).join(", ");

const candidates = [
  process.env.PUBLIC_FINANCE_DB_PATH,
  resolve(process.cwd(), "data/public-finance-2025.sqlite"),
  resolve(process.cwd(), "../../data/public-finance-2025.sqlite")
].filter((candidate): candidate is string => Boolean(candidate));

const databasePath = candidates.find(existsSync) ?? null;
let database: DatabaseSync | null = null;

function getDatabase() {
  if (!databasePath) return null;
  database ??= new DatabaseSync(databasePath, { readOnly: true });
  return database;
}

function cleanValue(value: string | undefined, maximum = 160) {
  const cleaned = value?.trim();
  return cleaned ? cleaned.slice(0, maximum) : undefined;
}

function ftsQuery(raw: string) {
  const tokens = raw.normalize("NFKC").split(/\s+/).map((token) => token.replace(/[^\p{L}\p{N}._-]+/gu, "").trim()).filter(Boolean).slice(0, 8);
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(" AND ");
}

function prefixUpperBound(prefix: string) {
  const characters = Array.from(prefix);
  for (let index = characters.length - 1; index >= 0; index -= 1) {
    const codePoint = characters[index].codePointAt(0);
    if (codePoint !== undefined && codePoint < 0x10ffff) {
      return `${characters.slice(0, index).join("")}${String.fromCodePoint(codePoint + 1)}`;
    }
  }
  return `${prefix}\u0000`;
}

function normalizedFunctionPrefixCondition(prefix: string, parameters: Array<string | number>) {
  const prefixed = `9${prefix}`;
  parameters.push(prefixed, prefixUpperBound(prefixed), prefix, prefixUpperBound(prefix));
  return `((CAST(modvthel AS TEXT) = '3' AND fonction >= ? AND fonction < ?) OR ((CAST(modvthel AS TEXT) <> '3' OR modvthel IS NULL OR fonction NOT LIKE '9%') AND fonction >= ? AND fonction < ?))`;
}

function buildWhere(filters: PublicFinanceFilters, excludedFilter?: keyof PublicFinanceFilters) {
  const clauses: string[] = [];
  const parameters: Array<string | number> = [];
  const q = excludedFilter === "q" ? undefined : cleanValue(filters.q, 100);
  if (q) {
    const query = ftsQuery(q);
    if (query) {
      clauses.push("ident IN (SELECT ident FROM public_finance_budget_fts WHERE public_finance_budget_fts MATCH ?)");
      parameters.push(query);
    }
  }

  const commune = excludedFilter === "commune" ? undefined : cleanValue(filters.commune, 40);
  if (commune) {
    const [department, localCode] = commune.split("::");
    if (department && localCode) {
      clauses.push("ndept = ? AND insee = ?");
      parameters.push(department, localCode);
    }
  }

  for (const { key } of PUBLIC_FINANCE_DIMENSIONS) {
    if (key === excludedFilter) continue;
    const value = cleanValue(filters[key]);
    if (!value) continue;
    if (value === "∅") {
      clauses.push(`(${key} IS NULL OR CAST(${key} AS TEXT) = '')`);
    } else if (key === "fonction") {
      clauses.push(normalizedFunctionPrefixCondition(value, parameters));
    } else if (key === "compte") {
      clauses.push(`(${key} >= ? AND ${key} < ?)`);
      parameters.push(value, prefixUpperBound(value));
    } else if (key === "modvthel") {
      clauses.push("CAST(modvthel AS TEXT) = ?");
      parameters.push(value);
    } else {
      clauses.push(`${key} = ?`);
      parameters.push(value);
    }
  }
  return { sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "", parameters, filtered: clauses.length > 0 };
}

function codeLabelConditions(field: "compte" | "fonction", query: string, parameters: Array<string | number>) {
  const conditions: string[] = [];
  const kind = field === "compte" ? "account" : "function";
  for (const result of searchPublicFinanceCodePrefixes(kind, query)) {
    const prefixes = result.prefixes.map((prefix) => {
      if (field === "fonction") return normalizedFunctionPrefixCondition(prefix, parameters);
      parameters.push(prefix, prefixUpperBound(prefix));
      return `(compte >= ? AND compte < ?)`;
    });
    if (prefixes.length) {
      parameters.push(result.nomenclature);
      conditions.push(`((${prefixes.join(" OR ")}) AND nomen = ?)`);
    }
  }
  return conditions;
}

function buildDetailedRowsWhere(filters: PublicFinanceFilters, detailFilters: PublicFinanceDetailFilters, excludedField?: PublicFinanceField) {
  const base = buildWhere(filters);
  const clauses = base.sql ? [base.sql.slice(" WHERE ".length)] : [];
  const parameters = [...base.parameters];
  for (const [rawField, filter] of Object.entries(detailFilters)) {
    const field = rawField as PublicFinanceField;
    if (!fieldNames.has(field) || field === excludedField || !filter) continue;
    if (filter.values?.length) {
      const includeEmpty = filter.values.includes("∅");
      const exactValues = filter.values.filter((value) => value !== "∅" && (!measureNames.has(field as PublicFinanceMeasure) || Number.isFinite(Number(value)))).slice(0, 200);
      const valueConditions: string[] = [];
      if (exactValues.length) {
        valueConditions.push(`${field} IN (${exactValues.map(() => "?").join(", ")})`);
        parameters.push(...(measureNames.has(field as PublicFinanceMeasure) ? exactValues.map(Number) : exactValues));
      }
      if (includeEmpty) valueConditions.push(`(${field} IS NULL OR CAST(${field} AS TEXT) = '')`);
      if (valueConditions.length) clauses.push(`(${valueConditions.join(" OR ")})`);
    }
    if (filter.presence === "empty") clauses.push(`(${field} IS NULL OR CAST(${field} AS TEXT) = '')`);
    if (filter.presence === "notEmpty") clauses.push(`(${field} IS NOT NULL AND CAST(${field} AS TEXT) <> '')`);
    if (measureNames.has(field as PublicFinanceMeasure)) {
      const numericSearch = cleanValue(filter.query, 100);
      if (numericSearch) { clauses.push(`INSTR(CAST(${field} AS TEXT), ?) > 0`); parameters.push(numericSearch); }
      if (Number.isFinite(filter.minimum)) { clauses.push(`${field} >= ?`); parameters.push(filter.minimum!); }
      if (Number.isFinite(filter.maximum)) { clauses.push(`${field} <= ?`); parameters.push(filter.maximum!); }
    } else {
      const query = cleanValue(filter.query, 100);
      if (query) {
        const rawCondition = `INSTR(LOWER(COALESCE(CAST(${field} AS TEXT), '')), LOWER(?)) > 0`;
        if (field === "compte" || field === "fonction") {
          if (/^\d+$/.test(query)) {
            if (field === "fonction") clauses.push(normalizedFunctionPrefixCondition(query, parameters));
            else { clauses.push("(compte >= ? AND compte < ?)"); parameters.push(query, prefixUpperBound(query)); }
          } else {
            const labelConditions = codeLabelConditions(field, query, parameters);
            clauses.push(labelConditions.length ? `(${labelConditions.join(" OR ")})` : "0 = 1");
          }
        } else {
          parameters.push(query);
          clauses.push(rawCondition);
        }
      }
    }
  }
  return { sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "", parameters };
}

export function getPublicFinanceColumnValues(query: PublicFinanceDashboardQuery, field: PublicFinanceField, search = "", offset = 0, limit = 100) {
  const db = getDatabase();
  if (!db) return null;
  if (!fieldNames.has(field)) throw new Error("Colonne de valeurs invalide.");
  const detailFilters = { ...query.detailFilters };
  delete detailFilters[field];
  const hasOtherDetailFilters = Object.keys(detailFilters).length > 0;
  const normalizedSearch = cleanValue(search, 100);
  if (normalizedSearch) detailFilters[field] = { query: normalizedSearch };
  const where = buildDetailedRowsWhere(query.filters, detailFilters);
  const boundedLimit = Math.max(20, Math.min(200, limit));
  const boundedOffset = Math.max(0, Math.min(20_000, offset));
  const numeric = measureNames.has(field as PublicFinanceMeasure);
  const needsNomenclature = field === "compte" || field === "fonction";
  const useNationalAggregate = !Object.keys(query.filters).length && !hasOtherDetailFilters && dimensionNames.has(field as PublicFinanceDimension);
  let rows: Array<{ raw_value: string | number | null; count: number; nomenclatures: string | null; vote_mode: number | null }>;
  if (useNationalAggregate) {
    const clauses = ["dimension = ?"];
    const parameters: Array<string | number> = [field];
    if (normalizedSearch) {
      if (field === "compte" || field === "fonction") {
        const prefixes = searchPublicFinanceCodePrefixes(field === "compte" ? "account" : "function", normalizedSearch)
          .flatMap(({ prefixes: matches }) => matches)
          .sort((left, right) => left.length - right.length || left.localeCompare(right))
          .filter((prefix, index, values) => !values.slice(0, index).some((parent) => prefix.startsWith(parent)));
        const rawPrefixes = field === "fonction" ? [...prefixes, ...prefixes.map((prefix) => `9${prefix}`)] : prefixes;
        const uniquePrefixes = [...new Set(rawPrefixes)];
        if (uniquePrefixes.length) {
          clauses.push(`(${uniquePrefixes.map(() => "(value >= ? AND value < ?)").join(" OR ")})`);
          for (const prefix of uniquePrefixes) parameters.push(prefix, prefixUpperBound(prefix));
        } else clauses.push("0 = 1");
      } else {
        clauses.push("INSTR(LOWER(value), LOWER(?)) > 0");
        parameters.push(normalizedSearch);
      }
    }
    rows = db.prepare(`SELECT value AS raw_value, row_count AS count, ${needsNomenclature ? "'M57,M57A,M14,M52'" : "NULL"} AS nomenclatures, ${field === "fonction" ? "CASE WHEN LENGTH(value) >= 3 AND value LIKE '9%' THEN 3 ELSE NULL END" : "NULL"} AS vote_mode FROM public_finance_aggregates WHERE ${clauses.join(" AND ")} ORDER BY value COLLATE NOCASE LIMIT ? OFFSET ?`).all(...parameters, boundedLimit + 1, boundedOffset) as typeof rows;
  } else {
    const orderExpression = numeric ? `${field} ASC` : `${field} COLLATE NOCASE ASC`;
    rows = db.prepare(`
      SELECT ${field} AS raw_value, COUNT(*) AS count,
        ${needsNomenclature ? "GROUP_CONCAT(DISTINCT nomen)" : "NULL"} AS nomenclatures,
        ${field === "fonction" ? "MAX(CASE WHEN CAST(modvthel AS TEXT) = '3' THEN 3 ELSE NULL END)" : "NULL"} AS vote_mode
      FROM public_finance_rows${where.sql}
      GROUP BY ${field}
      ORDER BY ${orderExpression}
      LIMIT ? OFFSET ?
    `).all(...where.parameters, boundedLimit + 1, boundedOffset) as typeof rows;
  }
  const hasMore = rows.length > boundedLimit;
  const items = rows.slice(0, boundedLimit).map((row) => {
    const value = row.raw_value === null || String(row.raw_value) === "" ? "∅" : String(row.raw_value);
    let label: string | undefined;
    if (value === "∅") label = "Cellules vides / non renseignées";
    else if (field === "categ") label = PUBLIC_FINANCE_CATEGORY_LABELS[value];
    else if (field === "compte" || field === "fonction") {
      const nomenclatures = row.nomenclatures?.split(",").filter(Boolean) ?? [query.filters.nomen ?? "M57"];
      const labels = nomenclatures.map((nomenclature) => field === "compte"
        ? publicFinanceDimensionLabel("compte", value, { nomen: nomenclature })
        : publicFinanceDimensionLabel("fonction", value, { nomen: nomenclature, modvthel: row.vote_mode })).filter(Boolean);
      const seenLabels = new Set<string>();
      const uniqueLabels = labels.filter((candidate) => {
        const key = candidate!.normalize("NFKC").replace(/[–—]/g, "-").replace(/\s+/g, " ").toLocaleLowerCase("fr");
        if (seenLabels.has(key)) return false;
        seenLabels.add(key);
        return true;
      });
      label = uniqueLabels.length === 1 ? uniqueLabels[0] : uniqueLabels.slice(0, 3).join(" / ");
    } else if (dimensionNames.has(field as PublicFinanceDimension)) {
      label = geographyLabel(field, value) ?? publicFinanceDimensionLabel(field as PublicFinanceDimension, value);
    }
    return { value, count: row.count, label };
  });
  return { field, items, offset: boundedOffset, limit: boundedLimit, hasMore, search: normalizedSearch ?? "" };
}

function detailedRowsOrder(sortBy: PublicFinanceField | "id", direction: "asc" | "desc") {
  if (sortBy === "id") return "id ASC";
  if (!fieldNames.has(sortBy)) throw new Error("Colonne de tri invalide.");
  const sqlDirection = direction === "desc" ? "DESC" : "ASC";
  if (measureNames.has(sortBy as PublicFinanceMeasure)) return `${sortBy} ${sqlDirection}, id ASC`;
  return `(${sortBy} IS NULL OR CAST(${sortBy} AS TEXT) = '') ASC, ${sortBy} COLLATE NOCASE ${sqlDirection}, id ASC`;
}

function exactDimensionCondition(key: PublicFinanceDimension, value: string) {
  if (value === "∅") return { sql: `(${key} IS NULL OR CAST(${key} AS TEXT) = '')`, parameters: [] as Array<string | number> };
  if (key === "modvthel") return { sql: "CAST(modvthel AS TEXT) = ?", parameters: [value] as Array<string | number> };
  return { sql: `${key} = ?`, parameters: [value] as Array<string | number> };
}

function buildDrillthroughWhere(query: PublicFinanceDrillthroughQuery, includeCursor: boolean) {
  const base = buildWhere(query.filters);
  const conditions: string[] = [];
  const parameters = [...base.parameters];
  if (base.sql) conditions.push(base.sql.slice(" WHERE ".length));

  if (query.target.kind === "group") {
    if (query.target.groupBy === "compte_classe") {
      conditions.push("COALESCE(NULLIF(SUBSTR(compte, 1, 1), ''), '∅') = ?");
      parameters.push(query.target.value);
    } else if (query.target.groupBy === "fonction_famille") {
      conditions.push(`COALESCE(NULLIF(SUBSTR(${normalizedFunctionExpression()}, 1, 2), ''), '∅') = ?`);
      parameters.push(query.target.value);
    } else {
      const exact = exactDimensionCondition(query.target.groupBy as PublicFinanceDimension, query.target.value);
      conditions.push(exact.sql);
      parameters.push(...exact.parameters);
    }
  } else if (query.target.kind === "matrix") {
    conditions.push("COALESCE(NULLIF(SUBSTR(compte, 1, 1), ''), '∅') = ?");
    conditions.push(`COALESCE(NULLIF(SUBSTR(${normalizedFunctionExpression()}, 1, 2), ''), '∅') = ?`);
    parameters.push(query.target.accountClass, query.target.functionFamily);
  }

  if (includeCursor && query.cursor !== undefined) {
    conditions.push("id > ?");
    parameters.push(query.cursor);
  }
  return { sql: conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "", parameters };
}

function geographyLabel(dimension: string, value: string) {
  if (value === "∅") return "Non renseigné";
  if (dimension === "ndept") return geography.departments[value]?.label;
  if (dimension === "cregi") return geography.regions[value]?.label;
  if (dimension === "insee") {
    const matches = Object.entries(geography.communes).filter(([key]) => key.endsWith(`::${value}`));
    if (matches.length === 1) return matches[0][1].label;
    if (matches.length > 1) return `${matches.length} communes portent ce code local`;
  }
  return undefined;
}

function rowGeographyLabels(row: PublicFinanceRawRow): PublicFinanceRowLabels {
  const labels: PublicFinanceRowLabels = publicFinanceAccountingLabels(row);
  if (row.ndept) labels.ndept = geographyLabel("ndept", String(row.ndept));
  if (row.cregi) labels.cregi = geographyLabel("cregi", String(row.cregi));
  if (row.ndept && row.insee) labels.insee = geography.communes[`${row.ndept}::${row.insee}`]?.label;
  return labels;
}

function filtersFitBudgetTable(filters: PublicFinanceFilters, excludedFilter?: keyof PublicFinanceFilters) {
  return Object.entries(filters).every(([key, rawValue]) => {
    if (key === excludedFilter || !cleanValue(rawValue)) return true;
    if (key === "q" || key === "commune") return true;
    return budgetDimensionNames.has(key as PublicFinanceDimension);
  });
}

function optionsCacheKey(filters: PublicFinanceFilters) {
  return Object.entries(filters)
    .map(([key, value]) => [key, cleanValue(value)] as const)
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

function cacheContextualOptions(key: string, options: Record<string, PublicFinanceOption[]>) {
  if (contextualSelectOptionsCache.size >= 32) {
    const oldestKey = contextualSelectOptionsCache.keys().next().value as string | undefined;
    if (oldestKey) contextualSelectOptionsCache.delete(oldestKey);
  }
  contextualSelectOptionsCache.set(key, options);
}

function communeOptions(db: DatabaseSync, filters: PublicFinanceFilters = {}): PublicFinanceOption[] {
  const cacheKey = optionsCacheKey(filters);
  if (!cacheKey && cachedCommuneOptions) return cachedCommuneOptions;
  const where = buildWhere(filters, "commune");
  const useBudgets = filtersFitBudgetTable(filters, "commune");
  const table = useBudgets ? "public_finance_budgets" : "public_finance_rows";
  const count = useBudgets ? "SUM(row_count)" : "COUNT(*)";
  const conjunction = where.sql ? " AND " : " WHERE ";
  const rows = db.prepare(`SELECT ndept, insee, ${count} AS count FROM ${table}${where.sql}${conjunction}ndept IS NOT NULL AND ndept <> '' AND insee IS NOT NULL AND insee <> '' GROUP BY ndept, insee ORDER BY ndept, insee`).all(...where.parameters) as Array<{ ndept: string; insee: string; count: number }>;
  const options = rows.map((row) => ({
    value: `${row.ndept}::${row.insee}`,
    count: row.count,
    label: `${geography.communes[`${row.ndept}::${row.insee}`]?.label ?? "Commune non référencée"} — ${geography.departments[row.ndept]?.label ?? `Département ${row.ndept}`}`
  }));
  if (!cacheKey) cachedCommuneOptions = options;
  return options;
}

function singleSelectFilter(filters: PublicFinanceFilters) {
  const activeFilters = Object.entries(filters)
    .map(([key, value]) => [key, cleanValue(value)] as const)
    .filter((entry): entry is readonly [string, string] => Boolean(entry[1]));
  if (activeFilters.length !== 1) return null;
  const [candidate, value] = activeFilters[0];
  const key = candidate as PublicFinanceDimension;
  return selectFilterNames.has(key) ? { key, value } : null;
}

function exactFilterWhere(key: PublicFinanceDimension, value: string) {
  if (value === "∅") return { sql: ` WHERE (${key} IS NULL OR CAST(${key} AS TEXT) = '')`, parameters: [] as Array<string | number> };
  if (key === "modvthel") return { sql: " WHERE CAST(modvthel AS TEXT) = ?", parameters: [value] };
  return { sql: ` WHERE ${key} = ?`, parameters: [value] };
}

function groupingExpression(groupBy: PublicFinanceGrouping) {
  if (groupBy === "compte_classe") return "COALESCE(NULLIF(SUBSTR(compte, 1, 1), ''), '∅')";
  if (groupBy === "fonction_famille") return `COALESCE(NULLIF(SUBSTR(${normalizedFunctionExpression()}, 1, 2), ''), '∅')`;
  if (!dimensionNames.has(groupBy as PublicFinanceDimension)) throw new Error("Dimension de regroupement invalide.");
  return `COALESCE(CAST(${groupBy} AS TEXT), '∅')`;
}

function normalizedFunctionExpression() {
  return "CASE WHEN CAST(modvthel AS TEXT) = '3' AND fonction LIKE '9%' THEN SUBSTR(fonction, 2) ELSE fonction END";
}

function allMeta(db: DatabaseSync) {
  const rows = db.prepare("SELECT key, value FROM public_finance_meta").all() as Array<{ key: string; value: string }>;
  return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
}

function selectOptions(db: DatabaseSync, filters: PublicFinanceFilters) {
  const cacheKey = optionsCacheKey(filters);
  if (!cacheKey && cachedSelectOptions) return cachedSelectOptions;
  if (cacheKey) {
    const cached = contextualSelectOptionsCache.get(cacheKey);
    if (cached) return cached;
  }
  const response: Record<string, PublicFinanceOption[]> = {};
  if (!cacheKey) {
    const statement = db.prepare(`SELECT value, row_count AS count FROM public_finance_aggregates WHERE dimension = ? ORDER BY row_count DESC, value LIMIT 500`);
    for (const field of PUBLIC_FINANCE_SELECT_FILTERS) {
      response[field] = (statement.all(field) as Array<{ value: string; count: number }>).map((option) => ({ ...option, label: geographyLabel(field, option.value) ?? publicFinanceDimensionLabel(field, option.value) }));
    }
  } else {
    for (const field of PUBLIC_FINANCE_SELECT_FILTERS) {
      const where = buildWhere(filters, field);
      const useBudgets = filtersFitBudgetTable(filters, field);
      const table = useBudgets ? "public_finance_budgets" : "public_finance_rows";
      const count = useBudgets ? "SUM(row_count)" : "COUNT(*)";
      const expression = `COALESCE(CAST(${field} AS TEXT), '∅')`;
      response[field] = (db.prepare(`SELECT ${expression} AS value, ${count} AS count FROM ${table}${where.sql} GROUP BY ${expression} ORDER BY count DESC, value LIMIT 500`).all(...where.parameters) as Array<{ value: string; count: number }>).map((option) => ({ ...option, label: geographyLabel(field, option.value) ?? publicFinanceDimensionLabel(field, option.value) }));
    }
  }
  response.commune = communeOptions(db, filters);
  if (!cacheKey) cachedSelectOptions = response;
  else cacheContextualOptions(cacheKey, response);
  return response;
}

function emptyTotals(): PublicFinanceTotals {
  return Object.fromEntries(PUBLIC_FINANCE_MEASURES.map(({ key }) => [key, 0])) as PublicFinanceTotals;
}

export function publicFinanceStatus() {
  const db = getDatabase();
  if (!db) return { available: false as const, databasePath: null, metadata: null };
  const metadata = allMeta(db);
  return { available: true as const, databasePath, metadata };
}

export function getPublicFinanceDashboard(query: PublicFinanceDashboardQuery) {
  const sharedDatabase = getDatabase();
  if (!sharedDatabase || !databasePath) return null;
  if (!measureNames.has(query.metric)) throw new Error("Mesure invalide.");
  if (!groupingNames.has(query.groupBy)) throw new Error("Dimension invalide.");
  const where = buildWhere(query.filters);
  const indexedFilter = singleSelectFilter(query.filters);
  const groupFromBudgets = Boolean(indexedFilter && budgetDimensionNames.has(query.groupBy as PublicFinanceDimension));
  const needsRowAnalysis = where.filtered && (!indexedFilter || !groupFromBudgets);
  const db = where.filtered ? new DatabaseSync(databasePath, { readOnly: true }) : sharedDatabase;
  const closeAfterQuery = db !== sharedDatabase;

  try {
    let analyticalTable = "public_finance_rows";
    let analyticalWhere = where.sql;
    let analyticalParameters = where.parameters;

    if (needsRowAnalysis) {
      const selectedRowCount = Number((db.prepare(`SELECT COUNT(*) AS count FROM public_finance_rows${where.sql}`).get(...where.parameters) as { count: number }).count);
      if (selectedRowCount > 0 && selectedRowCount <= 750_000) {
        const selectedColumns = new Set<string>();
        if (!indexedFilter) {
          for (const column of ["ident", "siren", "ndept", "compte", "fonction", "modvthel", ...PUBLIC_FINANCE_MEASURES.map(({ key }) => key)]) selectedColumns.add(column);
        }
        if (!groupFromBudgets) {
          selectedColumns.add("ident");
          selectedColumns.add(query.metric);
          if (query.groupBy === "compte_classe") selectedColumns.add("compte");
          else if (query.groupBy === "fonction_famille") {
            selectedColumns.add("fonction");
            selectedColumns.add("modvthel");
          }
          else selectedColumns.add(query.groupBy);
        }
        db.exec("PRAGMA temp_store = MEMORY");
        db.prepare(`CREATE TEMP TABLE public_finance_selection AS SELECT ${[...selectedColumns].join(", ")} FROM public_finance_rows${where.sql}`).run(...where.parameters);
        analyticalTable = "public_finance_selection";
        analyticalWhere = "";
        analyticalParameters = [];
      }
    }

    let summary: SummaryRow | undefined;
    if (!where.filtered) {
      summary = db.prepare("SELECT * FROM public_finance_summary").get() as SummaryRow | undefined;
    } else if (indexedFilter) {
      const aggregate = db.prepare(`SELECT row_count, budget_count, ${measureColumns} FROM public_finance_aggregates WHERE dimension = ? AND value = ?`).get(indexedFilter.key, indexedFilter.value) as (PublicFinanceTotals & { row_count: number; budget_count: number }) | undefined;
      const budgetWhere = exactFilterWhere(indexedFilter.key, indexedFilter.value);
      const distinct = db.prepare(`SELECT COUNT(DISTINCT siren) AS siren_count, COUNT(DISTINCT ndept) AS department_count FROM public_finance_budgets${budgetWhere.sql}`).get(...budgetWhere.parameters) as { siren_count: number; department_count: number };
      if (aggregate) summary = { ...aggregate, ...distinct };
    } else {
      summary = db.prepare(`SELECT COUNT(*) AS row_count, COUNT(DISTINCT ident) AS budget_count, COUNT(DISTINCT siren) AS siren_count, COUNT(DISTINCT ndept) AS department_count, ${measureSelect} FROM ${analyticalTable}${analyticalWhere}`).get(...analyticalParameters) as SummaryRow | undefined;
    }
    const safeSummary = summary ?? { row_count: 0, budget_count: 0, siren_count: 0, department_count: 0, ...emptyTotals() };

    let groups: GroupRow[];
    if (!where.filtered) {
      groups = db.prepare(`SELECT value, row_count, budget_count, ${query.metric} FROM public_finance_aggregates WHERE dimension = ? ORDER BY ABS(${query.metric}) DESC, row_count DESC LIMIT 30`).all(query.groupBy) as GroupRow[];
    } else if (indexedFilter && groupFromBudgets) {
      const budgetWhere = exactFilterWhere(indexedFilter.key, indexedFilter.value);
      groups = db.prepare(`SELECT ${groupingExpression(query.groupBy)} AS value, SUM(row_count) AS row_count, COUNT(DISTINCT ident) AS budget_count, SUM(${query.metric}) AS ${query.metric} FROM public_finance_budgets${budgetWhere.sql} GROUP BY value ORDER BY ABS(SUM(${query.metric})) DESC, row_count DESC LIMIT 30`).all(...budgetWhere.parameters) as GroupRow[];
    } else {
      groups = db.prepare(`SELECT ${groupingExpression(query.groupBy)} AS value, COUNT(*) AS row_count, COUNT(DISTINCT ident) AS budget_count, SUM(${query.metric}) AS ${query.metric} FROM ${analyticalTable}${analyticalWhere} GROUP BY value ORDER BY ABS(SUM(${query.metric})) DESC, row_count DESC LIMIT 30`).all(...analyticalParameters) as GroupRow[];
    }
    for (const group of groups) {
      group.label = geographyLabel(query.groupBy, group.value);
      if (!group.label && dimensionNames.has(query.groupBy as PublicFinanceDimension)) {
        group.label = publicFinanceDimensionLabel(query.groupBy as PublicFinanceDimension, group.value, {
          nomen: query.filters.nomen ?? "M57",
          modvthel: query.filters.modvthel ?? null,
        });
      }
      if (!group.label && query.groupBy === "fonction_famille") {
        group.label = explainPublicFinanceFunction(query.filters.nomen ?? "M57", group.value, query.filters.modvthel).label;
      }
    }
    let matrix: MatrixRow[];
    if (!where.filtered) {
      matrix = db.prepare(`SELECT account_class, function_family, row_count, budget_count, ${query.metric} FROM public_finance_matrix`).all() as MatrixRow[];
    } else if (indexedFilter) {
      matrix = db.prepare(`SELECT account_class, function_family, row_count, ${query.metric} FROM public_finance_matrix_filters WHERE dimension = ? AND value = ?`).all(indexedFilter.key, indexedFilter.value) as MatrixRow[];
    } else {
      matrix = db.prepare(`SELECT COALESCE(NULLIF(SUBSTR(compte, 1, 1), ''), '∅') AS account_class, COALESCE(NULLIF(SUBSTR(${normalizedFunctionExpression()}, 1, 2), ''), '∅') AS function_family, COUNT(*) AS row_count, COUNT(DISTINCT ident) AS budget_count, SUM(${query.metric}) AS ${query.metric} FROM ${analyticalTable}${analyticalWhere} GROUP BY account_class, function_family`).all(...analyticalParameters) as MatrixRow[];
    }
    for (const row of matrix) {
      row.function_label = explainPublicFinanceFunction(query.filters.nomen ?? "M57", row.function_family, query.filters.modvthel).label;
    }

    const offset = (query.page - 1) * query.pageSize;
    const rows = db.prepare(`SELECT ${rowColumns} FROM public_finance_rows${where.sql} ORDER BY id LIMIT ? OFFSET ?`).all(...where.parameters, query.pageSize, offset) as PublicFinanceRawRow[];
    const metadata = allMeta(db);
    return {
      metadata: {
        ...metadata,
        record_count: Number(metadata.record_count ?? 0),
        field_count: Number(metadata.field_count ?? PUBLIC_FINANCE_FIELDS.length),
        exhaustive: metadata.exhaustive === "true"
      },
      summary: safeSummary,
      totals: Object.fromEntries(PUBLIC_FINANCE_MEASURES.map(({ key }) => [key, safeSummary[key] ?? 0])) as PublicFinanceTotals,
      groups,
      matrix,
      options: selectOptions(db, query.filters),
      rows: {
        items: rows,
        labels: rows.map(rowGeographyLabels),
        explanations: rows.map(publicFinanceRowExplanations),
        page: query.page,
        pageSize: query.pageSize,
        total: safeSummary.row_count,
        totalPages: Math.max(1, Math.ceil(safeSummary.row_count / query.pageSize))
      }
    };
  } finally {
    if (closeAfterQuery) db.close();
  }
}

export function getPublicFinanceRows(query: PublicFinanceDashboardQuery) {
  const db = getDatabase();
  if (!db) return null;
  const where = buildDetailedRowsWhere(query.filters, query.detailFilters);
  const total = Number((db.prepare(`SELECT COUNT(*) AS count FROM public_finance_rows${where.sql}`).get(...where.parameters) as { count: number }).count);
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const offset = (page - 1) * query.pageSize;
  const rows = db.prepare(`SELECT ${rowColumns} FROM public_finance_rows${where.sql} ORDER BY ${detailedRowsOrder(query.sortBy, query.sortDirection)} LIMIT ? OFFSET ?`).all(...where.parameters, query.pageSize, offset) as PublicFinanceRawRow[];
  return {
    items: rows,
    labels: rows.map(rowGeographyLabels),
    explanations: rows.map(publicFinanceRowExplanations),
    page,
    pageSize: query.pageSize,
    total,
    totalPages,
  };
}

export function getPublicFinanceDrillthrough(query: PublicFinanceDrillthroughQuery) {
  const db = getDatabase();
  if (!db) return null;
  const where = buildDrillthroughWhere(query, true);
  const rows = db.prepare(`SELECT id, ${rowColumns} FROM public_finance_rows${where.sql} ORDER BY id LIMIT ?`).all(...where.parameters, query.limit + 1) as Array<PublicFinanceRawRow & { id: number }>;
  const hasMore = rows.length > query.limit;
  const items = hasMore ? rows.slice(0, query.limit) : rows;
  return {
    items: items.map((row) => Object.fromEntries(PUBLIC_FINANCE_FIELDS.map(({ key }) => [key, row[key]])) as PublicFinanceRawRow),
    labels: items.map(rowGeographyLabels),
    explanations: items.map(publicFinanceRowExplanations),
    nextCursor: hasMore ? items.at(-1)?.id ?? null : null,
    hasMore
  };
}

export function parsePublicFinanceDrillthroughQuery(searchParams: URLSearchParams): PublicFinanceDrillthroughQuery {
  const dashboard = parsePublicFinanceQuery(searchParams);
  const drillKind = searchParams.get("drill");
  let target: PublicFinanceDrillTarget = { kind: "selection" };
  if (drillKind === "group") {
    const groupBy = searchParams.get("drillBy") as PublicFinanceGrouping | null;
    const value = cleanValue(searchParams.get("drillValue") ?? undefined);
    if (!groupBy || !groupingNames.has(groupBy) || !value) throw new Error("Cible de classement invalide.");
    target = { kind: "group", groupBy, value };
  } else if (drillKind === "matrix") {
    const accountClass = cleanValue(searchParams.get("drillAccount") ?? undefined, 8);
    const functionFamily = cleanValue(searchParams.get("drillFunction") ?? undefined, 8);
    if (!accountClass || !functionFamily) throw new Error("Cellule de matrice invalide.");
    target = { kind: "matrix", accountClass, functionFamily };
  }
  const cursorCandidate = Number.parseInt(searchParams.get("cursor") ?? "", 10);
  const limit = Math.max(10, Math.min(100, Number.parseInt(searchParams.get("limit") ?? "20", 10) || 20));
  return { filters: dashboard.filters, target, cursor: Number.isSafeInteger(cursorCandidate) && cursorCandidate >= 0 ? cursorCandidate : undefined, limit };
}

export function iteratePublicFinanceDrillthroughRows(query: PublicFinanceDrillthroughQuery) {
  const db = getDatabase();
  if (!db) return null;
  const where = buildDrillthroughWhere({ ...query, cursor: undefined }, false);
  return db.prepare(`SELECT ${rowColumns} FROM public_finance_rows${where.sql} ORDER BY id`).iterate(...where.parameters) as IterableIterator<PublicFinanceRawRow>;
}

export function parsePublicFinanceQuery(searchParams: URLSearchParams): PublicFinanceDashboardQuery {
  const filters: PublicFinanceFilters = {};
  const q = cleanValue(searchParams.get("q") ?? undefined, 100);
  if (q) filters.q = q;
  const commune = cleanValue(searchParams.get("commune") ?? undefined, 40);
  if (commune) filters.commune = commune;
  for (const { key } of PUBLIC_FINANCE_DIMENSIONS) {
    const value = cleanValue(searchParams.get(key) ?? undefined);
    if (value) filters[key] = value;
  }
  const metricCandidate = searchParams.get("metric") as PublicFinanceMeasure | null;
  const groupCandidate = searchParams.get("groupBy") as PublicFinanceGrouping | null;
  const page = Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const pageSize = Math.max(10, Math.min(100, Number.parseInt(searchParams.get("pageSize") ?? "50", 10) || 50));
  const detailFilters: PublicFinanceDetailFilters = {};
  for (const { key } of PUBLIC_FINANCE_FIELDS) {
    const query = cleanValue(searchParams.get(`df_${key}`) ?? undefined, 100);
    const presenceCandidate = searchParams.get(`dfp_${key}`);
    const minimumCandidate = searchParams.get(`dfmin_${key}`);
    const maximumCandidate = searchParams.get(`dfmax_${key}`);
    const minimum = minimumCandidate !== null && minimumCandidate.trim() !== "" ? Number(minimumCandidate) : undefined;
    const maximum = maximumCandidate !== null && maximumCandidate.trim() !== "" ? Number(maximumCandidate) : undefined;
    const presence = presenceCandidate === "empty" || presenceCandidate === "notEmpty" ? presenceCandidate : undefined;
    const values = searchParams.getAll(`dfv_${key}`).map((value) => cleanValue(value, 160)).filter((value): value is string => Boolean(value) && (!measureNames.has(key as PublicFinanceMeasure) || value === "∅" || Number.isFinite(Number(value)))).slice(0, 200);
    if (query || presence || values.length || Number.isFinite(minimum) || Number.isFinite(maximum)) {
      detailFilters[key] = {
        query,
        presence,
        minimum: Number.isFinite(minimum) ? minimum : undefined,
        maximum: Number.isFinite(maximum) ? maximum : undefined,
        values: values.length ? [...new Set(values)] : undefined,
      };
    }
  }
  const sortCandidate = searchParams.get("sortBy") as PublicFinanceField | "id" | null;
  const sortBy = sortCandidate === "id" || (sortCandidate && fieldNames.has(sortCandidate)) ? sortCandidate : "id";
  const sortDirection = searchParams.get("sortDirection") === "desc" ? "desc" : "asc";
  return {
    filters,
    metric: metricCandidate && measureNames.has(metricCandidate) ? metricCandidate : "obnetdeb",
    groupBy: groupCandidate && groupingNames.has(groupCandidate) ? groupCandidate : "categ",
    page,
    pageSize,
    detailFilters,
    sortBy,
    sortDirection,
  };
}

export function iteratePublicFinanceRows(query: PublicFinanceDashboardQuery) {
  const db = getDatabase();
  if (!db) return null;
  const where = buildDetailedRowsWhere(query.filters, query.detailFilters);
  return db.prepare(`SELECT ${rowColumns} FROM public_finance_rows${where.sql} ORDER BY ${detailedRowsOrder(query.sortBy, query.sortDirection)}`).iterate(...where.parameters) as IterableIterator<PublicFinanceRawRow>;
}
