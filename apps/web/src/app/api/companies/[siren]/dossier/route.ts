import { NextResponse } from "next/server";
import { buildBusinessIntelligenceDossier } from "@/lib/business-intelligence-dossier";
import { getBusinessIntelligence, getBusinessIntelligenceCacheControl } from "@/lib/business-intelligence";
import { getDecpRuntimeConfig } from "@/lib/decp-provider";
import { getEnterpriseCompanyBySiren, getEnterpriseLocationsBySiren } from "@/lib/enterprise-db";

export async function GET(_: Request, { params }: { params: Promise<{ siren: string }> }) {
  const { siren } = await params;
  if (!/^\d{9}$/.test(siren)) {
    return NextResponse.json({ error: "SIREN invalide" }, { status: 400 });
  }
  const company = getEnterpriseCompanyBySiren(siren);
  if (!company) {
    return NextResponse.json({ error: "Entreprise introuvable" }, { status: 404 });
  }
  const activeSirets = getEnterpriseLocationsBySiren(siren)?.map((establishment) => establishment.siret) ?? [];
  const cacheContext = getDecpRuntimeConfig();
  const intelligence = await getBusinessIntelligence(siren, company.legal_name, activeSirets, cacheContext);
  const dossier = buildBusinessIntelligenceDossier(intelligence);
  return NextResponse.json(dossier, {
    headers: { "Cache-Control": getBusinessIntelligenceCacheControl(cacheContext) }
  });
}
