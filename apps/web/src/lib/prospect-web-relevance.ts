import { createHash } from "node:crypto";
import { convert } from "html-to-text";
import type { WebEnrichmentCandidate, WebEnrichmentPerson } from "./prospect-web-enrichment-contract";

export type ContactPurpose = "commercial" | "general" | "press" | "recruitment" | "legal" | "vendor" | "personal" | "unknown";
export type ContactRelevance = { purpose: ContactPurpose; relevance: number; recommended: boolean; reason: string };
type ContactInput = Pick<WebEnrichmentCandidate, "field" | "value" | "excerpt" | "sourceUrl"> & { person?: WebEnrichmentPerson };
export type CompanyIdentity = { name: string; city: string | null; country: string; siren: string | null; website?: string | null };
const norm = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const containsPhrase = (text: string, phrase: string) => (` ${norm(text)} `).includes(` ${norm(phrase)} `);

/** Published does not mean suitable for prospecting: special-purpose channels stay visible but unselected. */
export function classifyContactPurpose(candidate: ContactInput): ContactRelevance {
  if (/ancien(?:ne)? (?:numero|telephone|adresse|email|courriel)|obsolete|ne plus utiliser|n utilisez plus|no longer (?:valid|in use)|outdated|old (?:number|email|address)|previous (?:number|email|address)/.test(norm(candidate.excerpt))) return { purpose: "unknown", relevance: 0, recommended: false, reason: "La source signale une coordonnée ancienne, obsolète ou à ne plus utiliser." };
  if (candidate.field === "website" || candidate.field === "address") return { purpose: "general", relevance: 75, recommended: true, reason: "Information d’identité publiée, à examiner avec sa source." };
  const local = norm(candidate.value.split("@")[0]);
  const context = norm(`${candidate.excerpt} ${candidate.person?.title ?? ""}`);
  const haystack = `${local} ${context}`;
  const special: Array<[ContactPurpose, RegExp, string]> = [
    ["vendor", /webdesign|webmaster|powered by|site (?:realise|concu)|conception (?:du site|web)|agence web|developpeur du site/, "Coordonnée d’un prestataire ou concepteur du site."],
    ["legal", /trademark|permission|copyright|dpo|privacy|donnees personnelles|rgpd|juridique|legal|contentieux|protection des donnees/, "Canal juridique, marques ou protection des données."],
    ["recruitment", /recrut|candidat|careers|jobs|talent acquisition|ressources humaines|human resources|emploi|postuler/, "Canal de recrutement ou de ressources humaines."],
    ["press", /(?:^| )(?:press|presse)(?: |$)|media relations|journalist|relations medias|communication externe/, "Canal presse ou médias."],
  ];
  for (const [purpose, pattern, reason] of special) if (pattern.test(haystack)) return { purpose, relevance: purpose === "vendor" ? 0 : 15, recommended: false, reason };
  if (/mozspaces|locations?|reservation|booking|customer support|assistance technique|support technique|service apres vente|s a v|(?:^| )fax(?: |$)|sinistre|no reply|noreply/.test(haystack)) return { purpose: "unknown", relevance: 25, recommended: false, reason: "Service spécialisé ; sa pertinence commerciale doit être vérifiée." };
  const targetRole = /direct(?:eur|rice|or)|president|gerant|founder|fondateur|ceo|cfo|daf|finance|financier|operations?|responsable|chief|head of/;
  if (/commercial|sales|business development|devis|demande de prix|partenariat|partnership|discuter (?:du|de votre) projet|parlons de votre projet/.test(haystack)) return { purpose: "commercial", relevance: 90, recommended: true, reason: "Canal explicitement destiné aux demandes commerciales ou aux projets." };
  if (candidate.field === "contact") {
    const relevant = targetRole.test(norm(candidate.person?.title ?? ""));
    return { purpose: "personal", relevance: relevant ? 85 : 45, recommended: relevant, reason: relevant ? "Personne et fonction publiées, pertinentes pour la découverte commerciale." : "Personne publiée ; responsabilité commerciale encore à préciser." };
  }
  if (targetRole.test(context) && !/contactez (?:votre|un)|recherche (?:un|une)|nous recrutons/.test(context)) return { purpose: "personal", relevance: 75, recommended: true, reason: "Coordonnée accompagnée d’une fonction publiée pertinente." };
  if (/^(contact|info|infos|bonjour|hello|accueil|office|standard|reception|secretariat)( |$)/.test(local) || /standard|accueil|switchboard|renseignements generaux|general (?:enquiries|inquiries)|contact general/.test(context)) return { purpose: "general", relevance: 65, recommended: true, reason: "Point d’entrée général de l’entreprise ; interlocuteur à identifier." };
  return { purpose: "unknown", relevance: 35, recommended: false, reason: "Coordonnée publiée dont l’usage et le destinataire restent à vérifier." };
}

/** Exact public identity evidence; a brand/group mention alone cannot identify a subsidiary. */
export function assessCompanyIdentity(text: string, company: CompanyIdentity): { matched: boolean; conflict: boolean; reason: string } {
  const identifiers = [...text.matchAll(/\bSIREN\s*(?:n[°o]?\s*)?[:=\-]?\s*((?:\d[\s.\-]*){9})(?!\d)/gi)].map(m => m[1].replace(/\D/g, ""));
  const establishments = [...text.matchAll(/\bSIRET\s*(?:n[°o]?\s*)?[:=\-]?\s*((?:\d[\s.\-]*){14})(?!\d)/gi)].map(m => m[1].replace(/\D/g, "").slice(0, 9));
  identifiers.push(...establishments);
  const hasTarget = Boolean(company.siren && identifiers.includes(company.siren));
  if (company.siren && identifiers.some(id => id !== company.siren) && !identifiers.includes(company.siren)) return { matched: false, conflict: true, reason: "La page déclare un SIREN différent ; marque, filiale ou homonyme à distinguer." };
  if (hasTarget) return { matched: true, conflict: false, reason: "Identifiant SIREN de l’entreprise retrouvé dans le document." };
  const countryAliases = [["canada", "ca"], ["united kingdom", "royaume uni", "uk", "great britain", "gb"], ["france", "fr", "guadeloupe"], ["united states", "etats unis", "usa", "us"], ["germany", "allemagne", "de"]];
  const wanted = countryAliases.find(aliases => aliases.includes(norm(company.country)));
  if (wanted && company.city && !wanted.some(alias => containsPhrase(text, `${company.city} ${alias}`))) {
    const other = countryAliases.find(aliases => aliases !== wanted && aliases.some(alias => containsPhrase(text, `${company.city} ${alias}`)));
    if (other) return { matched: false, conflict: true, reason: "La ville correspond mais le pays publié est différent ; homonyme à distinguer." };
  }
  const exactName = norm(company.name).length >= 5 && containsPhrase(text, company.name);
  const exactCity = Boolean(company.city && norm(company.city).length >= 3 && containsPhrase(text, company.city));
  return exactName && exactCity
    ? { matched: true, conflict: false, reason: "Nom complet et ville retrouvés, sans identifiant juridique contradictoire." }
    : { matched: false, conflict: false, reason: "Identité insuffisante : le nom seul ou une mention de groupe ne suffit pas." };
}

const rolePattern = /\b(?:direct(?:eur|rice)(?:\s+(?:g[eé]n[eé]ral(?:e)?|financi(?:er|[eè]re)|des?\s+op[eé]rations?|commercial(?:e)?|administrati(?:f|ve)|de\s+la\s+[\p{L}-]+))?|pr[eé]sident(?:e)?|g[eé]rant(?:e)?|co[- ]?fondateur|fondatrice|fondateur|responsable(?:\s+(?:des?\s+|du\s+|de\s+la\s+)?[\p{L}-]+){0,4}|chief\s+[\p{L} -]{3,45}|head\s+of\s+[\p{L} -]{3,35}|CFO|CEO|DAF|COO|Finance Director|Managing Director|Operations Manager)\b/iu;
function personName(value: string, companyNames: string[]) {
  const clean = value.trim().replace(/^(?:Mme?\.?|Monsieur|Madame|Dr\.?)\s+/i, "").replace(/[,:;|—–-]+$/, "").trim();
  const parts = clean.split(/\s+/);
  if (parts.length < 2 || parts.length > 5 || clean.length > 110) return null;
  if (!/^[A-ZÀ-ÖØ-Þ]/u.test(parts[0])) return null;
  if (!parts.every(p => /^(?:[A-ZÀ-ÖØ-Þ][\p{L}'’.-]*|de|du|des|le|la|van|von)$/u.test(p))) return null;
  if (/notre|equipe|contact|service|societe|entreprise|groupe|client|partenaire|direction|mentions|decouvrez|president|directeur|responsable|agence|studio|cabinet|company|ressources humaines|business development/i.test(norm(clean))) return null;
  if (companyNames.some(name => containsPhrase(name, clean) || containsPhrase(clean, name))) return null;
  return clean;
}

/** Extracts only literal name/title pairs in team/management contexts, never model-created people. */
export function extractTextPeople(htmlOrText: string, sourceUrl: string, companyNames: string[], collectedAt = new Date().toISOString()): WebEnrichmentCandidate[] {
  const text = /<[a-z][^>]*>/i.test(htmlOrText) ? convert(htmlOrText, { wordwrap: false, selectors: [{ selector: "script", format: "skip" }, { selector: "style", format: "skip" }, { selector: "a", options: { ignoreHref: true } }, ...["h1", "h2", "h3", "h4"].map(selector => ({ selector, options: { uppercase: false } }))] }) : htmlOrText;
  const lines = text.split(/\r?\n/).map(s => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const teamContext = /equipe|team|leadership|direction|gouvernance|management|qui-sommes|about|a-propos/i.test(sourceUrl) || /notre [eé]quipe|[eé]quipe dirigeante|leadership team|direction g[eé]n[eé]rale/i.test(text.slice(0, 5000));
  if (!teamContext || /temoignages|testimonials|nos-clients|references-clients|authors?\//i.test(sourceUrl)) return [];
  const result: WebEnrichmentCandidate[] = [], names = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; if (line.length > 230) continue;
    const role = line.match(rolePattern)?.[0]; let name: string | null = null, title = role ?? "", sourceLines = [line];
    if (role) {
      const at = line.indexOf(role), before = line.slice(0, at).replace(/[\s,|:—–-]+$/, ""), after = line.slice(at + role.length).replace(/^[\s,|:—–-]+/, "");
      name = personName(before, companyNames) ?? personName(after, companyNames);
      if (!name && i > 0 && lines[i - 1].length < 120) { name = personName(lines[i - 1], companyNames); if (name) sourceLines = [lines[i - 1], line]; }
    } else {
      name = personName(line, companyNames);
      const nextRole = lines[i + 1]?.match(rolePattern)?.[0];
      if (name && nextRole && lines[i + 1].length < 160) { title = nextRole; sourceLines = [line, lines[i + 1]]; } else name = null;
    }
    if (!name || !title || names.has(norm(name))) continue;
    const local = norm(lines.slice(Math.max(0, i - 2), i + 3).join(" "));
    if (/temoign|nos clients|notre client|partenaire externe|auteur|redige par|article par|concepteur|agence web|webdesign|commissaire aux comptes|independent auditor|statutory auditor|cabinet d audit|pour le cabinet|for the audit firm|recrut|nous recherchons|poste a pourvoir|ancien(?:ne)? (?:direct|responsable|gerant)|former (?:director|chief|head|ceo|cfo)|n est plus|ne fait plus partie|a quitte|a demissionne|no longer|has left/.test(local)) continue;
    names.add(norm(name));
    const excerpt = sourceLines.join(" · ").slice(0, 400);
    result.push({ id: createHash("sha256").update(`contact|${norm(name)}|${sourceUrl}`).digest("hex").slice(0, 32), field: "contact", value: name, label: `${name} · ${title}`, sourceUrl, excerpt, collectedAt, confidence: "domain", person: { name, title } });
  }
  return result.slice(0, 25);
}

export function detectPeopleContradictions(text: string, candidates: WebEnrichmentCandidate[]): Array<{ candidateId: string; excerpt: string; reason: string }> {
  const sentences = text.split(/(?<=[.!?;])\s+|\r?\n/).map(s => s.trim()).filter(Boolean);
  const conflicts: Array<{ candidateId: string; excerpt: string; reason: string }> = [];
  for (const candidate of candidates) {
    if (candidate.field !== "contact") continue;
    const name = norm(candidate.person?.name || candidate.value); if (name.split(" ").length < 2) continue;
    for (const sentence of sentences) {
      const normal = ` ${norm(sentence)} `, needle = ` ${name} `, at = normal.indexOf(needle); if (at < 0) continue;
      const before = normal.slice(Math.max(0, at - 90), at), after = normal.slice(at + needle.length, at + needle.length + 160);
      const departed = /^(?:.{0,35} )?(?:a quitte|quitte (?:ses|son|la|le|l )|a demissionne|demissionne|n est plus|ne fait plus partie|has left|left (?:the |his |her )|is no longer|no longer (?:works|serves)|was replaced)/.test(after);
      const historical = /(?:ancien(?:ne)? (?:direct(?:eur|rice)|president|gerant|responsable)|former (?:director|chief|head|ceo|cfo|president))(?: [a-z ]{0,45})?$/.test(before.trim());
      if (departed || historical) { conflicts.push({ candidateId: candidate.id, excerpt: sentence.slice(0, 600), reason: "Une source publiée décrit un départ ou une fonction passée pour cette personne ; sa fonction actuelle doit être confirmée." }); break; }
    }
  }
  return conflicts;
}
