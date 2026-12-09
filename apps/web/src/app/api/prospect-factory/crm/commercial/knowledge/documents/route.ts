import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { knowledgeDocumentInputSchema } from "@/lib/commercial-knowledge-contract";
import { CommercialKnowledgeError, saveKnowledgeDocument } from "@/lib/commercial-knowledge-db";
import { importKnowledgeFile, KNOWLEDGE_MAX_FILE_BYTES } from "@/lib/commercial-knowledge-import";
import { boundedBody, boundedJson, knowledgeFailure, knowledgeJson, knowledgeMutation } from "../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const multipart = request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data") || false;
  const invalid = knowledgeMutation(request, multipart); if (invalid) return invalid;
  try {
    if (!multipart) return knowledgeJson({ document: saveKnowledgeDocument(knowledgeDocumentInputSchema.parse(await boundedJson(request))) }, 201);
    const bytes = await boundedBody(request, KNOWLEDGE_MAX_FILE_BYTES + 65536);
    const form = await new Response(bytes.buffer as ArrayBuffer, { headers: { "content-type": request.headers.get("content-type")! } }).formData();
    const permitted = ["file", "title", "documentId", "expectedVersion", "sourceDate"];
    if ([...form.keys()].some(key => !permitted.includes(key)) || permitted.some(key => form.getAll(key).length > 1)) throw new CommercialKnowledgeError("Le formulaire contient un champ inattendu ou répété.");
    const file = form.get("file"); if (!(file instanceof File) || !file.size) throw new CommercialKnowledgeError("Ajoutez un document à importer.");
    const imported = await importKnowledgeFile({ bytes: new Uint8Array(await file.arrayBuffer()), fileName: file.name, mimeType: file.type });
    const input = knowledgeDocumentInputSchema.parse({ title: String(form.get("title") || file.name), text: imported.text, ...(form.get("documentId") ? { documentId: String(form.get("documentId")) } : {}), ...(form.get("expectedVersion") ? { expectedVersion: Number(form.get("expectedVersion")) } : {}), sourceDate: form.get("sourceDate") ? String(form.get("sourceDate")) : null });
    return knowledgeJson({ document: saveKnowledgeDocument({ ...input, ...imported }) }, 201);
  } catch (error) { return knowledgeFailure(error); }
}
