/**
 * Commercial reference catalogue, reviewed against the local source documents on
 * 2026-11-09. These are offer references, not accepted quotes or booked revenue.
 * Reference and hypothetical prices must never populate a deal amount silently.
 */
export type SalesOfferFamily = "reporting_operations" | "guadeloupe";

export type SalesOffer = {
  id: string;
  family: SalesOfferFamily;
  name: string;
  description: string;
  pricing: {
    kind: "fixed" | "from" | "reference" | "quote";
    oneTime: number | null;
    monthly: number | null;
    commitmentMonths: number | null;
    note: string;
  };
  source: { document: string; version: string; date: string };
};

export const SALES_OFFER_FAMILY_LABELS: Record<SalesOfferFamily, string> = {
  reporting_operations: "Reporting Operations",
  guadeloupe: "Accompagnement PME Guadeloupe"
};

const reportingSource = {
  document: "Reporting_Operations_Offres_Tarifs.pdf",
  version: "09.2026 · grille recoupée avec le flyer tarifs du 18 septembre 2026",
  date: "2026-09-18"
};

const guadeloupeSource = {
  document: "CARAAIOS_Note_Interne_Offres_Value_Stack_2026-10.pdf",
  version: "v0.1 · hypothèses à valider",
  date: "2026-10-26"
};

const reportingTerms = "Budget de référence HT, devis ferme après cadrage. Licences et frais externes exclus. Les forfaits ne se cumulent pas pour un même périmètre ; le cadrage réutilisé est déduit des travaux équivalents.";

export const SALES_OFFERS: readonly SalesOffer[] = [
  {
    id: "ro-cadrage",
    family: "reporting_operations",
    name: "Cadrage indépendant",
    description: "Définir le périmètre, les règles, les risques et le devis d’un processus de reporting. Deux jours de réalisation estimés.",
    pricing: { kind: "reference", oneTime: 1_400, monthly: null, commitmentMonths: null, note: reportingTerms },
    source: reportingSource
  },
  {
    id: "ro-essentiel",
    family: "reporting_operations",
    name: "Essentiel",
    description: "Corriger une manipulation ciblée, sur une source fournie et un support existant. Trois jours de réalisation estimés.",
    pricing: { kind: "reference", oneTime: 2_100, monthly: null, commitmentMonths: null, note: reportingTerms },
    source: reportingSource
  },
  {
    id: "ro-fluidite",
    family: "reporting_operations",
    name: "Fluidité",
    description: "Automatiser un reporting récurrent : jusqu’à deux sources, dix KPI et un modèle. Huit jours de réalisation estimés.",
    pricing: { kind: "reference", oneTime: 5_600, monthly: null, commitmentMonths: null, note: reportingTerms },
    source: reportingSource
  },
  {
    id: "ro-croissance",
    family: "reporting_operations",
    name: "Croissance",
    description: "Standardiser plusieurs reportings : jusqu’à trois sources, vingt-cinq KPI, quinze déclinaisons et deux modèles. Quinze jours estimés.",
    pricing: { kind: "reference", oneTime: 10_500, monthly: null, commitmentMonths: null, note: reportingTerms },
    source: reportingSource
  },
  {
    id: "ro-maitrise",
    family: "reporting_operations",
    name: "Maîtrise",
    description: "Renforcer contrôles, accès et traçabilité : jusqu’à quatre sources, quarante KPI, vingt-cinq déclinaisons et trois modèles. Vingt-cinq jours estimés.",
    pricing: { kind: "reference", oneTime: 17_500, monthly: null, commitmentMonths: null, note: reportingTerms },
    source: reportingSource
  },
  {
    id: "ro-continuite",
    family: "reporting_operations",
    name: "Continuité",
    description: "Option mensuelle de suivi d’un processus stable livré : revue, test, correction mineure et compte rendu sur un périmètre borné.",
    pricing: {
      kind: "reference", oneTime: null, monthly: 700, commitmentMonths: null,
      note: "Repère de 700 € HT/mois, option sans obligation. Durée d’engagement non précisée. Nouvelle source, nouvelle règle, changement majeur, licences et consommations exclus ; aucun SLA 24/7. Montant contractuel à confirmer."
    },
    source: reportingSource
  },
  {
    id: "ro-ia-assistee",
    family: "reporting_operations",
    name: "Commentaires IA assistés",
    description: "Enrichissement optionnel d’un reporting stabilisé : un type de commentaire, des données validées et une validation humaine obligatoire.",
    pricing: {
      kind: "quote", oneTime: null, monthly: null, commitmentMonths: null,
      note: "Fourchette de référence : 1 400 à 2 800 € HT, pour deux à quatre jours estimés. Devis selon le périmètre, sans envoi autonome."
    },
    source: reportingSource
  },
  {
    id: "gp-diagnostic",
    family: "guadeloupe",
    name: "Diagnostic & Conseil",
    description: "Observer un fonctionnement délimité, cartographier les rôles et les flux, comparer les options et établir une feuille de route priorisée.",
    pricing: {
      kind: "quote", oneTime: null, monthly: null, commitmentMonths: null,
      note: "Offre locale en construction. Diagnostic approfondi payant sur périmètre ; aucun tarif fixé. Échange exploratoire gratuit de vingt à trente minutes. Déduction éventuelle d’un projet ultérieur à définir."
    },
    source: guadeloupeSource
  },
  {
    id: "gp-transformation",
    family: "guadeloupe",
    name: "Transformation & Automatisation",
    description: "Améliorer un processus : cadrage, organisation, configuration ou automatisation, tests d’acceptation et transfert aux utilisateurs.",
    pricing: {
      kind: "quote", oneTime: null, monthly: null, commitmentMonths: null,
      note: "Offre locale en construction, forfait projet sur devis. Aucun prix de référence validé ; intégrations et maintenance à délimiter au devis."
    },
    source: guadeloupeSource
  },
  {
    id: "gp-formation",
    family: "guadeloupe",
    name: "Formation & Adoption de l’IA",
    description: "Sensibilisation, atelier métier et accompagnement individuel pour rendre les équipes capables d’utiliser l’IA sur leurs tâches.",
    pricing: {
      kind: "quote", oneTime: null, monthly: null, commitmentMonths: null,
      note: "Hypothèse de travail : 250 €/collaborateur. HT ou TTC et minimum de facturation non définis ; aucun montant HT prérempli. Le développement et les intégrations sur mesure relèvent d’un autre périmètre."
    },
    source: guadeloupeSource
  },
  {
    id: "gp-accompagnement",
    family: "guadeloupe",
    name: "Accompagnement continu",
    description: "Maintenir les usages et la fiabilité d’un périmètre convenu : assistance, maintenance, revue des incidents et des priorités.",
    pricing: {
      kind: "quote", oneTime: null, monthly: null, commitmentMonths: null,
      note: "Hypothèse à tester : 500 à 1 500 €/mois. Fiscalité, durée, horaires, délais de réponse, visites et évolutions incluses restent à formaliser ; montant contractuel à saisir après chiffrage."
    },
    source: guadeloupeSource
  }
];

export function getSalesOffer(id: string | null | undefined): SalesOffer | null {
  return SALES_OFFERS.find((offer) => offer.id === id) ?? null;
}
