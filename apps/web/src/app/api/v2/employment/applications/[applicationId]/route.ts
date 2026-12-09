import { NextRequest } from "next/server";
import { z } from "zod";
import { EmploymentApplicationSchema } from "@/lib/guad-employment-contracts";
import { getEmploymentApplication, logAudit, saveEmploymentApplication } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const patchSchema = z.object({
  status: z.enum(["preparing", "ready", "sent", "interview", "offer", "rejected", "withdrawn"]).optional(),
  appliedAt: z.string().datetime().nullable().optional(),
  nextActionAt: z.string().datetime().nullable().optional(),
  note: z.string().max(2_000).nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0, "Aucune modification");

export async function PATCH(request: NextRequest, contextParam: { params: Promise<{ applicationId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { applicationId } = await contextParam.params;
  const operation = `employment-application.update:${applicationId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = patchSchema.parse(await request.json());
    const current = await getEmploymentApplication(context, applicationId);
    if (!current) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Candidature introuvable", 404);
    const timestamp = new Date().toISOString();
    const status = input.status ?? current.status;
    const application = EmploymentApplicationSchema.parse({
      ...current,
      ...input,
      status,
      appliedAt: input.appliedAt !== undefined ? input.appliedAt : status === "sent" && !current.appliedAt ? timestamp : current.appliedAt,
      updatedAt: timestamp
    });
    const saved = await saveEmploymentApplication(context, application);
    if (!saved) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Candidature hors scope", 403);
    await logAudit(context, { runId: null, action: "employment.application.updated", resourceType: "employment_application", resourceId: saved.id, metadata: { status: saved.status } });
    return rememberIdempotent(context, operation, idempotency.key, { application: saved }, 200, idempotency.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Mise à jour invalide", 422);
  }
}
