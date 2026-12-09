import { NextRequest } from "next/server";
import { searchFoncierParcels } from "@/lib/foncier-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierSearchSchema } from "@/lib/foncier-validation";
import { scopedFoncierParcelIds } from "@/lib/foncier-private-db";
import { attachWorkspaceCookie, getWorkspaceContext } from "@/lib/workspace-http";
import type { FoncierQualificationStatus } from "@/lib/foncier-contract";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  const parsed = foncierSearchSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return foncierResponse({ error: "Filtres fonciers invalides.", code: "INVALID_INPUT", issues: parsed.error.issues.map(issue => ({ path: issue.path.join("."), message: issue.message })) }, 422);
  try {
    const { qualification, commune, ...input } = parsed.data;
    const context = qualification ? getWorkspaceContext(request) : null;
    const ids = context ? scopedFoncierParcelIds(context.workspaceId, qualification === "followed" || qualification === "untracked" ? undefined : qualification as FoncierQualificationStatus) : undefined;
    const result = searchFoncierParcels({ ...input, communes: commune ? [...new Set(commune.split(","))] : [], privateParcelIds: qualification === "untracked" ? undefined : ids, excludedPrivateParcelIds: qualification === "untracked" ? ids : undefined });
    const response = foncierResponse(result);
    return context ? attachWorkspaceCookie(response, context) : response;
  } catch (error) { return foncierError(error); }
}
