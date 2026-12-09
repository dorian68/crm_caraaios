import { NextRequest } from "next/server";
import { z } from "zod";
import { FONCIER_PRICE_LAND_CULTURES } from "@/lib/foncier-price-contract";
import { getFoncierPrice } from "@/lib/foncier-price-db";
import { foncierGate, foncierResponse } from "@/lib/foncier-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const foncierPriceSchema = z.object({
  commune: z.string().regex(/^971\d{2}$/).refine(value => value !== "97123" && value !== "97127"),
  assetType: z.enum(["apartment", "land"]), surfaceM2: z.coerce.number().finite().positive().max(100_000_000),
  landCulture: z.enum(FONCIER_PRICE_LAND_CULTURES).optional(), limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
}).strict().refine(input => input.assetType === "land" ? Boolean(input.landCulture) : input.landCulture === undefined, "Le segment de terrain doit être explicite et distinct du segment appartement.");
function noIndex(response: Response) { response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive"); return response; }
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return noIndex(rejected);
  const parsed = foncierPriceSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return noIndex(foncierResponse({ status: "invalid_input", estimate: null, error: "Renseigner une commune, un segment et une surface positive. Pour un terrain, choisir sa culture fiscale de comparaison.", code: "INVALID_INPUT" }, 422));
  const result = getFoncierPrice(parsed.data);
  return noIndex(foncierResponse(result, result.status === "configuration_required" ? 503 : 200));
}
