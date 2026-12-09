import "server-only";

import Stripe from "stripe";
import type { EmploymentContext } from "@/lib/guad-employment-auth";
import type { EmploymentBillingEntitlement } from "@/lib/guad-employment-contracts";

const environment = (process as unknown as { env: Record<string, string | undefined> }).env;

function publicBaseUrl(inputEnvironment: Record<string, string | undefined> = environment) {
  const raw = inputEnvironment.GUAD_PUBLIC_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") return null;
    return url.origin;
  } catch { return null; }
}

export function employmentPlan(context: EmploymentContext, entitlement?: EmploymentBillingEntitlement | null) {
  return entitlement?.status === "active" || context.scopes.includes("employment:pro") || context.roles.includes("employment_pro") ? "pro" as const : "free" as const;
}

export function billingConfigurationStatus(inputEnvironment: Record<string, string | undefined> = environment) {
  const secret = inputEnvironment.STRIPE_SECRET_KEY?.trim() ?? "";
  const priceId = inputEnvironment.STRIPE_EMPLOYMENT_PRO_PRICE_ID?.trim() ?? "";
  const webhookSecret = inputEnvironment.STRIPE_EMPLOYMENT_WEBHOOK_SECRET?.trim() ?? "";
  const baseUrl = publicBaseUrl(inputEnvironment);
  return {
    configured: /^sk_(test|live)_/.test(secret) && /^price_[A-Za-z0-9]+$/.test(priceId) && Boolean(baseUrl),
    mode: secret.startsWith("sk_live_") ? "live" as const : "test" as const,
    priceId,
    webhookSecret,
    webhookConfigured: /^whsec_/.test(webhookSecret),
    baseUrl,
    secret
  };
}

export type EmploymentPublicOffer = {
  available: boolean;
  displayPrice: string | null;
  amount: number | null;
  currency: string | null;
  interval: "day" | "week" | "month" | "year" | null;
  intervalCount: number | null;
  taxLabel: "TTC" | "HT + taxes" | null;
};

export function employmentPublicOfferFromPrice(price: Pick<Stripe.Price, "active" | "currency" | "unit_amount" | "recurring" | "tax_behavior">): EmploymentPublicOffer {
  if (!price.active || price.unit_amount === null || !price.recurring) return { available: false, displayPrice: null, amount: null, currency: null, interval: null, intervalCount: null, taxLabel: null };
  const interval = price.recurring.interval;
  const intervalCount = price.recurring.interval_count;
  const taxLabel = price.tax_behavior === "inclusive" ? "TTC" as const : "HT + taxes" as const;
  const amount = price.unit_amount / 100;
  const formatted = new Intl.NumberFormat("fr-FR", { style: "currency", currency: price.currency.toUpperCase(), minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount);
  const singular: Record<typeof interval, string> = { day: "jour", week: "semaine", month: "mois", year: "an" };
  const plural: Record<typeof interval, string> = { day: "jours", week: "semaines", month: "mois", year: "ans" };
  const period = intervalCount === 1 ? `/ ${singular[interval]}` : `/ ${intervalCount} ${plural[interval]}`;
  return { available: true, displayPrice: `${formatted} ${taxLabel} ${period}`, amount, currency: price.currency.toUpperCase(), interval, intervalCount, taxLabel };
}

export async function getEmploymentPublicOffer(): Promise<EmploymentPublicOffer> {
  const configuration = billingConfigurationStatus();
  if (!configuration.configured) return { available: false, displayPrice: null, amount: null, currency: null, interval: null, intervalCount: null, taxLabel: null };
  try {
    const stripe = new Stripe(configuration.secret);
    return employmentPublicOfferFromPrice(await stripe.prices.retrieve(configuration.priceId));
  } catch {
    return { available: false, displayPrice: null, amount: null, currency: null, interval: null, intervalCount: null, taxLabel: null };
  }
}

export async function createEmploymentCheckout(context: EmploymentContext) {
  if (context.isAnonymous) throw new Error("AUTHENTICATION_REQUIRED");
  const configuration = billingConfigurationStatus();
  if (!configuration.configured || !configuration.webhookConfigured || !configuration.baseUrl) throw new Error("BILLING_NOT_CONFIGURED");
  const stripe = new Stripe(configuration.secret);
  const offer = employmentPublicOfferFromPrice(await stripe.prices.retrieve(configuration.priceId));
  if (!offer.available) throw new Error("BILLING_PRICE_INVALID");
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: configuration.priceId, quantity: 1 }],
    allow_promotion_codes: true,
    automatic_tax: { enabled: true },
    client_reference_id: context.userId,
    metadata: { tenant_id: context.tenantId, workspace_id: context.workspaceId, user_id: context.userId, product: "guad_employment_pro" },
    subscription_data: { metadata: { tenant_id: context.tenantId, workspace_id: context.workspaceId, user_id: context.userId, product: "guad_employment_pro" } },
    success_url: `${configuration.baseUrl}/emploi/compte?paiement=succes&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${configuration.baseUrl}/emploi/offres?paiement=annule`
  });
  if (!session.url) throw new Error("BILLING_SESSION_INVALID");
  return { id: session.id, url: session.url };
}

export async function createEmploymentBillingPortal(context: EmploymentContext, customerId: string | null | undefined) {
  if (context.isAnonymous) throw new Error("AUTHENTICATION_REQUIRED");
  const configuration = billingConfigurationStatus();
  if (!configuration.configured || !configuration.webhookConfigured || !configuration.baseUrl) throw new Error("BILLING_NOT_CONFIGURED");
  if (!customerId || !/^cus_[A-Za-z0-9]+$/.test(customerId)) throw new Error("BILLING_CUSTOMER_MISSING");
  const stripe = new Stripe(configuration.secret);
  const session = await stripe.billingPortal.sessions.create({ customer: customerId, return_url: `${configuration.baseUrl}/emploi/compte` });
  if (!session.url) throw new Error("BILLING_SESSION_INVALID");
  return { id: session.id, url: session.url };
}
