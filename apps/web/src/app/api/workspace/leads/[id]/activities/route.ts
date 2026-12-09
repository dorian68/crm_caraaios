import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import {
  getWorkspaceLeadById,
  listWorkspaceLeadActivities,
  recordWorkspaceLeadActivity
} from "@/lib/workspace-db";
import { attachWorkspaceCookie, getWorkspaceContext, workspaceError } from "@/lib/workspace-http";

const activitySchema = z.object({
  type: z.enum(["approach", "manual_activity"]),
  occurredAt: z.string().datetime({ offset: true }).optional(),
  details: z.record(z.string(), z.unknown()).optional().refine((value) => {
    if (!value) return true;
    try { return JSON.stringify(value).length <= 8_000; } catch { return false; }
  }, "Détails trop volumineux.")
}).strict();

function validId(value: string) {
  return /^[0-9a-f-]{36}$/i.test(value);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!validId(id)) return workspaceError("Prospect invalide", 400);
  const context = getWorkspaceContext(request);
  if (!getWorkspaceLeadById(context.workspaceId, id)) return workspaceError("Prospect introuvable", 404);
  const limit = Number(request.nextUrl.searchParams.get("limit") ?? "100");
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) return workspaceError("Limite d’activités invalide", 422);
  return attachWorkspaceCookie(NextResponse.json({ activities: listWorkspaceLeadActivities(context.workspaceId, id, limit) }, { headers: { "Cache-Control": "no-store" } }), context);
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!validId(id)) return workspaceError("Prospect invalide", 400);
  let body: unknown;
  try { body = await request.json(); } catch { return workspaceError("Corps JSON invalide", 400); }
  const parsed = activitySchema.safeParse(body);
  if (!parsed.success) return workspaceError("Activité invalide", 422);
  const context = getWorkspaceContext(request);
  try {
    const activity = recordWorkspaceLeadActivity(context.workspaceId, id, parsed.data);
    if (!activity) return workspaceError("Prospect introuvable", 404);
    return attachWorkspaceCookie(NextResponse.json({ activity }, { status: 201, headers: { "Cache-Control": "no-store" } }), context);
  } catch {
    return workspaceError("Activité impossible à enregistrer", 422);
  }
}
