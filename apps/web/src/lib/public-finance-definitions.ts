export const PUBLIC_FINANCE_MEASURES = [
  { key: "bedeb", label: "Situation au début de l’exercice — débits", shortLabel: "Débits à l’ouverture", family: "Situation d’ouverture", side: "Débit", help: "Montants débiteurs reportés de l’exercice précédent." },
  { key: "becre", label: "Situation au début de l’exercice — crédits", shortLabel: "Crédits à l’ouverture", family: "Situation d’ouverture", side: "Crédit", help: "Montants créditeurs reportés de l’exercice précédent." },
  { key: "obnetdeb", label: "Mouvements budgétaires de l’année — débits", shortLabel: "Mouvements budgétaires · débit", family: "Exécution du budget", side: "Débit", help: "Mouvements enregistrés au débit lors de l’exécution du budget." },
  { key: "obnetcre", label: "Mouvements budgétaires de l’année — crédits", shortLabel: "Mouvements budgétaires · crédit", family: "Exécution du budget", side: "Crédit", help: "Mouvements enregistrés au crédit lors de l’exécution du budget." },
  { key: "onbdeb", label: "Autres mouvements comptables — débits", shortLabel: "Autres mouvements · débit", family: "Autres écritures comptables", side: "Débit", help: "Écritures non budgétaires enregistrées au débit." },
  { key: "onbcre", label: "Autres mouvements comptables — crédits", shortLabel: "Autres mouvements · crédit", family: "Autres écritures comptables", side: "Crédit", help: "Écritures non budgétaires enregistrées au crédit." },
  { key: "oobdeb", label: "Écritures d’ordre budgétaires — débits", shortLabel: "Écritures d’ordre · débit", family: "Écritures d’ordre", side: "Débit", help: "Écritures internes au budget, sans encaissement ou décaissement direct." },
  { key: "oobcre", label: "Écritures d’ordre budgétaires — crédits", shortLabel: "Écritures d’ordre · crédit", family: "Écritures d’ordre", side: "Crédit", help: "Écritures internes au budget, sans encaissement ou décaissement direct." },
  { key: "sd", label: "Situation à la clôture — soldes débiteurs", shortLabel: "Soldes débiteurs", family: "Situation de clôture", side: "Débit", help: "Soldes débiteurs constatés à la fin de l’exercice." },
  { key: "sc", label: "Situation à la clôture — soldes créditeurs", shortLabel: "Soldes créditeurs", family: "Situation de clôture", side: "Crédit", help: "Soldes créditeurs constatés à la fin de l’exercice." }
] as const;

export type PublicFinanceMeasure = (typeof PUBLIC_FINANCE_MEASURES)[number]["key"];

export const PUBLIC_FINANCE_DIMENSIONS = [
  { key: "exer", label: "Année", description: "Exercice comptable publié.", control: "select" },
  { key: "ident", label: "Référence du budget", description: "Identifiant technique de la balance budgétaire.", control: "text" },
  { key: "ndept", label: "Département", description: "Code département tel que publié par la DGFiP (son format peut différer du code INSEE usuel).", control: "select" },
  { key: "lbudg", label: "Nom du budget", description: "Nom publié du budget principal ou annexe.", control: "text" },
  { key: "modvthel", label: "Mode de présentation", description: "Code officiel de la modalité de vote du budget.", control: "select" },
  { key: "insee", label: "Code local de la commune", description: "Suffixe de code commune publié dans la balance ; son libellé est résolu avec le département NDEPT.", control: "text" },
  { key: "cbudg", label: "Budget principal ou annexe", description: "Code distinguant notamment le budget principal et les budgets annexes.", control: "select" },
  { key: "ctype", label: "Famille d’organisme", description: "Code officiel du type de collectivité ou d’établissement.", control: "select" },
  { key: "cstyp", label: "Sous-famille d’organisme", description: "Code officiel du sous-type de collectivité ou d’établissement.", control: "select" },
  { key: "nomen", label: "Référentiel comptable", description: "Instruction budgétaire et comptable appliquée, par exemple M57.", control: "select" },
  { key: "siren", label: "SIREN", description: "Identifiant SIREN publié de l’organisme.", control: "text" },
  { key: "cregi", label: "Région", description: "Code officiel de la région.", control: "select" },
  { key: "cacti", label: "Domaine d’activité", description: "Code d’activité budgétaire publié.", control: "select" },
  { key: "secteur", label: "Secteur d’activité", description: "Code secteur lorsqu’il est renseigné.", control: "select" },
  { key: "finess", label: "Identifiant santé (FINESS)", description: "Identifiant FINESS lorsqu’il est renseigné.", control: "text" },
  { key: "codbud1", label: "Référence budgétaire complémentaire", description: "Code budgétaire complémentaire publié.", control: "text" },
  { key: "categ", label: "Type d’organisme public", description: "Catégorie de l’organisme : commune, groupement, établissement public, etc.", control: "select" },
  { key: "bal", label: "Statut de la balance", description: "Code de statut ou type de balance publié.", control: "select" },
  { key: "fonction", label: "Politique publique (code fonction)", description: "Code de la ventilation fonctionnelle. Une valeur vide correspond aux écritures sans fonction renseignée.", control: "prefix" },
  { key: "compte", label: "Nature comptable (n° de compte)", description: "Numéro du compte de la nomenclature comptable.", control: "prefix" }
] as const;

export type PublicFinanceDimension = (typeof PUBLIC_FINANCE_DIMENSIONS)[number]["key"];

export const PUBLIC_FINANCE_GROUPINGS = [
  ...PUBLIC_FINANCE_DIMENSIONS.map(({ key, label }) => ({ key, label })),
  { key: "compte_classe", label: "Grande famille comptable" },
  { key: "fonction_famille", label: "Grande politique publique" }
] as const;

export type PublicFinanceGrouping = (typeof PUBLIC_FINANCE_GROUPINGS)[number]["key"];

export const PUBLIC_FINANCE_FIELDS = [
  ...PUBLIC_FINANCE_DIMENSIONS.map(({ key, label, description }) => ({ key, label, description, type: key === "modvthel" ? "integer" : "text" as const })),
  ...PUBLIC_FINANCE_MEASURES.map(({ key, label }) => ({ key, label, description: "Montant publié en euros ; les valeurs négatives de la source sont conservées.", type: "number" as const }))
] as const;

export type PublicFinanceField = (typeof PUBLIC_FINANCE_FIELDS)[number]["key"];
export type PublicFinanceRowLabels = Partial<Record<PublicFinanceDimension, string>>;

export const PUBLIC_FINANCE_SELECT_FILTERS = ["exer", "ndept", "cregi", "categ", "nomen", "bal", "cbudg", "ctype", "cstyp", "cacti", "modvthel", "secteur"] as const satisfies readonly PublicFinanceDimension[];

export const PUBLIC_FINANCE_SOURCE = {
  title: "Balances comptables des collectivités et des établissements publics locaux avec présentation croisée nature-fonction 2025",
  publisher: "Direction générale des Finances publiques (DGFiP)",
  updatedAt: "13 juillet 2026",
  license: "Licence Ouverte 2.0",
  url: "https://www.data.gouv.fr/datasets/balances-comptables-des-collectivites-et-des-etablissements-publics-locaux-avec-la-presentation-croisee-nature-fonction-2025"
} as const;

export type PublicFinanceTotals = Record<PublicFinanceMeasure, number | null>;
export type PublicFinanceRawRow = Record<PublicFinanceField, string | number | null>;

export const PUBLIC_FINANCE_CATEGORY_LABELS: Record<string, string> = {
  Commune: "Communes",
  GFP: "Intercommunalités",
  EPL: "Établissements publics locaux",
  SYND: "Syndicats publics",
  DEPT: "Départements",
  REG: "Régions",
  EPT: "Établissements publics territoriaux",
  PARIS: "Ville de Paris",
  CTU: "Collectivités territoriales uniques",
  ML: "Métropole de Lyon"
};

export const PUBLIC_FINANCE_ACCOUNT_CLASS_LABELS: Record<string, string> = {
  "1": "Financement durable",
  "2": "Investissements et patrimoine",
  "3": "Stocks et en-cours",
  "4": "Créances et dettes envers des tiers",
  "5": "Trésorerie",
  "6": "Charges et dépenses",
  "7": "Produits et recettes",
  "8": "Comptes spéciaux"
};
