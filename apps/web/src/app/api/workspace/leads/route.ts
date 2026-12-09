import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { saveWorkspaceLead } from "@/lib/workspace-db";
import { attachWorkspaceCookie, getWorkspaceContext, workspaceError } from "@/lib/workspace-http";

const leadSchema = z.object({
  siren: z.string().regex(/^\d{9}$/),
  companyName: z.string().trim().min(1).max(240),
  commune: z.string().max(120).default(""),
  sector: z.string().max(180).default(""),
  status: z.enum(["qualifier", "a_contacter", "contacte", "relance", "opportunite", "gagne", "perdu"]).default("qualifier"),
  priority: z.enum(["high", "normal", "low"]).default("normal"),
  notes: z.string().max(10_000).default(""),
  nextActionAt: z.string().datetime().nullable().optional(),
  lastContactedAt: z.string().datetime().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([])
}).strict();

export async function POST(request: NextRequest) {
  const context = getWorkspaceContext(request);
  let body: unknown;
  try { body = await request.json(); } catch { return workspaceError("Corps JSON invalide", 400); }
  const parsed = leadSchema.safeParse(body);
  if (!parsed.success) return workspaceError("Prospect invalide", 422);
  const lead = saveWorkspaceLead(context.workspaceId, { ...parsed.data, nextActionAt: parsed.data.nextActionAt ?? null, lastContactedAt: parsed.data.lastContactedAt ?? null }, { source: "pipeline_add", patchKeys: Object.keys(parsed.data) });
  return attachWorkspaceCookie(NextResponse.json({ lead }, { status: 201 }), context);
}
