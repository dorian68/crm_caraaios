import { NextResponse } from "next/server";
import { deleteCvMarketProfile } from "@/lib/cv-market-store";

export async function DELETE(_request: Request, context: { params: Promise<{ profileId: string }> }) {
  const { profileId } = await context.params;
  const deleted = deleteCvMarketProfile(profileId);
  if (!deleted) return NextResponse.json({ error: "Profil CV introuvable ou déjà supprimé" }, { status: 404 });
  return new NextResponse(null, { status: 204, headers: { "Cache-Control": "private, no-store" } });
}
