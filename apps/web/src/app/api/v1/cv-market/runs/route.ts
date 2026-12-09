import { NextResponse } from "next/server";
import { z } from "zod";
import { extractCvDocument, extractCvFormData, CvDocumentError } from "@/lib/cv-document-extractor";
import { extractCvProfile, type CvIntent } from "@/lib/cv-market-intelligence";
import { createCvMarketRun } from "@/lib/cv-market-store";

const intentSchema = z.enum(["employment", "spontaneous_application"]).nullable().optional();

function errorResponse(error: unknown) {
  const status = error instanceof CvDocumentError ? error.code === "unsupported_type" || error.code === "too_large" || error.code === "invalid_file" || error.code === "empty" ? 422 : 400 : 500;
  return NextResponse.json({ error: error instanceof Error ? error.message : "Import CV indisponible" }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    let extracted: Awaited<ReturnType<typeof extractCvFormData>>;
    let intent: CvIntent | null = null;
    if (contentType.includes("application/json")) {
      const body = z.object({ text: z.string().trim().min(40).max(50_000), intent: intentSchema }).parse(await request.json());
      extracted = await extractCvDocument({ bytes: new TextEncoder().encode(body.text), fileName: "cv.txt", mimeType: "text/plain" });
      intent = body.intent ?? null;
    } else {
      const formData = await request.formData();
      const parsedIntent = intentSchema.safeParse(typeof formData.get("intent") === "string" ? formData.get("intent") : null);
      if (!parsedIntent.success) return NextResponse.json({ error: "Intention invalide" }, { status: 422 });
      extracted = await extractCvFormData(formData);
      intent = parsedIntent.data ?? null;
    }

    const profile = extractCvProfile(extracted.text);
    const run = createCvMarketRun({ profile, intent, workspaceId: request.headers.get("x-workspace-id") });
    return NextResponse.json({
      runId: run.runId,
      profileId: run.profileId,
      status: run.status,
      profile: run.profile,
      document: { kind: extracted.kind, pageCount: extracted.pageCount, characterCount: extracted.characterCount, warnings: extracted.warnings },
      metadata: run.metadata,
      nextStep: "review_and_confirm_profile"
    }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
