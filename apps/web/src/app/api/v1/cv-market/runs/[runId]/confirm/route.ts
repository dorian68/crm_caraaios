import { NextResponse } from "next/server";
import { z } from "zod";
import { recommendCompaniesForCv, type CvIntent } from "@/lib/cv-market-intelligence";
import { getCvMarketRun, updateCvMarketRun } from "@/lib/cv-market-store";

const confirmSchema = z.object({
  intent: z.enum(["employment", "spontaneous_application"]).default("employment"),
  sector: z.string().trim().max(120).optional().default(""),
  commune: z.string().trim().max(120).optional().default(""),
  radiusKm: z.number().min(0).max(250).nullable().optional(),
  workMode: z.array(z.string().max(80)).max(10).optional().default([]),
  contractTypes: z.array(z.string().max(80)).max(10).optional().default([]),
  languages: z.array(z.string().max(80)).max(20).optional().default([]),
  limit: z.number().int().min(4).max(20).optional().default(12)
});

export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  const { runId } = await context.params;
  const run = getCvMarketRun(runId);
  if (!run) return NextResponse.json({ error: "Run CV introuvable ou expiré" }, { status: 404 });
  if (run.status !== "awaiting_user_confirmation") return NextResponse.json({ error: "Ce run a déjà été confirmé" }, { status: 409 });
  const parsed = confirmSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Paramètres de recherche invalides" }, { status: 422 });
  const startedAt = Date.now();
  const filters = { sector: parsed.data.sector || null, commune: parsed.data.commune || null, radiusKm: parsed.data.radiusKm ?? null, workMode: parsed.data.workMode, contractTypes: parsed.data.contractTypes, languages: parsed.data.languages };
  updateCvMarketRun(runId, { status: "planning_queries", intent: parsed.data.intent as CvIntent, filters, profile: { ...run.profile, intent: parsed.data.intent as CvIntent, constraints: { ...run.profile.constraints, communes: parsed.data.commune ? [parsed.data.commune] : run.profile.constraints?.communes, radiusKm: parsed.data.radiusKm ?? run.profile.constraints?.radiusKm, workMode: parsed.data.workMode, contractTypes: parsed.data.contractTypes, languages: parsed.data.languages } } });
  try {
    updateCvMarketRun(runId, { status: "retrieving_candidates" });
    const recommendations = await recommendCompaniesForCv({ ...run.profile, intent: parsed.data.intent as CvIntent }, { sector: parsed.data.sector || undefined, commune: parsed.data.commune || undefined, limit: parsed.data.limit, intent: parsed.data.intent as CvIntent });
    const status = recommendations.some((recommendation) => recommendation.abstained) ? "ready_with_abstentions" : "ready";
    const metadata = { ...run.metadata, generatedAt: new Date().toISOString(), latencyMs: Date.now() - startedAt, error: null };
    const updated = updateCvMarketRun(runId, { status, recommendations, metadata });
    return NextResponse.json(updated, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const metadata = { ...run.metadata, latencyMs: Date.now() - startedAt, error: error instanceof Error ? error.message : "Classement indisponible" };
    updateCvMarketRun(runId, { status: "retryable_error", metadata });
    return NextResponse.json({ error: metadata.error, runId, status: "retryable_error" }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
  }
}
