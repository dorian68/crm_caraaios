import type { Metadata, Viewport } from "next";
import { ProspectEnrichmentProvider } from "@/components/prospect-factory/prospect-enrichment-activity";
import "./globals.css";

function publicMetadataBase() {
  const configured = process.env.GUAD_PUBLIC_BASE_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" || ((url.hostname === "localhost" || url.hostname === "127.0.0.1") && url.protocol === "http:")) return url;
    } catch { /* invalid deployment configuration falls back to the local preview origin */ }
  }
  return new URL("http://localhost:3000");
}

export const metadata: Metadata = {
  title: {
    default: "Guadeloupe Entreprises",
    template: "%s | Guadeloupe Entreprises"
  },
  description: "Cartographie territoriale des établissements et entreprises de Guadeloupe à partir de sources publiques et vérifiées.",
  metadataBase: publicMetadataBase()
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr">
      <body><ProspectEnrichmentProvider>{children}</ProspectEnrichmentProvider></body>
    </html>
  );
}
