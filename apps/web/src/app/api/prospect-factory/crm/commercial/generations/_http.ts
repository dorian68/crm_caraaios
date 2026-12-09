import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { CommercialGenerationError } from "@/lib/commercial-generation-db";
import { CommercialKnowledgeError } from "@/lib/commercial-knowledge-db";
export function generationFailure(error: unknown) {
  if (error instanceof CommercialGenerationError || error instanceof CommercialKnowledgeError) return NextResponse.json({ error: error.message, code: error instanceof CommercialGenerationError ? error.code : "KNOWLEDGE_NOT_READY" }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  if (error instanceof ZodError) return NextResponse.json({ error: error.issues.map(i => i.message).join(" "), code: "INVALID_GENERATION_INPUT" }, { status: 422, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ error: error instanceof Error ? error.message : "La rédaction commerciale n’a pas abouti.", code: "GENERATION_FAILED" }, { status: 503, headers: { "Cache-Control": "no-store" } });
}
