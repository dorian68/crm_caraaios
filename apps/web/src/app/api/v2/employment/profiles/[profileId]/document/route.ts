import { NextRequest } from "next/server";
import { getProfile, logAudit } from "@/lib/guad-employment-repository";
import { EmploymentDocumentStoreError, isStoredEmploymentDocumentRef, readEmploymentDocument } from "@/lib/guad-employment-document-store";
import { employmentBinary, employmentError, employmentRequestContext } from "@/lib/guad-employment-http";

function contentDisposition(fileName: string) {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "cv-source";
  const encoded = encodeURIComponent(fileName).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export async function GET(request: NextRequest, contextParam: { params: Promise<{ profileId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { profileId } = await contextParam.params;
  const profile = await getProfile(context, profileId);
  if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  if (!profile.consent.persistence || !isStoredEmploymentDocumentRef(profile.sourceDocumentRef)) return employmentError(context, "DOCUMENT_NOT_RETAINED", "Le document CV source n’a pas été conservé", 404);
  try {
    const document = readEmploymentDocument(context, profile.sourceDocumentRef);
    await logAudit(context, { runId: null, action: "employment.source_document.exported", resourceType: "candidate_source_document", resourceId: profileId, metadata: { kind: document.metadata.kind, bytes: document.metadata.byteLength } });
    const response = employmentBinary(context, document.bytes, {
      status: 200,
      headers: {
        "Content-Type": document.metadata.mimeType,
        "Content-Length": String(document.metadata.byteLength),
        "Content-Disposition": contentDisposition(document.metadata.fileName),
        "Content-Security-Policy": "sandbox",
        "X-GUAD-Document-Hash": document.metadata.contentHash
      }
    });
    document.bytes.fill(0);
    return response;
  } catch (error) {
    if (error instanceof EmploymentDocumentStoreError && error.code === "not_found") return employmentError(context, "DOCUMENT_NOT_RETAINED", "Le document CV source est absent ou expiré", 404);
    if (error instanceof EmploymentDocumentStoreError) return employmentError(context, "SOURCE_UNAVAILABLE", "Le document CV source ne peut pas être exporté", 503);
    throw error;
  }
}
