import { NextRequest } from "next/server";
import { getFoncierParcel } from "@/lib/foncier-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierId } from "@/lib/foncier-validation";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  const { id } = await context.params;
  if (!foncierId.safeParse(id).success) return foncierResponse({ error: "Référence invalide.", code: "INVALID_INPUT" }, 422);
  try { const value = getFoncierParcel(id); return value ? foncierResponse(value) : foncierResponse({ error: "Parcelle absente du jeu publié actuel.", code: "NOT_FOUND" }, 404); } catch (error) { return foncierError(error); }
}
