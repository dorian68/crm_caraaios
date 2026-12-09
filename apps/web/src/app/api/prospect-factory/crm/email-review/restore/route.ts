import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { EMAIL_REVIEW_RESTORE_BATCH_SIZE, type EmailReviewCard, type EmailReviewRestoreResult } from "@/lib/prospect-email-review-contract";
import { EmailReviewError, getEmailReviewCard, updateEmailReview } from "@/lib/prospect-email-review-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const inputSchema = z.object({
  cards: z.array(z.object({
    id: z.string().regex(/^(outreach|copywriting|source):[0-9a-f-]{36}$/i),
    expectedRevision: z.string().regex(/^[0-9a-f]{64}$/)
  }).strict()).min(1).max(EMAIL_REVIEW_RESTORE_BATCH_SIZE)
    .refine(cards => new Set(cards.map(card => card.id)).size === cards.length)
}).strict();

export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return crmError("La sélection d’e-mails est invalide. Actualisez la liste puis réessayez.", 422, "INVALID_EMAIL_REVIEW_SELECTION");

  const results = input.data.cards.map(({ id, expectedRevision }): EmailReviewRestoreResult => {
    let card: EmailReviewCard | undefined;
    try {
      card = getEmailReviewCard(id);
      if (card.state !== "review") throw new EmailReviewError("Cet e-mail ne fait plus partie de la liste « À revoir ».", "EMAIL_REVIEW_STATE_CHANGED");
      return { id, ok: true, card: updateEmailReview(id, expectedRevision, "ready") };
    } catch (error) {
      if (error instanceof EmailReviewError) return { id, ok: false, error: error.message, code: error.code, card };
      console.error("Email review restore failed", error instanceof Error ? error.name : "UnknownError");
      return { id, ok: false, error: "Le déplacement de cet e-mail a échoué. Réessayez.", code: "EMAIL_REVIEW_UNAVAILABLE", card };
    }
  });
  return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
}
