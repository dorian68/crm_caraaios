import type { Metadata } from "next";

const title = "GUAD CV Boost — Atelier CV fidèle et ciblé";
const description = "Transformez votre parcours confirmé en CV ciblé, vérifiable et prêt à exporter, sans inventer de compétence ni de résultat.";

export const metadata: Metadata = {
  title: { default: "GUAD Emploi", template: "%s | GUAD Emploi" },
  description,
  alternates: { canonical: "/emploi" },
  openGraph: {
    type: "website",
    locale: "fr_FR",
    url: "/emploi",
    siteName: "GUAD Emploi",
    title,
    description,
    images: [{ url: "/og-cv-boost.png", width: 1200, height: 630, alt: "GUAD CV Boost — Votre parcours. Vos preuves. Votre CV." }]
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/og-cv-boost.png"]
  }
};

export default function EmploymentLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
