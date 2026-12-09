import "server-only";

const environment = (process as unknown as { env: Record<string, string | undefined> }).env;

export type EmploymentCommercialConfiguration = {
  legalReady: boolean;
  companyName: string | null;
  companyForm: string | null;
  registration: string | null;
  vatNumber: string | null;
  address: string | null;
  contactEmail: string | null;
  privacyEmail: string | null;
  publicationDirector: string | null;
  hostName: string | null;
  hostAddress: string | null;
  mediatorName: string | null;
  mediatorUrl: string | null;
  cancellationTerms: string | null;
  refundPolicy: string | null;
  governingLaw: string | null;
  effectiveDate: string | null;
  supportUrl: string | null;
  signInUrl: string | null;
  missingFields: string[];
};

function boundedText(inputEnvironment: Record<string, string | undefined>, name: string, maximum = 500) {
  const value = inputEnvironment[name]?.trim();
  if (!value || value.length > maximum || /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) return null;
  return value;
}

function email(inputEnvironment: Record<string, string | undefined>, name: string) {
  const value = boundedText(inputEnvironment, name, 254);
  return value && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

function publicUrl(inputEnvironment: Record<string, string | undefined>, name: string, allowMailto = false) {
  const value = boundedText(inputEnvironment, name, 2_048);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || (allowMailto && url.protocol === "mailto:") || ((url.hostname === "localhost" || url.hostname === "127.0.0.1") && url.protocol === "http:")) return url.toString();
  } catch { /* invalid external configuration remains unavailable */ }
  return null;
}

function date(inputEnvironment: Record<string, string | undefined>, name: string) {
  const value = boundedText(inputEnvironment, name, 10);
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) return null;
  return value;
}

export function employmentCommercialConfiguration(inputEnvironment: Record<string, string | undefined> = environment): EmploymentCommercialConfiguration {
  const configuration = {
    companyName: boundedText(inputEnvironment, "GUAD_LEGAL_COMPANY_NAME", 180),
    companyForm: boundedText(inputEnvironment, "GUAD_LEGAL_COMPANY_FORM", 120),
    registration: boundedText(inputEnvironment, "GUAD_LEGAL_REGISTRATION", 180),
    vatNumber: boundedText(inputEnvironment, "GUAD_LEGAL_VAT_NUMBER", 80),
    address: boundedText(inputEnvironment, "GUAD_LEGAL_ADDRESS", 400),
    contactEmail: email(inputEnvironment, "GUAD_LEGAL_CONTACT_EMAIL"),
    privacyEmail: email(inputEnvironment, "GUAD_LEGAL_PRIVACY_EMAIL"),
    publicationDirector: boundedText(inputEnvironment, "GUAD_LEGAL_PUBLICATION_DIRECTOR", 180),
    hostName: boundedText(inputEnvironment, "GUAD_LEGAL_HOST_NAME", 180),
    hostAddress: boundedText(inputEnvironment, "GUAD_LEGAL_HOST_ADDRESS", 400),
    mediatorName: boundedText(inputEnvironment, "GUAD_LEGAL_MEDIATOR_NAME", 180),
    mediatorUrl: publicUrl(inputEnvironment, "GUAD_LEGAL_MEDIATOR_URL"),
    cancellationTerms: boundedText(inputEnvironment, "GUAD_LEGAL_CANCELLATION_TERMS", 1_500),
    refundPolicy: boundedText(inputEnvironment, "GUAD_LEGAL_REFUND_POLICY", 1_500),
    governingLaw: boundedText(inputEnvironment, "GUAD_LEGAL_GOVERNING_LAW", 500),
    effectiveDate: date(inputEnvironment, "GUAD_LEGAL_EFFECTIVE_DATE"),
    supportUrl: publicUrl(inputEnvironment, "NEXT_PUBLIC_EMPLOYMENT_SUPPORT_URL", true),
    signInUrl: publicUrl(inputEnvironment, "NEXT_PUBLIC_EMPLOYMENT_SIGN_IN_URL")
  };
  const required: Array<[keyof typeof configuration, string]> = [
    ["companyName", "raison sociale"], ["companyForm", "forme juridique"], ["registration", "immatriculation"],
    ["address", "adresse"], ["contactEmail", "contact"], ["privacyEmail", "contact vie privée"],
    ["publicationDirector", "direction de publication"], ["hostName", "hébergeur"], ["hostAddress", "adresse de l’hébergeur"],
    ["mediatorName", "médiateur"], ["mediatorUrl", "lien de médiation"], ["cancellationTerms", "résiliation"],
    ["refundPolicy", "remboursement"], ["governingLaw", "droit applicable"], ["effectiveDate", "date d’effet"]
  ];
  const missingFields = required.filter(([key]) => !configuration[key]).map(([, label]) => label);
  return { ...configuration, legalReady: missingFields.length === 0, missingFields };
}
