import { planCvLayout } from "@/lib/cv-layout-engine";
import {
  CvIntegrityReportSchema,
  type CandidateClaim,
  type CandidateProfile,
  type CvDocument,
  type CvIntegrityReport,
  type CvPlan,
  type CvVariant,
  type CvWorkspace
} from "@/lib/guad-employment-contracts";
import {
  conciseExperienceTitle,
  now,
  normalizedLine,
  stableId,
  validateCvSuggestionEdit
} from "@/lib/guad-cv-boost-service-helpers";

export function cvDocumentToText(document: CvDocument) {
  const sections = [...document.sections].filter((section) => section.included).sort((left, right) => left.order - right.order);
  const contact = [document.contact.location, document.contact.email, document.contact.phone, ...document.contact.links.flatMap((link) => [link.label, link.url])].filter(Boolean).join(" · ");
  return [document.displayName, document.headline, contact, ...sections.flatMap((section) => ["", section.title.toLocaleUpperCase("fr"), section.subtitle, section.date, ...section.lines.map((line) => line.text)])].filter((value): value is string => Boolean(value)).join("\n");
}

export function usedCandidateClaimIds(document: CvDocument, plan?: CvPlan | null) {
  return [...new Set([
    ...document.headlineClaimIds,
    ...(plan?.headline.claimIds ?? []),
    ...(plan?.summary.claimIds ?? []),
    ...document.sections.filter((section) => section.included).flatMap((section) => [
      ...section.candidateClaimIds,
      ...section.lines.flatMap((line) => line.candidateClaimIds)
    ])
  ])].sort();
}

export function validateCvIntegrity(document: CvDocument, profile: CandidateProfile, plan?: CvPlan | null) {
  const confirmed = new Set(confirmedCandidateClaims(profile).map((claim) => claim.id));
  const claimById = new Map(confirmedCandidateClaims(profile).map((claim) => [claim.id, claim]));
  const confirmedExperiences = profile.experiences.filter((experience) => experience.status === "confirmed");
  const blockingIssues: string[] = [];
  const headlineIds = document.headlineClaimIds.length ? document.headlineClaimIds : plan?.headline.claimIds ?? [];
  if (plan && !headlineIds.length) blockingIssues.push("Le titre professionnel ne possède aucun claim confirmé.");
  for (const claimId of headlineIds) if (!confirmed.has(claimId)) blockingIssues.push("Le titre professionnel référence un claim non confirmé.");
  const headlineClaims = headlineIds.map((claimId) => claimById.get(claimId)).filter((claim): claim is CandidateClaim => Boolean(claim));
  if (plan && headlineClaims.length && !validateCvSuggestionEdit(document.headline, headlineClaims)) blockingIssues.push("Le titre professionnel introduit un élément absent des claims.");
  for (const section of document.sections) {
    const generatedExperienceIndex = section.type === "experience" ? Number(section.id.match(/^section-experience-(\d+)$/u)?.[1] ?? 0) - 1 : -1;
    const indexedExperience = generatedExperienceIndex >= 0 ? profile.experiences[generatedExperienceIndex] : null;
    const expectedExperience = indexedExperience?.status === "confirmed" ? indexedExperience : null;
    if (generatedExperienceIndex >= 0 && !expectedExperience) blockingIssues.push(`L’expérience ${section.title} ne correspond pas au profil confirmé.`);
    if (expectedExperience) {
      if (section.title !== conciseExperienceTitle(expectedExperience.title)) blockingIssues.push(`L’intitulé de l’expérience ${expectedExperience.title} a été modifié.`);
      if ((section.subtitle ?? null) !== (expectedExperience.employer ?? null)) blockingIssues.push(`L’employeur de l’expérience ${expectedExperience.title} a été modifié.`);
      if ((section.date ?? null) !== (expectedExperience.period ?? null)) blockingIssues.push(`Les dates de l’expérience ${expectedExperience.title} ont été modifiées.`);
      const ownedClaimIds = new Set([...expectedExperience.claims, ...expectedExperience.achievements].map((claim) => claim.id));
      const attributedClaimIds = [...section.candidateClaimIds, ...section.lines.flatMap((line) => line.candidateClaimIds)];
      if (attributedClaimIds.some((claimId) => !ownedClaimIds.has(claimId))) blockingIssues.push(`Un fait d’une autre expérience est attribué à ${expectedExperience.title}.`);
    }
    if (section.included && !section.lines.length) blockingIssues.push(`La section ${section.title} est vide.`);
    for (const claimId of section.candidateClaimIds) if (!confirmed.has(claimId)) blockingIssues.push(`Claim non confirmé dans ${section.title}.`);
    for (const line of section.lines) {
      if (!line.candidateClaimIds.length) blockingIssues.push(`Phrase sans claim dans ${section.title}.`);
      for (const claimId of line.candidateClaimIds) if (!confirmed.has(claimId)) blockingIssues.push(`Phrase non couverte dans ${section.title}.`);
      const lineClaims = line.candidateClaimIds.map((claimId) => claimById.get(claimId)).filter((claim): claim is CandidateClaim => Boolean(claim));
      if (lineClaims.length && !validateCvSuggestionEdit(line.text, lineClaims)) blockingIssues.push(`La formulation introduit un élément absent des claims dans ${section.title}.`);
      if (plan && line.targetRequirementIds.some((requirementId) => !plan.target.requirementIds.includes(requirementId))) blockingIssues.push(`Exigence cible inconnue dans ${section.title}.`);
      const sourceText = lineClaims.map((claim) => claim.value).join(" ");
      const sourceNumbers = new Set(sourceText.match(/\b\d+(?:[.,]\d+)?\b/g) ?? []);
      const lineNumbers = line.text.match(/\b\d+(?:[.,]\d+)?\b/g) ?? [];
      if (lineNumbers.some((value) => !sourceNumbers.has(value))) blockingIssues.push(`Chiffre sans claim correspondant dans ${section.title}.`);
    }
  }
  if (plan) {
    const experienceById = new Map(confirmedExperiences.map((experience) => [experience.id, experience]));
    for (const experience of plan.experiences) {
      const owner = experienceById.get(experience.experienceId);
      if (!owner) blockingIssues.push("Le CvPlan référence une expérience absente ou non confirmée.");
      const ownedClaimIds = new Set(owner ? [...owner.claims, ...owner.achievements].map((claim) => claim.id) : []);
      if (experience.selectedClaimIds.some((claimId) => !confirmed.has(claimId) || !ownedClaimIds.has(claimId))) blockingIssues.push("Le CvPlan attribue un fait à la mauvaise expérience.");
    }
  }
  if (!document.sections.some((section) => section.included)) blockingIssues.push("Le document ne contient aucune section active.");
  return { status: blockingIssues.length ? "fail" as const : "pass" as const, blockingIssues: [...new Set(blockingIssues)] };
}

export function buildCvIntegrityReport(workspace: CvWorkspace, variant: CvVariant, profile: CandidateProfile, runtimeValidation: { layoutChecked: boolean; format?: "pdf" | "docx" | "text" } = { layoutChecked: false, format: "pdf" }): CvIntegrityReport {
  const integrity = validateCvIntegrity(variant.document, profile, variant.plan);
  const gates: CvIntegrityReport["gates"] = [];
  const addGate = (id: CvIntegrityReport["gates"][number]["id"], issues: string[]) => gates.push({ id, status: issues.length ? "fail" : "pass", blocking: true, issues: [...new Set(issues)] });

  addGate("integrity", integrity.blockingIssues);
  const visibleContactValues = [variant.document.contact.email, variant.document.contact.phone, variant.document.contact.location, ...variant.document.contact.links.map((link) => link.url)].filter(Boolean);
  const contactIssues = [
    ...(!variant.document.contact.confirmed && visibleContactValues.length ? ["Des coordonnées sont visibles sans confirmation explicite."] : []),
    ...(!variant.document.contact.confirmed ? ["Les coordonnées du CV n’ont pas été choisies et confirmées."] : []),
    ...(!variant.document.contact.email && !variant.document.contact.phone ? ["Une adresse e-mail ou un téléphone confirmé est requis avant export."] : []),
    ...(!variant.document.displayName.trim() || variant.document.displayName === "Profil candidat" ? ["Le nom affiché doit être choisi avant export."] : [])
  ];
  addGate("contacts", contactIssues);

  const chronologyIssues: string[] = [];
  for (const section of variant.document.sections.filter((item) => item.included && item.date)) {
    const years = section.date?.match(/\b(?:19|20)\d{2}\b/g)?.map(Number) ?? [];
    if (years.length >= 2 && years[0] > years.at(-1)!) chronologyIssues.push(`Chronologie incohérente dans ${section.title}.`);
    if (years.some((year) => year > new Date().getUTCFullYear() + 1)) chronologyIssues.push(`Date future incohérente dans ${section.title}.`);
  }
  addGate("chronology", chronologyIssues);

  const confirmedIds = new Set(confirmedCandidateClaims(profile).map((claim) => claim.id));
  const targetRequirementIds = new Set(variant.target.requirements.map((requirement) => requirement.id));
  const targetingIssues = !variant.plan
    ? ["Aucun CvPlan traçable n’est associé à cette variante."]
    : [
      ...(variant.plan.target.id.length === 0 || variant.plan.experiences.some((experience) => !experience.selectionReason.trim()) ? ["La sélection ciblée ne possède pas de justification complète."] : []),
      ...([...targetRequirementIds].some((id) => !variant.plan!.target.requirementIds.includes(id)) || variant.plan.target.requirementIds.some((id) => !targetRequirementIds.has(id)) ? ["Le CvPlan ne reprend pas exactement les exigences de la cible."] : []),
      ...(variant.plan.experiences.some((experience) => experience.targetRequirementIds.some((id) => !targetRequirementIds.has(id))) || variant.plan.summary.targetRequirementIds.some((id) => !targetRequirementIds.has(id)) ? ["Le CvPlan référence une exigence cible inconnue."] : []),
      ...(variant.plan.experiences.some((experience) => experience.selectedClaimIds.some((id) => !confirmedIds.has(id))) || variant.plan.skills.selectedClaimIds.some((id) => !confirmedIds.has(id)) ? ["Le CvPlan sélectionne un claim non confirmé."] : []),
      ...(new Set(variant.plan.experiences.map((experience) => experience.priority)).size !== variant.plan.experiences.length ? ["Deux expériences possèdent la même priorité dans le CvPlan."] : [])
    ];
  addGate("targeting", targetingIssues);

  const visibleLines = [normalizedLine(variant.document.headline), ...variant.document.sections.filter((section) => section.included).flatMap((section) => section.lines.map((line) => normalizedLine(line.text)))];
  const duplicates = visibleLines.filter((line, index) => line && visibleLines.indexOf(line) !== index);
  const repeatedClaimsInSemanticSections = variant.document.sections
    .filter((section) => section.included && ["skills", "tools", "languages"].includes(section.type))
    .flatMap((section) => section.lines.flatMap((line) => line.candidateClaimIds))
    .filter((claimId, index, values) => values.indexOf(claimId) !== index);
  addGate("redundancy", [
    ...(duplicates.length ? ["Une même formulation est répétée dans plusieurs blocs."] : []),
    ...(repeatedClaimsInSemanticSections.length ? ["Une même compétence, langue ou un même outil est répétée inutilement."] : [])
  ]);

  const proseLines = [variant.document.headline, ...variant.document.sections.filter((section) => section.included && !["skills", "tools", "languages"].includes(section.type)).flatMap((section) => [section.title, ...section.lines.map((line) => line.text)])];
  const englishMarkers = /\b(?:the|and|with|from|for|managed|led|developed|delivered|built|improved|responsibilities|skills|education|stakeholders|customers|roadmap)\b/giu;
  const frenchMarkers = /\b(?:avec|pour|dans|depuis|pilotage|coordination|gestion|compétences|expérience|formation|équipe|clients|utilisateurs)\b/giu;
  const localeIssues = variant.document.locale === "fr-FR"
    ? proseLines.some((line) => (line.match(englishMarkers) ?? []).length >= 2) ? ["Un mélange français/anglais non déclaré a été détecté."] : []
    : proseLines.some((line) => (line.match(frenchMarkers) ?? []).length >= 2) ? ["Un mélange anglais/français non déclaré a été détecté."] : [];
  addGate("language", localeIssues);

  const layoutPlan = planCvLayout(variant.document);
  addGate("layout", [
    ...(!runtimeValidation.layoutChecked ? ["La hauteur rendue et les débordements n’ont pas été contrôlés pour cette version."] : []),
    ...(layoutPlan.overflow ? layoutPlan.warnings : []),
    ...(layoutPlan.orphanHeading ? ["Un titre de section est isolé en bas de page."] : []),
    ...(layoutPlan.minimumFontSizePt < 9 ? ["La taille de police minimale passe sous 9 pt."] : [])
  ]);
  const format = runtimeValidation.format ?? "pdf";
  const pdfCertifiedThemes = new Set(["essential", "editorial", "modern", "classic", "timeline"]);
  const docxCertifiedThemes = new Set(["essential", "editorial", "modern", "classic", "timeline"]);
  const extractionOrderCertified = format === "text" || (format === "pdf" ? pdfCertifiedThemes : docxCertifiedThemes).has(variant.document.page.theme);
  addGate("pdf", extractionOrderCertified ? [] : [`L’ordre d’extraction du modèle ${variant.document.page.theme} n’est pas certifié pour l’export ${format.toUpperCase()}.`]);

  const publicText = cvDocumentToText(variant.document);
  addGate("metadata", /\bclaim(?:[_-][a-z0-9_-]+)?\b|\b(?:prompt|integrity_status|candidate_profile_id|used_claim_ids|target_id|missing_evidence)\b/i.test(publicText) ? ["Une métadonnée interne apparaît dans le contenu public."] : []);
  const normalizedPublicText = normalizedLine(publicText);
  const missingVisibleValues = [variant.document.displayName, variant.document.headline, variant.document.contact.email, variant.document.contact.phone, variant.document.contact.location, ...variant.document.contact.links.flatMap((link) => [link.label, link.url]), ...variant.document.sections.filter((section) => section.included).flatMap((section) => [section.title, section.subtitle, section.date, ...section.lines.map((line) => line.text)])]
    .filter((value): value is string => Boolean(value))
    .filter((value) => !normalizedPublicText.includes(normalizedLine(value)));
  addGate("parity", missingVisibleValues.length ? ["Le contenu sérialisé ne possède pas tous les champs visibles du document."] : []);

  const blockingIssues = gates.filter((gate) => gate.status === "fail" && gate.blocking).flatMap((gate) => gate.issues);
  return CvIntegrityReportSchema.parse({
    id: stableId("cvintegrity", workspace.id, variant.id, String(profile.version), usedCandidateClaimIds(variant.document, variant.plan).join("|")),
    artifactType: "cv_integrity_report",
    candidateProfileId: profile.id,
    candidateProfileVersion: profile.version,
    cvWorkspaceId: workspace.id,
    variantId: variant.id,
    targetId: variant.plan?.target.id ?? stableId("targetspec", workspace.id, variant.target.label),
    usedClaimIds: usedCandidateClaimIds(variant.document, variant.plan),
    integrityStatus: blockingIssues.length ? "fail" : "pass",
    gates,
    blockingIssues,
    warnings: variant.assessment.warnings,
    checkedAt: now()
  });
}

function confirmedCandidateClaims(profile: CandidateProfile) {
  const claims = [
    ...profile.confirmedSkills,
    ...profile.tools,
    ...profile.languages,
    ...profile.attestedClaims,
    ...profile.experiences.flatMap((experience) => [...experience.claims, ...experience.achievements])
  ].filter((claim) => claim.status === "confirmed");
  return [...new Map(claims.map((claim) => [claim.id, claim])).values()];
}
