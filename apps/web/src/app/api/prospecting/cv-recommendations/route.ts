import { NextResponse } from "next/server";
import { z } from "zod";
import { extractCvProfile, recommendCompaniesForCv } from "@/lib/cv-market-intelligence";

const requestSchema = z.object({
  cvText: z.string().trim().min(40, "Le texte du CV est trop court").max(50_000),
  sector: z.string().trim().max(120).optional().default(""),
  commune: z.string().trim().max(120).optional().default(""),
  limit: z.number().int().min(4).max(20).optional().default(12)
});

export async function POST(request: Request) {
  try {
    const body = await request.json() as unknown;
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Profil CV invalide" }, { status: 422 });
    const profile = extractCvProfile(parsed.data.cvText);
    const recommendations = await recommendCompaniesForCv(profile, {
      sector: parsed.data.sector || undefined,
      commune: parsed.data.commune || undefined,
      limit: parsed.data.limit
    });
    return NextResponse.json({
      profile,
      recommendations,
      metadata: {
        generatedAt: new Date().toISOString(),
        methodology: "Profil CV structuré localement puis croisé avec l’adéquation métier, les offres publiées, les signaux de demande et la qualité des preuves. Une donnée absente reste neutre et diminue seulement la confiance.",
        privacy: "Le texte du CV n’est pas persisté par cette route; seul le résultat affiché côté navigateur peut être enregistré explicitement par l’utilisateur."
      }
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Recommandation indisponible" }, { status: 500 });
  }
}
