import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { archiveKnowledgeDocument, CommercialKnowledgeError, getKnowledgeDocumentVersion, listKnowledgeDocumentVersions } from "@/lib/commercial-knowledge-db";
import { boundedJson, knowledgeFailure, knowledgeJson, knowledgeMutation } from "../../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  try { const id = z.string().uuid().parse((await context.params).id), raw = request.nextUrl.searchParams.get("version"), version = raw ? z.coerce.number().int().min(1).max(1000000).parse(raw) : undefined; const document = getKnowledgeDocumentVersion(id, version); if (!document) throw new CommercialKnowledgeError("Document introuvable.", 404); return knowledgeJson({ document, versions: listKnowledgeDocumentVersions(id) }); } catch (error) { return knowledgeFailure(error); }
}
export async function PATCH(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = knowledgeMutation(request); if (invalid) return invalid;
  try { const input = z.object({ action: z.literal("archive"), expectedVersion: z.number().int().min(1) }).strict().parse(await boundedJson(request)); return knowledgeJson({ document: archiveKnowledgeDocument(z.string().uuid().parse((await context.params).id), input.expectedVersion) }); } catch (error) { return knowledgeFailure(error); }
}
