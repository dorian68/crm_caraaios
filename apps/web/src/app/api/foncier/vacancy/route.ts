import { NextRequest } from "next/server";
import { searchFoncierVacancy } from "@/lib/foncier-vacancy-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierVacancySchema } from "@/lib/foncier-validation";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  const parsed = foncierVacancySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return foncierResponse({ error: "Filtres de vacance invalides.", code: "INVALID_INPUT" }, 422);
  try { return foncierResponse(searchFoncierVacancy(parsed.data)); } catch (error) { return foncierError(error); }
}
