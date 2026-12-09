import { NextRequest } from "next/server";
import { updateFoncierProspect } from "@/lib/foncier-private-db";
import { foncierBody, foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierId, foncierProspectPatchSchema } from "@/lib/foncier-validation";
import { attachWorkspaceCookie, getWorkspaceContext } from "@/lib/workspace-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  const rejected = foncierGate(request, { mutation: true }); if (rejected) return rejected;
  try {
    const { id } = await route.params, parsed = foncierProspectPatchSchema.safeParse(await foncierBody(request));
    if (!foncierId.safeParse(id).success || !parsed.success) return foncierResponse({ error: "Qualification invalide.", code: "INVALID_INPUT" }, 422);
    const context = getWorkspaceContext(request);
    return attachWorkspaceCookie(foncierResponse({ prospect: updateFoncierProspect(context.workspaceId, id, parsed.data) }), context);
  } catch (error) { return foncierError(error); }
}
