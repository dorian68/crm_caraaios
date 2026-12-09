import { NextRequest } from "next/server";
import { createEmploymentBillingPortal } from "@/lib/guad-employment-billing";
import { getEmploymentBillingEntitlement, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const operation = "employment-billing.portal";
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const entitlement = await getEmploymentBillingEntitlement(context);
    const session = await createEmploymentBillingPortal(context, entitlement?.stripeCustomerId);
    await logAudit(context, { runId: null, action: "employment.billing.portal_created", resourceType: "billing_portal", resourceId: session.id, metadata: { provider: "stripe" } });
    return rememberIdempotent(context, operation, idempotency.key, { portal: session }, 201, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "AUTHENTICATION_REQUIRED") return employmentError(context, "AUTHENTICATION_REQUIRED", "Ouvrez un compte avant de gérer la facturation.", 401);
    if (error instanceof Error && error.message === "BILLING_CUSTOMER_MISSING") return employmentError(context, "DOCUMENT_INVALID", "Aucun abonnement à gérer n’est associé à ce compte.", 404);
    if (error instanceof Error && error.message === "BILLING_NOT_CONFIGURED") return employmentError(context, "IDENTITY_PROVIDER_UNAVAILABLE", "Le portail de facturation n’est pas disponible sur cet environnement.", 503);
    return employmentError(context, "SOURCE_UNAVAILABLE", "Le portail de facturation n’a pas pu être ouvert.", 502);
  }
}
