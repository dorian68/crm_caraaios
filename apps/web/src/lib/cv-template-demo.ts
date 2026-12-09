import { CvDocumentSchema, type CvDocumentSection } from "@/lib/guad-employment-contracts";

export const CV_TEMPLATE_DEMO_FIXTURE_ID = "fixture_cv_template_v1";

function section(id: string, type: CvDocumentSection["type"], title: string, lines: string[], options: Partial<Pick<CvDocumentSection, "subtitle" | "date" | "placement" | "order">> = {}): CvDocumentSection {
  return {
    id,
    type,
    title,
    subtitle: options.subtitle ?? null,
    date: options.date ?? null,
    placement: options.placement ?? null,
    included: true,
    order: options.order ?? 0,
    candidateClaimIds: lines.map((_, index) => `${id}-claim-${index + 1}`),
    lines: lines.map((text, index) => ({ id: `${id}-line-${index + 1}`, text, candidateClaimIds: [`${id}-claim-${index + 1}`], targetRequirementIds: [], status: "supported" as const, missingEvidence: [], emphasis: index === 0 && type === "summary" ? "strong" as const : "normal" as const }))
  };
}

export function professionalCvDemo() {
  return CvDocumentSchema.parse({
    schemaVersion: "cv-document-v1",
    locale: "fr-FR",
    displayName: `Camille Durand · Démo ${CV_TEMPLATE_DEMO_FIXTURE_ID}`,
    headline: "Product Manager · Produits numériques & automatisation",
    contact: {
      email: "camille.durand@example.fr",
      phone: "+33 6 90 00 00 00",
      location: "Guadeloupe",
      links: [{ label: "Portfolio", url: "https://example.fr" }, { label: "LinkedIn", url: "https://linkedin.com/in/example" }],
      confirmed: true
    },
    sections: [
      section("summary", "summary", "Profil", ["Product Manager spécialisée dans la conception de produits numériques, la coordination d’équipes pluridisciplinaires et l’automatisation de parcours métier.", "Approche orientée usages, qualité de livraison et amélioration continue."], { order: 0, placement: "main" }),
      section("experience-1", "experience", "Product Manager", ["Pilotage de la feuille de route produit, de la découverte utilisateur à la mise en production.", "Coordination des équipes design, développement, données et opérations.", "Mise en place d’indicateurs d’adoption et de boucles de retour utilisateur."], { subtitle: "Studio numérique · Guadeloupe", date: "2024 - Aujourd’hui", order: 1, placement: "main" }),
      section("experience-2", "experience", "Cheffe de projet digital", ["Conception et déploiement de services numériques pour des équipes opérationnelles.", "Animation des ateliers de cadrage et formalisation des besoins fonctionnels.", "Structuration de la documentation, des recettes et du suivi de livraison."], { subtitle: "Entreprise de services · Pointe-à-Pitre", date: "2021 - 2024", order: 2, placement: "main" }),
      section("experience-3", "experience", "Consultante transformation", ["Analyse des processus et identification des tâches à simplifier ou automatiser.", "Construction de prototypes et accompagnement des utilisateurs lors du changement.", "Suivi des risques, dépendances et décisions jusqu’à la stabilisation."], { subtitle: "Cabinet conseil · Paris", date: "2019 - 2021", order: 3, placement: "main" }),
      section("education", "education", "Formation & certifications", ["Master Management des systèmes d’information · 2019", "Certification Product Management · 2023"], { order: 4, placement: "main" }),
      section("skills", "skills", "Compétences", ["Stratégie produit", "Discovery utilisateur", "Gestion de projet", "Analyse fonctionnelle", "Automatisation", "Pilotage par la donnée"], { order: 5, placement: "sidebar" }),
      section("tools", "tools", "Outils", ["Figma", "Notion", "Jira", "SQL", "Power BI", "n8n", "GitHub"], { order: 6, placement: "sidebar" }),
      section("languages", "languages", "Langues", ["Français · courant", "Anglais · professionnel", "Espagnol · intermédiaire"], { order: 7, placement: "sidebar" }),
      section("interests", "other", "Centres d’intérêt", ["Innovation territoriale", "Transmission", "Technologies responsables"], { order: 8, placement: "sidebar" })
    ],
    page: { format: "A4", theme: "professional", accent: "navy", fontScale: 0.95, density: "compact", showBranding: false }
  });
}
