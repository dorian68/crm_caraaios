import { NextRequest } from "next/server";
import { createEmploymentCheckout } from "@/lib/guad-employment-billing";
import { logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const operation = "employment-billing.checkout";
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const session = await createEmploymentCheckout(context);
    await logAudit(context, { runId: null, action: "employment.billing.checkout_created", resourceType: "billing_checkout", resourceId: session.id, metadata: { provider: "stripe" } });
    return rememberIdempotent(context, operation, idempotency.key, { checkout: session }, 201, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "AUTHENTICATION_REQUIRED") return employmentError(context, "AUTHENTICATION_REQUIRED", "Créez ou ouvrez un compte avant de choisir l’offre Pro.", 401);
    if (error instanceof Error && ["BILLING_NOT_CONFIGURED", "BILLING_PRICE_INVALID"].includes(error.message)) return employmentError(context, "IDENTITY_PROVIDER_UNAVAILABLE", "Le paiement n’est pas encore activé sur cet environnement.", 503);
    return employmentError(context, "SOURCE_UNAVAILABLE", "La session de paiement n’a pas pu être créée.", 502);
  }
}
