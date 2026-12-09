import "server-only";

import { createHash, randomUUID } from "node:crypto";
import {
  CvAssessmentSchema,
  CvDocumentSchema,
  CvExportSchema,
  CvGeneratedBlockSchema,
  CvPlanSchema,
  CvSuggestionSchema,
  CvTargetSchema,
  CvVariantSchema,
  CvWorkspaceSchema,
  type CvVariant,
  type CvWorkspace,
  type CandidateClaim,
  type CandidateProfile,
  type CvDocument,
  type CvExport,
  type CvGeneratedBlock,
  type CvPlan,
  type CvSuggestion,
  type CvTarget,
  type MatchResult
} from "@/lib/guad-employment-contracts";
import type { EmploymentContext } from "@/lib/guad-employment-auth";
import { isActiveRecruitmentClaim } from "@/lib/guad-employment-service";
import {
  claimTargetMatches,
  conciseExperienceTitle,
  firstRoleClaim,
  manualRequirementCategory,
  materialTokens,
  missingEvidenceQuestions,
  now,
  stableId,
  targetMode,
  validateCvSuggestionEdit
} from "@/lib/guad-cv-boost-service-helpers";
import { buildCvIntegrityReport, validateCvIntegrity } from "@/lib/guad-cv-boost-service-integrity";
export {
  buildCvIntegrityReport,
  cvDocumentToText,
  usedCandidateClaimIds,
  validateCvIntegrity
} from "@/lib/guad-cv-boost-service-integrity";

export { validateCvSuggestionEdit };

export const CV_BOOST_RULE_VERSION = "cv-boost-rules-v1";
export const CV_BOOST_SCHEMA_VERSION = "cv-boost-workspace-v1";

const DAY_MS = 24 * 60 * 60 * 1_000;

export function confirmedCandidateClaims(profile: CandidateProfile) {
  const claims = [
    ...profile.confirmedSkills,
    ...profile.tools,
    ...profile.languages,
    ...profile.attestedClaims,
    ...profile.experiences.flatMap((experience) => [...experience.claims, ...experience.achievements])
  ].filter((claim) => claim.status === "confirmed");
  return [...new Map(claims.map((claim) => [claim.id, claim])).values()];
}

export function cvTargetFromResult(profile: CandidateProfile, result: MatchResult | null): CvTarget {
  const role = profile.preferences.targetRoles[0] ?? profile.roleHypotheses[0]?.label ?? null;
  if (!result) {
    return CvTargetSchema.parse({
      type: role ? "role" : "none",
      label: role ?? "Aucune cible choisie",
      roleLabel: role,
      companyId: null,
      companyName: null,
      offerId: null,
      matchResultId: null,
      activityStatus: "unknown",
      opportunityStatement: role ? "CV ciblé sur un rôle, sans entreprise associée." : "Choisissez un rôle, une offre ou une entreprise pour cibler cette variante.",
      observedAt: null,
      evidenceClaimIds: [],
      unknowns: role ? ["Entreprise et besoin actuel non renseignés."] : ["Cible non renseignée."],
      sourceType: "role"
    });
  }

  const activeOffer = result.evidence.find((claim) => isActiveRecruitmentClaim(claim, result.generatedAt));
  const identityAmbiguous = result.abstained && (result.abstentionReason?.toLocaleLowerCase("fr").includes("identit") || result.scores.identityConfidence < 80);
  const documentedCapability = result.evidence.some((claim) => ["capability", "service"].includes(claim.claimType) && claim.status === "verified" && claim.identityConfidence >= 0.8 && claim.claimConfidence >= 0.55);
  if (!identityAmbiguous && !activeOffer && !documentedCapability) {
    return CvTargetSchema.parse({
      type: role ? "role" : "none",
      label: role ?? "Aucune cible choisie",
      roleLabel: role,
      companyId: null,
      companyName: null,
      offerId: null,
      matchResultId: null,
      activityStatus: "unknown",
      opportunityStatement: "Données entreprise insuffisantes : ciblage conservé sur le rôle uniquement.",
      observedAt: null,
      evidenceClaimIds: [],
      unknowns: [...new Set(["L’activité réelle de l’entreprise cible n’est pas suffisamment documentée.", ...result.unknowns])],
      sourceType: "role"
    });
  }
  const type = identityAmbiguous ? "unknown_company" : activeOffer ? "active_offer" : result.scenario === "spontaneous_application" ? "spontaneous_company" : "spontaneous_company";
  const observedAt = result.evidence.map((claim) => claim.observedAt).sort().at(-1) ?? result.generatedAt;
  return CvTargetSchema.parse({
    type,
    label: role ? `${role} · ${result.companyName}` : result.companyName,
    roleLabel: role,
    companyId: result.companyId,
    companyName: result.companyName,
    offerId: activeOffer?.sourceId ?? null,
    matchResultId: result.id,
    activityStatus: identityAmbiguous ? "ambiguous" : result.activityStatus === "historical_only" ? "historical" : result.activityStatus === "activity_corroborated" ? "confirmed" : result.activityStatus === "administratively_active" ? "observed" : "unknown",
    opportunityStatement: identityAmbiguous
      ? "Identité entreprise ambiguë : le ciblage entreprise est suspendu."
      : activeOffer
        ? "Offre active vérifiée et rattachée à cette entreprise."
        : "Aucune offre active vérifiée · candidature spontanée.",
    observedAt,
    evidenceClaimIds: result.evidenceClaimIds,
    unknowns: [...new Set(result.unknowns)],
    sourceType: activeOffer ? "guad_verified_offer" : "guad_company_evidence"
  });
}

export function cvTargetFromManualJob(profile: CandidateProfile, input: { roleLabel: string; companyName?: string | null; sourceUrl?: string | null; sourceText: string }): CvTarget {
  const sourceText = input.sourceText.trim();
  if (sourceText.length < 20) throw new Error("JOB_DESCRIPTION_TOO_SHORT");
  const claims = confirmedCandidateClaims(profile);
  const candidates = sourceText
    .split(/\r?\n|[•▪◦]\s*|(?<=[.!?])\s+/u)
    .map((value) => value.replace(/^[-–—*]\s*/, "").trim())
    .filter((value) => value.length >= 12 && value.length <= 500);
  const unique = [...new Map((candidates.length ? candidates : [sourceText.slice(0, 500)]).map((value) => [value.toLocaleLowerCase("fr"), value])).values()].slice(0, 40);
  const requirements = unique.map((label) => {
    const tokens = new Set(materialTokens(label));
    const matches = claims.map((claim) => {
      const claimTokens = new Set(materialTokens(`${claim.label} ${claim.value}`));
      const overlap = [...tokens].filter((token) => claimTokens.has(token)).length;
      return { claim, overlap, ratio: tokens.size ? overlap / tokens.size : 0 };
    }).filter((item) => item.overlap > 0).sort((left, right) => right.ratio - left.ratio || right.overlap - left.overlap);
    const supporting = matches.filter((item) => item.ratio >= 0.2 || item.overlap >= 2).slice(0, 8).map((item) => item.claim.id);
    const best = matches[0];
    const coverage = best && (best.ratio >= 0.5 || best.overlap >= 3) ? "documented" as const : best && (best.ratio >= 0.2 || best.overlap >= 1) ? "partial" as const : "missing" as const;
    return { id: stableId("cvrequirement", profile.id, label), label, category: manualRequirementCategory(label), coverage, candidateClaimIds: supporting };
  });
  const companyName = input.companyName?.trim() || null;
  const roleLabel = input.roleLabel.trim() || profile.preferences.targetRoles[0] || "Poste ciblé";
  return CvTargetSchema.parse({
    type: "active_offer",
    label: companyName ? `${roleLabel} · ${companyName}` : roleLabel,
    roleLabel,
    companyId: null,
    companyName,
    offerId: null,
    matchResultId: null,
    activityStatus: "observed",
    opportunityStatement: "Annonce fournie par l’utilisateur · contenu non vérifié par GUAD.",
    observedAt: now(),
    evidenceClaimIds: [],
    unknowns: ["L’identité de l’entreprise et l’état de l’offre ne sont pas vérifiés par GUAD."],
    sourceType: "user_job_description",
    sourceUrl: input.sourceUrl?.trim() || null,
    sourceText,
    requirements
  });
}

export function buildCvPlan(profile: CandidateProfile, target: CvTarget): CvPlan {
  const timestamp = now();
  const claims = confirmedCandidateClaims(profile);
  const roleClaim = firstRoleClaim(profile, claims);
  const roleTokens = new Set(materialTokens(target.roleLabel ?? target.label));
  const seenValues = new Set<string>();
  const scoreClaim = (claim: CandidateClaim, experiencePriority = 0) => {
    const targetMatches = claimTargetMatches(claim, target);
    const claimTokens = materialTokens(`${claim.label} ${claim.value}`);
    const roleOverlap = claimTokens.filter((token) => roleTokens.has(token)).length / Math.max(1, roleTokens.size);
    const relevance = Math.min(1, Math.max(targetMatches[0]?.score ?? 0, roleOverlap));
    const proof = claim.confidence;
    const recency = Math.max(0.2, 1 - experiencePriority * 0.18);
    const responsibility = claim.type === "achievement" ? 1 : /pilot|coord|respons|dirig|anim|condui/iu.test(claim.value) ? 0.8 : 0.45;
    const differentiating = claim.type === "achievement" || /\b\d+(?:[.,]\d+)?\b/u.test(claim.value) ? 0.9 : 0.45;
    const key = claim.value.trim().toLocaleLowerCase("fr");
    const redundancyPenalty = seenValues.has(key) ? 0.35 : 0;
    seenValues.add(key);
    return { claim, targetMatches, score: 0.35 * relevance + 0.25 * proof + 0.15 * recency + 0.15 * responsibility + 0.1 * differentiating - redundancyPenalty };
  };

  const rankedExperiences = profile.experiences
    .filter((experience) => experience.status === "confirmed")
    .map((experience, index) => {
      const ranked = [...experience.claims, ...experience.achievements]
        .filter((claim) => claim.status === "confirmed")
        .map((claim) => scoreClaim(claim, index))
        .sort((left, right) => right.score - left.score);
      const relevant = ranked.filter((item) => item.targetMatches.length > 0);
      const budget = index === 0 ? 4 : 3;
      const selected = target.requirements.length && relevant.length ? relevant.slice(0, budget) : target.requirements.length ? ranked.slice(0, 1) : ranked.slice(0, budget);
      const fallback = selected.length ? selected : ranked.slice(0, 1);
      const requirementIds = [...new Set(fallback.flatMap((item) => item.targetMatches.map((match) => match.id)))];
      return {
        experienceId: experience.id,
        selectedClaimIds: fallback.map((item) => item.claim.id),
        targetRequirementIds: requirementIds,
        bulletBudget: budget,
        originalPriority: index + 1,
        rankingScore: fallback[0]?.score ?? 0,
        selectionReason: requirementIds.length ? "Faits confirmés rapprochés des exigences explicites de la cible." : index === 0 ? "Expérience confirmée la plus récente." : "Expérience confirmée conservée comme preuve complémentaire."
      };
    })
    .filter((experience) => experience.selectedClaimIds.length > 0)
    .sort((left, right) => right.targetRequirementIds.length - left.targetRequirementIds.length || right.rankingScore - left.rankingScore || left.originalPriority - right.originalPriority)
    .slice(0, target.requirements.length ? 3 : 4);
  const experiencePlans = rankedExperiences.map((experience, index) => ({
    experienceId: experience.experienceId,
    selectedClaimIds: experience.selectedClaimIds,
    targetRequirementIds: experience.targetRequirementIds,
    bulletBudget: experience.bulletBudget,
    priority: index + 1,
    selectionReason: experience.selectionReason
  }));

  const rankedSkills = claims
    .filter((claim) => ["skill", "tool", "language", "qualification"].includes(claim.type))
    .map((claim) => scoreClaim(claim))
    .sort((left, right) => right.score - left.score);
  const relevantSkills = rankedSkills.filter((item) => item.targetMatches.length > 0);
  const selectedSkills = (target.requirements.length && relevantSkills.length ? relevantSkills : rankedSkills).slice(0, target.requirements.length ? 8 : 10).map((item) => item.claim);
  const summaryClaims = [...new Map([roleClaim, ...selectedSkills.slice(0, 3)].filter((claim): claim is CandidateClaim => Boolean(claim)).map((claim) => [claim.id, claim])).values()].slice(0, 4);
  const selectedIds = new Set([...experiencePlans.flatMap((experience) => experience.selectedClaimIds), ...selectedSkills.map((claim) => claim.id), ...summaryClaims.map((claim) => claim.id)]);
  const targetId = stableId("targetspec", profile.id, String(profile.version), target.type, target.label, target.requirements.map((item) => item.id).join("|"));
  return CvPlanSchema.parse({
    id: stableId("cvplan", profile.id, String(profile.version), targetId),
    schemaVersion: "cv-plan-v1",
    target: { id: targetId, role: target.roleLabel ?? profile.preferences.targetRoles[0] ?? "Parcours professionnel", mode: targetMode(target), companyId: target.companyId, requirementIds: target.requirements.map((requirement) => requirement.id), createdAt: timestamp },
    headline: { claimIds: roleClaim ? [roleClaim.id] : summaryClaims.slice(0, 1).map((claim) => claim.id), maxLines: 2, targetRequirementIds: [] },
    summary: { claimIds: summaryClaims.map((claim) => claim.id), maxLines: 4, targetRequirementIds: [...new Set(summaryClaims.flatMap((claim) => claimTargetMatches(claim, target).map((match) => match.id)))] },
    experiences: experiencePlans,
    skills: { selectedClaimIds: selectedSkills.map((claim) => claim.id), groups: [...new Set(selectedSkills.map((claim) => claim.type === "tool" ? "Outils" as const : claim.type === "language" ? "Langues" as const : claim.type === "qualification" ? "Qualifications" as const : "Compétences" as const))] },
    optionalSections: { interests: false, languages: selectedSkills.some((claim) => claim.type === "language"), projects: false },
    excludedClaimIds: claims.filter((claim) => !selectedIds.has(claim.id)).map((claim) => claim.id),
    createdAt: timestamp
  });
}

export function buildSupportedCvBlock(blockId: string, claim: CandidateClaim, targetRequirementIds: string[] = []): CvGeneratedBlock {
  if (claim.status !== "confirmed") throw new Error("UNCONFIRMED_CLAIM");
  return CvGeneratedBlockSchema.parse({ blockId, text: claim.value, candidateClaimIds: [claim.id], targetRequirementIds: [...new Set(targetRequirementIds)], status: "supported", missingEvidence: missingEvidenceQuestions(claim) });
}

export function buildMasterCvDocument(profile: CandidateProfile, plan?: CvPlan): CvDocument {
  if (profile.confirmationStatus !== "confirmed") throw new Error("PROFILE_NOT_CONFIRMED");
  const claims = confirmedCandidateClaims(profile);
  const roleClaim = firstRoleClaim(profile, claims);
  const plannedSkillIds = plan ? new Set(plan.skills.selectedClaimIds) : null;
  const skillClaims = claims.filter((claim) => claim.type === "skill" && (!plannedSkillIds || plannedSkillIds.has(claim.id)));
  const toolClaims = claims.filter((claim) => claim.type === "tool" && (!plannedSkillIds || plannedSkillIds.has(claim.id)));
  const languageClaims = claims.filter((claim) => claim.type === "language" && (!plannedSkillIds || plannedSkillIds.has(claim.id)) && (!plan || plan.optionalSections.languages));
  const qualificationClaims = claims.filter((claim) => claim.type === "qualification" && (!plannedSkillIds || plannedSkillIds.has(claim.id)));
  const plannedExperiences = new Map(plan?.experiences.map((experience) => [experience.experienceId, experience]) ?? []);
  const experienceSections = profile.experiences
    .map((experience, profileIndex) => ({ experience, profileIndex }))
    .filter(({ experience }) => experience.status === "confirmed" && (!plan || plannedExperiences.has(experience.id)))
    .map(({ experience, profileIndex }) => {
      const plannedExperience = plannedExperiences.get(experience.id);
      const experienceClaims = [...experience.claims, ...experience.achievements].filter((claim) => claim.status === "confirmed");
      const titleClaim = experienceClaims.find((claim) => claim.type === "experience") ?? experienceClaims[0] ?? roleClaim;
      const metadata = new Set([experience.title, experience.employer, experience.period].filter(Boolean).map((value) => value!.trim().toLocaleLowerCase("fr")));
      const selectedIds = plannedExperience?.selectedClaimIds;
      const targetRequirementIds = plannedExperience?.targetRequirementIds ?? [];
      const detailClaims = experienceClaims.filter((claim) => !metadata.has(claim.value.trim().toLocaleLowerCase("fr")) && (!selectedIds || selectedIds.includes(claim.id)));
      const sectionClaims = [...new Map([titleClaim, ...detailClaims].filter((claim): claim is CandidateClaim => Boolean(claim)).map((claim) => [claim.id, claim])).values()];
      return {
        id: `section-experience-${profileIndex + 1}`,
        type: "experience" as const,
        title: conciseExperienceTitle(experience.title || "Expérience professionnelle"),
        subtitle: experience.employer,
        date: experience.period,
        placement: "main" as const,
        included: true,
        order: plannedExperience?.priority ?? profileIndex + 1,
        candidateClaimIds: sectionClaims.map((claim) => claim.id),
        lines: detailClaims.length
          ? detailClaims.map((claim, lineIndex) => { const block = buildSupportedCvBlock(`${experience.id}-line-${lineIndex + 1}`, claim, targetRequirementIds); return { id: block.blockId, text: block.text, candidateClaimIds: block.candidateClaimIds, targetRequirementIds: block.targetRequirementIds, status: "supported" as const, missingEvidence: block.missingEvidence, emphasis: claim.type === "achievement" ? "strong" as const : "normal" as const }; })
          : titleClaim
            ? (() => { const block = buildSupportedCvBlock(`${experience.id}-line-1`, titleClaim, targetRequirementIds); return [{ id: block.blockId, text: block.text, candidateClaimIds: block.candidateClaimIds, targetRequirementIds: block.targetRequirementIds, status: "supported" as const, missingEvidence: block.missingEvidence, emphasis: "strong" as const }]; })()
            : []
      };
    })
    .filter((section) => section.lines.length > 0);

  const sections: CvDocument["sections"] = [];
  const summaryClaims = plan ? plan.summary.claimIds.map((claimId) => claims.find((claim) => claim.id === claimId)).filter((claim): claim is CandidateClaim => Boolean(claim)) : roleClaim ? [roleClaim] : [];
  const headlineClaims = plan ? plan.headline.claimIds.map((claimId) => claims.find((claim) => claim.id === claimId)).filter((claim): claim is CandidateClaim => Boolean(claim)) : roleClaim ? [roleClaim] : summaryClaims.slice(0, 1);
  if (summaryClaims.length) sections.push({ id: "section-summary", type: "summary", title: "Profil", subtitle: null, date: null, placement: "main", included: true, order: 0, candidateClaimIds: summaryClaims.map((claim) => claim.id), lines: [{ id: "summary-role", text: summaryClaims.map((claim) => claim.value).join(" · "), candidateClaimIds: summaryClaims.map((claim) => claim.id), targetRequirementIds: plan?.summary.targetRequirementIds ?? [], status: "supported", missingEvidence: [], emphasis: "strong" }] });
  sections.push(...experienceSections);
  if (qualificationClaims.length) sections.push({ id: "section-education", type: "education", title: "Formation & certifications", subtitle: null, date: null, placement: "main", included: true, order: sections.length + 1, candidateClaimIds: qualificationClaims.map((claim) => claim.id), lines: qualificationClaims.map((claim, index) => ({ id: `qualification-${index + 1}`, text: claim.value, candidateClaimIds: [claim.id], targetRequirementIds: [], status: "supported", missingEvidence: [], emphasis: index === 0 ? "strong" : "normal" })) });
  if (skillClaims.length) sections.push({ id: "section-skills", type: "skills", title: "Compétences", subtitle: null, date: null, placement: "sidebar", included: true, order: sections.length + 1, candidateClaimIds: skillClaims.map((claim) => claim.id), lines: skillClaims.map((claim, index) => ({ id: `skill-${index + 1}`, text: claim.value, candidateClaimIds: [claim.id], targetRequirementIds: [], status: "supported", missingEvidence: [], emphasis: "normal" })) });
  if (toolClaims.length) sections.push({ id: "section-tools", type: "tools", title: "Outils", subtitle: null, date: null, placement: "sidebar", included: true, order: sections.length + 1, candidateClaimIds: toolClaims.map((claim) => claim.id), lines: toolClaims.map((claim, index) => ({ id: `tool-${index + 1}`, text: claim.value, candidateClaimIds: [claim.id], targetRequirementIds: [], status: "supported", missingEvidence: [], emphasis: "normal" })) });
  if (languageClaims.length) sections.push({ id: "section-languages", type: "languages", title: "Langues", subtitle: null, date: null, placement: "sidebar", included: true, order: sections.length + 1, candidateClaimIds: languageClaims.map((claim) => claim.id), lines: languageClaims.map((claim, index) => ({ id: `language-${index + 1}`, text: claim.value, candidateClaimIds: [claim.id], targetRequirementIds: [], status: "supported", missingEvidence: [], emphasis: "normal" })) });

  if (!sections.length) throw new Error("INSUFFICIENT_CONFIRMED_CLAIMS");
  return CvDocumentSchema.parse({
    schemaVersion: "cv-document-v1",
    locale: "fr-FR",
    displayName: "Profil candidat",
    headline: headlineClaims[0]?.value ?? "Parcours professionnel",
    headlineClaimIds: headlineClaims.map((claim) => claim.id),
    contact: { email: null, phone: null, location: null, links: [], confirmed: false },
    sections,
    page: { format: "A4", theme: "essential", accent: "navy", fontScale: 1, density: "compact", showBranding: false }
  });
}

function candidateClaimsForTarget(profile: CandidateProfile, target: CvTarget, result: MatchResult | null) {
  const claims = confirmedCandidateClaims(profile);
  const manualClaimIds = new Set(target.requirements.filter((requirement) => requirement.coverage !== "missing").flatMap((requirement) => requirement.candidateClaimIds));
  if (manualClaimIds.size) {
    const prioritized = claims.filter((claim) => manualClaimIds.has(claim.id));
    if (prioritized.length) return prioritized;
  }
  if (!result) return claims;
  const matched = new Set(result.matchedSkills.map((value) => value.toLocaleLowerCase("fr")));
  const prioritized = claims.filter((claim) => matched.has(claim.label.toLocaleLowerCase("fr")) || matched.has(claim.value.toLocaleLowerCase("fr")));
  return prioritized.length ? prioritized : claims;
}

export function buildCvSuggestions(profile: CandidateProfile, document: CvDocument, target: CvTarget, result: MatchResult | null): CvSuggestion[] {
  const timestamp = now();
  const claims = confirmedCandidateClaims(profile);
  const roleClaim = firstRoleClaim(profile, claims) ?? claims[0];
  const prioritized = candidateClaimsForTarget(profile, target, result);
  const skillClaims = prioritized.filter((claim) => claim.type === "skill").slice(0, 4);
  const experienceClaims = claims.filter((claim) => claim.type === "experience" || claim.type === "achievement");
  const fallbackClaim = roleClaim ?? prioritized[0] ?? claims[0];
  if (!fallbackClaim) throw new Error("INSUFFICIENT_CONFIRMED_CLAIMS");
  const summary = document.sections.find((section) => section.type === "summary") ?? document.sections[0];
  const skills = document.sections.find((section) => section.type === "skills") ?? summary;
  const experience = document.sections.find((section) => section.type === "experience") ?? summary;
  const targetContext = target.companyName ? ` pour ${target.companyName}` : target.roleLabel ? ` pour le rôle ${target.roleLabel}` : " pour votre cible";
  const selectedSkills = skillClaims.length ? skillClaims : [fallbackClaim];
  const skillText = selectedSkills.map((claim) => claim.value).join(" · ");
  const positioningClaims = [...new Map([roleClaim, ...skillClaims.slice(0, 3), fallbackClaim].filter((item): item is CandidateClaim => Boolean(item)).map((item) => [item.id, item])).values()];
  const positioningText = positioningClaims.length > 1
    ? `${positioningClaims[0].value} — ${positioningClaims.slice(1).map((claim) => claim.value).join(" · ")}`
    : positioningClaims[0]?.value ?? fallbackClaim.value;
  const sourceVariantId = "pending-variant";
  const base = { tenantId: profile.tenantId, workspaceId: profile.workspaceId, userId: profile.userId, cvWorkspaceId: "pending-workspace", sourceVariantId, appliedVariantId: null, status: "open" as const, ruleVersion: CV_BOOST_RULE_VERSION, decidedAt: null, createdAt: timestamp };
  return [
    CvSuggestionSchema.parse({ ...base, id: stableId("cvsuggestion", profile.id, target.label, "target"), targetSectionId: summary.id, priority: 1, kind: "highlight", title: "Clarifier votre positionnement dès le début", problem: "Le rôle visé et vos points d’appui doivent être compris avant la première expérience.", before: summary.lines[0]?.text ?? "", proposed: positioningText, reason: `Cette formulation associe votre rôle et des compétences confirmées pour rendre la lecture plus directe${targetContext}.`, benefit: "Le lecteur comprend immédiatement votre direction professionnelle et vos points d’appui.", effort: "quick", candidateClaimIds: positioningClaims.map((claim) => claim.id), companyClaimIds: target.evidenceClaimIds.slice(0, 20), ruleId: "cv-target-role-first", applicable: target.activityStatus !== "ambiguous", requiresClarification: false, clarificationPrompt: null }),
    CvSuggestionSchema.parse({ ...base, id: stableId("cvsuggestion", profile.id, target.label, "skills"), targetSectionId: skills.id, priority: 2, kind: "reorder", title: "Faire remonter les compétences les plus pertinentes", problem: "Les compétences utiles à la cible ne sont pas encore prioritaires dans la lecture.", before: skills.lines.map((line) => line.text).join(" · "), proposed: skillText, reason: result?.matchedSkills.length ? `Ces compétences candidat sont confirmées et rapprochées de capacités documentées${targetContext}.` : "Ces compétences sont confirmées dans votre profil maître et cohérentes avec le rôle choisi.", benefit: "Les éléments utiles sont visibles sans ajouter de compétence.", effort: "quick", candidateClaimIds: selectedSkills.map((claim) => claim.id), companyClaimIds: target.evidenceClaimIds.slice(0, 20), ruleId: "cv-confirmed-skills-order", applicable: target.activityStatus !== "ambiguous", requiresClarification: false, clarificationPrompt: null }),
    CvSuggestionSchema.parse({ ...base, id: stableId("cvsuggestion", profile.id, target.label, "result"), targetSectionId: experience.id, priority: 3, kind: "clarification", title: "Préciser un résultat observable si vous en avez un", problem: "L’expérience décrit le travail réalisé, mais aucun résultat quantifié ou observable n’est confirmé.", before: experience.lines[0]?.text ?? fallbackClaim.value, proposed: experience.lines[0]?.text ?? fallbackClaim.value, reason: "Une précision concrète peut renforcer la phrase, mais GUAD ne crée jamais de chiffre ni de résultat à votre place.", benefit: "Une expérience plus précise, uniquement si vous pouvez la confirmer.", effort: "clarify", candidateClaimIds: (experienceClaims.length ? experienceClaims : [fallbackClaim]).slice(0, 10).map((claim) => claim.id), companyClaimIds: [], ruleId: "cv-observable-result-question", applicable: false, requiresClarification: true, clarificationPrompt: "Vous indiquez avoir coordonné ou automatisé un travail. Quel était le périmètre ou le résultat observable ?" })
  ];
}

function assessmentFor(document: CvDocument, profile: CandidateProfile, target: CvTarget, suggestions: CvSuggestion[], plan?: CvPlan | null) {
  const integrity = validateCvIntegrity(document, profile, plan);
  const decided = suggestions.filter((suggestion) => suggestion.status !== "open").length;
  const openSuggestions = suggestions.length - decided;
  const unresolvedClarifications = suggestions.filter((suggestion) => suggestion.requiresClarification && suggestion.status === "open").length;
  const status = integrity.status !== "pass" ? "to_verify" : decided === 0 ? "to_structure" : openSuggestions ? "improving" : !document.contact.confirmed ? "to_verify" : "ready_to_send";
  return CvAssessmentSchema.parse({
    id: `assessment_${randomUUID()}`,
    ruleVersion: CV_BOOST_RULE_VERSION,
    preparationStatus: status,
    integrityStatus: integrity.status,
    dimensions: { targeting: target.type === "none" ? 35 : target.activityStatus === "ambiguous" ? 30 : 76, evidenceStrength: target.evidenceClaimIds.length ? 74 : 48, clarity: 70, structure: 78, consistency: 84, usefulCompleteness: unresolvedClarifications ? 64 : 78, documentRobustness: 82, visualReadability: 82 },
    prioritySuggestionIds: suggestions.slice(0, 3).map((suggestion) => suggestion.id),
    blockingIssues: integrity.blockingIssues,
    warnings: [...(target.activityStatus === "ambiguous" ? ["L’identité de l’entreprise cible reste ambiguë : utilisez le ciblage par rôle."] : []), ...(target.type === "spontaneous_company" ? ["Aucune offre active vérifiée : conserver un langage de candidature spontanée."] : []), ...(!document.contact.confirmed ? ["Choisissez les coordonnées à afficher avant un envoi réel."] : [])],
    optionalAdvice: [...(unresolvedClarifications ? ["Vous pouvez continuer sans ajouter de métrique."] : []), ...(!document.contact.confirmed ? ["Les coordonnées ne participent jamais au ciblage."] : [])],
    assessedAt: now()
  });
}

export function applyCvSuggestionDecision(document: CvDocument, suggestion: CvSuggestion, action: "accept" | "modify" | "reject" | "ignore" | "continue_without_metric", claims: CandidateClaim[], modifiedText?: string) {
  if (suggestion.status !== "open") throw new Error("SUGGESTION_ALREADY_DECIDED");
  if ((action === "accept" || action === "modify") && !suggestion.applicable) throw new Error("SUGGESTION_NOT_APPLICABLE");
  const timestamp = now();
  if (action === "reject" || action === "ignore" || action === "continue_without_metric") {
    const status = action === "reject" ? "rejected" as const : "ignored" as const;
    return { document, suggestion: CvSuggestionSchema.parse({ ...suggestion, status, decidedAt: timestamp }), changed: false };
  }
  const text = action === "modify" ? modifiedText?.trim() ?? "" : suggestion.proposed;
  const supportingClaims = claims.filter((claim) => suggestion.candidateClaimIds.includes(claim.id) && claim.status === "confirmed");
  if (!supportingClaims.length || (action === "modify" && !validateCvSuggestionEdit(text, supportingClaims))) throw new Error("UNSUPPORTED_SUGGESTION_EDIT");
  const sections = document.sections.map((section) => {
    if (section.id !== suggestion.targetSectionId) return section;
    if (suggestion.kind === "reorder") {
      const rank = new Map(suggestion.candidateClaimIds.map((claimId, index) => [claimId, index]));
      const lines = [...section.lines].sort((left, right) => Math.min(...left.candidateClaimIds.map((claimId) => rank.get(claimId) ?? 999)) - Math.min(...right.candidateClaimIds.map((claimId) => rank.get(claimId) ?? 999)));
      return { ...section, lines };
    }
    if (suggestion.kind === "remove" || suggestion.kind === "highlight") return { ...section, included: false };
    const nextLine = { id: `${section.id}-revision-${createHash("sha256").update(text).digest("hex").slice(0, 10)}`, text, candidateClaimIds: suggestion.candidateClaimIds, targetRequirementIds: [], status: "supported" as const, missingEvidence: [], emphasis: "strong" as const };
    return { ...section, lines: section.lines.length ? [nextLine, ...section.lines.slice(1)] : [nextLine], candidateClaimIds: [...new Set([...section.candidateClaimIds, ...suggestion.candidateClaimIds])] };
  });
  const updatedDocument = CvDocumentSchema.parse({ ...document, headline: suggestion.kind === "highlight" ? text : document.headline, headlineClaimIds: suggestion.kind === "highlight" ? suggestion.candidateClaimIds : document.headlineClaimIds, sections });
  return { document: updatedDocument, suggestion: CvSuggestionSchema.parse({ ...suggestion, status: action === "modify" ? "modified" : "accepted", proposed: text, decidedAt: timestamp }), changed: true };
}

export function workspaceWithActiveVariant(workspace: CvWorkspace, variant: CvVariant) {
  return CvWorkspaceSchema.parse({ ...workspace, activeVariantId: variant.id, currentStep: variant.assessment.preparationStatus === "ready_to_send" ? "ready" : "cv", status: variant.assessment.preparationStatus === "ready_to_send" ? "export_ready" : "active", updatedAt: now() });
}

export function reconcileCvPlan(plan: CvPlan, document: CvDocument, profile: CandidateProfile): CvPlan {
  const confirmed = new Map(confirmedCandidateClaims(profile).map((claim) => [claim.id, claim]));
  const includedSections = document.sections.filter((section) => section.included);
  const summarySection = includedSections.find((section) => section.type === "summary");
  const summaryClaimIds = [...new Set(summarySection?.lines.flatMap((line) => line.candidateClaimIds).filter((claimId) => confirmed.has(claimId)) ?? [])];
  const documentHeadlineIds = document.headlineClaimIds.filter((claimId) => confirmed.has(claimId));
  const supportedHeadlineIds = documentHeadlineIds.length && validateCvSuggestionEdit(document.headline, documentHeadlineIds.map((claimId) => confirmed.get(claimId)!).filter(Boolean))
    ? documentHeadlineIds
    : plan.headline.claimIds.filter((claimId) => confirmed.has(claimId));
  const visibleClaimIds = new Set(includedSections.flatMap((section) => section.lines.flatMap((line) => line.candidateClaimIds)).filter((claimId) => confirmed.has(claimId)));
  const experienceOwners = new Map(profile.experiences.map((experience) => [experience.id, new Set([...experience.claims, ...experience.achievements].map((claim) => claim.id))]));
  const experiences = plan.experiences.map((experience) => ({
    ...experience,
    selectedClaimIds: [...visibleClaimIds].filter((claimId) => experienceOwners.get(experience.experienceId)?.has(claimId))
  })).filter((experience) => experience.selectedClaimIds.length > 0);
  const skillTypes = new Set<CandidateClaim["type"]>(["skill", "tool", "language", "qualification"]);
  const selectedSkillIds = [...visibleClaimIds].filter((claimId) => {
    const claim = confirmed.get(claimId);
    return claim ? skillTypes.has(claim.type) : false;
  });
  const retainedIds = new Set([...supportedHeadlineIds, ...summaryClaimIds, ...experiences.flatMap((experience) => experience.selectedClaimIds), ...selectedSkillIds]);
  return CvPlanSchema.parse({
    ...plan,
    headline: { ...plan.headline, claimIds: supportedHeadlineIds },
    summary: { ...plan.summary, claimIds: summaryClaimIds },
    experiences,
    skills: { ...plan.skills, selectedClaimIds: selectedSkillIds },
    excludedClaimIds: [...confirmed.keys()].filter((claimId) => !retainedIds.has(claimId))
  });
}

export function createCvBoostWorkspace(context: EmploymentContext, profile: CandidateProfile, input: { productSpecId?: string | null; matchRunId?: string | null; result?: MatchResult | null; manualTarget?: { roleLabel: string; companyName?: string | null; sourceUrl?: string | null; sourceText: string } | null }) {
  if (profile.confirmationStatus !== "confirmed") throw new Error("PROFILE_NOT_CONFIRMED");
  if (profile.tenantId !== context.tenantId || profile.workspaceId !== context.workspaceId || profile.userId !== context.userId) throw new Error("TENANT_SCOPE_VIOLATION");
  const timestamp = now();
  const target = input.manualTarget ? cvTargetFromManualJob(profile, input.manualTarget) : cvTargetFromResult(profile, input.result ?? null);
  const plan = buildCvPlan(profile, target);
  const document = buildMasterCvDocument(profile, plan);
  const workspaceId = `cvw_${randomUUID()}`;
  const variantId = `cvv_${randomUUID()}`;
  const rawSuggestions = buildCvSuggestions(profile, document, target, input.result ?? null);
  const suggestions = rawSuggestions.map((suggestion) => CvSuggestionSchema.parse({ ...suggestion, cvWorkspaceId: workspaceId, sourceVariantId: variantId }));
  const assessment = assessmentFor(document, profile, target, suggestions, plan);
  const variant = CvVariantSchema.parse({ id: variantId, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, cvWorkspaceId: workspaceId, lineageId: variantId, parentVariantId: null, rollbackOfVariantId: null, name: target.companyName ? `${target.roleLabel ?? "CV"} · ${target.companyName}` : target.roleLabel ?? "CV maître", version: 1, target, plan, document, assessment, suggestionDecisions: suggestions.map((suggestion) => ({ suggestionId: suggestion.id, status: suggestion.status, proposed: suggestion.proposed })), changeSummary: "Variante initiale créée depuis le profil maître confirmé via un CvPlan traçable.", approvalStatus: "draft", immutable: true, createdAt: timestamp, approvedAt: null });
  const workspace = CvWorkspaceSchema.parse({ id: workspaceId, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, candidateProfileId: profile.id, candidateProfileVersion: profile.version, productSpecId: input.productSpecId ?? null, matchRunId: input.matchRunId ?? null, matchResultId: input.result?.id ?? null, activeVariantId: variant.id, target, status: "active", currentStep: "cv", createdAt: timestamp, updatedAt: timestamp, retentionDeadline: new Date(Date.now() + 30 * DAY_MS).toISOString() });
  return { workspace, variant, suggestions };
}

export function createVariantRevision(input: { context: EmploymentContext; workspace: CvWorkspace; current: CvVariant; profile: CandidateProfile; document: CvDocument; suggestions: CvSuggestion[]; changeSummary: string; rollbackOfVariantId?: string | null; approvalStatus?: "draft" | "approved" }) {
  const { context, workspace, current } = input;
  if ([workspace.tenantId, current.tenantId].some((value) => value !== context.tenantId) || [workspace.workspaceId, current.workspaceId].some((value) => value !== context.workspaceId) || [workspace.userId, current.userId].some((value) => value !== context.userId)) throw new Error("TENANT_SCOPE_VIOLATION");
  if (input.profile.id !== workspace.candidateProfileId || input.profile.version !== workspace.candidateProfileVersion) throw new Error("VERSION_CONFLICT");
  const plan = current.plan ? reconcileCvPlan(current.plan, input.document, input.profile) : null;
  const assessment = assessmentFor(input.document, input.profile, workspace.target, input.suggestions, plan);
  if (input.approvalStatus === "approved" && assessment.integrityStatus !== "pass") throw new Error("INTEGRITY_FAILED");
  const createdAt = now();
  const variant = CvVariantSchema.parse({ ...current, id: `cvv_${randomUUID()}`, parentVariantId: current.id, rollbackOfVariantId: input.rollbackOfVariantId ?? null, version: current.version + 1, plan, document: input.document, assessment, suggestionDecisions: input.suggestions.map((suggestion) => ({ suggestionId: suggestion.id, status: suggestion.status, proposed: suggestion.proposed })), changeSummary: input.changeSummary, approvalStatus: input.approvalStatus ?? "draft", immutable: true, createdAt, approvedAt: input.approvalStatus === "approved" ? createdAt : null });
  return variant;
}

export function prepareCvExport(context: EmploymentContext, workspace: CvWorkspace, variant: CvVariant, profile: CandidateProfile, format: "pdf" | "docx" | "text", runtimeValidation: { layoutChecked: boolean }): CvExport {
  if (workspace.tenantId !== context.tenantId || workspace.workspaceId !== context.workspaceId || workspace.userId !== context.userId || variant.cvWorkspaceId !== workspace.id) throw new Error("TENANT_SCOPE_VIOLATION");
  if (profile.id !== workspace.candidateProfileId || profile.version !== workspace.candidateProfileVersion) throw new Error("VERSION_CONFLICT");
  if (variant.approvalStatus !== "approved") throw new Error("APPROVAL_REQUIRED");
  const report = buildCvIntegrityReport(workspace, variant, profile, { layoutChecked: format === "pdf" ? runtimeValidation.layoutChecked : true, format });
  if (variant.assessment.integrityStatus !== "pass" || report.integrityStatus !== "pass") throw new Error("INTEGRITY_FAILED");
  const timestamp = now();
  return CvExportSchema.parse({ id: `cvexport_${randomUUID()}`, artifactType: "cv_export", tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, cvWorkspaceId: workspace.id, variantId: variant.id, candidateProfileId: profile.id, candidateProfileVersion: profile.version, targetId: report.targetId, usedClaimIds: report.usedClaimIds, integrityReportId: report.id, format, delivery: format === "pdf" ? "browser_print" : "private_object", status: "prepared", integrityStatus: "pass", validation: { blockingIssues: [], warnings: report.warnings, textOrderChecked: true, paginationChecked: format !== "pdf" || runtimeValidation.layoutChecked }, storageRef: null, createdAt: timestamp, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() });
}
