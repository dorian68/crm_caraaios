import { NextResponse } from "next/server";
import { employmentStorageDriver, employmentStorageIsReady } from "@/lib/guad-employment-repository";
import { employmentDocumentStorageIsReady } from "@/lib/guad-employment-document-store";
import { employmentAuthenticationStatus } from "@/lib/guad-employment-auth";
import { employmentPublicReleaseStatus } from "@/lib/guad-employment-release";

export const dynamic = "force-dynamic";

export async function GET() {
  let storageDriver = "invalid";
  let employmentStorageReady = false;
  try {
    storageDriver = employmentStorageDriver();
    employmentStorageReady = await employmentStorageIsReady();
  } catch { /* invalid or unavailable storage configuration remains fail-closed */ }
  const employmentDocumentStorageReady = employmentDocumentStorageIsReady();
  const employmentAuthentication = employmentAuthenticationStatus();
  const ready = employmentStorageReady && employmentDocumentStorageReady && employmentAuthentication.available;
  const identityReleaseReady = employmentAuthentication.releaseReady;
  const privatePersistenceReleaseReady = employmentStorageReady && storageDriver === "postgres";
  const releaseReady = ready && identityReleaseReady && privatePersistenceReleaseReady;
  const commercialRelease = employmentPublicReleaseStatus();
  const publicProductionReady = releaseReady && commercialRelease.commercialConfigurationReady && commercialRelease.publicReleaseApproved;
  return NextResponse.json({
    status: ready ? "ok" : "degraded",
    service: "guad-web",
    checks: {
      employmentStorage: employmentStorageReady ? "ok" : "unavailable",
      employmentStorageDriver: storageDriver,
      employmentDocumentStorage: employmentDocumentStorageReady ? "ok" : "unavailable",
      employmentAuthentication: employmentAuthentication.detail,
      ...commercialRelease.checks
    },
    releaseReady,
    identityReleaseReady,
    privatePersistenceReleaseReady,
    commercialConfigurationReady: commercialRelease.commercialConfigurationReady,
    publicReleaseApproved: commercialRelease.publicReleaseApproved,
    publicProductionReady,
    authMode: employmentAuthentication.mode
  }, {
    status: ready ? 200 : 503,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    }
  });
}
