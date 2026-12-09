import type { CvDocument } from "@/lib/guad-employment-contracts";

export type CvTemplateId = CvDocument["page"]["theme"];

export const cvTemplateCatalog = [
  { id: "professional", label: "Professionnel · aperçu", family: "premium", enabled: true, description: "Deux colonnes en aperçu ; export suspendu jusqu’à certification de l’ordre d’extraction." },
  { id: "executive", label: "Executive · indisponible", family: "premium", enabled: false, description: "Réservé au futur mode senior fondé sur le périmètre de décision, la gouvernance et les résultats." },
  { id: "timeline", label: "Chronologique · éditorial", family: "premium", enabled: true, description: "Parcours éditorial rythmé par des repères chronologiques." },
  { id: "minimal", label: "Minimal 70/30 · aperçu", family: "premium", enabled: true, description: "Composition blanche en aperçu ; export suspendu jusqu’à certification de l’ordre d’extraction." },
  { id: "editorial", label: "Éditorial", family: "classic", enabled: true, description: "Titres serif et composition éditoriale." },
  { id: "essential", label: "Essentiel ATS", family: "classic", enabled: true, description: "Structure linéaire et très compatible avec les parseurs." },
  { id: "modern", label: "Moderne", family: "classic", enabled: true, description: "Accent graphique contemporain et titres sans serif." },
  { id: "classic", label: "Classique", family: "classic", enabled: true, description: "Composition centrée et typographie traditionnelle." }
] as const satisfies readonly { id: CvTemplateId; label: string; family: "premium" | "classic"; enabled: boolean; description: string }[];
