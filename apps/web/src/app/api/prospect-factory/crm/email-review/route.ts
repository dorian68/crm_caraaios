import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { listEmailReviewCards } from "@/lib/prospect-email-review-db";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
import { gmailConnectionStatus, disconnectGmail } from "@/lib/prospect-gmail";
import { lemlistStatus } from "@/lib/prospect-lemlist";
import { emailListStatus } from "@/lib/prospect-email-list";
import { gmailSchedulerStatus, reconcileEmailSchedules } from "@/lib/prospect-email-schedule";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  try {
    const [scheduler,reconciliation] = await Promise.all([gmailSchedulerStatus(),reconcileEmailSchedules()]);
    const cards = listEmailReviewCards();
    return NextResponse.json({cards,counts:{ready:cards.filter((card) => ["ready","failed","sending","unknown"].includes(card.state)).length,
      review:cards.filter((card) => card.state === "review").length,sent:cards.filter((card) => card.state === "sent").length,
      scheduled:cards.filter((card) => ["scheduling","scheduled","schedule_unknown","schedule_failed"].includes(card.state)).length,
      incomplete:cards.filter((card) => !["sent","scheduling","scheduled","schedule_unknown","schedule_failed"].includes(card.state) && card.blockers.length).length},mailbox:gmailConnectionStatus(),scheduler,reconciliation,lemlist:lemlistStatus(),emailList:emailListStatus()}, {headers:{"Cache-Control":"no-store"}});
  } catch (error) { return emailReviewErrorResponse(error); }
}
export async function DELETE(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  try { await disconnectGmail(); return NextResponse.json({mailbox:gmailConnectionStatus()},{headers:{"Cache-Control":"no-store"}}); }
  catch (error) { return emailReviewErrorResponse(error); }
}
