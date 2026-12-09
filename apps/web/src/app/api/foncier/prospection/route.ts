import { NextRequest } from "next/server";
import { getFoncierParcel } from "@/lib/foncier-db";
import { addFoncierProspect, listFoncierProspects } from "@/lib/foncier-private-db";
import { foncierBody, foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierAddSchema, foncierProspectListSchema } from "@/lib/foncier-validation";
import { attachWorkspaceCookie, getWorkspaceContext } from "@/lib/workspace-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  const parsed = foncierProspectListSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return foncierResponse({ error: "Filtres de suivi invalides.", code: "INVALID_INPUT" }, 422);
  try { const context = getWorkspaceContext(request); return attachWorkspaceCookie(foncierResponse(listFoncierProspects(context.workspaceId, parsed.data)), context); } catch (error) { return foncierError(error); }
}
export async function POST(request: NextRequest) {
  const rejected = foncierGate(request, { mutation: true }); if (rejected) return rejected;
  try {
    const parsed = foncierAddSchema.safeParse(await foncierBody(request));
    if (!parsed.success) return foncierResponse({ error: "Parcelle invalide.", code: "INVALID_INPUT" }, 422);
    const detail = getFoncierParcel(parsed.data.parcelId);
    if (!detail) return foncierResponse({ error: "Parcelle absente du jeu publié actuel.", code: "NOT_FOUND" }, 404);
    const context = getWorkspaceContext(request), value = addFoncierProspect(context.workspaceId, detail);
    return attachWorkspaceCookie(foncierResponse(value, value.created ? 201 : 200), context);
  } catch (error) { return foncierError(error); }
}
