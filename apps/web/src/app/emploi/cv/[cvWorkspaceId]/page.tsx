import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CvBoostWorkspaceView } from "@/components/cv-boost/cv-boost-workspace";

export const metadata: Metadata = { title: "Atelier CV", description: "Éditeur structuré et vérifiable GUAD CV Boost." };

export default async function CvBoostWorkspacePage({ params }: { params: Promise<{ cvWorkspaceId: string }> }) {
  if (process.env.NEXT_PUBLIC_GUAD_CV_BOOST === "0") notFound();
  const { cvWorkspaceId } = await params;
  return <CvBoostWorkspaceView cvWorkspaceId={cvWorkspaceId} />;
}
