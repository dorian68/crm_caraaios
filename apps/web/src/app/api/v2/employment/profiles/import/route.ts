import { NextRequest } from "next/server";
import { extractCvFormData, CvDocumentError, type CvExtractedDocument } from "@/lib/cv-document-extractor";
import { extractCvProfile } from "@/lib/cv-market-intelligence";
import { buildCandidateProfile } from "@/lib/guad-employment-service";
import { createProfile, logAudit } from "@/lib/guad-employment-repository";
import { deleteEmploymentDocument, EmploymentDocumentStoreError, storeEmploymentDocument } from "@/lib/guad-employment-document-store";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const idempotency = await replayIdempotent(context, request, "profile.import");
  if (idempotency.response) return idempotency.response;
  let document: CvExtractedDocument | null = null;
  let storedDocumentRef: string | null = null;
  let profileCreated = false;
  try {
    const formData = await request.formData();
    const retentionValues = formData.getAll("retainDocument");
    if (retentionValues.length > 1 || retentionValues.some((value) => typeof value !== "string" || !["true", "false"].includes(value))) throw new CvDocumentError("unexpected_field", "Le choix de conservation du document est invalide.");
    const retainDocument = retentionValues[0] === "true";
    formData.delete("retainDocument");
    document = await extractCvFormData(formData);
    const retentionDeadline = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    if (retainDocument) {
      storedDocumentRef = storeEmploymentDocument(context, { bytes: document.securedBytes, kind: document.kind, fileName: document.fileName, originalHash: document.documentHash, retentionDeadline }).ref;
    }
    const profile = buildCandidateProfile({ context, document, profile: extractCvProfile(document.text), sourceDocumentRef: storedDocumentRef ?? undefined, persistenceConsent: retainDocument, retentionDeadline });
    const stored = await createProfile(context, profile);
    profileCreated = true;
    await logAudit(context, { runId: null, action: "employment.profile.imported", resourceType: "candidate_profile", resourceId: stored.id, metadata: { format: document.kind, characters: document.characterCount, documentRetention: retainDocument ? "encrypted_opt_in_30_days" : "not_retained" } });
    const body = { profile: stored, document: { kind: document.kind, fileName: document.fileName, pageCount: document.pageCount, characterCount: document.characterCount, warnings: document.warnings, security: document.security, redactionCount: document.redactions.length, redactionCategories: [...new Set(document.redactions.map((item) => item.category))], retained: retainDocument, retentionDeadline: retainDocument ? retentionDeadline : null }, nextStep: "confirm_profile" };
    return rememberIdempotent(context, "profile.import", idempotency.key, body, 201, idempotency.fingerprint);
  } catch (error) {
    const parsed = zodError(context, error);
    if (parsed) return parsed;
    if (error instanceof CvDocumentError) return employmentError(context, "DOCUMENT_INVALID", error.message, 422);
    if (error instanceof EmploymentDocumentStoreError) return employmentError(context, "SOURCE_UNAVAILABLE", "Le stockage privé chiffré du CV est indisponible", 503);
    return employmentError(context, "DOCUMENT_INVALID", "Import du CV indisponible", 400);
  } finally {
    document?.securedBytes.fill(0);
    if (storedDocumentRef && !profileCreated) {
      try { deleteEmploymentDocument(context, storedDocumentRef); } catch { /* best-effort compensation after a failed profile write */ }
    }
  }
}
