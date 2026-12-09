import {
  PUBLIC_FINANCE_NOMENCLATURES,
  PUBLIC_FINANCE_NOMENCLATURE_SOURCES,
} from "@/lib/public-finance-nomenclature-data";
import type { PublicFinanceDimension, PublicFinanceRawRow } from "@/lib/public-finance-definitions";

export type PublicFinanceCodeExplanation = {
  code: string;
  normalizedCode: string;
  label: string;
  path: string[];
  match: "exact" | "parent" | "unmapped";
  note?: string;
  edition?: string;
  sourceUrl?: string;
};

type SupportedNomenclature = keyof typeof PUBLIC_FINANCE_NOMENCLATURES;
export type PublicFinanceCodeKind = "account" | "function";

const BUDGET_TYPE_LABELS: Record<string, string> = {
  "1": "Budget principal",
  "2": "Budget principal rattaché (CCAS, caisse des écoles, etc.)",
  "3": "Budget annexe",
};

const ESTABLISHMENT_TYPE_LABELS: Record<string, string> = {
  "101": "Commune - budget principal",
  "201": "Département - budget principal",
  "301": "Région - budget principal",
  "401": "Communauté urbaine - budget principal",
  "402": "Communauté d’agglomération - budget principal",
  "403": "Communauté de communes - budget principal",
  "405": "Métropole - budget principal",
  "410": "Commune - budget annexe",
  "420": "Département - budget annexe",
  "421": "Syndicat intercommunal - budget principal",
  "422": "Syndicat à vocations multiples - budget principal",
  "423": "Pôle métropolitain - budget principal",
  "424": "Pôle d’équilibre territorial et rural - budget principal",
  "425": "Établissement public territorial - budget principal",
  "430": "Région - budget annexe",
  "431": "CCAS ou CIAS - budget principal",
  "433": "Régie personnalisée - budget principal",
  "434": "Service départemental d’incendie et de secours - budget principal",
  "435": "Centre de gestion de la fonction publique territoriale - budget principal",
  "436": "Association syndicale ou foncière - budget principal",
  "437": "Établissement public administratif - budget principal",
  "438": "Préfecture de police de Paris - budget principal",
  "439": "Section de commune - budget principal",
  "440": "Groupement à fiscalité propre - budget annexe",
  "450": "Syndicat ou pôle sans fiscalité propre - budget annexe",
  "460": "Établissement public local - budget annexe",
  "490": "Collectivité territoriale unique - budget annexe",
  "495": "Métropole de Lyon - budget annexe",
  "497": "Ville de Paris - budget annexe",
  "701": "Collectivité territoriale unique - budget principal",
  "702": "Ville de Paris - budget principal",
  "705": "Métropole de Lyon - budget principal",
  "901": "Groupement d’intérêt public, hors MDPH - budget principal",
  "902": "Île-de-France Mobilités - budget principal",
  "903": "Centre national de la fonction publique territoriale",
};

const SYNDICATE_SUBTYPE_LABELS: Record<string, string> = {
  "10": "Syndicat à vocation unique (SIVU)",
  "20": "Syndicat mixte communal",
  "30": "Syndicat intercommunal d’adduction d’eau potable",
  "40": "Autre syndicat mixte",
  "50": "Entente interdépartementale",
  "60": "Entente interrégionale",
  "70": "Syndicat de traitement des ordures ménagères",
  "80": "Commission syndicale de gestion de biens indivis",
  "90": "Groupement d’intérêt public - maison départementale des personnes handicapées",
};

const AUTHORITY_SUBTYPE_LABELS: Record<string, string> = {
  "10": "Régie personnalisée industrielle et commerciale (EPIC)",
  "20": "Établissement public de coopération culturelle",
};

const ACTIVITY_LABELS: Record<string, string> = {
  "01": "Eau et assainissement",
  "0A": "Assainissement",
  "0E": "Adduction ou distribution d’eau",
  "02": "Production et distribution d’énergie",
  "03": "Activités scolaires, hors cantines",
  "04": "Ramassage scolaire",
  "05": "Activités sanitaires",
  "06": "Activités sociales",
  "07": "Activités culturelles",
  "08": "Activités sportives, hors remontées mécaniques",
  "09": "Tourisme",
  "10": "Collecte et traitement des ordures ménagères",
  "11": "Pompes funèbres, cimetières et crématoriums",
  "12": "Abattoirs",
  "13": "Transport, hors ramassage scolaire",
  "14": "Voirie et matériel de voirie",
  "15": "Zones industrielles et artisanat",
  "16": "Activités agricoles et forestières",
  "17": "Remontées mécaniques",
  "18": "Parc de stationnement",
  "19": "Chauffage urbain",
  "20": "Foires, halles et marchés",
  "21": "Ports et aéroports",
  "22": "Ateliers relais",
  "23": "Cantines du premier degré",
  "24": "Laboratoires d’analyses",
  "25": "Protection et mise en valeur de l’environnement",
  "26": "Secours et lutte contre l’incendie",
  "27": "Cantine administrative",
  "28": "Lotissements d’habitation",
  "29": "Camping industriel et commercial",
  "30": "Camping à but social",
  "31": "Logements sociaux",
  "32": "Enfance, crèches et accueils de loisirs",
  "33": "Services aux personnes âgées",
  "34": "Technologies de l’information et de la communication",
  "35": "Panneaux photovoltaïques",
  "36": "Habitat",
  "37": "Commerces multiservices",
  "38": "Activités diverses",
  "39": "Plusieurs activités non isolables",
  "40": "Administration générale",
};

const NOMENCLATURE_LABELS: Record<string, string> = {
  M14: "M14 - communes et groupements (référentiel historique)",
  M52: "M52 - départements (référentiel historique)",
  M57: "M57 - référentiel développé",
  M57A: "M57A - référentiel abrégé",
};

export const PUBLIC_FINANCE_STRUCTURE_SOURCE = {
  label: "Structure des balances nature-fonction - DGFiP",
  edition: "Structure 2024, codes d’identification repris dans le fichier 2025",
  url: "https://data.economie.gouv.fr/api/v2/catalog/datasets/balances-comptables-des-collectivites-et-des-etablissements-publics-locaux-avec-la-presentation-croisee-nature-fonction-2024/attachments/structurebalfonctiond2024_dec2025_ods",
} as const;

function supportedNomenclature(value: string | number | null | undefined): SupportedNomenclature | null {
  const key = String(value ?? "").toUpperCase();
  return key in PUBLIC_FINANCE_NOMENCLATURES ? key as SupportedNomenclature : null;
}

function normalizedLabelSearch(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr").replace(/[^a-z0-9]+/g, " ").trim();
}

export function searchPublicFinanceCodePrefixes(kind: PublicFinanceCodeKind, rawQuery: string, maximumPerNomenclature = 160) {
  const query = normalizedLabelSearch(rawQuery);
  if (!query || /^\d+$/.test(query)) return [];
  const tokens = query.split(" ").filter(Boolean);
  const results: Array<{ nomenclature: SupportedNomenclature; prefixes: string[] }> = [];
  for (const nomenclature of Object.keys(PUBLIC_FINANCE_NOMENCLATURES) as SupportedNomenclature[]) {
    const dictionary = PUBLIC_FINANCE_NOMENCLATURES[nomenclature][kind === "account" ? "accounts" : "functions"] as Record<string, string>;
    const matches = Object.entries(dictionary)
      .filter(([, label]) => {
        const normalized = normalizedLabelSearch(label);
        return tokens.every((token) => normalized.includes(token));
      })
      .map(([code]) => code)
      .sort((left, right) => left.length - right.length || left.localeCompare(right));
    const prefixes = matches.filter((code, index, values) => !values.slice(0, index).some((parent) => code.startsWith(parent))).slice(0, maximumPerNomenclature);
    if (prefixes.length) results.push({ nomenclature, prefixes });
  }
  return results;
}

function longestPrefix(map: Record<string, string>, code: string) {
  if (map[code]) return code;
  for (let length = code.length - 1; length >= 1; length -= 1) {
    const prefix = code.slice(0, length);
    if (map[prefix]) return prefix;
  }
  return null;
}

function hierarchy(map: Record<string, string>, code: string, account: boolean) {
  const values: string[] = [];
  if (account) {
    const classLabel: Record<string, string> = {
      "1": "Capitaux et financement durable",
      "2": "Immobilisations et patrimoine",
      "3": "Stocks et en-cours",
      "4": "Relations avec les tiers",
      "5": "Trésorerie et comptes financiers",
      "6": "Charges et dépenses",
      "7": "Produits et recettes",
      "8": "Comptes spéciaux",
    };
    if (classLabel[code[0]]) values.push(classLabel[code[0]]);
  }
  for (let length = 1; length <= code.length; length += 1) {
    const prefix = code.slice(0, length);
    if (map[prefix] && !values.includes(map[prefix])) values.push(map[prefix]);
  }
  return values;
}

export function explainPublicFinanceAccount(nomenclature: string | number | null | undefined, rawCode: string | number | null | undefined): PublicFinanceCodeExplanation {
  const code = String(rawCode ?? "").trim();
  const nomenclatureKey = supportedNomenclature(nomenclature);
  if (!code || !nomenclatureKey) return { code, normalizedCode: code, label: code ? `Compte ${code} non documenté` : "Compte non renseigné", path: [], match: "unmapped" };
  const dictionary = PUBLIC_FINANCE_NOMENCLATURES[nomenclatureKey];
  const accounts = dictionary.accounts as Record<string, string>;
  const matchedCode = longestPrefix(accounts, code);
  if (!matchedCode) return { code, normalizedCode: code, label: `Compte ${code} non documenté`, path: [], match: "unmapped", edition: dictionary.edition };
  const exact = matchedCode === code;
  return {
    code,
    normalizedCode: code,
    label: accounts[matchedCode],
    path: hierarchy(accounts, matchedCode, true),
    match: exact ? "exact" : "parent",
    note: exact ? undefined : `Subdivision locale ou technique du compte officiel ${matchedCode}.`,
    edition: dictionary.edition,
    sourceUrl: nomenclatureKey === "M57A" ? PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M57A_ACCOUNT : nomenclatureKey === "M57" ? PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M57_ACCOUNT : nomenclatureKey === "M14" ? PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M14_ACCOUNT : PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M52_ACCOUNT,
  };
}

export function normalizedPublicFinanceFunctionCode(rawCode: string | number | null | undefined, voteMode: string | number | null | undefined) {
  const code = String(rawCode ?? "").trim();
  return String(voteMode ?? "") === "3" && code.startsWith("9") && code.length > 1 ? code.slice(1) : code;
}

export function explainPublicFinanceFunction(nomenclature: string | number | null | undefined, rawCode: string | number | null | undefined, voteMode?: string | number | null): PublicFinanceCodeExplanation {
  const code = String(rawCode ?? "").trim();
  const normalizedCode = normalizedPublicFinanceFunctionCode(code, voteMode);
  const nomenclatureKey = supportedNomenclature(nomenclature);
  if (!code) return { code, normalizedCode, label: "Aucune politique publique renseignée", path: [], match: "unmapped", note: "Cette ligne peut correspondre à une balance d’entrée ou à une écriture non ventilée par fonction." };
  if (!nomenclatureKey) return { code, normalizedCode, label: `Fonction ${code} non documentée`, path: [], match: "unmapped" };
  const dictionary = PUBLIC_FINANCE_NOMENCLATURES[nomenclatureKey];
  const functions = dictionary.functions as Record<string, string>;
  const matchedCode = longestPrefix(functions, normalizedCode);
  if (!matchedCode) return { code, normalizedCode, label: `Fonction ${code} non documentée`, path: [], match: "unmapped", edition: dictionary.edition };
  const exact = matchedCode === normalizedCode;
  const prefixedVote = normalizedCode !== code;
  return {
    code,
    normalizedCode,
    label: functions[matchedCode],
    path: hierarchy(functions, matchedCode, false),
    match: exact ? "exact" : "parent",
    note: [
      prefixedVote ? `Le 9 initial est un préfixe technique : le budget est voté par fonction. Le code métier lu est ${normalizedCode}.` : "",
      exact ? "" : `Le code est une subdivision plus fine de la rubrique officielle ${matchedCode}.`,
    ].filter(Boolean).join(" ") || undefined,
    edition: dictionary.edition,
    sourceUrl: nomenclatureKey === "M57" || nomenclatureKey === "M57A" ? PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M57_FUNCTION : nomenclatureKey === "M14" ? PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M14_FUNCTION : PUBLIC_FINANCE_NOMENCLATURE_SOURCES.M52_FUNCTION,
  };
}

function subtypeLabel(code: string, establishmentType: string) {
  if (code === "00") return "Aucun sous-type particulier";
  if (establishmentType === "421") return SYNDICATE_SUBTYPE_LABELS[code];
  if (establishmentType === "433") return AUTHORITY_SUBTYPE_LABELS[code];
  return undefined;
}

export function publicFinanceDimensionLabel(field: PublicFinanceDimension, rawValue: string | number | null | undefined, row?: Partial<PublicFinanceRawRow>) {
  const value = String(rawValue ?? "").trim();
  if (!value) return undefined;
  if (field === "cbudg") return BUDGET_TYPE_LABELS[value];
  if (field === "ctype") return ESTABLISHMENT_TYPE_LABELS[value];
  if (field === "cstyp") return subtypeLabel(value, String(row?.ctype ?? ""));
  if (field === "cacti") return ACTIVITY_LABELS[value];
  if (field === "nomen") return NOMENCLATURE_LABELS[value];
  if (field === "bal" && value === "DEF") return "Balance définitive";
  if (field === "secteur" && value === "4") return "Budget annexe social ou médico-social";
  if (field === "modvthel" && value === "3") return "Budget voté par fonction - préfixe technique 9";
  if (field === "modvthel") return `Modalité de vote ${value} - libellé non publié par la DGFiP`;
  if (field === "compte") return explainPublicFinanceAccount(row?.nomen, value).label;
  if (field === "fonction") return explainPublicFinanceFunction(row?.nomen, value, row?.modvthel).label;
  return undefined;
}

export function publicFinanceAccountingLabels(row: PublicFinanceRawRow) {
  const labels: Partial<Record<PublicFinanceDimension, string>> = {};
  for (const field of ["cbudg", "ctype", "cstyp", "nomen", "cacti", "secteur", "bal", "modvthel", "compte", "fonction"] as const) {
    const label = publicFinanceDimensionLabel(field, row[field], row);
    if (label) labels[field] = label;
  }
  return labels;
}

export function publicFinanceRowExplanations(row: PublicFinanceRawRow) {
  return {
    account: explainPublicFinanceAccount(row.nomen, row.compte),
    function: explainPublicFinanceFunction(row.nomen, row.fonction, row.modvthel),
  };
}
