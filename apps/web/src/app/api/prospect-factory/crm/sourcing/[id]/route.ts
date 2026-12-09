import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError } from "@/lib/prospect-factory-crm-http";
import { sourcingPageSchema } from "@/lib/prospect-sourcing-contract";
import { getSourcingPage, SourcingError } from "@/lib/prospect-sourcing-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const id = z.string().uuid().safeParse((await context.params).id);
  if (!id.success) return crmError("Recherche introuvable.", 404, "SOURCING_NOT_FOUND");
  const query = sourcingPageSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return crmError("Pagination des entreprises invalide.", 422, "SOURCING_INVALID_PAGE");
  try {
    return NextResponse.json(getSourcingPage(id.data, query.data), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SourcingError) return crmError(error.message, error.status, error.code);
    return crmError("Impossible de lire les entreprises de cette recherche.", 503, "SOURCING_UNAVAILABLE");
  }
}
