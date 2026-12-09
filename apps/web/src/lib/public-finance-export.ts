import { PUBLIC_FINANCE_FIELDS, type PublicFinanceRawRow } from "@/lib/public-finance-definitions";
import { publicFinanceAccountingLabels, publicFinanceRowExplanations } from "@/lib/public-finance-nomenclature";

const EXPLANATION_COLUMNS = [
  "LIBELLE_NATURE",
  "CHEMIN_NATURE",
  "QUALITE_MAPPING_NATURE",
  "CODE_FONCTION_INTERPRETE",
  "LIBELLE_FONCTION",
  "CHEMIN_FONCTION",
  "QUALITE_MAPPING_FONCTION",
  "NOTE_INTERPRETATION_FONCTION",
  "LIBELLE_BUDGET",
  "LIBELLE_TYPE_ORGANISME",
  "LIBELLE_SOUS_TYPE_ORGANISME",
  "LIBELLE_NOMENCLATURE",
  "LIBELLE_ACTIVITE",
  "LIBELLE_SECTEUR",
  "LIBELLE_STATUT_BALANCE",
  "LIBELLE_MODE_PRESENTATION",
  "EDITION_NOMENCLATURE",
] as const;

function csvCell(value: string | number | null | undefined) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[;"\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function qualityLabel(match: "exact" | "parent" | "unmapped") {
  if (match === "exact") return "Libellé officiel exact";
  if (match === "parent") return "Rattaché au parent officiel le plus précis";
  return "Non documenté dans le référentiel disponible";
}

export function publicFinanceCsvHeader() {
  return `${[
    ...PUBLIC_FINANCE_FIELDS.map(({ key }) => key.toUpperCase()),
    ...EXPLANATION_COLUMNS,
  ].map(csvCell).join(";")}\r\n`;
}

export function publicFinanceCsvRow(row: PublicFinanceRawRow) {
  const labels = publicFinanceAccountingLabels(row);
  const explanations = publicFinanceRowExplanations(row);
  const explanationValues = [
    explanations.account.label,
    explanations.account.path.join(" > "),
    qualityLabel(explanations.account.match),
    explanations.function.normalizedCode,
    explanations.function.label,
    explanations.function.path.join(" > "),
    qualityLabel(explanations.function.match),
    explanations.function.note,
    labels.cbudg,
    labels.ctype,
    labels.cstyp,
    labels.nomen,
    labels.cacti,
    labels.secteur,
    labels.bal,
    labels.modvthel,
    explanations.account.edition ?? explanations.function.edition,
  ];
  return `${[
    ...PUBLIC_FINANCE_FIELDS.map(({ key }) => row[key]),
    ...explanationValues,
  ].map(csvCell).join(";")}\r\n`;
}
