import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { applyWebEnrichment, getWebEnrichment, queueWebEnrichment, WebEnrichmentError } from "@/lib/prospect-web-enrichment";
import { startWebEnrichmentWorker } from "@/lib/prospect-web-worker";
import { webEnrichmentSettings } from "@/lib/prospect-web-discovery";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const enrichmentMode = z.enum(["full", "contacts"]);
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("search"), requestId: z.string().trim().min(1).max(180), website: z.string().url().max(2048).optional(), mode: enrichmentMode.optional() }).strict(),
  z.object({ action: z.literal("apply"), runId: z.string().uuid(), candidateIds: z.array(z.string().min(1).max(80)).min(1).max(60), expectedVersion: z.number().int().min(1) }).strict()
]);
type Context = { params: Promise<{ id: string }> };
function failure(error: unknown) { return crmError(error instanceof WebEnrichmentError ? error.message : "L’enrichissement n’a pas abouti. Vos données CRM ont été conservées.", error instanceof WebEnrichmentError ? error.status : 503, "WEB_ENRICHMENT_FAILED"); }
export async function GET(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const mode = enrichmentMode.optional().safeParse(request.nextUrl.searchParams.get("mode") ?? undefined);
  if (!mode.success) return crmError("Le type de recherche est invalide.", 422, "INVALID_WEB_ENRICHMENT");
  try { const run = getWebEnrichment((await context.params).id, mode.data); if (run?.state === "queued" || run?.state === "running") startWebEnrichmentWorker(); return NextResponse.json({ run, settings: webEnrichmentSettings(mode.data) }, { headers: { "Cache-Control": "no-store" } }); } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request); if (invalid) return invalid;
  const parsed = schema.safeParse(await request.json().catch(() => null)); if (!parsed.success) return crmError("La demande d’enrichissement est invalide.", 422, "INVALID_WEB_ENRICHMENT");
  try { const id = (await context.params).id; if (parsed.data.action === "search") { const run = queueWebEnrichment(id, parsed.data); if (run.state === "queued" || run.state === "running") startWebEnrichmentWorker(); return NextResponse.json({ run }, { status: 202, headers: { "Cache-Control": "no-store" } }); } return NextResponse.json(applyWebEnrichment(id, parsed.data, auth.role), { headers: { "Cache-Control": "no-store" } }); } catch (error) { return failure(error); }
}
