import type { EmailReviewCard, EmailReviewState } from "./prospect-email-review-contract";

const stateLabels: Record<EmailReviewState, string> = {
  ready: "À valider",
  review: "À revoir",
  sending: "Envoi en cours",
  sent: "Envoyé",
  failed: "Échec d’envoi",
  unknown: "Envoi à vérifier",
  scheduling: "Programmation en cours",
  scheduled: "Programmé",
  schedule_unknown: "Programmation à vérifier",
  schedule_failed: "Programmation échouée",
};

export function emailReviewStateLabel(state: EmailReviewState): string {
  return stateLabels[state];
}

export function emailEnrichmentResult(card: Pick<EmailReviewCard, "enrichment" | "recipientEmail">): string {
  const result = card.enrichment;
  if (!result || result.state !== "completed") return "";
  if (result.email) {
    const verified = ["deliverable", "valid", "verified", "safe"].includes(result.emailStatus);
    if (!verified) return "Adresse trouvée · vérification nécessaire avant utilisation.";
    return result.email === card.recipientEmail
      ? "Adresse vérifiée · utilisée comme destinataire."
      : "Adresse vérifiée · destinataire actuel conservé.";
  }
  return result.linkedin
    ? "Profil LinkedIn trouvé · aucune adresse e-mail retournée."
    : "Recherche terminée · aucune coordonnée retournée.";
}
