import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { EmploymentApplicationSchema } from "@/lib/guad-employment-contracts";
import { getCvWorkspaceBundle, listEmploymentApplications, logAudit, saveEmploymentApplication } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const createSchema = z.object({ cvWorkspaceId: z.string().min(1).max(160) }).strict();

export async function GET(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  return employmentJson(authentication.context, { applications: await listEmploymentApplications(authentication.context) });
}

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const operation = "employment-application.create";
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = createSchema.parse(await request.json());
    const bundle = await getCvWorkspaceBundle(context, input.cvWorkspaceId);
    if (!bundle?.activeVariant) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Variante CV introuvable", 404);
    const existing = (await listEmploymentApplications(context)).find((item) => item.cvWorkspaceId === input.cvWorkspaceId);
    const timestamp = new Date().toISOString();
    const application = EmploymentApplicationSchema.parse({
      id: existing?.id ?? `application_${randomUUID()}`,
      tenantId: context.tenantId,
      workspaceId: context.workspaceId,
      userId: context.userId,
      cvWorkspaceId: bundle.workspace.id,
      targetLabel: bundle.workspace.target.label,
      roleLabel: bundle.workspace.target.roleLabel,
      companyName: bundle.workspace.target.companyName,
      sourceUrl: bundle.workspace.target.sourceUrl,
      status: existing?.status ?? (bundle.activeVariant.approvalStatus === "approved" ? "ready" : "preparing"),
      appliedAt: existing?.appliedAt ?? null,
      nextActionAt: existing?.nextActionAt ?? null,
      note: existing?.note ?? null,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp
    });
    const saved = await saveEmploymentApplication(context, application);
    if (!saved) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Candidature hors scope", 403);
    await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.application.tracked", resourceType: "employment_application", resourceId: saved.id, metadata: { status: saved.status } });
    return rememberIdempotent(context, operation, idempotency.key, { application: saved }, existing ? 200 : 201, idempotency.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Candidature invalide", 422);
  }
}
