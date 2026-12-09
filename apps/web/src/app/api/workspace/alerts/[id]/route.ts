import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { deleteWorkspaceAlert, updateWorkspaceAlert } from "@/lib/workspace-db";
import { attachWorkspaceCookie, getWorkspaceContext, workspaceError } from "@/lib/workspace-http";

const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  query: z.string().trim().max(180).optional(),
  sector: z.string().trim().max(160).optional(),
  commune: z.string().trim().max(120).optional(),
  enabled: z.boolean().optional(),
  frequency: z.enum(["daily", "weekly"]).optional(),
  lastRunAt: z.string().datetime().nullable().optional()
}).strict();

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return workspaceError("Alerte invalide", 400);
  let body: unknown;
  try { body = await request.json(); } catch { return workspaceError("Corps JSON invalide", 400); }
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return workspaceError("Mise à jour invalide", 422);
  const context = getWorkspaceContext(request);
  const alert = updateWorkspaceAlert(context.workspaceId, id, parsed.data);
  if (!alert) return workspaceError("Alerte introuvable", 404);
  return attachWorkspaceCookie(NextResponse.json({ alert }), context);
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return workspaceError("Alerte invalide", 400);
  const context = getWorkspaceContext(request);
  if (!deleteWorkspaceAlert(context.workspaceId, id)) return workspaceError("Alerte introuvable", 404);
  return attachWorkspaceCookie(NextResponse.json({ deleted: true }), context);
}
