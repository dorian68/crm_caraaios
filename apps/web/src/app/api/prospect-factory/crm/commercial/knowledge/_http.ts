import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { CommercialKnowledgeError } from "@/lib/commercial-knowledge-db";
export const knowledgeJson = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "no-store" } });
export function knowledgeFailure(error: unknown) { return knowledgeJson({ error: error instanceof CommercialKnowledgeError ? error.message : error instanceof ZodError ? "Les informations du document ou du bloc sont invalides." : "Cette opération sur la bibliothèque n’a pas abouti." }, error instanceof CommercialKnowledgeError ? error.status : error instanceof ZodError ? 422 : 503); }
export function knowledgeMutation(request: NextRequest, multipart = false) {
  if (!multipart) return validateProspectCrmMutation(request, 1000000);
  const headers = new Headers(request.headers); headers.set("content-type", "application/json"); headers.set("content-length", "0");
  return validateProspectCrmMutation(new NextRequest(request.url, { method: request.method, headers }), 1000000);
}
export async function boundedBody(request: NextRequest, maximum: number) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > maximum) throw new CommercialKnowledgeError("Le document dépasse la taille autorisée.", 413);
  const reader = request.body?.getReader(); if (!reader) throw new CommercialKnowledgeError("Corps de document absent.");
  const chunks: Uint8Array[] = []; let total = 0;
  while (true) { const part = await reader.read(); if (part.done) break; total += part.value.length; if (total > maximum) { await reader.cancel(); throw new CommercialKnowledgeError("Le document dépasse la taille autorisée.", 413); } chunks.push(part.value); }
  const bytes = new Uint8Array(total); let offset = 0; for (const part of chunks) { bytes.set(part, offset); offset += part.length; } return bytes;
}
export async function boundedJson(request: NextRequest) { const bytes = await boundedBody(request, 1000000); try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new CommercialKnowledgeError("Corps JSON invalide."); } }
