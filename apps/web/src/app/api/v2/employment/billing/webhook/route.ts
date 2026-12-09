import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { billingConfigurationStatus } from "@/lib/guad-employment-billing";
import type { EmploymentContext } from "@/lib/guad-employment-auth";
import { EmploymentBillingEntitlementSchema } from "@/lib/guad-employment-contracts";
import { logAudit, saveEmploymentBillingEntitlement } from "@/lib/guad-employment-repository";

function metadataContext(metadata: Stripe.Metadata | null): EmploymentContext | null {
  const tenantId = metadata?.tenant_id;
  const workspaceId = metadata?.workspace_id;
  const userId = metadata?.user_id;
  const safe = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
  if (![tenantId, workspaceId, userId].every((value) => typeof value === "string" && safe.test(value))) return null;
  return { tenantId: tenantId!, workspaceId: workspaceId!, userId: userId!, workspaceToken: "", isAnonymous: false, isNew: false, authMethod: "signed_assertion", sessionId: null, roles: [], scopes: [] };
}

export async function POST(request: NextRequest) {
  const configuration = billingConfigurationStatus();
  if (!configuration.configured || !configuration.webhookConfigured) return NextResponse.json({ error: "Billing webhook unavailable" }, { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  const rawBody = await request.text();
  let event: Stripe.Event;
  const stripe = new Stripe(configuration.secret);
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, configuration.webhookSecret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let eventContext: EmploymentContext | null = null;
  let customerId: string | null = null;
  let eventSubscriptionId: string | null = null;
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    eventContext = metadataContext(session.metadata);
    eventSubscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id ?? null;
    customerId = typeof session.customer === "string" ? session.customer : session.customer?.id ?? null;
  } else if (["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)) {
    const subscription = event.data.object as Stripe.Subscription;
    eventContext = metadataContext(subscription.metadata);
    eventSubscriptionId = subscription.id;
    customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
  }
  if (!eventContext || !customerId) return NextResponse.json({ received: true, handled: false });

  let subscriptions: Stripe.Subscription[];
  try {
    subscriptions = (await stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 })).data;
  } catch {
    return NextResponse.json({ error: "Billing provider unavailable" }, { status: 502 });
  }
  const matching = subscriptions.filter((subscription) => subscription.items.data.some((item) => item.price.id === configuration.priceId));
  const relatedSubscription = matching.find((subscription) => subscription.id === eventSubscriptionId) ?? matching[0] ?? null;
  if (!relatedSubscription) return NextResponse.json({ received: true, handled: false });
  const activeSubscription = matching.find((subscription) => ["active", "trialing"].includes(subscription.status)) ?? null;
  const context = metadataContext(activeSubscription?.metadata ?? null) ?? metadataContext(relatedSubscription.metadata) ?? eventContext;
  const subscriptionId = activeSubscription?.id ?? eventSubscriptionId;
  const active = Boolean(activeSubscription);

  const entitlement = EmploymentBillingEntitlementSchema.parse({
    id: `entitlement_${createHash("sha256").update(`${context.tenantId}:${context.workspaceId}:${context.userId}`).digest("hex").slice(0, 24)}`,
    tenantId: context.tenantId,
    workspaceId: context.workspaceId,
    userId: context.userId,
    plan: "pro",
    status: active ? "active" : "inactive",
    stripeCustomerId: customerId,
    stripeSubscriptionId: subscriptionId,
    updatedAt: new Date().toISOString()
  });
  await saveEmploymentBillingEntitlement(context, entitlement);
  await logAudit(context, { runId: null, action: "employment.billing.entitlement_updated", resourceType: "billing_entitlement", resourceId: entitlement.id, metadata: { status: entitlement.status, stripeEventType: event.type } });
  return NextResponse.json({ received: true, handled: true });
}
