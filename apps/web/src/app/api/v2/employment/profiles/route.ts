import { NextRequest } from "next/server";
import { listProfiles } from "@/lib/guad-employment-repository";
import { employmentJson, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const profiles = (await listProfiles(authentication.context)).map((profile) => ({
    id: profile.id,
    confirmationStatus: profile.confirmationStatus,
    primaryRole: profile.preferences.targetRoles[0] ?? profile.roleHypotheses[0]?.label ?? "Profil CV",
    updatedAt: profile.updatedAt,
    retentionDeadline: profile.retentionDeadline
  }));
  return employmentJson(authentication.context, { profiles });
}
