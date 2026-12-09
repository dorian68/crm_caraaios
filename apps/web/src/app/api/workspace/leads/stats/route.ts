import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getWorkspaceLeadActivityStats } from "@/lib/workspace-db";
import { attachWorkspaceCookie, getWorkspaceContext, workspaceError } from "@/lib/workspace-http";

const dateSchema = z.string().datetime({ offset: true });

function defaultWindow() {
  const now = new Date();
  const utcDay = now.getUTCDay();
  const daysSinceMonday = utcDay === 0 ? 6 : utcDay - 1;
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceMonday));
  return { from: from.toISOString(), to: now.toISOString() };
}

export function GET(request: NextRequest) {
  const context = getWorkspaceContext(request);
  const defaults = defaultWindow();
  const parameters = request.nextUrl.searchParams;
  const from = parameters.get("from") ?? defaults.from;
  const to = parameters.get("to") ?? defaults.to;
  const parsedFrom = dateSchema.safeParse(from);
  const parsedTo = dateSchema.safeParse(to);
  if (!parsedFrom.success || !parsedTo.success) return workspaceError("Fenêtre temporelle invalide", 422);
  try {
    const fromUtc = new Date(parsedFrom.data).toISOString();
    const toUtc = new Date(parsedTo.data).toISOString();
    const stats = getWorkspaceLeadActivityStats(context.workspaceId, fromUtc, toUtc);
    const target = 50;
    return attachWorkspaceCookie(NextResponse.json({
      ...stats,
      target: {
        approachedProspects: target,
        remaining: Math.max(0, target - stats.approachedProspects),
        met: stats.approachedProspects >= target
      }
    }, { headers: { "Cache-Control": "no-store" } }), context);
  } catch {
    return workspaceError("Les statistiques d’activité n’ont pas pu être calculées", 422);
  }
}
