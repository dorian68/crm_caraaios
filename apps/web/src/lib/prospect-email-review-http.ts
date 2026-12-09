import "server-only";
import { crmError } from "./prospect-factory-crm-http";
import { EmailReviewError } from "./prospect-email-review-db";
export function emailReviewErrorResponse(error: unknown) {
  if (error instanceof EmailReviewError) return crmError(error.message,error.status,error.code);
  console.error("Email review failed",error instanceof Error ? error.name : "UnknownError");
  return crmError("La file des e-mails est momentanément indisponible. Réessayez.",503,"EMAIL_REVIEW_UNAVAILABLE");
}
