import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { listCommercialKnowledge } from "@/lib/commercial-knowledge-db";
import { knowledgeFailure, knowledgeJson } from "./_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) { const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth; try { return knowledgeJson(listCommercialKnowledge()); } catch (error) { return knowledgeFailure(error); } }
