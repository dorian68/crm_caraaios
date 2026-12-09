import { NextResponse } from "next/server";
import { z } from "zod";
import { addCvMarketFeedback, getCvMarketRun } from "@/lib/cv-market-store";

const feedbackSchema = z.object({ recommendationId: z.string().min(1).max(200), label: z.enum(["useful", "not_relevant", "wrong_company", "unsupported_claim", "outdated_source", "other"]), detail: z.string().max(500).optional().nullable() });

export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  const { runId } = await context.params;
  if (!getCvMarketRun(runId)) return NextResponse.json({ error: "Run CV introuvable ou expiré" }, { status: 404 });
  const parsed = feedbackSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Feedback invalide" }, { status: 422 });
  const feedback = addCvMarketFeedback({ runId, ...parsed.data });
  return NextResponse.json({ accepted: Boolean(feedback), feedback }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
}
