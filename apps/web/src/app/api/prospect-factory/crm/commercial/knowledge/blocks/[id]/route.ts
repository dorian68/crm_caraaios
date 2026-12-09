import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { CommercialKnowledgeError, getKnowledgeBlockVersion, updateKnowledgeBlock } from "@/lib/commercial-knowledge-db";
import { boundedJson, knowledgeFailure, knowledgeJson, knowledgeMutation } from "../../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  try { const id = z.string().uuid().parse((await context.params).id), raw = request.nextUrl.searchParams.get("version"); const block = getKnowledgeBlockVersion(id, raw ? z.coerce.number().int().min(1).parse(raw) : undefined); if (!block) throw new CommercialKnowledgeError("Bloc introuvable.", 404); return knowledgeJson({ block }); } catch (error) { return knowledgeFailure(error); }
}
export async function PATCH(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = knowledgeMutation(request); if (invalid) return invalid;
  try { return knowledgeJson({ block: updateKnowledgeBlock(z.string().uuid().parse((await context.params).id), await boundedJson(request), auth.role) }); } catch (error) { return knowledgeFailure(error); }
}
