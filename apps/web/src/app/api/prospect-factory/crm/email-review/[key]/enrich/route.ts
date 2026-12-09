import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
import { refreshLemlistEnrichment, startLemlistEnrichment } from "@/lib/prospect-lemlist";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const keySchema = z.string().regex(/^(outreach|copywriting|source):[0-9a-f-]{36}$/i);
const inputSchema = z.object({expectedRevision:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
type Context = {params:Promise<{key:string}>};
export async function POST(request:NextRequest,context:Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  const key = keySchema.safeParse((await context.params).key);
  const input = inputSchema.safeParse(await request.json().catch(() => null));
  if (!key.success || !input.success) return crmError("Recherche de coordonnées invalide.",422,"INVALID_LEMLIST_REQUEST");
  try { return NextResponse.json(await startLemlistEnrichment(key.data,input.data.expectedRevision),{headers:{"Cache-Control":"no-store"}}); }
  catch (error) { return emailReviewErrorResponse(error); }
}
export async function GET(request:NextRequest,context:Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const key = keySchema.safeParse((await context.params).key);
  const job = z.string().uuid().safeParse(request.nextUrl.searchParams.get("job"));
  if (!key.success || !job.success) return crmError("Recherche lemlist invalide.",422,"INVALID_LEMLIST_REQUEST");
  try { return NextResponse.json(await refreshLemlistEnrichment(key.data,job.data),{headers:{"Cache-Control":"no-store"}}); }
  catch (error) { return emailReviewErrorResponse(error); }
}
