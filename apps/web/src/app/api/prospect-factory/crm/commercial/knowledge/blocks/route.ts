import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { knowledgeBlockCreateSchema } from "@/lib/commercial-knowledge-contract";
import { createKnowledgeBlock } from "@/lib/commercial-knowledge-db";
import { boundedJson, knowledgeFailure, knowledgeJson, knowledgeMutation } from "../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = knowledgeMutation(request); if (invalid) return invalid;
  try { return knowledgeJson({ block: createKnowledgeBlock(knowledgeBlockCreateSchema.parse(await boundedJson(request)), auth.role) }, 201); } catch (error) { return knowledgeFailure(error); }
}
