import { describe, expect, it } from "vitest";
import { emailCompanySummary, type EmailCompanyStrategy } from "./prospect-email-company-summary";

function note(body: string, subject="Analyse stratégique — Acme — 2026-10-14 (1/3)", date="2026-10-14T10:00:00.000Z"): EmailCompanyStrategy {
  return {id:subject,type:"note",subject,body,occurredAt:date,recordedAt:date,createdAt:date,detailType:"strategy"};
}

describe("company context for email review", () => {
  it("extracts the latest factual business opening, preserving products rather than the prospecting hypothesis", () => {
    const recent=note("# Analyse\n\n## 1. Brief exécutif et décision\n\n[F] **Métier :** Acme conçoit des moules et fournit tests, formation et SAV. [S1](https://acme.test/)\n[D] Revenu projets à confirmer.\n[H] Automatiser un bilan de compte.\n\n## 2. Identité\n[F] Acme a un siège à Paris.");
    const old=note("## 1. Brief exécutif\n\n[F] Ancienne activité sans rapport.","Analyse stratégique — Acme — 2026-10-03 (1/3)","2026-10-03T10:00:00.000Z");
    const laterPart=note("## 8. Ciblage\n[F] Alice est KAM.","Analyse stratégique — Acme — 2026-10-14 (2/3)");
    expect(emailCompanySummary({businessSummary:"Ancienne synthèse"},[laterPart,old,recent])).toBe("Acme conçoit des moules et fournit tests, formation et SAV.");
  });
  it.each(["- **Business.** [F]", "- **Ce qu’elle vend.** [F]", "**[F]**", "[F] **Métier :**"])("cleans report markup %s and citations without inventing a summary", (prefix) => {
    expect(emailCompanySummary({},[note(`## 1. Brief exécutif\n\n${prefix} Acme vend logiciels et services. [S1–S4] [V1] [D] Récurrence probable.`)])).toBe("Acme vend logiciels et services.");
  });
  it("keeps uncertainty attached to a fact instead of making it sound confirmed", () => {
    expect(emailCompanySummary({},[note("## 1. Brief exécutif\n\n[F] Acme fournit des équipements ; périmètre actuel [NT], non confirmé.")])).toBe("Acme fournit des équipements ; périmètre actuel [NT], non confirmé.");
  });
  it("removes duplicate punctuation left by a source citation", () => {
    expect(emailCompanySummary({},[note("## 1. Brief exécutif\n\n[F] DZEE distribue linge et équipements hôteliers. [S1](https://dzee.test/).")])).toBe("DZEE distribue linge et équipements hôteliers.");
  });
  it("finds a factual opening after an introduction but does not cross into the next section", () => {
    expect(emailCompanySummary({},[note("## 1. Brief exécutif\n\nPrésentation du métier\n\n[F] Acme conçoit des logiciels de sécurité.\n\n## 2. Identité\n[F] Un autre fait.")])).toBe("Acme conçoit des logiciels de sécurité.");
  });
  it("falls back to the canonical summary, then only the first source-activity paragraph", () => {
    expect(emailCompanySummary({businessSummary:"Plateforme B2B de réservation d’événements.",activityDetail:"Autre source"})).toBe("Plateforme B2B de réservation d’événements.");
    expect(emailCompanySummary({activityDetail:"Distributeur de machines et services de maintenance.\n\nDonnées Apollo non confirmées : 49 employés."})).toBe("Distributeur de machines et services de maintenance.");
  });
  it("uses just the business sentence from an older BDR report, excluding the outreach plan", () => {
    expect(emailCompanySummary({},[note("## Ciblage BDR — Reporting Operations — 03/10/2026\n\nNovatec propose des solutions d’encaissement aux Antilles-Guyane. Tester un reporting interne d’activité.\n\n### Taille\nNon confirmée.","Ciblage BDR et séquences personnalisées — 03/10/2026")])).toBe("Novatec propose des solutions d’encaissement aux Antilles-Guyane.");
  });
  it("returns no context from a hypothesis, employee title or unrelated strategy note", () => {
    expect(emailCompanySummary({},[note("## 1. Brief exécutif\n\n[H] Acme prépare des bilans.\n\n## 5. Contacts\n[F] Alice est KAM.")])).toBeNull();
    expect(emailCompanySummary({},[note("## Ciblage BDR\n\nLe profil de Joe établit une responsabilité finance. Tester la voie A.")])).toBeNull();
    expect(emailCompanySummary({})).toBeNull();
  });
  it("bounds a long saved description to 280 characters at a word boundary", () => {
    const summary=emailCompanySummary({businessSummary:`Acme fournit ${"des solutions professionnelles ".repeat(30)}pour ses clients.`})!;
    expect(summary.length).toBeLessThanOrEqual(280);
    expect(summary.endsWith("…")).toBe(true);
    expect(summary).not.toMatch(/professionne…$/);
  });
});
