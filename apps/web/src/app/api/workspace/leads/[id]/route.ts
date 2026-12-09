import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { deleteWorkspaceLead, updateWorkspaceLead } from "@/lib/workspace-db";
import { attachWorkspaceCookie, getWorkspaceContext, workspaceError } from "@/lib/workspace-http";

const updateSchema = z.object({
  companyName: z.string().trim().min(1).max(240).optional(),
  commune: z.string().max(120).optional(),
  sector: z.string().max(180).optional(),
  status: z.enum(["qualifier", "a_contacter", "contacte", "relance", "opportunite", "gagne", "perdu"]).optional(),
  priority: z.enum(["high", "normal", "low"]).optional(),
  notes: z.string().max(10_000).optional(),
  nextActionAt: z.string().datetime().nullable().optional(),
  lastContactedAt: z.string().datetime().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional()
}).strict();

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return workspaceError("Prospect invalide", 400);
  let body: unknown;
  try { body = await request.json(); } catch { return workspaceError("Corps JSON invalide", 400); }
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return workspaceError("Mise à jour invalide", 422);
  const context = getWorkspaceContext(request);
  const lead = updateWorkspaceLead(context.workspaceId, id, parsed.data);
  if (!lead) return workspaceError("Prospect introuvable", 404);
  return attachWorkspaceCookie(NextResponse.json({ lead }), context);
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return workspaceError("Prospect invalide", 400);
  const context = getWorkspaceContext(request);
  if (!deleteWorkspaceLead(context.workspaceId, id)) return workspaceError("Prospect introuvable", 404);
  return attachWorkspaceCookie(NextResponse.json({ deleted: true }), context);
}
