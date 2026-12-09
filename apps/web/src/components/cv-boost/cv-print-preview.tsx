"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { CvVariant, CvWorkspace } from "@/lib/guad-employment-contracts";
import {
  ArrowLeft,
  CircleAlert,
  FileText,
  LoaderCircle,
  Printer,
  ShieldCheck,
} from "lucide-react";
import { StructuredCvEditor } from "@/components/cv-boost/cv-document-view";

export function CvPrintPreview({
  cvWorkspaceId,
  requestedVariantId,
}: {
  cvWorkspaceId: string;
  requestedVariantId?: string | null;
}) {
  const [variant, setVariant] = useState<CvVariant | null>(null);
  const [workspace, setWorkspace] = useState<CvWorkspace | null>(null);
  const [layoutOverflow, setLayoutOverflow] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}`)
      .then(async (response) => {
        const body = (await response.json()) as {
          workspace?: CvWorkspace;
          activeVariant?: CvVariant | null;
          variants?: CvVariant[];
          error?: { message?: string };
        };
        if (!response.ok || !body.workspace)
          throw new Error(body.error?.message ?? "Aperçu introuvable");
        const selected =
          body.variants?.find((item) => item.id === requestedVariantId) ??
          body.activeVariant ??
          null;
        if (!selected) throw new Error("Version introuvable");
        setWorkspace(body.workspace);
        setVariant(selected);
      document.title = `${selected.document.displayName} — ${selected.document.headline}`;
      })
      .catch((caught) =>
        setError(
          caught instanceof Error ? caught.message : "Aperçu introuvable",
        ),
      );
  }, [cvWorkspaceId, requestedVariantId]);
  if (!variant || !workspace)
    return (
      <main className="cvb-loading">
        <LoaderCircle className="is-spinning" />
        <strong>Préparation de l’aperçu A4…</strong>
        {error ? <p role="alert">{error}</p> : null}
      </main>
    );
  const extractionOrderBlocked = [
    "professional",
    "minimal",
    "executive",
  ].includes(variant.document.page.theme);
  const exportBlocked =
    layoutOverflow ||
    extractionOrderBlocked ||
    variant.approvalStatus !== "approved" ||
    variant.assessment.integrityStatus !== "pass" ||
    !variant.document.contact.confirmed;
  const exportLabel = layoutOverflow
    ? "Débordement à corriger"
    : extractionOrderBlocked
      ? "Modèle non certifié"
      : variant.approvalStatus !== "approved"
        ? "Validation requise"
        : variant.assessment.integrityStatus !== "pass"
          ? "Intégrité à corriger"
          : !variant.document.contact.confirmed
            ? "Coordonnées à confirmer"
            : "Imprimer ou enregistrer en PDF";
  return (
    <main className="cvb-print-shell">
      <header className="cvb-print-toolbar">
        <Link href={`/emploi/cv/${cvWorkspaceId}`}>
          <ArrowLeft /> Retour à l’atelier
        </Link>
        <div>
          <span>
            <ShieldCheck /> Intégrité{" "}
            {variant.assessment.integrityStatus === "pass"
              ? "vérifiée"
              : "à contrôler"}
          </span>
          <span>
            <FileText /> Version {variant.version} · A4 textuel
          </span>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={exportBlocked}
        >
          <Printer /> {exportLabel}
        </button>
      </header>
      {variant.approvalStatus !== "approved" ? (
        <div className="cvb-print-warning">
          <CircleAlert /> Cet aperçu est une version de travail. Validez-la dans
          l’atelier avant un envoi réel.
        </div>
      ) : null}
      {layoutOverflow ? (
        <div className="cvb-print-warning" role="alert">
          <CircleAlert /> Le contenu dépasse la zone imprimable A4. Revenez dans
          l’atelier et réduisez ou masquez un bloc avant l’export.
        </div>
      ) : null}
      <div className="cvb-print-stage">
        <StructuredCvEditor
          document={variant.document}
          interactive={false}
          onLayoutStatus={setLayoutOverflow}
        />
      </div>
    </main>
  );
}
