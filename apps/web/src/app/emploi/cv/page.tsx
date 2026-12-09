import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CvBoostEntry } from "@/components/cv-boost/cv-boost-entry";

export const metadata: Metadata = { title: "Atelier CV", description: "GUAD CV Boost transforme un parcours confirmé en CV ciblé, vérifiable et prêt à exporter." };

export default function CvBoostPage() {
  if (process.env.NEXT_PUBLIC_GUAD_CV_BOOST === "0") notFound();
  return <CvBoostEntry />;
}
