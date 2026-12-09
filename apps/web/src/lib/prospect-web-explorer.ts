import "server-only";
import { createHash } from "node:crypto";
import sanitizeHtml from "sanitize-html";
import { convert } from "html-to-text";
import type { TrackedProspect } from "./prospect-factory-crm-contract";
import type { ResearchGoal, WebEnrichmentCandidate, WebEnrichmentRun } from "./prospect-web-enrichment-contract";
import { createWebReader } from "./prospect-web-reader";
import { publicWebsiteUrl, robotsAllows } from "./prospect-web-network";
import { extractPublicContacts } from "./prospect-web-extract";
import { assessCompanyIdentity, classifyContactPurpose, detectPeopleContradictions, extractTextPeople } from "./prospect-web-relevance";
import { discoverCompanyWebsites, searchCompanyEvidence } from "./prospect-web-discovery";
import { buildEnrichmentCoverage, enrichmentGoals } from "./prospect-web-coverage";
import { getWebsiteEnrichmentsBySiren } from "./website-enrichment-db";
import { getOsmBusinessProfilesBySiren } from "./osm-business-db";
import { getPublicOfficersBySiren } from "./public-officers-db";
import { getWebDiscoveryCandidatesBySiren } from "./web-discovery-db";
import { publishedEmail, publishedPhone, publishedPhoneKey } from "./prospect-contact-values";

type Reader = Pick<ReturnType<typeof createWebReader>, "read" | "discoverSitemapUrls" | "metrics" | "close">;
export type ExplorationDependencies = {
  reader: () => Reader;
  search: typeof searchCompanyEvidence;
  // Historical hooks remain supported for the isolated regression suite.
  fetchPage: (url: string) => Promise<{ url: string; status: number; html: string }>;
  discover: typeof discoverCompanyWebsites;
  localSites: (siren: string) => string[];
  osmProfiles: typeof getOsmBusinessProfilesBySiren;
  publicOfficers: typeof getPublicOfficersBySiren;
};
type Task = { url: string; kind: string; priority: number; goals: ResearchGoal[] };
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const normal = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
function canonicalUrl(raw: string) { const u = publicWebsiteUrl(raw); u.hash = ""; for (const key of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) u.searchParams.delete(key); return u.href; }
function keyFor(c: WebEnrichmentCandidate) {
  if (c.field === "phone") return `phone:${publishedPhoneKey(c.value)}`;
  if (c.field === "email") return `email:${c.value.trim().toLowerCase()}`;
  return `${c.field}:${c.field === "website" ? host(c.value) : normal(c.value)}`;
}

function contactPagePriority(url: string) {
  const path = normal(new URL(url).pathname);
  if (/contact|coordonn|nous joindre|agence|magasin|implantation|office|location/.test(path)) return 96;
  if (/equipe|team|leadership|direction|management|organisation|a propos|about|qui sommes/.test(path)) return 92;
  return /mentions|legal|impressum/.test(path) ? 85 : 0;
}
function businessPassage(html: string) {
  let description = "";
  sanitizeHtml(html, { allowedTags: [], allowedAttributes: {}, onOpenTag(name, attributes) { if (name === "meta" && /^(description|og:description)$/i.test(attributes.name || attributes.property || "") && attributes.content && !description) description = attributes.content; } });
  const boilerplate = /cookie|consent|privacy policy|politique de confidentialit|tous droits|all rights|javascript|access denied/i;
  const activity = /services?|solutions?|activit|accompagn|fabric|fabriq|entretien|entretient|distribut|provid|manufact|operations|reporting|develop|logiciel|software|construc|transport|restaur|hotel|commerce|dedicated|mission|community|produits?|products?|conseil|consulting|maintenance/i;
  if (description.trim().length >= 70 && !boilerplate.test(description) && activity.test(normal(description))) return description.trim().slice(0, 1500);
  const paragraphs = convert(html, { wordwrap: false, selectors: [{ selector: "script", format: "skip" }, { selector: "style", format: "skip" }, { selector: "nav", format: "skip" }, { selector: "footer", format: "skip" }] }).split(/\n\s*\n/).map(s => s.replace(/\s+/g, " ").trim());
  return paragraphs.find(p => p.length >= 80 && p.length <= 1500 && !boilerplate.test(p) && activity.test(normal(p))) || null;
}
function legacyReader(fetchPage: ExplorationDependencies["fetchPage"]): Reader {
  const robots = new Map<string, string>(); let requests = 0;
  return {
    async read(url) {
      const origin = new URL(url).origin;
      if (!robots.has(origin)) { const r = await fetchPage(`${origin}/robots.txt`); requests++; if (![200, 404, 410].includes(r.status)) throw new Error(`robots.txt HTTP ${r.status}`); robots.set(origin, r.status === 200 ? r.html : ""); }
      if (!robotsAllows(robots.get(origin)!, new URL(url).pathname)) throw new Error("Exploration refusée par robots.txt.");
      requests++; const p = await fetchPage(url);
      return { ...p, text: convert(p.html, { wordwrap: false }), kind: "html" as const, links: extractPublicContacts(p.html, p.url, "domain").links, warnings: [] };
    },
    async discoverSitemapUrls() { return []; },
    metrics: () => ({ requests, rendered: 0, pdfs: 0, renderedPages: 0, pdfDocuments: 0, sitemapDocuments: 0, blockedRequests: 0, warnings: [] }),
    async close() {}
  };
}

export async function exploreProspect(p: TrackedProspect, run: WebEnrichmentRun, website: string | undefined, deps: Partial<ExplorationDependencies> = {}, checkpoint: (run: WebEnrichmentRun) => void = () => {}) {
  const contactsOnly = run.mode === "contacts";
  const started = Date.now(), deadline = started + 300_000;
  const siren = p.market.siren || [p.snapshot.dedupeKey, p.warehouseId, p.research.accountKey].join(" ").match(/(?:siren[:_ -]?|fr[:_ -]?)(\d{9})(?!\d)/i)?.[1] || null;
  const company = { name: p.snapshot.companyName, city: p.snapshot.city, country: p.snapshot.country, siren };
  const names = [p.snapshot.companyName, p.snapshot.commercialName || ""].filter(Boolean);
  const targetName = p.snapshot.commercialName || p.snapshot.companyName;
  const reader = deps.reader?.() || (deps.fetchPage ? legacyReader(deps.fetchPage) : createWebReader({ maxRequests: 48, deadlineMs: 300_000, renderJavascript: true }));
  const candidates = new Map<string, WebEnrichmentCandidate>(), queue: Task[] = [], visited = new Set<string>(), scheduled = new Set<string>(), sitemapHosts = new Set<string>();
  const hasContactChannels = () => {
    const fields = new Set([...candidates.values()].map(candidate => candidate.field));
    return fields.has("phone") && fields.has("email");
  };
  const externalContactSearch = Boolean(process.env.BRAVE_SEARCH_API_KEY) && (!deps.fetchPage || Boolean(deps.search));
  const snippets: Array<{ url: string; text: string }> = [], attempted = new Set<ResearchGoal>();
  const peopleProofs: Array<{ url: string; text: string; kind: string }> = [];
  let documents = 0, rounds = 0, searchCalls = 0, renders = 0, stopReason = "Recherche en cours";
  const localSites = deps.localSites || ((identity: string) => [...(getWebsiteEnrichmentsBySiren(identity) || []).filter(r => r.fetch_status === "ok").map(r => r.final_url || r.input_url), ...(getOsmBusinessProfilesBySiren(identity) || []).map(r => r.website).filter((v): v is string => Boolean(v))]);
  let local: string[] = []; try { if (siren) local = localSites(siren); } catch { run.warnings.push("Sites de la base locale indisponibles."); }
  let osm: NonNullable<ReturnType<typeof getOsmBusinessProfilesBySiren>> = [];
  let confirmedSites: string[] = [];
  let possibleSites: string[] = [];
  if (contactsOnly && siren) {
    try { osm = (deps.osmProfiles || getOsmBusinessProfilesBySiren)(siren) ?? []; }
    catch { run.warnings.push("Les coordonnées OpenStreetMap sont indisponibles."); }
    if (!deps.localSites) {
      try {
        const sites = (getWebDiscoveryCandidatesBySiren(siren) ?? []).filter(row => row.candidate_type === "website");
        confirmedSites = sites.filter(row => row.verification_status === "confirmed").map(row => row.final_url || row.candidate_url);
        possibleSites = sites.filter(row => row.verification_status === "probable").map(row => row.final_url || row.candidate_url);
      } catch { run.warnings.push("Les sites vérifiés dans la base locale sont indisponibles."); }
    }
  }
  const roots = [...new Set([website, p.enrichment.website, p.snapshot.website, ...confirmedSites, ...local, ...osm.map(row => row.website), ...possibleSites].filter((v): v is string => Boolean(v)))].slice(0, contactsOnly ? 6 : 4);
  const knownHosts = new Set([website, p.enrichment.website, ...confirmedSites, ...osm.map(row => row.website), ...(p.warehouseId.startsWith("manual:") ? [p.snapshot.website] : [])].filter((v): v is string => Boolean(v)).map(host));
  const enqueue = (raw: string, kind: string, priority: number, goals: ResearchGoal[] = enrichmentGoals) => {
    try { const url = canonicalUrl(raw); if (!scheduled.has(url) && !visited.has(url) && scheduled.size < 90) { scheduled.add(url); queue.push({ url, kind, priority, goals }); } } catch { /* Unsupported links cannot enter the reader. */ }
  };
  for (const root of roots) enqueue(root, "company", 100);
  // A registry is a complementary identity source, never a source of publisher contact details.
  if (siren && !deps.fetchPage && !contactsOnly) enqueue(`https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`, "registry", 65, ["identity", "corroboration"]);
  const merge = (candidate: WebEnrichmentCandidate, kind: string) => {
    if (contactsOnly && !["phone", "email", "contact"].includes(candidate.field)) return;
    const key = keyFor(candidate), previous = candidates.get(key);
    const proof = { url: candidate.sourceUrl, excerpt: candidate.excerpt, collectedAt: candidate.collectedAt, sourceKind: kind };
    const classification = classifyContactPurpose(candidate);
    if (contactsOnly && classification.relevance === 0) return;
    const enriched: WebEnrichmentCandidate = { ...candidate, purpose: classification.purpose, relevance: classification.relevance, recommended: candidate.recommended === false ? false : classification.recommended, relevanceReason: candidate.relevanceReason || classification.reason, evidenceSources: [proof] };
    if (candidate.field === "contact" && candidate.publicationYear && candidate.publicationYear < new Date().getUTCFullYear() - 1) {
      enriched.recommended = false;
      enriched.relevanceReason = `Fonction observée dans une publication de ${candidate.publicationYear} ; situation actuelle à vérifier.`;
    }
    if (candidate.field === "contact") for (const prior of peopleProofs) {
      const contradiction = detectPeopleContradictions(prior.text, [candidate])[0];
      if (contradiction) { enriched.disputed = true; enriched.recommended = false; enriched.relevanceReason = contradiction.reason; enriched.evidenceSources!.push({ url: prior.url, excerpt: contradiction.excerpt, collectedAt: run.createdAt, sourceKind: prior.kind }); }
    }
    if (previous) {
      if (!previous.evidenceSources?.some(e => e.url === proof.url)) previous.evidenceSources = [...(previous.evidenceSources || []), proof];
      if (contactsOnly && candidate.person) {
        if (!previous.person) previous.purpose = "personal";
        previous.person = { ...candidate.person, ...previous.person };
      }
      return;
    }
    if (candidates.size < (contactsOnly ? 180 : 90)) candidates.set(key, enriched);
  };
  for (const row of osm) {
    const url = `https://www.openstreetmap.org/${row.element_type}/${row.osm_id}`;
    const excerpt = `OpenStreetMap · établissement ${row.name || p.snapshot.companyName} · SIRET ${row.siret}`;
    let found = false;
    for (const field of ["phone", "email"] as const) {
      const published = field === "phone" ? row.phone : row.public_email;
      const parse = field === "phone" ? publishedPhone : publishedEmail;
      for (const raw of (published ?? "").split(/[,;]|\s+\/\s+/)) {
        const value = parse(raw);
        if (!value) continue;
        found = true;
        merge({ id: digest(`${field}|${value}|${url}`), field, value, label: value, sourceUrl: url, excerpt: `${excerpt} · ${raw.trim()}`, collectedAt: run.createdAt, confidence: "identity" }, "directory");
      }
    }
    if (found) run.sources.push({ url, status: 200, kind: "directory", identity: "matched" });
  }
  const publish = (phase: string) => {
    run.candidates = [...candidates.values()].sort((a, b) => (b.relevance || 0) - (a.relevance || 0));
    run.coverage = buildEnrichmentCoverage(run.candidates, run.sources, [...attempted], stopReason);
    run.progress = { phase, documents, rounds, updatedAt: new Date().toISOString() }; checkpoint(run);
  };
  const gaps = () => (run.coverage || buildEnrichmentCoverage([], [])).goals.filter(g => !["found", "corroborated"].includes(g.status)).map(g => g.goal);

  try {
    while (Date.now() < deadline && documents < 22) {
      while (queue.length && documents < 22 && Date.now() < deadline) {
        queue.sort((a, b) => b.priority - a.priority);
        const task = queue.shift()!; if (visited.has(task.url)) continue;
        visited.add(task.url); task.goals.forEach(g => attempted.add(g));
        publish(`Lecture de ${host(task.url)}`);
        try {
          const page = await reader.read(task.url, { render: "auto" }); documents++;
          const yearMatch = page.url.match(/(?:^|[\/_-])(20\d{2})(?:[\/_\-.]|$)/) || page.text.slice(0, 2500).match(/(?:annual report|rapport annuel|financial statements|comptes annuels|exercice clos)[\s\S]{0,100}?(20\d{2})/i);
          const publicationYear = yearMatch && Number(yearMatch[1]) <= new Date().getUTCFullYear() ? Number(yearMatch[1]) : undefined;
          const identity = assessCompanyIdentity(page.text, company);
          const isKnown = knownHosts.has(host(page.url));
          const source = { url: page.url, status: page.status, kind: page.kind === "pdf" ? "report" : task.kind, publicationYear, identity: identity.conflict ? "conflict" as const : identity.matched ? "matched" as const : isKnown ? "known" as const : "unresolved" as const };
          run.sources.push(source); run.warnings.push(...page.warnings);
          if (page.status !== 200) continue;
          if (identity.conflict) { run.warnings.push(`${host(page.url)} : ${identity.reason}`); continue; }
          const normalizedBrand = normal(targetName), normalizedText = ` ${normal(page.text)} `;
          const brandMention = normalizedBrand.length >= 5 && normalizedText.includes(` ${normalizedBrand} `);
          const brandDomain = host(page.url).split(".")[0] === normalizedBrand.replace(/\s/g, "");
          const brandEstablished = isKnown || brandMention || brandDomain;
          const firstParty = task.kind === "company" && (isKnown || identity.matched && brandEstablished);
          const text = page.text.slice(0, 80_000), html = page.html;
          const parsed = extractPublicContacts(html, page.url, identity.matched ? "identity" : "domain", run.createdAt, names, contactsOnly);
          if (firstParty || identity.matched) {
            peopleProofs.push({ url: page.url, text: page.text.slice(0, 80_000), kind: task.kind });
            for (const contradiction of detectPeopleContradictions(page.text, [...candidates.values()])) {
              const existing = [...candidates.values()].find(c => c.id === contradiction.candidateId);
              if (existing) {
                existing.disputed = true; existing.recommended = false;
                existing.relevanceReason = contradiction.reason;
                existing.evidenceSources = [...(existing.evidenceSources || []), { url: page.url, excerpt: contradiction.excerpt, collectedAt: run.createdAt, sourceKind: task.kind }];
              }
            }
            snippets.push({ url: page.url, text: text.slice(0, 2200) });
            if (!brandEstablished && identity.matched && siren && text.replace(/\s/g, "").includes(siren)) run.warnings.push(`${host(page.url)} cite la même entité juridique, mais son activité n’est pas attribuée à la marque ${targetName}.`);
            if (firstParty) {
              knownHosts.add(host(page.url));
              const value = new URL("/", page.url).href;
              merge({ id: digest(`website|${host(value)}`), field: "website", value, label: "Site de l’entreprise", sourceUrl: page.url, excerpt: identity.matched ? identity.reason : "Site déjà rattaché à la fiche CRM ; rattachement à confirmer dans les sources.", collectedAt: run.createdAt, confidence: identity.matched ? "identity" : "domain" }, "company");
              const locate = (candidate: WebEnrichmentCandidate) => {
                candidate.publicationYear = publicationYear;
                if (page.kind === "pdf" && page.pages?.length) {
                  const needle = normal(candidate.person?.name || candidate.value).slice(0, 80);
                  const evidencePage = needle.length > 5 ? page.pages.find(part => normal(part.text).includes(needle)) : null;
                  if (evidencePage) candidate.sourceUrl = `${page.url.split("#")[0]}#page=${evidencePage.pageNumber}`;
                  if (["email", "phone"].includes(candidate.field) && !names.some(name => normal(candidate.excerpt).includes(normal(name)))) {
                    candidate.recommended = false; candidate.relevanceReason = "Coordonnée publiée dans un document ; rattachement à l’entreprise à vérifier dans l’extrait.";
                  }
                }
                return candidate;
              };
              parsed.candidates.map(locate).forEach(c => merge(c, "company"));
              extractTextPeople(html || text, page.url, names, run.createdAt).map(locate).forEach(c => merge(c, "company"));
            }
            // Text people on an external source must explicitly name their employer.
            if (!firstParty) extractTextPeople(text, page.url, names, run.createdAt).filter(c => names.some(n => normal(c.excerpt).includes(normal(n)))).map(c => ({ ...c, publicationYear })).forEach(c => merge(c, task.kind));
            const business = contactsOnly ? null : businessPassage(html);
            if (business && task.kind !== "registry" && (firstParty && page.kind !== "pdf" || ` ${normal(business)} `.includes(` ${normalizedBrand} `))) merge({ id: digest(`business|${normal(business)}`), field: "business", value: business, label: "Présentation publiée", sourceUrl: page.url, excerpt: business, collectedAt: run.createdAt, confidence: identity.matched ? "identity" : "domain" }, source.kind);
            const links = [...new Set([...page.links, ...parsed.links])];
            for (const link of links) {
              if (firstParty && host(link) === host(page.url)) {
                if (contactsOnly) {
                  const score = contactPagePriority(link) || (parsed.links.includes(link) ? 90 : 0);
                  if (score) enqueue(link, "company", score);
                  continue;
                }
                const score = /contact|coordonn|nous-joindre|reach|locations/i.test(link) ? 95 : /equipe|team|leadership|direction|governance|organisation|management/i.test(link) ? 92 : /mentions|legal/i.test(link) ? 85 : /\.pdf(?:\?|$)|rapport|report|services|activit|about|presentation/i.test(link) ? 70 : 20;
                enqueue(link, "company", score);
              } else if (knownHosts.has(host(link)) && identity.matched) {
                // Repeated website association, backed by the exact external page.
                const value = new URL("/", link).href;
                merge({ id: digest(`website|${host(value)}`), field: "website", value, label: "Site cité par une autre source", sourceUrl: page.url, excerpt: text.slice(0, 700), collectedAt: run.createdAt, confidence: "identity" }, task.kind);
              } else if (/\.pdf(?:\?|$)/i.test(link) && identity.matched) enqueue(link, "report", 60, ["business", "decision_maker", "corroboration"]);
            }
            if (firstParty && !sitemapHosts.has(host(page.url)) && !deps.fetchPage && (contactsOnly || gaps().length)) {
              sitemapHosts.add(host(page.url));
              const urls = await reader.discoverSitemapUrls(new URL(page.url).origin, { query: contactsOnly ? "contact coordonnées équipe agences" : gaps().join(" "), limit: 12 });
              for (const url of urls) {
                const score = contactsOnly ? contactPagePriority(url) : /contact|team|equipe|leadership|direction/i.test(url) ? 93 : /\.pdf|report|rapport/i.test(url) ? 75 : 40;
                if (score) enqueue(url, "company", score);
              }
            }
            if (firstParty && page.kind === "html" && renders < 2 && /<script\b/i.test(html) && parsed.candidates.filter(c => c.field === "email" || c.field === "phone" || c.field === "contact").length === 0 && !deps.fetchPage) {
              renders++;
              const rendered = await reader.read(page.url, { render: "always" });
              if (rendered.kind === "rendered") {
                const renderedIdentity = assessCompanyIdentity(rendered.text, company);
                if (!renderedIdentity.conflict) {
                  if (renderedIdentity.matched) source.identity = "matched";
                  extractPublicContacts(rendered.html, rendered.url, renderedIdentity.matched ? "identity" : "domain", run.createdAt, names, contactsOnly).candidates.forEach(c => merge(c, "company"));
                  extractTextPeople(rendered.html, rendered.url, names, run.createdAt).forEach(c => merge(c, "company"));
                  const description = contactsOnly ? null : businessPassage(rendered.html);
                  if (description) merge({ id: digest(`business|${normal(description)}`), field: "business", value: description, label: "Présentation publiée", sourceUrl: rendered.url, excerpt: description, collectedAt: run.createdAt, confidence: renderedIdentity.matched ? "identity" : "domain" }, "company");
                  rendered.links.filter(l => host(l) === host(page.url) && (!contactsOnly || contactPagePriority(l))).forEach(l => enqueue(l, "company", 80));
                }
              }
            }
          } else {
            // Legal/about pages can resolve identity before trusting contact information.
            [...page.links, ...parsed.links].filter(l => host(l) === host(page.url) && /mentions|legal|about|a-propos/i.test(l)).slice(0, 3).forEach(l => enqueue(l, task.kind, 94, ["identity"]));
            run.warnings.push(`Identité non établie sur ${host(page.url)} : aucune coordonnée de cette page n’est retenue.`);
          }
        } catch (error) { documents++; run.sources.push({ url: task.url, status: null, kind: task.kind, error: error instanceof Error ? error.message : "Lecture impossible." }); }
        publish(contactsOnly ? "Vérification des coordonnées" : "Évaluation des informations manquantes");
        if (!contactsOnly && run.coverage?.status === "complete") { stopReason = "Objectifs couverts avec sources croisées"; queue.length = 0; break; }
        // Re-plan before spending the entire budget on low-value pages from one site.
        if (!contactsOnly && documents >= (rounds + 1) * 6 && queue[0]?.priority < 90) break;
      }
      if (contactsOnly && (rounds > 0 || !externalContactSearch || (roots.length && hasContactChannels()))) {
        stopReason = "Les sources publiques disponibles ont été consultées.";
        break;
      }
      publish("Préparation des recherches complémentaires");
      if (!contactsOnly && run.coverage?.status === "complete") { stopReason = "Objectifs couverts avec sources croisées"; break; }
      if (rounds >= 3 || searchCalls >= 6) { stopReason = "Budget de recherches atteint"; break; }
      const missing: ResearchGoal[] = contactsOnly ? ["identity", "commercial_contact"] : gaps();
      missing.forEach(g => attempted.add(g)); rounds++;
      const attempt: NonNullable<WebEnrichmentRun["searchAttempts"]>[number] = { goals: missing, round: rounds, status: "running", at: new Date().toISOString() };
      (run.searchAttempts ||= []).push(attempt);
      publish("Recherche web complémentaire");
      try {
        if (deps.discover && !contactsOnly) {
          if (rounds > 1 || roots.length) { stopReason = "Sources disponibles épuisées"; break; }
          const urls = await deps.discover(company); searchCalls++; urls.forEach(url => enqueue(url, "company", 100));
          run.searches!.push({ query: `${company.name} site officiel contact`, goals: missing, round: rounds, provider: "injected", at: new Date().toISOString() });
        } else if (deps.fetchPage && !deps.search) { stopReason = "Sources simulées épuisées"; break; }
        else {
          const allocation = Math.min(2, 6 - searchCalls); searchCalls += allocation;
          const result = await (deps.search || searchCompanyEvidence)({ company, gaps: missing, knownSites: [...knownHosts].map(h => `https://${h}/`), priorQueries: (run.searches || []).map(s => s.query), snippets: snippets.slice(-5), round: rounds, remainingQueries: allocation, timeoutMs: Math.max(1000, Math.min(60_000, deadline - Date.now())) }, contactsOnly ? { provider: "brave" } : undefined);
          run.warnings.push(...result.warnings); attempt.webCalls = result.metrics?.webCalls;
          for (const query of result.queries) run.searches!.push({ query, goals: missing, round: rounds, provider: result.provider, at: new Date().toISOString() });
          for (const lead of result.leads) {
            if (contactsOnly && !["company", "unknown"].includes(lead.sourceKind)) continue;
            if (contactsOnly) enqueue(new URL("/", lead.url).href, "company", 101, ["identity"]);
            enqueue(lead.url, contactsOnly ? "company" : lead.sourceKind, 100, lead.goals);
          }
        }
        attempt.status = "completed";
      } catch (error) { attempt.status = "failed"; attempt.error = error instanceof Error ? error.message : "Recherche complémentaire indisponible."; run.warnings.push(attempt.error); }
      if (!queue.length) { stopReason = "Aucune nouvelle source exploitable"; break; }
    }
    if (contactsOnly && siren) {
      try {
        const officers = (deps.publicOfficers || getPublicOfficersBySiren)(siren, 25) ?? [];
        for (const officer of officers) {
          if (officer.officer_type !== "personne physique" || !/^(?:gerant|co gerant|president|directeur general|directrice generale|administrateur|entrepreneur individuel|exploitant)\b/.test(normal(officer.role))) continue;
          const url = publicWebsiteUrl(officer.source_url).href;
          const name = officer.display_name.trim();
          if (!name) continue;
          const excerpt = `${name} · ${officer.role} · fonction déclarée au registre pour le SIREN ${siren}`;
          merge({ id: digest(`contact|${name}|${url}`), field: "contact", value: name, label: name, sourceUrl: url, excerpt, collectedAt: officer.retrieved_at, confidence: "identity", person: { name, title: officer.role }, recommended: false, relevanceReason: "Fonction déclarée au registre." }, "registry");
          if (!run.sources.some(source => source.url === url)) run.sources.push({ url, status: null, kind: "registry", identity: "matched" });
        }
      } catch { run.warnings.push("Les dirigeants publiés au registre sont temporairement indisponibles."); }
    }
    if (contactsOnly && !hasContactChannels() && !knownHosts.size) run.warnings.push("Vous pouvez indiquer le site de l’entreprise pour compléter la recherche.");
    if (documents >= 22) stopReason = "Budget de documents atteint";
    if (Date.now() >= deadline) stopReason = "Délai maximal atteint";
    const metrics = reader.metrics();
    run.metrics = { documents, rendered: metrics.rendered || 0, pdfs: metrics.pdfs || 0, requests: metrics.requests, searches: run.searches?.length || 0, searchBudgetUsed: searchCalls, elapsedMs: Date.now() - started };
    run.warnings.push(...(metrics.warnings || []));
    publish("Recherche terminée");
    const complete = contactsOnly ? hasContactChannels() : run.coverage?.status === "complete";
    run.state = complete ? "completed" : "partial";
  } catch (error) { run.state = "failed"; run.warnings.push(error instanceof Error ? error.message : "Exploration interrompue."); }
  finally { try { await reader.close(); } catch { run.warnings.push("Le nettoyage du lecteur a rencontré une erreur."); } }
  run.warnings = [...new Set(run.warnings)].slice(0, 40); run.completedAt = new Date().toISOString(); return run;
}
