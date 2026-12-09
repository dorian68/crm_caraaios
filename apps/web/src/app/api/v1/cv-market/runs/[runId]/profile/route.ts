import { NextResponse } from "next/server";
import { z } from "zod";
import { getCvMarketRun, updateCvMarketRun } from "@/lib/cv-market-store";

const itemSchema = z.object({ id: z.string().max(120), label: z.string().max(160), normalizedLabel: z.string().max(160), confidence: z.number().min(0).max(1), status: z.enum(["extracted", "inferred", "user_confirmed", "needs_confirmation", "excluded"]), evidence: z.array(z.string().max(240)).max(5) });
const profilePatchSchema = z.object({
  role: z.string().max(160).nullable().optional(),
  roleFamily: z.string().max(160).nullable().optional(),
  roles: z.array(itemSchema).max(20).optional(),
  skills: z.array(z.string().max(120)).max(50).optional(),
  skillItems: z.array(itemSchema).max(80).optional(),
  excludedSkills: z.array(z.string().max(120)).max(50).optional(),
  sectors: z.array(z.string().max(120)).max(20).optional(),
  seniority: z.enum(["débutant", "intermédiaire", "senior", "non précisé"]).optional(),
  location: z.string().max(120).nullable().optional(),
  keywords: z.array(z.string().max(120)).max(60).optional(),
  unknowns: z.array(z.string().max(240)).max(30).optional(),
  constraints: z.object({ communes: z.array(z.string().max(120)).max(30).optional(), radiusKm: z.number().min(0).max(250).nullable().optional(), workMode: z.array(z.string().max(80)).max(10).optional(), contractTypes: z.array(z.string().max(80)).max(10).optional(), languages: z.array(z.string().max(80)).max(20).optional() }).optional()
});

export async function PATCH(request: Request, context: { params: Promise<{ runId: string }> }) {
  const { runId } = await context.params;
  const run = getCvMarketRun(runId);
  if (!run) return NextResponse.json({ error: "Run CV introuvable ou expiré" }, { status: 404 });
  if (run.status !== "awaiting_user_confirmation") return NextResponse.json({ error: "Le profil n’est plus modifiable à cette étape" }, { status: 409 });
  const parsed = profilePatchSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Profil invalide" }, { status: 422 });
  const profile = { ...run.profile, ...parsed.data, profileId: run.profileId, schemaVersion: run.metadata.schemaVersion, privacy: run.profile.privacy };
  updateCvMarketRun(runId, { profile });
  return NextResponse.json({ runId, profileId: run.profileId, status: run.status, profile }, { headers: { "Cache-Control": "private, no-store" } });
}
