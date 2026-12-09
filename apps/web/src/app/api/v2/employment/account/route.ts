import { NextRequest } from "next/server";
import { billingConfigurationStatus, employmentPlan, getEmploymentPublicOffer } from "@/lib/guad-employment-billing";
import { getEmploymentBillingEntitlement } from "@/lib/guad-employment-repository";
import { employmentJson, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const billing = billingConfigurationStatus();
  const entitlement = await getEmploymentBillingEntitlement(context);
  const offer = await getEmploymentPublicOffer();
  return employmentJson(context, { account: { authenticated: !context.isAnonymous, mode: context.authMethod, plan: employmentPlan(context, entitlement), billingConfigured: billing.configured && billing.webhookConfigured && offer.available, billingMode: billing.mode, canManageBilling: Boolean(entitlement?.stripeCustomerId), offer } });
}
