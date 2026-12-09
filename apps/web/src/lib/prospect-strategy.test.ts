import { describe, expect, it } from "vitest";
import { assembleProspectStrategies } from "./prospect-strategy";

function note(id: string, subject: string, body: string, recordedAt = "2026-10-03T10:00:00.000Z") {
  return { id, type: "note" as const, subject, body, recordedAt, occurredAt: recordedAt, createdAt: recordedAt };
}

describe("saved prospect strategy reports", () => {
  it("uses the canonical strategy type for B2B reports and separately preserves corrections", () => {
    const reports = assembleProspectStrategies([
      { ...note("correction", "Périmètre corrigé", "Périmètre confirmé dans la source."), detailType: "strategy", metadata: { source_urls: ["https://example.test/correction"] } },
      { ...note("two", "Analyse B2B complète — Compte — 2026-10-13 — 2/2", "Plan commercial"), detailType: "strategy" },
      { ...note("one", "Analyse B2B complète — Compte — 2026-10-13 — 1/2", "Business"), detailType: "strategy", metadata: { source_urls: ["https://example.test/report"] } },
      { ...note("target", "potential_champion", "Choix de cible"), detailType: "strategy_target" },
      note("other", "Compte rendu", "Une note commerciale ordinaire")
    ]);
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({ kind: "analysis", body: "Business\n\nPlan commercial", partCount: 2, missingParts: [], sourceUrls: ["https://example.test/report"] });
    expect(reports[1]).toMatchObject({ kind: "note", title: "Périmètre corrigé", sourceUrls: ["https://example.test/correction"] });
  });

  it("reconstructs all three parts in reading order instead of activity order", () => {
    const title = "Analyse stratégique complète — Reporting Operations — 2026-10-03";
    const reports = assembleProspectStrategies([
      note("three", `${title} (3/3)`, "Sources et incertitudes"),
      note("two", `${title} (2/3)`, "Ciblage et plan commercial"),
      note("one", `${title} (1/3)`, "Business et organisation"),
      note("ordinary", "Compte rendu", "Cette note ne constitue pas une stratégie.")
    ]);
    expect(reports).toEqual([expect.objectContaining({
      title, body: "Business et organisation\n\nCiblage et plan commercial\n\nSources et incertitudes",
      partCount: 3, expectedPartCount: 3, missingParts: [], reportDate: "2026-10-03"
    })]);
  });

  it("recognizes the dated strategy format and keeps older reports separately", () => {
    const reports = assembleProspectStrategies([
      note("new-two", "07/10/2026 · Stratégie · 2/2 — Signaux, ciblage et plan commercial", "Plan récent"),
      note("old", "Analyse stratégique — Compte — 2026-10-03", "Ancien rapport"),
      note("new-one", "07/10/2026 · Stratégie · 1/2 — Business, delivery et contacts", "Business récent")
    ]);
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({ reportDate: "2026-10-07", body: "Business récent\n\nPlan récent", partCount: 2, missingParts: [] });
    expect(reports[1]).toMatchObject({ reportDate: "2026-10-03", body: "Ancien rapport" });
  });

  it("uses the latest saved copy of a part and identifies genuinely missing parts", () => {
    const title = "Analyse stratégique — Compte — 2026-10-03";
    const reports = assembleProspectStrategies([
      note("one-old", `${title} (1/3)`, "Ancienne copie"),
      note("three", `${title} (3/3)`, "Sources"),
      note("one-new", `${title} (1/3)`, "Copie corrigée", "2026-10-04T10:00:00.000Z")
    ]);
    expect(reports[0]).toMatchObject({ body: "Copie corrigée\n\nSources", partCount: 2, expectedPartCount: 3, missingParts: [2] });
  });

  it("reassembles recent analyses whose part numbers follow a dash", () => {
    const title = "Analyse stratégique B2B — Auris Gestion — 2026-10-13";
    const reports = assembleProspectStrategies([
      note("three", `${title} — 3/3`, "Sources"),
      note("one", `${title} — 1/3`, "Business"),
      note("two", `${title} — 2/3`, "Ciblage")
    ]);
    expect(reports).toEqual([expect.objectContaining({ title, body: "Business\n\nCiblage\n\nSources", partCount: 3, missingParts: [] })]);
  });
});
