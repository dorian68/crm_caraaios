import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { advanceSourcingRun, SourcingError } from "@/lib/prospect-sourcing-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 1024);
  if (invalid) return invalid;
  const id = z.string().uuid().safeParse((await context.params).id);
  if (!id.success) return crmError("Recherche introuvable.", 404, "SOURCING_NOT_FOUND");
  const parsed = z.object({}).strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return crmError("Corps de reprise invalide.", 422, "SOURCING_INVALID_REQUEST");
  try {
    return NextResponse.json({ run: advanceSourcingRun(id.data) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SourcingError) return crmError(error.message, error.status, error.code);
    return crmError("Impossible de poursuivre la recherche.", 503, "SOURCING_UNAVAILABLE");
  }
}
