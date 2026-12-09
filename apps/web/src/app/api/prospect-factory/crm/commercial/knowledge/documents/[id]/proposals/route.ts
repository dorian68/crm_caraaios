import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { KNOWLEDGE_KINDS } from "@/lib/commercial-knowledge-contract";
import { proposeKnowledgeBlocks } from "@/lib/commercial-knowledge-import";
import { boundedJson, knowledgeFailure, knowledgeJson, knowledgeMutation } from "../../../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = knowledgeMutation(request); if (invalid) return invalid;
  try { const input = z.object({ version: z.number().int().min(1).optional(), kind: z.enum(KNOWLEDGE_KINDS).optional() }).strict().parse(await boundedJson(request)); return knowledgeJson(proposeKnowledgeBlocks(z.string().uuid().parse((await context.params).id), input.version, input.kind)); } catch (error) { return knowledgeFailure(error); }
}
