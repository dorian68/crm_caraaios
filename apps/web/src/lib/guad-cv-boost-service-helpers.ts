import { createHash } from "node:crypto";

import type { CandidateClaim, CandidateProfile, CvGeneratedBlock, CvPlan, CvTarget } from "@/lib/guad-employment-contracts";

export function now() {
  return new Date().toISOString();
}

export function stableId(prefix: string, ...parts: string[]) {
  return `${prefix}_${createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 20)}`;
}

export function firstRoleClaim(profile: CandidateProfile, claims: CandidateClaim[]) {
  const preferredRole = profile.preferences.targetRoles[0]?.toLocaleLowerCase("fr");
  return claims.find((claim) => claim.type === "role" && claim.value.toLocaleLowerCase("fr") === preferredRole)
    ?? claims.find((claim) => claim.type === "role")
    ?? null;
}

export function conciseExperienceTitle(value: string) {
  const title = value.trim();
  return title.length >= 3 && title.length <= 72 && !/[.!?]/.test(title)
    ? title
    : "Expérience professionnelle";
}

export function manualRequirementCategory(value: string): CvTarget["requirements"][number]["category"] {
  const normalized = value.toLocaleLowerCase("fr");
  if (/anglais|espagnol|créole|langue|bilingue/.test(normalized)) return "language";
  if (/dipl[oô]me|bac\s*[+]?\s*\d|certification|formation/.test(normalized)) return "qualification";
  if (/ans? d.expérience|expérience requise|ancienneté/.test(normalized)) return "experience";
  if (/logiciel|outil|crm|excel|figma|adobe|office|salesforce/.test(normalized)) return "tool";
  if (/maîtrise|compétence|capacité|savoir-faire|connaissance/.test(normalized)) return "skill";
  if (/mission|piloter|coordonner|gérer|développer|concevoir|produire|animer/.test(normalized)) return "mission";
  return "other";
}

export function targetMode(target: CvTarget): CvPlan["target"]["mode"] {
  if (target.type === "active_offer") return "active_offer";
  if (target.type === "spontaneous_company") return "spontaneous_application";
  return "general";
}

export function claimTargetMatches(claim: CandidateClaim, target: CvTarget) {
  const claimTokens = new Set(materialTokens(`${claim.label} ${claim.value}`));
  return target.requirements.map((requirement) => {
    const tokens = materialTokens(requirement.label);
    const overlap = tokens.filter((token) => claimTokens.has(token)).length;
    const score = tokens.length ? overlap / tokens.length : 0;
    const qualified = tokens.length === 1 ? overlap === 1 : overlap >= 2 || score >= 0.75;
    return { id: requirement.id, score, qualified };
  }).filter((match) => match.qualified).map(({ id, score }) => ({ id, score })).sort((left, right) => right.score - left.score);
}

export function missingEvidenceQuestions(claim: CandidateClaim): CvGeneratedBlock["missingEvidence"] {
  const questions: CvGeneratedBlock["missingEvidence"] = [];
  if (!/produit|projet|service|application|plateforme|site|campagne|processus|parcours|outil|système|dispositif|flux|modèle|formation|interface|portefeuille|chantier|programme|accueil|demande/iu.test(claim.value)) questions.push({ question: "Quel produit, service, parcours ou problème précis était concerné ?", expectedType: "object" });
  if (!/entreprise|secteur|client|équipe|utilisateur|guadeloupe|international|interne|externe/iu.test(claim.value)) questions.push({ question: "Dans quel contexte métier ou organisationnel cette action a-t-elle été menée ?", expectedType: "context" });
  if (!/\b\d+(?:[.,]\d+)?\b|équipe|utilisateur|client|site|périmètre/iu.test(claim.value)) questions.push({ question: "Quel était le périmètre : produit, utilisateurs, équipe ou entités concernés ?", expectedType: "scope" });
  if (!/avec|via|grâce|mobilis|méthod|atelier|agile|scrum|kanban|analyse|prototype|test|entretien/iu.test(claim.value)) questions.push({ question: "Quelle méthode, quels outils ou quelles étapes avez-vous réellement utilisés ?", expectedType: "method" });
  if (!/résultat|amélior|rédu|augment|livr|adopt|déploi|déploy|mise? en production|stabilis/iu.test(claim.value)) questions.push({ question: "Quel résultat ou changement observable a suivi cette action ?", expectedType: "outcome" });
  return questions;
}

export function normalizedLine(value: string) {
  return value.trim().toLocaleLowerCase("fr").replace(/\s+/g, " ");
}

export function materialTokens(value: string) {
  const stopWords = new Set(["avec", "dans", "pour", "plus", "cette", "votre", "vous", "nous", "des", "les", "une", "un", "aux", "par", "sur", "est", "sont", "et", "ou", "de", "du", "la", "le", "à", "en"]);
  return value.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{Diacritic}/gu, "").match(/[a-z0-9]+/g)?.filter((token) => token.length >= 3 && !stopWords.has(token)) ?? [];
}

export function validateCvSuggestionEdit(text: string, claims: CandidateClaim[]) {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length > 2_000 || /<\/?[a-z][^>]*>/iu.test(cleaned)) return false;
  const source = claims.map((claim) => `${claim.label} ${claim.value}`).join(" ");
  const sourceNumbers = new Set(source.match(/\b\d+(?:[.,]\d+)?\b/g) ?? []);
  const cleanedNumbers = cleaned.match(/\b\d+(?:[.,]\d+)?\b/g);
  const validatedNumbers = cleanedNumbers ?? [];
  if (validatedNumbers.some((value) => !sourceNumbers.has(value))) return false;
  const allowedTokens = new Set([...materialTokens(source), "pilotage", "coordination", "projet", "projets", "numerique", "digital", "experience", "competences", "gestion"]);
  return materialTokens(cleaned).every((token) => allowedTokens.has(token));
}
