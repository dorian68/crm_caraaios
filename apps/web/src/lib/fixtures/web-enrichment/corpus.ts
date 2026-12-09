/**
 * Authored publication fixtures. Every organisation, person and coordinate below is fictitious.
 * Expected labels express the intended commercial use, independently of implementation rules.
 */
export type Purpose = "commercial" | "general" | "press" | "recruitment" | "legal" | "vendor" | "personal" | "unknown";
export type PurposeCase = {
  id: string;
  sector: string;
  candidate: { field: "email" | "phone" | "contact"; value: string; excerpt: string; sourceUrl: string; person?: { name: string; title?: string; email?: string } };
  expected: { purpose?: Purpose; recommended: boolean };
};
const url = (slug: string, path = "/contact") => `https://${slug}.example${path}`;
export const purposeCorpus: PurposeCase[] = [
  { id: "industrial-quote-fr", sector: "industrie", candidate: { field: "email", value: "devis@atelier.example", excerpt: "Contact commercial : demandes de devis et projets industriels", sourceUrl: url("atelier") }, expected: { purpose: "commercial", recommended: true } },
  { id: "software-sales-en", sector: "logiciel", candidate: { field: "email", value: "sales@cloudworks.example", excerpt: "Talk to our sales team about your business requirements", sourceUrl: url("cloudworks") }, expected: { purpose: "commercial", recommended: true } },
  { id: "retail-head-office", sector: "commerce", candidate: { field: "phone", value: "+590 590 10 20 30", excerpt: "Standard du siège, accueil de l’entreprise", sourceUrl: url("archipel-commerce") }, expected: { purpose: "general", recommended: true } },
  { id: "construction-reception", sector: "BTP", candidate: { field: "email", value: "accueil@batir.example", excerpt: "Accueil et contact général de Bâtir Caraïbe", sourceUrl: url("batir") }, expected: { purpose: "general", recommended: true } },
  { id: "specialised-trademark-service", sector: "fondation", candidate: { field: "email", value: "trademark-permissions@fondation.example", excerpt: "I would like permission to use a logo or trademark. Contact the legal permissions team.", sourceUrl: url("fondation") }, expected: { purpose: "legal", recommended: false } },
  { id: "press-room-only", sector: "tourisme", candidate: { field: "email", value: "presse@soleil.example", excerpt: "Relations presse : journalistes et demandes d’interview uniquement", sourceUrl: url("soleil", "/presse") }, expected: { purpose: "press", recommended: false } },
  { id: "recruitment-cv-only", sector: "santé", candidate: { field: "email", value: "recrutement@clinique.example", excerpt: "Candidatures et CV : équipe recrutement, ressources humaines", sourceUrl: url("clinique", "/carrieres") }, expected: { purpose: "recruitment", recommended: false } },
  { id: "privacy-request-only", sector: "transport", candidate: { field: "email", value: "dpo@transit.example", excerpt: "Données personnelles, RGPD et exercice des droits : délégué à la protection des données", sourceUrl: url("transit", "/confidentialite") }, expected: { purpose: "legal", recommended: false } },
  { id: "external-web-designer", sector: "restauration", candidate: { field: "email", value: "studio@prestataire.example", excerpt: "Site réalisé par Studio Prestataire, agence web et conception graphique", sourceUrl: url("restaurant", "/mentions-legales") }, expected: { purpose: "vendor", recommended: false } },
  { id: "finance-decision-maker", sector: "énergie", candidate: { field: "contact", value: "Camille Duret", excerpt: "Notre équipe de direction : Camille Duret, Directrice administrative et financière", sourceUrl: url("energie", "/notre-equipe"), person: { name: "Camille Duret", title: "Directrice administrative et financière" } }, expected: { purpose: "personal", recommended: true } },
  { id: "unknown-email-without-context", sector: "services", candidate: { field: "email", value: "x92@externe.example", excerpt: "x92@externe.example", sourceUrl: url("services") }, expected: { purpose: "unknown", recommended: false } },
  { id: "noreply-address", sector: "distribution", candidate: { field: "email", value: "no-reply@distribution.example", excerpt: "This mailbox does not accept incoming messages. Automated notifications.", sourceUrl: url("distribution") }, expected: { recommended: false } },
  { id: "support-ticket-only", sector: "logiciel", candidate: { field: "email", value: "support@outil.example", excerpt: "Assistance technique aux clients existants : incidents et tickets support uniquement", sourceUrl: url("outil", "/support") }, expected: { recommended: false } },
  { id: "fax-is-not-call-number", sector: "agriculture", candidate: { field: "phone", value: "+33 1 22 33 44 55", excerpt: "Fax uniquement : +33 1 22 33 44 55", sourceUrl: url("agri") }, expected: { recommended: false } },
  { id: "international-switchboard", sector: "industrie", candidate: { field: "phone", value: "+1 415 555 0123", excerpt: "Corporate headquarters main switchboard", sourceUrl: url("manufacturing") }, expected: { purpose: "general", recommended: true } },
  { id: "journalist-person-not-sales", sector: "média", candidate: { field: "contact", value: "Alex Martin", excerpt: "Pour les journalistes : Alex Martin, attaché de presse et relations médias", sourceUrl: url("media", "/press"), person: { name: "Alex Martin", title: "Attaché de presse" } }, expected: { purpose: "press", recommended: false } },
  { id: "commercial-project-manager", sector: "conseil", candidate: { field: "contact", value: "Nadia Leroy", excerpt: "Équipe commerciale : Nadia Leroy, directrice commerciale, partenariats et nouveaux projets", sourceUrl: url("conseil", "/equipe"), person: { name: "Nadia Leroy", title: "Directrice commerciale" } }, expected: { purpose: "commercial", recommended: true } },
  { id: "hotel-general-not-booking-claim", sector: "hôtellerie", candidate: { field: "email", value: "contact@hotel.example", excerpt: "Contact général et accueil de l’établissement", sourceUrl: url("hotel") }, expected: { purpose: "general", recommended: true } },
  { id: "industrial-press-equipment", sector: "machines", candidate: { field: "email", value: "devis@presses.example", excerpt: "Service commercial : devis pour presses industrielles et machines de découpe", sourceUrl: url("presses") }, expected: { purpose: "commercial", recommended: true } },
  { id: "pressing-company-not-media", sector: "services", candidate: { field: "email", value: "contact@pressingcaraibe.example", excerpt: "Contact général de Pressing Caraïbe", sourceUrl: url("pressingcaraibe") }, expected: { purpose: "general", recommended: true } },
  { id: "job-application-phone", sector: "logistique", candidate: { field: "phone", value: "+590 690 12 34 56", excerpt: "Uniquement pour les candidatures chauffeur : service recrutement", sourceUrl: url("logistique", "/emplois") }, expected: { purpose: "recruitment", recommended: false } },
  { id: "claim-insurance-only", sector: "assurance", candidate: { field: "email", value: "sinistres@assurance.example", excerpt: "Déclaration de sinistre et assistance aux assurés uniquement", sourceUrl: url("assurance", "/sinistres") }, expected: { recommended: false } },
  { id: "external-author-bio", sector: "formation", candidate: { field: "contact", value: "Paul Auteur", excerpt: "Article rédigé par Paul Auteur, journaliste indépendant invité", sourceUrl: url("formation", "/blog/conseils"), person: { name: "Paul Auteur", title: "Journaliste indépendant" } }, expected: { recommended: false } },
  { id: "unknown-private-sounding-person", sector: "commerce", candidate: { field: "email", value: "lucie@example.net", excerpt: "lucie@example.net", sourceUrl: url("boutique") }, expected: { purpose: "unknown", recommended: false } }
];

export type IdentityCase = {
  id: string;
  company: { name: string; city: string | null; country: string; siren: string | null };
  text: string;
  expected: { matched: boolean; conflict?: boolean };
};
const company = { name: "Atelier Boréal", city: "Baie-Mahault", country: "France", siren: "123456789" };
export const identityCorpus: IdentityCase[] = [
  { id: "exact-public-siren", company, text: "Mentions légales · Atelier Boréal · SIREN 123 456 789 · Guadeloupe", expected: { matched: true, conflict: false } },
  { id: "exact-name-city", company: { ...company, siren: null }, text: "Atelier Boréal, solutions de maintenance à Baie-Mahault en Guadeloupe", expected: { matched: true } },
  { id: "homonym-wrong-siren", company, text: "Atelier Boréal, Baie-Mahault. SIREN : 987654321", expected: { matched: false, conflict: true } },
  { id: "different-city-no-siren", company: { ...company, siren: null }, text: "Atelier Boréal, entreprise indépendante installée à Lille", expected: { matched: false } },
  { id: "group-subsidiary-different-entity", company: { ...company, name: "Atelier Boréal Antilles" }, text: "Atelier Boréal Groupe · siège à Baie-Mahault · SIREN 987654321", expected: { matched: false, conflict: true } },
  { id: "shared-surname-no-company-match", company, text: "Boréal Équipements · Baie-Mahault · équipements professionnels", expected: { matched: false } },
  { id: "wrong-country-same-town", company: { name: "Northstar Systems", city: "London", country: "Canada", siren: null }, text: "Northstar Systems, London, United Kingdom. UK registered company.", expected: { matched: false, conflict: true } },
  { id: "dated-official-identity", company, text: "Rapport 2021. Atelier Boréal. SIREN 123456789. Société enregistrée en France.", expected: { matched: true } }
];

export type PeopleCase = { id: string; html: string; companyNames: string[]; expected: Array<{ name: string; title?: string }>; forbidden: string[] };
export const peopleCorpus: PeopleCase[] = [
  { id: "team-cards-without-jsonld", html: "<main><h1>Notre équipe Atelier Boréal</h1><section><h2>Camille Duret</h2><p>Directrice administrative et financière</p></section><section><h2>Julien Morel</h2><p>Directeur des opérations</p></section></main>", companyNames: ["Atelier Boréal"], expected: [{ name: "Camille Duret" }, { name: "Julien Morel" }], forbidden: [] },
  { id: "biography-clear-role", html: "<main><h1>Direction de Boréal Services</h1><p>Nadia Leroy — Directrice générale</p><p>Notre direction pilote les équipes.</p></main>", companyNames: ["Boréal Services"], expected: [{ name: "Nadia Leroy" }], forbidden: [] },
  { id: "blog-author-not-employee", html: "<article><h1>Comment choisir son équipement</h1><p>Article rédigé par Paul Auteur, journaliste indépendant invité.</p></article>", companyNames: ["Atelier Boréal"], expected: [], forbidden: ["Paul Auteur"] },
  { id: "web-agency-not-employee", html: "<footer>Site réalisé par Léa Studio, directrice de Agence Numérique Externe.</footer>", companyNames: ["Atelier Boréal"], expected: [], forbidden: ["Léa Studio"] },
  { id: "customer-testimonial-not-team", html: "<section><h1>Ils nous font confiance</h1><blockquote>Marie Client, Directrice financière chez Autre Société : excellent accompagnement.</blockquote></section>", companyNames: ["Atelier Boréal"], expected: [], forbidden: ["Marie Client"] },
  { id: "empty-functions-no-name", html: "<section><h1>Nous recrutons</h1><p>Directeur financier, responsable opérations : postes ouverts.</p></section>", companyNames: ["Atelier Boréal"], expected: [], forbidden: ["Directeur financier", "Responsable opérations"] }
];

export const corpusPolicy = {
  version: "2026-11-02.adaptive.v1",
  provenance: "All default cases authored for this repository; no real people or businesses.",
  purposeCases: purposeCorpus.length,
  identityCases: identityCorpus.length,
  peopleCases: peopleCorpus.length,
  publicationDoesNotImplyCommercialRelevance: true,
  notAMeasureOfWebWideRecall: true
};
