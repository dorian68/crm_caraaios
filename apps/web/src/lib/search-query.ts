export type StructuredSearch = {
  scope: "siren" | "siret" | "naf" | "commune" | "secteur" | "adresse" | "presse";
  value: string;
};

export type NaturalSearchIntent = {
  rawQuery: string;
  terms: string[];
  sector: string | null;
  commune: string | null;
  postalCode: string | null;
  workforceBand: string | null;
  recent: boolean;
  employer: boolean;
  headOffice: boolean;
  concepts: string[];
  explanation: string;
};

const searchStopWords = new Set([
  "a", "au", "aux", "avec", "dans", "de", "des", "du", "en", "et", "la", "le", "les", "pour", "sur",
  "un", "une", "entreprise", "entreprises", "etablissement", "etablissements", "societe", "societes",
  "activite", "activites", "secteur", "secteurs", "metier", "metiers", "moi", "je", "cherche", "cherches",
  "recherche", "recherches", "rechercher", "trouve", "trouver", "montre", "montrer", "affiche", "afficher",
  "veux", "voudrais", "souhaite", "souhaiter"
]);

function normalizeSearchQuery(value: string) {
  return value
    .toLocaleLowerCase("fr")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function singularizeFrenchToken(token: string) {
  if (token.length > 5 && token.endsWith("ies")) return `${token.slice(0, -3)}ie`;
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

/**
 * Reduces a natural-language request to the useful business terms.
 * For example: "je recherche des quincailleries" -> ["quincaillerie"].
 */
export function extractSearchTerms(rawQuery: string) {
  return normalizeSearchQuery(rawQuery)
    .split(/\s+/)
    .map(singularizeFrenchToken)
    .filter((token) => token.length >= 3 && !searchStopWords.has(token));
}

export function parseStructuredSearch(rawQuery: string): StructuredSearch | null {
  const match = rawQuery.trim().match(/^(siren|siret|naf|commune|secteur|adresse|presse)\s*:\s*(.+)$/i);
  if (!match) return null;
  return { scope: match[1].toLocaleLowerCase("fr") as StructuredSearch["scope"], value: match[2].trim() };
}

function normalizeIntentValue(value: string) {
  return value.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]+/g, " ").trim();
}

const workforcePatterns: Array<{ pattern: RegExp; code: string }> = [
  { pattern: /0\s*(salari|employe)/i, code: "00" },
  { pattern: /1\s*(a|à)\s*2|moins de 3/i, code: "01" },
  { pattern: /3\s*(a|à)\s*5/i, code: "02" },
  { pattern: /6\s*(a|à)\s*9/i, code: "03" },
  { pattern: /10\s*(a|à)\s*19|plus de 10/i, code: "11" },
  { pattern: /20\s*(a|à)\s*49|plus de 20/i, code: "12" },
  { pattern: /50\s*(a|à)\s*99|plus de 50/i, code: "21" }
];

/** Interprets common French prospecting constraints without requiring an LLM call. */
export function parseNaturalSearchIntent(rawQuery: string, options: { sectors?: string[]; communes?: string[] } = {}): NaturalSearchIntent {
  const terms = extractSearchTerms(rawQuery);
  const normalized = normalizeIntentValue(rawQuery);
  const normalizedOptions = (values: string[] | undefined) => (values ?? []).map((value) => ({ value, normalized: normalizeIntentValue(value) }));
  const sector = normalizedOptions(options.sectors).find((item) => normalized.includes(item.normalized))?.value ?? null;
  const commune = normalizedOptions(options.communes).sort((left, right) => right.normalized.length - left.normalized.length).find((item) => normalized.includes(item.normalized))?.value ?? null;
  const postalCode = rawQuery.match(/\b(971\d{2})\b/)?.[1] ?? null;
  const workforceBand = workforcePatterns.find((item) => item.pattern.test(rawQuery))?.code ?? null;
  const recent = /récent|recente|r[eé]cemment|nouvel|nouvelle|cr[eé][eé]e?|depuis\s+(moins|maximum)\s+de\s+\d+\s+an/i.test(rawQuery);
  const employer = /recrut|embauch|employeur|offre(?:s)?\s+d['’]?emploi/i.test(rawQuery);
  const headOffice = /si[eè]ge|unit[eé]\s+l[eé]gale/i.test(rawQuery);
  const concepts = [
    employer ? "recrutement" : null,
    recent ? "activité récente" : null,
    headOffice ? "siège social" : null,
    workforceBand ? "taille d'entreprise" : null,
    sector ? `secteur : ${sector}` : null,
    commune ? `commune : ${commune}` : null,
    postalCode ? `code postal : ${postalCode}` : null
  ].filter((value): value is string => Boolean(value));
  const explanation = [
    terms.length ? `termes d'activité : ${terms.join(", ")}` : "recherche générale",
    ...concepts
  ].join(" · ");
  return { rawQuery, terms, sector, commune, postalCode, workforceBand, recent, employer, headOffice, concepts, explanation };
}
