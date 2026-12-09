import "server-only";

import { billingConfigurationStatus } from "@/lib/guad-employment-billing";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";

const environment = (process as unknown as { env: Record<string, string | undefined> }).env;

function productionHttpsUrl(value: string | undefined) {
  if (!value) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1";
  } catch { return false; }
}

export function employmentPublicReleaseStatus(inputEnvironment: Record<string, string | undefined> = environment) {
  const commercial = employmentCommercialConfiguration(inputEnvironment);
  const billing = billingConfigurationStatus(inputEnvironment);
  const legalReady = commercial.legalReady;
  const supportReady = Boolean(commercial.supportUrl);
  const publicBaseUrlReady = productionHttpsUrl(inputEnvironment.GUAD_PUBLIC_BASE_URL);
  const signInReady = productionHttpsUrl(commercial.signInUrl ?? undefined);
  const billingLiveReady = billing.configured && billing.webhookConfigured && billing.mode === "live" && publicBaseUrlReady;
  const commercialConfigurationReady = legalReady && supportReady && publicBaseUrlReady && signInReady && billingLiveReady;
  const publicReleaseApproved = inputEnvironment.EMPLOYMENT_PUBLIC_RELEASE_APPROVED?.trim() === "1";
  return {
    commercialConfigurationReady,
    publicReleaseApproved,
    checks: {
      commercialLegal: legalReady ? "ok" as const : "incomplete" as const,
      commercialSupport: supportReady ? "ok" as const : "unavailable" as const,
      commercialPublicBaseUrl: publicBaseUrlReady ? "ok" as const : "invalid" as const,
      commercialSignIn: signInReady ? "ok" as const : "unavailable" as const,
      commercialBilling: billingLiveReady ? "live" as const : "unavailable" as const,
      publicReleaseApproval: publicReleaseApproved ? "approved" as const : "missing" as const
    }
  };
}
