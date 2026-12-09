import type { ProspectActivityOutcome, ProspectQualificationStatus } from "./prospect-factory-crm-contract";
export { SALES_STAGE_LABELS as DEAL_STAGE_LABELS } from "./sales-pipeline-contract";

/** Account lifecycle labels. Deal stages have their own vocabulary. */
export const ACCOUNT_STATUS_LABELS: Record<ProspectQualificationStatus, string> = {
  to_qualify: "À qualifier", qualified: "Qualifié", to_contact: "À contacter",
  contacted: "Contacté", in_conversation: "En discussion", opportunity: "Opportunité",
  won: "Client", lost: "Perdu", disqualified: "Écarté",
};

export const ACTIVITY_OUTCOME_LABELS: Record<ProspectActivityOutcome, string> = {
  reached: "Contact établi", no_answer: "Sans réponse", replied: "Réponse reçue",
  interested: "Intéressé", follow_up: "À relancer", meeting_booked: "Rendez-vous pris",
  not_interested: "Non intéressé", wrong_contact: "Mauvais contact", other: "Autre",
};

export function accountStatusLabel(status: ProspectQualificationStatus): string {
  return ACCOUNT_STATUS_LABELS[status];
}

export function activityOutcomeLabel(outcome: ProspectActivityOutcome | null | undefined): string {
  return outcome ? ACTIVITY_OUTCOME_LABELS[outcome] : "Non renseigné";
}
