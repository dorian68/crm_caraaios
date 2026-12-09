import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { CallPlaybook, CallScenario } from "./cold-call-contract";
import { callPlaybookSchema } from "./cold-call-domain";
import { saveCallPlaybook } from "./cold-call-db";
import { addProspectActivity, createProspectEmailDraft, getProspect, listProspectActivities } from "./prospect-factory-crm-db";
import { getKnowledgeDocumentVersion, listCommercialKnowledge, resolveGenerationKnowledgeBlocks, resolveValidatedKnowledgeBlocks, updateKnowledgeBlock } from "./commercial-knowledge-db";
import type { KnowledgeBlock } from "./commercial-knowledge-contract";
import { commercialAssemblyPlanSchema, commercialAutomaticSchema, commercialGenerateSchema, commercialOutputSchema, commercialUpdateSchema, type CommercialAsset, type CommercialAutomaticAssembly, type CommercialGenerationInput, type CommercialOutput, type CommercialProspectContext, type CommercialReview, type CommercialSnapshot } from "./commercial-generation-contract";
import { commercialGenerationDb, CommercialGenerationError, getCommercialGeneration, getCommercialGenerationForRequest, insertCommercialGeneration, saveCommercialGeneration } from "./commercial-generation-db";
import { commercialGenerationSettings, runCommercialModel, runCommercialPlanner } from "./commercial-generation-model";

const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const lines = (value?: string) => (value || "").split(/\r?\n/).map(v => v.trim()).filter(Boolean);
const field = (blocks: KnowledgeBlock[], kind: KnowledgeBlock["kind"], name: string) => blocks.find(b => b.kind === kind)?.fields[name]?.trim() || "";
const pending = new Map<string, { fingerprint: string; promise: Promise<{ asset: CommercialAsset; settings: ReturnType<typeof commercialGenerationSettings> }> }>();
const automaticPending = new Map<string, { fingerprint: string; promise: Promise<{ asset: CommercialAsset; settings: ReturnType<typeof commercialGenerationSettings> }> }>();

export function reviewCommercialSelection(blocks: KnowledgeBlock[], input: Pick<CommercialGenerationInput, "channel" | "prospectId" | "contactId">): CommercialReview {
  const blockers: string[] = [], warnings: string[] = [];
  for (const kind of ["offer", "audience", "value_proposition"] as const) if (!blocks.some(b => b.kind === kind)) blockers.push(`Le bloc ${kind === "offer" ? "offre" : kind === "audience" ? "cible / persona" : "proposition de valeur"} est nécessaire.`);
  for (const kind of ["offer", "audience", "voice", "sequence"]) if (blocks.filter(b => b.kind === kind).length > 1) blockers.push(`Choisissez un seul bloc ${kind} pour éviter des consignes contradictoires.`);
  const offers = new Set(blocks.map(b => b.offerKey?.trim().toLowerCase()).filter(Boolean));
  if (offers.size > 1) blockers.push("Les blocs appartiennent à plusieurs offres. Sélectionnez une offre cohérente pour cette génération.");
  if (new Set(blocks.map(b => b.id)).size !== blocks.length) blockers.push("Un bloc ne peut être sélectionné dans plusieurs versions à la fois.");
  if (!blocks.some(b => b.kind === "proof")) warnings.push("Aucune preuve externe autorisée sélectionnée : aucun client ou résultat chiffré ne doit être revendiqué.");
  if (!blocks.some(b => b.kind === "voice")) warnings.push("Aucun ton défini : la trame utilise un français professionnel et le vouvoiement.");
  if (!blocks.some(b => b.kind === "objection") && input.channel === "cold_call") warnings.push("Les objections spécifiques à l’offre restent à compléter ; les scénarios généraux sont fournis.");
  if (input.channel !== "cold_call" && !input.prospectId) warnings.push("Modèle générique : choisissez un compte pour l’enregistrer ensuite comme brouillon CRM.");
  if (input.contactId && !input.prospectId) blockers.push("Un contact doit être rattaché à un compte sélectionné.");
  if (JSON.stringify(blocks).length > 150_000) blockers.push("La sélection est trop volumineuse. Réduisez-la à des blocs concis pour cette prise de contact.");
  return { blockers, warnings, usedBlockIds: blocks.map(b => b.id) };
}
export function buildCommercialProspectContext(input: Pick<CommercialGenerationInput, "channel" | "prospectId" | "contactId">): CommercialProspectContext | null {
  if (input.contactId && !input.prospectId) throw new CommercialGenerationError("Un contact doit être rattaché à un compte sélectionné.");
  if (!input.prospectId) return null;
  const p = getProspect(input.prospectId); if (!p) throw new CommercialGenerationError("Le compte sélectionné est introuvable.", 404);
  const contact = input.contactId ? p.contacts.find(c => c.id === input.contactId) : null;
  if (input.contactId && !contact) throw new CommercialGenerationError("Le contact choisi n’appartient pas à cette entreprise.", 422, "CONTACT_SCOPE_MISMATCH");
  const activities = listProspectActivities(p.id, 100);
  if (activities.some(a => a.metadata?.doNotContact === true && (!input.contactId || a.contactId === input.contactId))) throw new CommercialGenerationError("Une demande de ne plus être contacté est enregistrée pour cette cible. La génération de prospection est arrêtée.", 409, "DO_NOT_CONTACT");
  const db = commercialGenerationDb();
  if (input.channel === "cold_call" && input.contactId && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cold_call_contact_blocks'").get() && db.prepare("SELECT 1 FROM cold_call_contact_blocks WHERE contact_id=?").get(input.contactId)) throw new CommercialGenerationError("Ce contact a demandé à ne plus être appelé.", 409, "DO_NOT_CALL");
  return { id: p.id, companyName: p.snapshot.commercialName || p.snapshot.companyName, version: p.version,
    contact: contact ? { id: contact.id, name: contact.name, title: contact.verifiedTitle || contact.inputTitle } : null,
    observedFacts: p.observations.filter(o => o.evidenceStatus === "observed").slice(0, 12).map(o => ({ text: o.statement, source: o.sourceUrl })),
    hypotheses: p.observations.filter(o => o.evidenceStatus === "hypothesis").slice(0, 8).map(o => o.statement),
    // A different contact's conversation never becomes this recipient's history.
    recentExchanges: activities.filter(a => ["email", "call", "meeting"].includes(a.type) && ["inbound", "outbound"].includes(a.direction || "") && (input.contactId ? a.contactId === input.contactId : !a.contactId)).slice(0, 8).map(a => ({ id: a.id, type: a.type, direction: a.direction, occurredAt: a.occurredAt, body: a.body.slice(0, 2500) })) };
}
function snapshotFor(blocks: KnowledgeBlock[], context: CommercialProspectContext | null): CommercialSnapshot {
  const documents = new Map<string, CommercialSnapshot["documents"][number]>();
  for (const block of blocks) for (const source of block.sourceRefs) {
    const key = `${source.documentId}:${source.version}`, document = getKnowledgeDocumentVersion(source.documentId, source.version);
    if (!document) throw new CommercialGenerationError("Une source sélectionnée est introuvable. Validez à nouveau le bloc.", 409);
    const record = documents.get(key) || { id: source.documentId, version: source.version, title: document.title, hash: hash(document), excerpts: [] };
    if (!record.excerpts.includes(source.excerpt)) record.excerpts.push(source.excerpt); documents.set(key, record);
  }
  return { blocks: structuredClone(blocks), documents: [...documents.values()], prospect: context };
}
export function buildCommercialTemplate(input: CommercialGenerationInput, blocks: KnowledgeBlock[], prospect: CommercialProspectContext | null, id: string): CommercialOutput {
  const offer = blocks.find(b => b.kind === "offer")!, audience = field(blocks, "audience", "roles");
  const scope = field(blocks, "offer", "scope"), mechanism = field(blocks, "value_proposition", "mechanism") || scope;
  const benefit = field(blocks, "value_proposition", "benefit"), nextStep = field(blocks, "offer", "nextStep") || "Vérifier la pertinence du sujet et convenir d’une prochaine étape.";
  const signature = field(blocks, "voice", "signature");
  const opening = field(blocks, "playbook", "opening") || `Bonjour${prospect?.contact?.name ? ` ${prospect.contact.name}` : ""}. Je vous contacte au sujet de ${offer.title}. L’objectif est ${/^[aeiouyhàâéèêëîïôöùûü]/i.test(benefit) ? "d’" : "de "}${benefit.charAt(0).toLowerCase() + benefit.slice(1)}.`;
  const question = lines(field(blocks, "playbook", "questions"))[0] || "Comment abordez-vous ce sujet aujourd’hui, et relève-t-il de votre périmètre ?";
  const claims = blocks.filter(b => b.kind === "proof" && b.fields.authorization === "external_approved").map(b => ({ text: b.fields.claim, blockId: b.id, excerpt: b.fields.claim })).filter(c => c.text);
  const proof = claims.map(c => c.text).join("\n");
  if (input.channel !== "cold_call") {
    const prefix = input.channel === "follow_up" && prospect?.recentExchanges.length ? `Je reviens vers vous au sujet de ${offer.title}.` : `Je vous contacte au sujet de ${offer.title}.`;
    return { subject: `${input.channel === "follow_up" ? "Suivi — " : ""}${offer.title}`.slice(0, 220),
      body: [`Bonjour${prospect?.contact?.name ? ` ${prospect.contact.name}` : ""},`, prefix, `L’objectif de notre offre : ${benefit}`, `Notre approche : ${mechanism}`, proof, question, signature].filter(Boolean).join("\n\n"), nextStep, claims };
  }
  const scenario = (scenarioId: string, name: string, stage: string, phrase: string, followQuestion: string, transitions: string[], conditions: string): CallScenario => ({ id: scenarioId, name, stage, phrase, question: followQuestion, transitions, conditions, collect: [], outcomes: ["reached", "follow_up", "not_interested"], evidence: proof ? [proof] : [] });
  const scenarios = [
    scenario("reception", "Accueil et orientation", "Orientation", `Bonjour. Je cherche la personne qui suit ${offer.title}.`, `Est-ce un sujet porté par ${audience || "votre équipe"} ?`, ["right_person", "wrong_person", "voicemail"], "Un accueil ou standard répond."),
    scenario("right_person", "Bon interlocuteur", "Découverte", opening, question, ["offer_clarification", "little_time", "equipped", "incumbent", "meeting", "low_priority"], "La personne confirme son périmètre."),
    scenario("offer_clarification", "Présenter l’offre", "Compréhension", mechanism, "Quel aspect serait utile à examiner dans votre contexte ?", ["meeting", "budget", "low_priority"], "Le prospect demande la nature de l’intervention."),
    scenario("wrong_person", "Orientation vers une autre personne", "Orientation", "Merci de la précision.", "Qui serait la bonne personne pour vérifier la pertinence de ce sujet ?", ["right_person", "send_email", "refusal"], "La personne ne porte pas le sujet."),
    scenario("little_time", "Peu de temps", "Permission", "Je comprends, je vais rester bref.", "Préférez-vous convenir d’un rappel ou en rester là ?", ["meeting", "send_email", "refusal"], "La personne indique manquer de temps."),
    scenario("send_email", "Demande d’e-mail", "Suivi", "Je peux préparer un message bref sur le sujet qui vous concerne.", "Quel point souhaitez-vous y retrouver et quelle adresse professionnelle utiliser ?", ["meeting", "refusal"], "Le prospect demande un écrit."),
    scenario("equipped", "Outils déjà en place", "Découverte", "Merci de la précision. Je souhaite comprendre votre fonctionnement actuel avant de proposer quoi que ce soit.", "Que couvrent vos outils aujourd’hui sur ce sujet ?", ["meeting", "low_priority", "refusal"], "Le prospect décrit des outils existants."),
    scenario("incumbent", "Prestataire déjà présent", "Découverte", "Je comprends. Aucun changement de partenaire n’est présumé.", "Y a-t-il un périmètre qui mérite encore d’être examiné ?", ["meeting", "low_priority", "refusal"], "Le prospect mentionne un prestataire."),
    scenario("low_priority", "Sujet peu prioritaire", "Qualification", "Je prends note de votre priorité actuelle.", "Souhaitez-vous fixer une échéance pertinente ou en rester là ?", ["little_time", "refusal"], "Le sujet n’est pas prioritaire."),
    scenario("budget", "Question budgétaire", "Qualification", "Je préfère vérifier le périmètre utile avant toute proposition budgétaire.", "Quel besoin souhaiteriez-vous préciser ?", ["meeting", "low_priority"], "Une question de prix ou une contrainte est exprimée, hors négation explicite."),
    scenario("meeting", "Intérêt et prochaine étape", "Prochaine étape", nextStep, "Quelle prochaine étape vous conviendrait, et qui faudrait-il associer ?", ["send_email", "little_time"], "Le prospect exprime un intérêt et accepte de poursuivre."),
    scenario("refusal", "Refus et clôture", "Clôture", "Bien compris. Je prends note de votre demande, merci de me l’avoir précisée.", "", [], "Le prospect refuse ou demande à ne plus être contacté."),
    scenario("voicemail", "Messagerie vocale", "Message", `Bonjour. Je souhaitais vérifier la pertinence d’un échange au sujet de ${offer.title}. Je vous recontacterai à un autre moment. Bonne journée.`, "", ["little_time", "send_email"], "Une messagerie répond.")
  ];
  for (const [index, block] of blocks.filter(b => b.kind === "objection").entries()) scenarios.push(scenario(`objection_${index + 1}`, block.title, "Objection", block.fields.response || "", block.fields.question || "", ["meeting", "low_priority", "refusal"], block.fields.objection || ""));
  const extras = scenarios.filter(s => s.id.startsWith("objection_")).map(s => s.id); scenarios.find(s => s.id === "right_person")!.transitions.push(...extras);
  const playbook: CallPlaybook = { id: `commercial:${id}`, version: 1, name: `${offer.title} — ${audience || "Premier contact"}`.slice(0, 200), objective: input.objective, persona: audience, scenarios, createdAt: new Date().toISOString() };
  return { subject: "", body: "", nextStep, playbook, claims };
}

export function reviewCommercialOutput(output: CommercialOutput, snapshot: CommercialSnapshot, channel: CommercialGenerationInput["channel"]): CommercialReview {
  const blockers: string[] = [], warnings: string[] = [], blocks = snapshot.blocks;
  const text = [output.subject, output.body, output.nextStep, ...(output.playbook ? [output.playbook.name, output.playbook.objective, output.playbook.persona, ...output.playbook.scenarios.flatMap(s => [s.name, s.conditions, s.phrase, s.question, ...s.collect, ...s.evidence])] : [])].join("\n");
  const allowedPrices = normalize(blocks.filter(b => b.kind === "offer").map(b => b.fields.pricing || "").join("\n"));
  const allowedResults = normalize(blocks.filter(b => b.kind === "proof" && b.fields.authorization === "external_approved").map(b => b.fields.claim).join("\n"));
  const prospectFacts = snapshot.prospect?.observedFacts.map(f => f.text).join("\n") || "";
  const canonical = (value: string) => normalize(value).replace(/[^a-z0-9]+/g, " ").trim();
  for (const claim of output.claims) {
    const block = blocks.find(b => b.id === claim.blockId);
    if (!block) blockers.push(`Affirmation « ${claim.text.slice(0, 120)} » : bloc source absent.`);
    else if (!Object.values(block.fields).some(value => normalize(value).includes(normalize(claim.excerpt)))) blockers.push(`Affirmation « ${claim.text.slice(0, 120)} » : l’extrait ne figure pas dans le bloc source.`);
    else if (!canonical(claim.excerpt).includes(canonical(claim.text))) blockers.push(`Affirmation « ${claim.text.slice(0, 120)} » : le libellé ne correspond pas à l’extrait cité.`);
    else if (!canonical(text).includes(canonical(claim.text))) blockers.push(`Affirmation « ${claim.text.slice(0, 120)} » : cette citation ne figure pas dans le contenu produit.`);
    if (block?.kind === "proof" && block.fields.authorization !== "external_approved") blockers.push("Une preuve sélectionnée n’est pas autorisée pour un usage externe.");
  }
  const monetaryOrOutcome = /(?:\b\d[\d\s.,]*(?:k|m)?\s*(?:€|euros?|usd|dollars?|%|pour cent)|(?:€|\$)\s*\d[\d\s.,]*|\b(?:double|triple|divis[eé][es]? par deux)\b)/gi;
  for (const match of text.matchAll(monetaryOrOutcome)) if (!(/€|euros?|usd|dollars?|\$/i.test(match[0]) ? allowedPrices : allowedResults).includes(normalize(match[0]))) blockers.push(`Chiffre, prix ou résultat non autorisé par les champs de prix ou preuves : « ${match[0].trim()} ».`);
  const wordNumber = "(?:un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|quinze|vingt|trente|quarante|cinquante|soixante|cent|cents|mille|million|millions)";
  const writtenPrice = new RegExp(`\\b${wordNumber}(?:[ -]+${wordNumber})*\\s+(?:euros?|dollars?|pour cent)\\b`, "i");
  const deadline = new RegExp(`\\b(?:en|sous|dans)\\s+(?:\\d+|${wordNumber})(?:[ -]+${wordNumber})*\\s+(?:heures?|jours?|semaines?|mois)\\b`, "i");
  const sentences = text.split(/(?<=[.!?])\s+|\n/).map(s => s.trim()).filter(Boolean);
  const criticalSentences = sentences.filter(sentence => {
    const reference = /(?:avons accompagn[eé]|\ba accompagn[eé]|notre client|nos clients ont|a permis de|sommes certifi[eé]|sommes partenaires?|select partner|divis[eé].*par deux|(?:double|triple|moiti[eé]).*(?:productivit|revenu|efficacit|gain|rentabilit))/i.test(sentence);
    const noPrice = /aucun (?:prix|tarif)|pas de (?:prix|tarif)|ni prix|prix.*(?:non fourni|[àa] confirmer|[àa] d[eé]finir|non autoris[eé])/i.test(sentence);
    const concretePrice = writtenPrice.test(sentence) || /\d[\d., ]*\s*(?:€|euros?|dollars?|usd)|(?:offre|diagnostic|audit|service) (?:est |sera )?gratuit(?:e|s|es)?|gratuitement|sans frais/i.test(sentence);
    const priceDeclaration = /(?:tarif|prix|co[uû]te)\s+(?:est|de|[àa]|s['’][eé]l[eè]ve)/i.test(sentence) && !noPrice;
    const commitmentText = sentence.replace(/\b(?:sans|aucune?|pas de)\s+garanties?\b/gi, "").replace(/\bne\s+(?:\w+\s+){0,3}garanti(?:ssons|t|s|r)\s+pas\b/gi, "");
    const commitment = /garanti(?:e|s|es)?|nous nous engageons|sans risque|[àa] coup s[uû]r/i.test(commitmentText);
    return reference || concretePrice || priceDeclaration || commitment || deadline.test(sentence);
  });
  for (const sentence of criticalSentences) {
    const assertion = canonical(sentence);
    // A token such as "Nous" cannot authorize the rest of a guarantee or a client story.
    const referenceOrResult = /(?:avons accompagn[eé]|\ba accompagn[eé]|notre client|nos clients ont|a permis de|sommes certifi[eé]|sommes partenaires?|select partner|divis[eé].*par deux|(?:double|triple|moiti[eé]).*(?:productivit|revenu|efficacit|gain|rentabilit))/i.test(sentence);
    const priceStatement = writtenPrice.test(sentence) || /(?:€|euros?|usd|dollars?|\$|(?:offre|diagnostic|audit|service) (?:est |sera )?gratuit(?:e|s|es)?|gratuitement|sans frais|(?:tarif|prix|co[uû]te)\s+(?:est|de|[àa]))/i.test(sentence);
    const cited = output.claims.some(claim => canonical(claim.text).includes(assertion) && canonical(claim.excerpt).includes(assertion) && blocks.some(block => {
      if (block.id !== claim.blockId) return false;
      const proof = block.kind === "proof" && block.fields.authorization === "external_approved" && canonical(block.fields.claim || "").includes(canonical(claim.excerpt));
      if (referenceOrResult) return proof;
      return proof || block.kind === "offer" && canonical(block.fields[priceStatement ? "pricing" : "commitments"] || "").includes(canonical(claim.excerpt));
    }));
    if (!cited) blockers.push(`Affirmation critique « ${sentence.slice(0, 140)} » : reprenez une formulation entière autorisée et citez son extrait source exact.`);
  }
  const assertions = text.split(/(?<=[.!?])\s+|\n/).filter(sentence => /(?:vous (?:avez|utilisez|subissez|rencontrez|perdez|devez)|votre entreprise (?:utilise|rencontre)|vos [eé]quipes (?:utilisent|perdent|subissent))/i.test(sentence));
  for (const sentence of assertions) if (!/[?]|\bsi\b|peut[- ]être|[eé]ventuel|hypoth[eè]se/i.test(sentence) && !normalize(prospectFacts).includes(normalize(sentence))) blockers.push("Une hypothèse ou un élément de l’offre est présenté comme un fait acquis chez le prospect.");
  if (channel === "follow_up" && !snapshot.prospect?.recentExchanges.length && /(?:suite [àa] notre|comme convenu|notre (?:appel|[eé]change|rendez-vous)|vous aviez|vous m’avez|mon pr[eé]c[eé]dent|je vous ai (?:envoy[eé]|appel[eé]))/i.test(text)) blockers.push("La relance mentionne un échange passé qui n’est pas documenté pour le contact choisi.");
  if (channel === "cold_call") {
    if (!output.playbook) blockers.push("Le script d’appel structuré est manquant.");
    else {
      const parsed = callPlaybookSchema.safeParse(output.playbook); if (!parsed.success) blockers.push("Des transitions du playbook sont invalides ou pointent vers un scénario absent.");
      if (!output.playbook.scenarios.some(s => s.id === "refusal" && s.transitions.length === 0)) blockers.push("Le playbook doit inclure un scénario refusal de clôture sans transition.");
    }
  } else {
    if (output.playbook) blockers.push("Un e-mail ne peut pas contenir un playbook à la place de son message.");
    if (!output.subject.trim() || !output.body.trim()) blockers.push("Un objet et un message sont nécessaires pour ce brouillon.");
  }
  if (channel !== "cold_call" && output.body.split(/\s+/).filter(Boolean).length > 160) warnings.push("Le message dépasse 160 mots : raccourcissez-le avant un premier contact.");
  if (channel === "follow_up" && !snapshot.prospect?.recentExchanges.length) warnings.push("Relance générique sans historique d’échange attesté. Le texte ne doit pas prétendre à un précédent contact.");
  warnings.push("Les problèmes de la cible restent à vérifier pendant l’échange ; les blocs d’offre ne prouvent pas sa situation.");
  return { blockers: [...new Set(blockers)], warnings: [...new Set(warnings)], usedBlockIds: blocks.map(b => b.id) };
}

type GenerationOptions = { allowDrafts?: boolean; assembly?: CommercialAutomaticAssembly; requestFingerprint?: string };
export async function generateCommercialAsset(rawInput: unknown, model: (context: unknown) => Promise<unknown> = runCommercialModel, options: GenerationOptions = {}) {
  if (options.allowDrafts && options.assembly?.mode !== "automatic") throw new CommercialGenerationError("La prévisualisation de brouillons nécessite l’assemblage automatique interne.");
  const input = commercialGenerateSchema.parse(rawInput), fingerprint = options.requestFingerprint || hash(input);
  const existing = getCommercialGenerationForRequest(input.requestId, fingerprint); if (existing) return { asset: existing, settings: commercialGenerationSettings() };
  const current = pending.get(input.requestId); if (current) { if (current.fingerprint !== fingerprint) throw new CommercialGenerationError("Cette clé de génération est déjà utilisée avec d’autres paramètres.", 409); return current.promise; }
  const operation = (async () => {
    const resolveBlocks = () => resolveGenerationKnowledgeBlocks(input.blockRefs, input.channel, { allowDrafts: options.allowDrafts === true });
    const blocks = resolveBlocks();
    const selection = reviewCommercialSelection(blocks, input); if (selection.blockers.length) throw new CommercialGenerationError(selection.blockers.join(" "));
    const context = buildCommercialProspectContext(input), snapshot = snapshotFor(blocks, context), id = randomUUID();
    const modelContext = { channel: input.channel, objective: input.objective, blocks, prospect: context, playbookId: `commercial:${id}`, createdAt: new Date().toISOString() };
    let modelAttempts = input.mode === "ai" ? 1 : 0;
    let output = commercialOutputSchema.parse(input.mode === "template" ? buildCommercialTemplate(input, blocks, context, id) : await model(modelContext));
    if (output.playbook) { output.playbook.id = `commercial:${id}`; output.playbook.version = 1; output.playbook.objective = input.objective; output.playbook.createdAt = new Date().toISOString(); }
    // Recheck after a late model reply; archived/replaced sources cannot silently become usable.
    resolveBlocks();
    let review = reviewCommercialOutput(output, snapshot, input.channel);
    if (input.mode === "ai" && review.blockers.length) {
      modelAttempts++;
      let repaired: CommercialOutput | null = null;
      try {
        repaired = commercialOutputSchema.parse(await model({ ...modelContext, repair: { issues: review.blockers, previousDraft: output } }));
      } catch { review.warnings.push("La correction automatique n’a pas abouti. Le brouillon reste à corriger manuellement."); }
      // Source changes remain fatal even if a repair request failed or returned malformed data.
      resolveBlocks();
      if (repaired) {
        output = repaired;
        if (output.playbook) { output.playbook.id = `commercial:${id}`; output.playbook.version = 1; output.playbook.objective = input.objective; output.playbook.createdAt = new Date().toISOString(); }
        review = reviewCommercialOutput(output, snapshot, input.channel);
        review.warnings.push("Une correction automatique bornée a suivi la première vérification de provenance.");
      }
    }
    const timestamp = new Date().toISOString();
    review.warnings = [...new Set([...selection.warnings, ...review.warnings, ...(options.assembly?.pendingApprovalRefs.length ? ["Les blocs proposés en brouillon restent à approuver explicitement avant publication."] : []), ...(input.mode === "template" ? ["Trame modulaire assemblée sans IA, à personnaliser avant utilisation."] : [])])];
    const asset: CommercialAsset = { id, version: 1, title: `${input.channel === "cold_call" ? "Appel" : input.channel === "follow_up" ? "Relance" : "Premier e-mail"} — ${blocks.find(b => b.kind === "offer")!.title}`.slice(0, 220), channel: input.channel, mode: input.mode, modelAttempts, ...(options.assembly ? { assembly: options.assembly } : {}), state: "draft", objective: input.objective, blockRefs: input.blockRefs, snapshot, output, review, application: null, createdAt: timestamp, updatedAt: timestamp };
    return { asset: insertCommercialGeneration(asset, input.requestId, fingerprint), settings: commercialGenerationSettings() };
  })();
  pending.set(input.requestId, { fingerprint, promise: operation });
  try { return await operation; } finally { if (pending.get(input.requestId)?.promise === operation) pending.delete(input.requestId); }
}
/** Server-only agent orchestration. No client flag can turn manual generation into draft approval. */
export async function generateAutomaticCommercialAsset(rawInput: unknown, dependencies: { planner?: (context: unknown) => Promise<unknown>; writer?: (context: unknown) => Promise<unknown> } = {}) {
  const input = commercialAutomaticSchema.parse(rawInput), fingerprint = hash({ workflow: "automatic", input });
  const existing = getCommercialGenerationForRequest(input.requestId, fingerprint); if (existing) return { asset: existing, settings: commercialGenerationSettings() };
  const inFlight = automaticPending.get(input.requestId);
  if (inFlight) { if (inFlight.fingerprint !== fingerprint) throw new CommercialGenerationError("Cette clé automatique est déjà utilisée avec d’autres paramètres.", 409, "REQUEST_CONFLICT"); return inFlight.promise; }
  const operation = (async () => {
    const prospect = buildCommercialProspectContext(input);
    const catalogue: KnowledgeBlock[] = [];
    for (const block of listCommercialKnowledge().blocks) {
      if (input.offerKey && block.offerKey && block.offerKey.trim().toLowerCase() !== input.offerKey.toLowerCase()) continue;
      try { catalogue.push(...resolveGenerationKnowledgeBlocks([{ blockId: block.id, version: block.version }], input.channel, { allowDrafts: true })); } catch { /* Incompatible or stale material never reaches the agent. */ }
    }
    if (input.offerKey && !catalogue.some(block => block.kind === "offer" && block.offerKey?.toLowerCase() === input.offerKey!.toLowerCase())) throw new CommercialGenerationError("Cette offre ne dispose pas d’un bloc compatible et à jour.", 422, "AUTOMATIC_OFFER_UNAVAILABLE");
    for (const kind of ["offer", "audience", "value_proposition"] as const) if (!catalogue.some(block => block.kind === kind)) throw new CommercialGenerationError(`Le catalogue ne contient pas de bloc ${kind} exploitable pour ce canal. Complétez le référentiel avant l’assemblage automatique.`, 422, "AUTOMATIC_CORE_MISSING");
    // Reject an oversized catalogue instead of silently cutting prices, limitations or source excerpts.
    if (catalogue.length > 64 || JSON.stringify({ catalogue, prospect }).length > 220_000) throw new CommercialGenerationError("Le catalogue compatible est trop volumineux. Choisissez une offre pour limiter l’assemblage automatique.", 422, "AUTOMATIC_CATALOGUE_TOO_LARGE");
    const started = Date.now();
    const plan = commercialAssemblyPlanSchema.parse(await (dependencies.planner || runCommercialPlanner)({ channel: input.channel, objective: input.objective || null, offerKey: input.offerKey || null, prospect, catalogue }));
    const plannerLatencyMs = Date.now() - started;
    for (const selection of plan.selections) if (!catalogue.some(block => block.id === selection.blockId && block.version === selection.version)) throw new CommercialGenerationError("L’agent a proposé un bloc ou une version absent du catalogue fourni. Aucun contenu n’a été généré.", 422, "AUTOMATIC_INVALID_SELECTION");
    const refs = plan.selections.map(({ blockId, version }) => ({ blockId, version }));
    const selected = resolveGenerationKnowledgeBlocks(refs, input.channel, { allowDrafts: true });
    const selection = reviewCommercialSelection(selected, input);
    if (selection.blockers.length) throw new CommercialGenerationError(selection.blockers.join(" "), 422, "AUTOMATIC_INCOHERENT_SELECTION");
    const assembly: CommercialAutomaticAssembly = { mode: "automatic", rationale: plan.rationale, selections: plan.selections, pendingApprovalRefs: selected.filter(block => block.status === "draft").map(block => ({ blockId: block.id, version: block.version })), plannedAt: new Date().toISOString(), plannerLatencyMs };
    return generateCommercialAsset({ requestId: input.requestId, channel: input.channel, objective: input.objective || plan.objective, ...(input.prospectId ? { prospectId: input.prospectId } : {}), ...(input.contactId ? { contactId: input.contactId } : {}), blockRefs: refs, mode: "ai" }, dependencies.writer || runCommercialModel, { allowDrafts: true, assembly, requestFingerprint: fingerprint });
  })();
  automaticPending.set(input.requestId, { fingerprint, promise: operation });
  try { return await operation; } finally { if (automaticPending.get(input.requestId)?.promise === operation) automaticPending.delete(input.requestId); }
}
export function updateCommercialAsset(id: string, raw: unknown) {
  const input = commercialUpdateSchema.parse(raw), current = getCommercialGeneration(id);
  if (!current) throw new CommercialGenerationError("Ce contenu est introuvable.", 404);
  if (current.version !== input.expectedVersion) throw new CommercialGenerationError("Ce contenu a été modifié ailleurs. Rechargez sa dernière version.", 409, "ASSET_VERSION_CONFLICT");
  if (current.state === "applied") throw new CommercialGenerationError("Ce contenu a déjà été publié. Créez une nouvelle génération pour conserver son historique.", 409);
  const output = input.output || current.output;
  if (output.playbook) { output.playbook.id = `commercial:${id}`; output.playbook.version = 1; }
  const review = reviewCommercialOutput(output, current.snapshot, current.channel);
  return saveCommercialGeneration({ ...current, title: input.title || current.title, output, review, version: current.version + 1, updatedAt: new Date().toISOString() }, input.expectedVersion);
}
export function applyCommercialAsset(id: string, expectedVersion: number, actorRole: string, options: { approveSelectedBlocks?: boolean } = {}) {
  const db = commercialGenerationDb(); db.exec("BEGIN IMMEDIATE");
  try {
    const asset = getCommercialGeneration(id); if (!asset) throw new CommercialGenerationError("Ce contenu est introuvable.", 404);
    if (asset.application) { db.exec("COMMIT"); return { asset, result: asset.application, idempotent: true }; }
    if (asset.version !== expectedVersion) throw new CommercialGenerationError("Le brouillon a changé. Rechargez-le avant de l’enregistrer dans le CRM.", 409);
    const selected = resolveGenerationKnowledgeBlocks(asset.blockRefs, asset.channel, { allowDrafts: asset.assembly?.mode === "automatic" });
    const pendingApproval = selected.filter(block => block.status === "draft");
    if (pendingApproval.length && options.approveSelectedBlocks !== true) throw new CommercialGenerationError("Approuvez explicitement les blocs sélectionnés pour publier cette proposition automatique.", 409, "BLOCK_APPROVAL_REQUIRED");
    const review = reviewCommercialOutput(asset.output, asset.snapshot, asset.channel);
    if (review.blockers.length) throw new CommercialGenerationError(review.blockers.join(" "));
    for (const block of pendingApproval) updateKnowledgeBlock(block.id, { action: "validate", expectedVersion: block.version }, actorRole, { withinTransaction: true });
    resolveValidatedKnowledgeBlocks(asset.blockRefs, asset.channel);
    const timestamp = new Date().toISOString();
    let application: NonNullable<CommercialAsset["application"]>;
    if (asset.channel === "cold_call") {
      const playbook = saveCallPlaybook({ ...asset.output.playbook!, id: `commercial:${asset.id}` }, 0, { withinTransaction: true });
      application = { playbookId: playbook.id, playbookVersion: playbook.version, appliedAt: timestamp };
    } else {
      const prospect = asset.snapshot.prospect; if (!prospect) throw new CommercialGenerationError("Choisissez un compte lors de la génération pour publier ce modèle comme brouillon CRM.");
      buildCommercialProspectContext({ channel: asset.channel, prospectId: prospect.id, ...(prospect.contact ? { contactId: prospect.contact.id } : {}) });
      const current = getProspect(prospect.id); if (!current) throw new CommercialGenerationError("Le compte destinataire est introuvable.", 404);
      if (prospect.contact && !current.contacts.some(c => c.id === prospect.contact!.id)) throw new CommercialGenerationError("Le contact destinataire n’est plus rattaché au compte.", 409);
      const draft = createProspectEmailDraft(current.id, { contactId: prospect.contact?.id ?? null, subject: asset.output.subject, body: asset.output.body }, { idempotencyKey: `commercial:${asset.id}`, withinTransaction: true });
      if (!draft) throw new CommercialGenerationError("Le brouillon n’a pas pu être enregistré.", 409);
      application = { emailDraftId: draft.id, prospectId: current.id, appliedAt: timestamp };
      addProspectActivity(current.id, { type: "note", direction: "internal", subject: "Brouillon issu du studio commercial", body: `Brouillon prêt à relire : ${asset.title}`, actorRole, idempotencyKey: `commercial:apply:${asset.id}`, metadata: { commercialGenerationId: asset.id, commercialGenerationVersion: asset.version, blockRefs: asset.blockRefs, emailDraftId: draft.id } }, { withinTransaction: true });
    }
    const next = saveCommercialGeneration({ ...asset, state: "applied", application, review, ...(asset.assembly ? { assembly: { ...asset.assembly, pendingApprovalRefs: [], approvedAt: timestamp } } : {}), version: asset.version + 1, updatedAt: timestamp }, expectedVersion, true);
    db.exec("COMMIT"); return { asset: next, result: application, idempotent: false };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
