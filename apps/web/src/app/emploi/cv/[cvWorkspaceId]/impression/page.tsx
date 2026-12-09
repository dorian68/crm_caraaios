import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CvPrintPreview } from "@/components/cv-boost/cv-print-preview";

export const metadata: Metadata = { title: "Aperçu PDF", robots: { index: false, follow: false } };

export default async function CvPrintPage({ params, searchParams }: { params: Promise<{ cvWorkspaceId: string }>; searchParams: Promise<{ variant?: string }> }) {
  if (process.env.NEXT_PUBLIC_GUAD_CV_BOOST === "0") notFound();
  const [{ cvWorkspaceId }, query] = await Promise.all([params, searchParams]);
  return <CvPrintPreview cvWorkspaceId={cvWorkspaceId} requestedVariantId={query.variant ?? null} />;
}
