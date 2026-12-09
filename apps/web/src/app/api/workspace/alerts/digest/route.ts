import { NextRequest, NextResponse } from "next/server";
import { getEnterpriseFilterOptions, searchProspectingDatabase } from "@/lib/enterprise-db";
import { parseNaturalSearchIntent } from "@/lib/search-query";
import { getWorkspaceSnapshot, markWorkspaceAlertRun } from "@/lib/workspace-db";
import { attachWorkspaceCookie, getWorkspaceContext } from "@/lib/workspace-http";

const ignoredIntentTerms = new Set(["recrut", "recrutement", "embauche", "emploi", "recent", "recente", "nouvel", "nouvelle", "siege", "social"]);

export function GET(request: NextRequest) {
  const context = getWorkspaceContext(request);
  const options = getEnterpriseFilterOptions();
  const alerts = getWorkspaceSnapshot(context.workspaceId).alerts.filter((alert) => alert.enabled);
  const generatedAt = new Date().toISOString();
  const digest = alerts.map((alert) => {
    const intent = parseNaturalSearchIntent(alert.query, options ?? undefined);
    const terms = intent.terms.filter((term) => !ignoredIntentTerms.has(term));
    const results = searchProspectingDatabase(terms.join(" "), {
      sector: alert.sector || intent.sector || undefined,
      commune: alert.commune || intent.commune || undefined,
      postalCode: intent.postalCode ?? undefined,
      workforceBand: intent.workforceBand ?? undefined,
      recent: true,
      employer: intent.employer,
      headOffice: intent.headOffice
    }, 20) ?? [];
    markWorkspaceAlertRun(context.workspaceId, alert.id, generatedAt);
    return {
      alert: { ...alert, lastRunAt: generatedAt },
      resultCount: results.length,
      results,
      interpretation: intent.explanation,
      limitations: ["Lecture locale des établissements créés ou actifs dans les 24 derniers mois.", "Ce digest ne remplace pas encore un historique de nouveaux résultats ni un envoi email automatique."]
    };
  });
  return attachWorkspaceCookie(NextResponse.json({ generatedAt, alerts: digest }), context);
}
