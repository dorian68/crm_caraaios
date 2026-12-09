import type { CallReview, CallSession, CallSuggestion } from "./cold-call-contract";

export function normalizeCallText(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
}

export function isExplicitCallOptOut(value: string) {
  return clauses(value).some(text => {
    if (nonAssertion(text)) return false;
    if (/\b(?:retirez|retirer|supprimez|supprimer|effacez|effacer)\b.{0,45}\b(?:mes|nos|mon|notre|moi|nous)\b.{0,35}(?:coordonnees|donnees|numero|contact|fichier|liste|base)|\b(?:retirez|retirer)[- ](?:moi|nous)\b/.test(text) && !/numero personnel|portable personnel|uniquement (?:cette adresse|ce numero)/.test(text)) return true;
    if (limitedContactScope(text) && !/plus jamais|definitivement|aucun contact|toute sollicitation|ni par telephone ni par e-?mail/.test(text)) return false;
    return /\bne (?:(?:me|nous) |m')?(?:rappelez|contactez|appelez|recontactez) (?:plus|jamais|pas)\b|\bne (?:plus|pas|jamais) (?:(?:me|nous) |m')?(?:appeler|rappeler|contacter|recontacter|demarcher|deranger)\b|\bne (?:souhaite|veux|voulons|souhaitons) (?:plus|pas) (?:etre )?(?:contacte|appele|rappele|demarche|sollicite)|\bne (?:veux|voulons|souhaite|souhaitons) (?:plus|pas) (?:recevoir|de).{0,30}(?:appel|sollicitation|demarchage)|\b(?:cessez|arretez|cesser|arreter) (?:de (?:(?:me|nous) |m')?(?:appeler|contacter|rappeler|demarcher|deranger)|les appels|vos appels|les sollicitations)|\b(?:ne veux|ne voulons|ne souhaite|ne souhaitons) (?:plus|pas) (?:que vous|qu'on|que l'on).{0,20}(?:appelle|contacte|rappelle)/.test(text);
  });
}

function clauses(value:string) {return normalizeCallText(value).split(/[!?;]+|\.(?=\s|$)|,\s*(?=(?:mais|cependant|en revanche|par contre|je|nous|vous pouvez)\b)|\s+(?:mais|cependant|en revanche|par contre)\s+/).map(part=>part.trim()).filter(Boolean);}
function nonAssertion(text:string) {return /\b(?:je|nous) (?:n'ai|n'avons|n'avais|n'avions) (?:pas|jamais) (?:dit|demande|souhaite)|\bje ne (?:dis|demande) pas|\bsi (?:je|nous|on|un client|quelqu'un) (?:vous |te )?(?:dis|dit|disons|demande|demandait)|\b(?:quand|si|lorsque) (?:un collaborateur|un client|un prospect|quelqu'un|une personne).{0,25}(?:dit|demande)|\b(?:vous|il|elle|le commercial) (?:avez|a) dit (?:que|«|")/.test(text);}
function limitedContactScope(text:string) {return /\b(?:aujourd'hui|ce matin|cet apres-midi|ce soir|cette semaine|en ce moment|pour (?:le moment|l'instant)|avant |jusqu'a |pendant |demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|plus tard)\b|\b(?:par e-?mail|par mail|par courriel|au telephone|par telephone|sur (?:mon|ce|notre) (?:numero|portable|telephone)|a cette adresse|numero personnel|portable personnel)\b/.test(text);}
function filler(text:string) {return /^(?:(?:oui|non|d'accord|ok|okay|bien|tres bien|merci|merci beaucoup|je comprends|tout a fait|exactement|c'est ca|au revoir|bonne journee|a bientot)[, .!;]*)+$/.test(text.trim());}
function prospectWillInitiate(text:string) {return /\b(?:je|nous|on) vous (?:rappelle|rappellerai|rappellerons|recontacte|recontacterai|recontacterons)\b|\bje (?:vais|prefere).{0,20}vous (?:rappeler|recontacter)\b/.test(text)&&!/\b(?:vous pouvez|pourriez.vous|merci de).{0,15}(?:me |nous |m')?(?:rappeler|appeler|recontacter)/.test(text);}
function callbackRequest(text:string) {return !prospectWillInitiate(text)&&/\b(?:rappelez|rappeler|rappele|rappel|recontactez|recontacter|appelez|appeler|rappelle)\b/.test(text)&&!nonAssertion(text);}
function callbackContext(text:string) {return callbackRequest(text)&&(limitedContactScope(text)||slotGiven(text)||/\b(?:pouvez|souhaite|prefere|merci de|plutot|possible|je propose|convenons)\b/.test(text));}
function slotGiven(text:string) {return /\b(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|demain|\d{1,2}[/-]\d{1,2})\b.{0,30}(?:\b\d{1,2}\s*(?:h|heures?)|\b(?:a )?(?:huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|dix-sept|dix-huit)\b)|\b\d{1,2}\s*(?:h\b\s*\d{0,2}|heures?\b)/.test(text);}
function explicitCostQuestion(text:string) {return /\b(?:quel|votre) (?:budget|tarif|prix)|\bcombien.{0,20}(?:coute|facturez|reven|tarif)|\b(?:coute|facturez).{0,20}combien|\bquel (?:est le |serait le )?cout/.test(text);}
function negativeMeeting(text:string) {return /\b(?:pas|non)\b.{0,15}(?:disponible|interesse|rendez.vous)|\bne (?:me |nous )?(?:convient|va) pas\b|\b(?:pas|plus) libre\b/.test(clauses(text).filter(part=>!nonAssertion(part)&&!filler(part)).at(-1)??text);}
function affirmativeTool(text:string) {return clauses(text).some(part=>!nonAssertion(part)&&!/\b(?:n'|ne ).{0,18}(?:utilis|avons|dispose|travaille).{0,12}(?:pas|plus).{0,16}(?:sap|erp|logiciel|outil|power bi|excel|sage|cegid)|\b(?:pas|plus|sans) (?:de |d'|un |aucun )?(?:erp|logiciel|outil)|\b(?:aucun|aucune) (?:erp|logiciel|outil)/.test(part)&&/\b(?:deja|avons|utilisons|utilise|dispose|sommes equipes|travaille avec).{0,40}(?:erp|sap|logiciel|power bi|outil|excel|tableur|sage|cegid)|\bnotre (?:erp|logiciel|outil)|\bnos (?:outils|logiciels)|\bon (?:fait|prepare|consolide|gere).{0,35}(?:sur|dans|avec) (?:excel|sap|sage|cegid|un outil|notre erp)\b/.test(part));}
function affirmativeProvider(text:string) {return !/(?:pas|aucun|sans).{0,18}(?:prestataire|partenaire).{0,30}reporting/.test(text)&&clauses(text).some(part=>!nonAssertion(part)&&!/\b(?:pas|plus|sans|aucun).{0,18}(?:prestataire|integrateur|cabinet|partenaire|expert[- ]comptable)/.test(part)&&/\b(?:deja|avons|avec).{0,35}(?:prestataire|integrateur|cabinet|partenaire|expert[- ]comptable)|\bnotre (?:prestataire|integrateur|cabinet|partenaire|expert[- ]comptable)/.test(part));}
function genericRefusal(text:string) {return !/\b(?:ce n'est pas|c'est pas) (?:que|parce que).{0,55}(?:interesse|donner suite)/.test(text)&&/\b(?:non merci|pas interesses?|ne (?:nous |m')?interesse(?:nt)? pas|ne souhaitons? pas donner suite|ne voulons? pas donner suite|sans suite|pas besoin de (?:ca|vos services)|besoin de rien)\b/.test(text);}
function conversationInvitation(text:string) {
  const preferred=(clauses(text).filter(part=>!nonAssertion(part)&&!filler(part)).at(-1)??text).split(/\bplutot que\b/)[0];
  return !/\b(?:mail|courriel|ecrit)\b|\bn'en parle pas\b|\bpas (?:en parler|discuter|d'echange|de point)\b/.test(preferred)
    && /\b(?:je (?:prefere|veux|souhaite)|nous (?:preferons|souhaitons)|on peut|d'accord pour).{0,40}(?:en parle(?:r)?|un point|un echange|echanger|discuter)\b|\b(?:ca|cela) vaut un (?:point|echange)\b/.test(preferred);
}

/** A durable phone-only restriction can be proposed independently of a global
 * opt-out. The exact source is retained and application always remains opt-in. */
export function isExplicitCallPhoneOptOut(value:string) {
  const text=normalizeCallText(value);
  if(nonAssertion(text)||/\b(?:aujourd'hui|ce matin|cet apres-midi|ce soir|avant |jusqu'a |pendant |demain|lundi|mardi|mercredi|jeudi|vendredi)\b/.test(text))return false;
  return /\bne (?:(?:me|nous) |m')?(?:appelez|rappelez) (?:plus|jamais|pas)\b/.test(text)&&/\b(?:au telephone|par telephone|e-?mail|courriel)\b/.test(text)
    || /\b(?:uniquement|seulement|exclusivement) par (?:e-?mail|courriel)\b/.test(text)&&!/\bpas (?:uniquement|seulement|exclusivement)/.test(text);
}

/** Conservative routing only. A rule never changes the selected scenario or a CRM fact. */
export function suggestCallScenario(session: CallSession): Omit<CallSuggestion, "id" | "createdAt"> | null {
  // Never resurrect an old objection after a new substantive utterance. An
  // explicit prospect opt-out remains a closure cue until its source is corrected.
  const knownOptOut = session.segments.filter(segment => segment.speakerRole === "prospect" && isExplicitCallOptOut(segment.text)).at(-1);
  const recent = knownOptOut ? [knownOptOut] : session.segments.filter((segment) => segment.speakerRole !== "salesperson").slice(-1);
  const ruledOut = new Set<string>();
  // Consider utterances separately: an older objection must not override its later correction.
  for (const segment of [...recent].reverse()) {
    const text = clauses(segment.text).filter(part => !nonAssertion(part)).join(" ");
    if (!text || filler(text)) return null;
    if (/(?:budget|prix|cout).{0,20}(?:n'est (?:pas|plus)|ne pose pas|pas (?:un |le )?probleme)|(?:pas|aucun) (?:un |le )?(?:probleme|souci).{0,20}budget|pas (?:le |notre )?budget qui/.test(text)) ruledOut.add("budget");
    let scenarioId: string | null = null;
    if (isExplicitCallOptOut(segment.text)) scenarioId = "refusal";
    else if (/\b(?:messagerie|repondeur|apres le bip|laissez.{0,25}(?:message|nom|numero))\b/.test(text)) scenarioId = "voicemail";
    else if (/\b(?:comment|ou|d'ou).{0,50}(?:obtenu|trouve|avez|vient|numero|coordonnees)|\b(?:source|origine) de (?:mon|mes|notre|nos) (?:numero|coordonnees)|\bnumero personnel\b/.test(text) && /numero|coordonnees|fichier|donnees/.test(text)) scenarioId = "privacy_source";
    else if (/\b(?:vous faites quoi|vous proposez quoi|que faites.vous|votre (?:activite|metier|offre)|ca consiste en quoi|c'est quoi caraaios|concretement.{0,20}(?:faites|proposez))\b/.test(text)) scenarioId = "offer_clarification";
    else if (/\b(?:je vous passe|je vous transfere|ne quittez pas|un instant|je transfere|je vais vous passer)\b/.test(text)) scenarioId = "transfer_wait";
    else if (prospectWillInitiate(text)) return null;
    else if (conversationInvitation(segment.text)) scenarioId = "meeting";
    else if (genericRefusal(text)) scenarioId = "refusal";
    else if (/pas (?:la bonne personne|mon (?:sujet|perimetre|role))|(?:contactez|voyez|adressez.vous a) (?:plutot|ma collegue|mon collegue)|mauvais interlocuteur/.test(text)) scenarioId = "wrong_person";
    else if (callbackRequest(text) && slotGiven(text)) scenarioId = session.playbook.scenarios.some(item => item.id === "callback_confirmed") ? "callback_confirmed" : "little_time";
    else if (/(?:envoyez|envoyer|adressez).{0,35}(?:mail|courriel)|(?:par|un) e-?mail/.test(text) && !/(?:pas|inutile).{0,20}(?:mail|courriel)/.test(text)) scenarioId = "send_email";
    else if (callbackContext(text)) scenarioId = session.playbook.scenarios.some(item => item.id === "callback_confirmed") ? "callback_confirmed" : "little_time";
    else if (/(?:pas|peu) (?:le |de )?temps|(?:en|une) reunion|sur la route|(?:n'ai|ai|avez).{0,15}(?:trente|30|vingt|20|quelques|dix|10|une|deux|2).{0,10}(?:secondes?|minutes?)|\bca va etre court\b/.test(text)) scenarioId = "little_time";
    else if (explicitCostQuestion(text) || (/(?:pas|aucun|sans|manque de) (?:le |de )?budget|(?:budget|prix|cout).{0,30}(?:trop|limite|insuffisant|combien)/.test(text) && !/(?:budget|prix|cout).{0,20}(?:n'est pas|ne pose pas|pas (?:un |le )?probleme)|(?:pas|aucun) (?:un |le )?(?:probleme|souci).{0,20}budget/.test(text))) scenarioId = "budget";
    else if (affirmativeProvider(text)) scenarioId = "incumbent";
    else if (affirmativeTool(text)) scenarioId = "equipped";
    else if (/(?:pas|peu) (?:une |un |la )?priorit|pas (?:le moment|d'actualite)|plus tard dans l'annee/.test(text)) scenarioId = "low_priority";
    else if ((/(?:disponible|convenons|fixons|prenons).{0,35}(?:rendez.vous|creneau|mardi|mercredi|jeudi|vendredi)|(?:interesse|interessant).{0,35}(?:parlons|rendez.vous)|oui.{0,20}rendez.vous/.test(text) || (slotGiven(text) && /\b(?:me va|nous va|me convient|nous convient|pour un (?:point|echange)|d'accord|c'est note)\b/.test(text))) && !negativeMeeting(segment.text)) scenarioId = "meeting";
    else if (/\b(?:c'est (?:bien )?moi|c'est mon (?:sujet|perimetre)|je (?:m'occupe|pilote|coordonne)|je suis (?:le |la )?(?:responsable|directeur|directrice|daf|en charge))\b/.test(text)) scenarioId = "right_person";
    else if (/\b(?:standard|service d'accueil|societe.{0,30}j'ecoute)\b/.test(text) && !/pas (?:le |un )?standard/.test(text)) scenarioId = "reception";
    if (!scenarioId || (ruledOut.has(scenarioId) && !explicitCostQuestion(text))) continue;
    const scenario = session.playbook.scenarios.find((item) => item.id === scenarioId);
    if (!scenario) continue;
    const unknown = segment.speakerRole === "unknown";
    let phrase = scenario.phrase;
    let question = session.askedQuestions?.includes(scenario.question) ? "" : scenario.question;
    if ((scenario.id === "callback_confirmed" || scenario.id === "little_time") && callbackRequest(text)) {
      phrase = "D’accord, je note votre proposition de rappel.";
      if (slotGiven(text)) question = "";
    }
    if (scenario.id === "meeting" && slotGiven(text)) {
      phrase = "Très bien, je retiens le créneau que vous proposez.";
      question = /\b(?:avec|associer|participera).{0,60}(?:collegue|responsable|direct|controle|madame|monsieur)/.test(text) ? "" : "Qui serait utile à associer à cet échange ?";
    }
    if (scenario.id === "send_email" && /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/.test(text)) {
      phrase = "Très bien, je vous prépare un message bref sur le sujet évoqué.";
      question = /\b(?:sur|concernant|au sujet de).{3,}/.test(text) ? "" : "Quel point souhaitez-vous que je précise dans ce message ?";
    }
    if (scenario.id === "refusal") {
      phrase = isExplicitCallOptOut(text) ? "Bien compris, je prends note de votre demande de ne plus être appelé. Bonne journée." : "Bien compris, merci pour votre temps. Bonne journée.";
      question = "";
    }
    if (session.askedQuestions?.includes(question)) question = "";
    return {
      scenarioId,
      situation: `${unknown ? "Locuteur inconnu · à confirmer : " : "À vérifier : "}${scenario.name}`,
      phrase,
      question,
      basedOnChoiceRevision: session.choiceRevision,
      latencyMs: 0,
    };
  }
  return null;
}

export function transcriptFingerprint(session: CallSession) {
  return JSON.stringify(session.segments.map(({ id, text, speakerRole, speaker }) => [id, text, speakerRole, speaker]));
}

/** An extractive review works offline: quotations remain quotations and every fact is opt-in. */
export function extractCallReview(session: CallSession): CallReview {
  const prospect = session.segments.filter(segment => segment.speakerRole === "prospect");
  const unknown = session.segments.filter(segment => segment.speakerRole === "unknown");
  const proposals: CallReview["proposals"] = [];
  for (const segment of prospect.slice(-100)) {
    const text = normalizeCallText(segment.text);
    if (nonAssertion(text) || text.includes("?")) continue;
    if (isExplicitCallPhoneOptOut(text) && !isExplicitCallOptOut(text)) proposals.push({id:`phone-preference:${segment.id}`,field:"phonePreference",value:segment.text.slice(0,1000),sourceSegmentIds:[segment.id],accepted:false});
    let field: CallReview["proposals"][number]["field"] | null = null;
    if (affirmativeTool(text)) field = "tools";
    else if (/(?:difficulte|probleme|complique|chronophage)/.test(text) && !/(?:aucun|pas de|pas un|n'est pas|ne pose.{0,12}(?:pas|aucun)).{0,30}(?:difficulte|probleme|complique|chronophage)/.test(text)) field = "pain";
    else if (/(?:responsable|s'occupe|coordonne)/.test(text) && !/(?:pas|plus).{0,20}(?:responsable|s'occupe|coordonne)/.test(text)) field = "responsible";
    if (field) proposals.push({ id: `extract:${segment.id}`, field, value: segment.text.slice(0, 1000), sourceSegmentIds: [segment.id], accepted: false });
  }
  const explicitOptOut = prospect.some(segment => isExplicitCallOptOut(segment.text));
  let outcome = session.review.outcome;
  for (const segment of prospect) {
    const text = clauses(segment.text).filter(part => !nonAssertion(part)).join(" ");
    if (!text || filler(text)) continue;
    if (prospectWillInitiate(text)) continue;
    if (conversationInvitation(segment.text)) outcome = "interested";
    else if (genericRefusal(text)) outcome = "not_interested";
    else if (callbackContext(text)) outcome = "follow_up";
    else if (/\b(?:envoyez|envoyer|par|un)\b.{0,30}(?:e-?mail|courriel)/.test(text) && !/\b(?:pas|aucun|inutile)\b.{0,20}(?:e-?mail|courriel)/.test(text)) outcome = "follow_up";
    else if (/\b(?:je suis interesse|nous sommes interesses|cela m'interesse|ca m'interesse)\b/.test(text)) outcome = "interested";
    else if (slotGiven(text) && /\b(?:me va|nous va|me convient|nous convient|pour un (?:point|echange))\b/.test(text) && !negativeMeeting(segment.text)) outcome = "meeting_booked";
    else if (/\b(?:convenons|fixons|prenons)\b.{0,35}rendez.vous|\boui\b.{0,30}rendez.vous/.test(text)) outcome = "interested";
  }
  return {
    ...session.review,
    outcome: explicitOptOut ? "do_not_contact" : outcome,
    summary: prospect.length ? `Extraits attribués au prospect, à relire :\n${prospect.slice(-12).map(segment => `« ${segment.text.slice(0, 320)} » [${segment.id}]`).join("\n")}` : "Aucun propos attribué au prospect. Complétez le compte rendu ou vérifiez les locuteurs.",
    learned: prospect.slice(-10).map(segment => `À valider : « ${segment.text.slice(0, 350)} »`).join("\n"),
    toConfirm: unknown.length ? `Locuteur non identifié — ne pas attribuer au prospect sans vérification :\n${unknown.slice(-8).map(segment => `« ${segment.text.slice(0, 400)} » [${segment.id}]`).join("\n")}` : session.review.toConfirm,
    proposals,
  };
}
