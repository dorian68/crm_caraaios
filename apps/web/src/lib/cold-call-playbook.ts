import type { CallPlaybook, CallScenario } from "./cold-call-contract";

const scenario = (id: string, name: string, stage: string, conditions: string, phrase: string, question: string, transitions: string[], collect: string[] = []): CallScenario => ({ id, name, stage, conditions, phrase, question, collect, transitions, outcomes: ["reached", "follow_up", "not_interested"], evidence: ["Caraaios accompagne la fiabilisation et l’amélioration des processus de reporting, consolidation et contrôle.", "Caraaios est OpenAI Select Partner. L’automatisation et l’IA interviennent selon les besoins identifiés."] });

export const INITIAL_CALL_PLAYBOOK: CallPlaybook = {
  id: "reporting-operations-first-contact", version: 1,
  name: "Reporting Operations — Premier contact",
  objective: "Identifier le bon interlocuteur, vérifier la pertinence du sujet et convenir d’un rendez-vous ou d’un rappel.",
  persona: "Responsables finance, opérations, consolidation, contrôle de gestion et reporting",
  createdAt: "2026-10-25T00:00:00.000Z",
  scenarios: [
    scenario("reception", "Accueil ou standard", "Orientation", "Un accueil ou un standard répond.", "Bonjour, Dorian de Caraaios. Je cherche la personne qui coordonne vos processus de reporting et de consolidation.", "Vers qui pourriez-vous m’orienter ?", ["right_person", "wrong_person", "voicemail"], ["Nom et fonction du responsable"]),
    scenario("right_person", "Bon interlocuteur identifié", "Découverte", "La personne confirme son rôle.", "Bonjour, Dorian de Caraaios. Nous accompagnons la fiabilisation du reporting et des contrôles. Je souhaitais vérifier si le sujet relève bien de votre périmètre.", "Comment vos équipes préparent-elles et contrôlent-elles le reporting aujourd’hui ?", ["equipped", "incumbent", "little_time", "meeting", "low_priority"], ["Processus", "Outils", "Difficulté exprimée"]),
    scenario("wrong_person", "Mauvais interlocuteur", "Orientation", "La personne ne porte pas ce sujet.", "Merci de la précision. Qui suit ce sujet chez vous ?", "Puis-je contacter cette personne en mentionnant votre orientation ?", ["right_person", "send_email", "refusal"], ["Personne responsable", "Coordonnées autorisées"]),
    scenario("little_time", "Peu de temps", "Permission", "Le prospect indique manquer de temps.", "Je comprends. Le but est simplement de vérifier si l’amélioration du reporting mérite un échange.", "Préférez-vous un rappel à un autre moment ?", ["meeting", "send_email", "refusal"], ["Créneau de rappel"]),
    scenario("send_email", "Envoyer un e-mail", "Suivi", "Le prospect demande un écrit.", "Bien sûr. Je vous prépare un message bref, adapté à votre périmètre.", "Quel sujet serait le plus utile à préciser et quelle adresse professionnelle dois-je utiliser ?", ["meeting", "little_time"], ["Adresse confirmée", "Sujet utile"]),
    scenario("equipped", "ERP ou outils déjà présents", "Découverte", "Le prospect mentionne ses outils actuels.", "C’est utile à savoir. Nous partons des outils en place et du processus réel.", "Les étapes de consolidation et de contrôle sont-elles couvertes comme vous le souhaitez ?", ["meeting", "incumbent", "low_priority"], ["Outils utilisés", "Limites confirmées ou absence de difficulté"]),
    scenario("incumbent", "Prestataire déjà présent", "Découverte", "Le prospect indique travailler avec un prestataire.", "Très bien. Notre intervention ne suppose pas de remplacer votre partenaire.", "Reste-t-il un sujet de reporting ou de contrôle qui mérite d’être examiné ?", ["meeting", "low_priority", "refusal"], ["Périmètre du prestataire", "Besoin complémentaire éventuel"]),
    scenario("low_priority", "Sujet peu prioritaire", "Qualification", "Le prospect ne considère pas ce sujet prioritaire.", "Je comprends. Je ne présume pas que vous rencontrez une difficulté sur ce sujet.", "Y a-t-il une échéance à laquelle il serait pertinent d’en reparler, ou préférez-vous en rester là ?", ["little_time", "refusal"], ["Priorité confirmée", "Échéance éventuelle"]),
    scenario("budget", "Question sur le budget", "Qualification", "Le prospect demande un prix ou exprime une contrainte budgétaire. Ne pas utiliser si le budget n’est pas un problème.", "Le budget dépend du périmètre et du besoin confirmé. Je préfère d’abord comprendre ce qui serait utile.", "Quel processus souhaiteriez-vous examiner en priorité ?", ["meeting", "low_priority"], ["Périmètre", "Contraintes exprimées"]),
    scenario("meeting", "Intérêt et rendez-vous", "Prochaine étape", "Le prospect exprime un intérêt et accepte de poursuivre.", "Je vous propose un échange pour comprendre votre processus et vérifier ensemble si nous pouvons être utiles.", "Quel créneau vous conviendrait et qui serait utile à associer ?", ["send_email", "little_time"], ["Créneau envisagé", "Participants", "Objectif du rendez-vous"]),
    scenario("refusal", "Refus ou ne plus contacter", "Clôture", "Le prospect refuse ou demande explicitement à ne plus être contacté.", "Bien compris, merci de me l’avoir indiqué. Je prends note de votre demande.", "", [], ["Portée exacte du refus", "Demande de ne plus contacter si explicite"]),
    scenario("voicemail", "Messagerie vocale", "Message", "Une messagerie répond.", "Bonjour, Dorian de Caraaios. Je souhaitais joindre la personne chargée du reporting et de la consolidation pour vérifier la pertinence d’un échange. Vous pouvez me rappeler aux coordonnées habituelles de Caraaios. Bonne journée.", "", ["little_time", "send_email"], ["Message laissé ou absence de message"])
  ]
};

/** Additive default revision. Historical snapshots and user-edited versions stay intact. */
export const CURRENT_CALL_PLAYBOOK: CallPlaybook = {
  ...INITIAL_CALL_PLAYBOOK,
  version: 2,
  createdAt: "2026-10-25T00:00:01.000Z",
  scenarios: [
    ...INITIAL_CALL_PLAYBOOK.scenarios.map(item => {
      if (item.id === "reception") return { ...item, transitions: [...item.transitions, "transfer_wait"] };
      if (item.id === "little_time") return { ...item, transitions: ["callback_confirmed", ...item.transitions] };
      if (item.id === "low_priority" || item.id === "send_email") return { ...item, transitions: [...item.transitions, "callback_confirmed"] };
      if (item.id === "voicemail") return { ...item, phrase: "Bonjour, Dorian de Caraaios. Je souhaitais joindre la personne chargée du reporting et de la consolidation pour vérifier la pertinence d’un échange. Je vous recontacterai à un autre moment. Bonne journée." };
      return { ...item };
    }),
    scenario("offer_clarification", "Préciser notre intervention", "Compréhension", "Le prospect demande ce que fait Caraaios ou quel est l’objet de l’appel.", "Nous aidons les équipes à fiabiliser leurs processus de reporting, de consolidation et de contrôle, en partant des outils en place. L’automatisation et l’IA interviennent selon le besoin confirmé.", "Quel aspect de ce processus relève de votre équipe ?", ["right_person", "wrong_person", "equipped", "little_time"]),
    scenario("transfer_wait", "Transfert ou mise en attente", "Orientation", "L’accueil propose un transfert ou demande de patienter.", "Merci, je patiente.", "", ["right_person", "voicemail", "little_time"], ["Personne demandée"]),
    scenario("privacy_source", "Origine des coordonnées", "Confiance", "Le prospect demande la source de ses coordonnées ou s’interroge sur leur utilisation.", "Je vérifie la source figurant dans notre dossier pour vous répondre précisément.", "", ["offer_clarification", "refusal"], ["Source à vérifier dans la fiche", "Demande exacte du prospect"]),
    scenario("callback_confirmed", "Rappel convenu", "Prochaine étape", "Le prospect propose ou confirme un moment pour être rappelé.", "Très bien, je note le rappel que vous proposez. Merci pour votre temps et bonne journée.", "", [], ["Date ou moment proposé, sans inventer une date absolue", "Prochaine action à valider"]),
  ],
};
