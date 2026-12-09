import { NextRequest, NextResponse } from "next/server";
import { getWebPresenceQueue } from "@/lib/web-presence";

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const rawStatus = params.get("status") ?? "missing";
  const status = ["missing", "incomplete", "all"].includes(rawStatus) ? rawStatus as "missing" | "incomplete" | "all" : "missing";
  const limit = Number(params.get("limit") ?? "50");
  const data = getWebPresenceQueue({
    status,
    commune: params.get("commune")?.trim() || undefined,
    sector: params.get("sector")?.trim() || undefined,
    limit: Number.isFinite(limit) ? limit : 50
  });
  return NextResponse.json(data, {
    headers: { "Cache-Control": "private, max-age=300, stale-while-revalidate=600" }
  });
}
