import { describe, expect, it } from "vitest";
import type { EmailReviewCard, EmailReviewState } from "./prospect-email-review-contract";
import { emailEnrichmentResult, emailReviewStateLabel } from "./prospect-email-presentation";

describe("email review presentation", () => {
  it.each<[EmailReviewState, string]>([
    ["ready", "À valider"], ["review", "À revoir"], ["failed", "Échec d’envoi"],
    ["sending", "Envoi en cours"], ["unknown", "Envoi à vérifier"], ["sent", "Envoyé"],
    ["scheduling", "Programmation en cours"], ["scheduled", "Programmé"],
    ["schedule_unknown", "Programmation à vérifier"], ["schedule_failed", "Programmation échouée"],
  ])("identifies the execution state %s independently of priority", (state, label) => {
    expect(emailReviewStateLabel(state)).toBe(label);
  });

  function result(overrides: Partial<NonNullable<EmailReviewCard["enrichment"]>> = {}, recipientEmail = ""): Parameters<typeof emailEnrichmentResult>[0] {
    return {recipientEmail, enrichment: {id: "job", state: "completed", email: "", emailStatus: "", linkedin: "", message: "", updatedAt: "", ...overrides}};
  }

  it("does not treat completed research as a successful contact result", () => {
    expect(emailEnrichmentResult(result())).toBe("Recherche terminée · aucune coordonnée retournée.");
    expect(emailEnrichmentResult(result({linkedin: "https://linkedin.com/in/contact"}))).toContain("aucune adresse e-mail retournée");
    expect(emailEnrichmentResult(result({email: "candidate@example.test", emailStatus: "risky"}))).toContain("vérification nécessaire");
  });

  it("distinguishes a verified candidate from the actual recipient", () => {
    const candidate = {email: "candidate@example.test", emailStatus: "deliverable"};
    expect(emailEnrichmentResult(result(candidate, "existing@example.test"))).toContain("destinataire actuel conservé");
    expect(emailEnrichmentResult(result(candidate, candidate.email))).toBe("Adresse vérifiée · utilisée comme destinataire.");
    expect(emailEnrichmentResult(result({state: "pending"}))).toBe("");
  });
});
