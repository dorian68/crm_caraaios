import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { Document, Packer, Paragraph } from "docx";
import { NextRequest } from "next/server";
import { beforeEach, afterAll, describe, expect, it } from "vitest";
import { closeProspectCrmDatabase } from "./prospect-factory-crm-db";
import { importKnowledgeFile, proposeKnowledgeBlocks } from "./commercial-knowledge-import";
import { getKnowledgeDocumentVersion, listCommercialKnowledge, saveKnowledgeDocument } from "./commercial-knowledge-db";
import { GET as getLibrary } from "../app/api/prospect-factory/crm/commercial/knowledge/route";
import { POST as importDocument } from "../app/api/prospect-factory/crm/commercial/knowledge/documents/route";
const directory = mkdtempSync(join(tmpdir(), "caraaios-commercial-import-SIMULATION-")), path = join(directory, "crm.sqlite");
beforeEach(() => { closeProspectCrmDatabase(); process.env.PROSPECTS_CRM_DB_PATH = path; process.env.ADMIN_ACCESS_TOKEN = "SIMULATION-commercial-import-token"; process.env.ADMIN_ROLE = "DATA_ADMIN"; for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true }); });
afterAll(() => { closeProspectCrmDatabase(); const target = resolve(directory); if (target.toLowerCase().startsWith((resolve(tmpdir()) + sep).toLowerCase())) rmSync(target, { recursive: true, force: true }); });
const source = "Périmètre: Offre SIMULATION de cadrage du reporting\nLivrables: Diagnostic des contrôles puis atelier de cadrage\nLimites: Périmètre à confirmer avant tout engagement\nProchaine étape: Entretien de découverte";
function pdfFixture(text: string) {
  const content = `BT /F1 12 Tf 40 760 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
  let value = "%PDF-1.4\n"; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(value)); value += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(value); value += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`; return Buffer.from(value);
}
describe("commercial source document import", () => {
  it("imports real text, DOCX and PDF text without removing company names or coordinates", async () => {
    const text = await importKnowledgeFile({ bytes: new TextEncoder().encode(source + "\nDorian SIMULATION, contact@example.test"), fileName: "offre.md", mimeType: "text/markdown" });
    expect(text.format).toBe("markdown"); expect(text.text).toContain("Dorian SIMULATION"); expect(text.text).toContain("contact@example.test");
    const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("SIMULATION Proposition de valeur documentée pour les équipes de reporting.")] }] }));
    const word = await importKnowledgeFile({ bytes, fileName: "offre.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
    expect(word.format).toBe("docx"); expect(word.text).toContain("équipes de reporting");
    const pdf = await importKnowledgeFile({ bytes: pdfFixture("SIMULATION Offer reporting controls with explicit scope and limits."), fileName: "offre.pdf", mimeType: "application/pdf" });
    expect(pdf.format).toBe("pdf"); expect(pdf.text).toContain("explicit scope and limits");
  }, 25000);
  it("rejects mismatched, oversized, malformed or binary disguised sources", async () => {
    await expect(importKnowledgeFile({ bytes: new Uint8Array(8 * 1024 * 1024 + 1), fileName: "large.txt" })).rejects.toThrow(/8 Mo/);
    await expect(importKnowledgeFile({ bytes: new TextEncoder().encode(source), fileName: "bad.pdf", mimeType: "text/plain" })).rejects.toThrow(/correspondent/);
    await expect(importKnowledgeFile({ bytes: pdfFixture("SIMULATION valid source text only"), fileName: "disguised.txt" })).rejects.toThrow(/binaire/);
    await expect(importKnowledgeFile({ bytes: Buffer.from("PK\x03\x04not-a-docx"), fileName: "broken.docx" })).rejects.toThrow(/DOCX/);
    await expect(importKnowledgeFile({ bytes: new TextEncoder().encode("short"), fileName: "empty.txt" })).rejects.toThrow(/assez/);
  });
  it("proposes only observed headings, keeps missing inputs empty and never approves a source automatically", () => {
    const document = saveKnowledgeDocument({ title: "Offre SIMULATION", text: source });
    const result = proposeKnowledgeBlocks(document.id, 1, "offer");
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].fields).toMatchObject({ scope: "Offre SIMULATION de cadrage du reporting", deliverables: "Diagnostic des contrôles puis atelier de cadrage", pricing: "" });
    expect(result.proposals[0].sourceRefs?.every(reference => document.text.includes(reference.excerpt))).toBe(true);
    expect(listCommercialKnowledge().blocks).toHaveLength(0);
    const unstructured = saveKnowledgeDocument({ title: "Note SIMULATION", text: "Ce paragraphe sans rubriques raconte une discussion interne qui reste à structurer." });
    expect(proposeKnowledgeBlocks(unstructured.id).proposals).toHaveLength(0);
  });
  it("recognizes the exact standard form labels in a reusable internal Markdown document", () => {
    const document = saveKnowledgeDocument({ title: "Trame standard SIMULATION", text: "## Périmètre de l’offre\nDiagnostic SIMULATION des contrôles de reporting\n## Livrables\nAtelier de cadrage et feuille de route\n## Limites et exclusions\nDéploiement soumis à cadrage\n## Prochaine étape proposée\nÉchange de découverte\n## Prix et conditions autorisés\nAucun prix défini à ce stade\n## Engagements autorisés\nAucun engagement de résultat sans cadrage" });
    const proposal = proposeKnowledgeBlocks(document.id, 1, "offer").proposals[0];
    expect(proposal.fields.scope).toBe("Diagnostic SIMULATION des contrôles de reporting");
    expect(proposal.fields.pricing).toBe("Aucun prix défini à ce stade");
    expect(proposal.fields.commitments).toBe("Aucun engagement de résultat sans cadrage");
    expect(proposal.sourceRefs?.every(reference => document.text.includes(reference.excerpt))).toBe(true);
  });
  it("protects both library reads and multipart writes with CRM roles and origin controls", async () => {
    expect((await getLibrary(new NextRequest("http://localhost/api/"))).status).toBe(401);
    process.env.ADMIN_ROLE = "MODERATOR";
    expect((await getLibrary(new NextRequest("http://localhost/api/", { headers: { "x-admin-token": "SIMULATION-commercial-import-token" } }))).status).toBe(403);
    process.env.ADMIN_ROLE = "DATA_ADMIN";
    const form = new FormData(); form.append("title", "Offre SIMULATION API"); form.append("file", new File([source], "offre.txt", { type: "text/plain" }));
    const forbidden = await importDocument(new NextRequest("http://localhost/api/", { method: "POST", headers: { "x-admin-token": "SIMULATION-commercial-import-token", origin: "https://attacker.example" }, body: form }));
    expect(forbidden.status).toBe(403); expect(listCommercialKnowledge().documents).toHaveLength(0);
    const saved = await importDocument(new NextRequest("http://localhost/api/", { method: "POST", headers: { "x-admin-token": "SIMULATION-commercial-import-token", origin: "http://localhost" }, body: form }));
    expect(saved.status).toBe(201); const response = await saved.json(); expect(getKnowledgeDocumentVersion(response.document.id)?.text).toBe(source);
  });
});
