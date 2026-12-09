import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { getPipelineJob } from "@/lib/b2b-orchestrator-db";
import { pipelineMarkdown } from "@/lib/b2b-orchestrator-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(
  request: NextRequest,
  c: { params: Promise<{ id: string }> },
) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const job = getPipelineJob((await c.params).id);
  if (!job)
    return NextResponse.json({ error: "Lot introuvable." }, { status: 404 });
  return new NextResponse(pipelineMarkdown(job), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="caraaios-b2b-${job.id}.md"`,
      "Cache-Control": "no-store",
    },
  });
}
