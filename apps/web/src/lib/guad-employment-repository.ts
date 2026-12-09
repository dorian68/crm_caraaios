import "server-only";

import * as sqlite from "@/lib/guad-employment-db";
import * as postgres from "@/lib/guad-employment-postgres-repository";

export type { EmploymentContext } from "@/lib/guad-employment-auth";

const env = (process as unknown as { env: Record<string, string | undefined> }).env;

export type EmploymentStorageDriver = "sqlite" | "postgres";

export function employmentStorageDriver(): EmploymentStorageDriver {
  const value = env.EMPLOYMENT_STORAGE_DRIVER?.trim() || "sqlite";
  if (value !== "sqlite" && value !== "postgres") throw new Error("EMPLOYMENT_STORAGE_DRIVER_INVALID");
  return value;
}

function isPostgres() {
  return employmentStorageDriver() === "postgres";
}

export async function employmentStorageIsReady() {
  return isPostgres() ? postgres.postgresStorageIsReady() : sqlite.employmentStorageIsReady();
}

export async function createProfile(...args: Parameters<typeof sqlite.createProfile>) {
  return isPostgres() ? postgres.createPostgresProfile(...args) : sqlite.createProfile(...args);
}

export async function getProfile(...args: Parameters<typeof sqlite.getProfile>) {
  return isPostgres() ? postgres.getPostgresProfile(...args) : sqlite.getProfile(...args);
}

export async function listProfiles(...args: Parameters<typeof sqlite.listProfiles>) {
  return isPostgres() ? postgres.listPostgresProfiles(...args) : sqlite.listProfiles(...args);
}

export async function updateProfile(...args: Parameters<typeof sqlite.updateProfile>) {
  return isPostgres() ? postgres.updatePostgresProfile(...args) : sqlite.updateProfile(...args);
}

export async function createProductSpec(...args: Parameters<typeof sqlite.createProductSpec>) {
  return isPostgres() ? postgres.createPostgresProductSpec(...args) : sqlite.createProductSpec(...args);
}

export async function getProductSpec(...args: Parameters<typeof sqlite.getProductSpec>) {
  return isPostgres() ? postgres.getPostgresProductSpec(...args) : sqlite.getProductSpec(...args);
}

export async function createRun(...args: Parameters<typeof sqlite.createRun>) {
  return isPostgres() ? postgres.createPostgresRun(...args) : sqlite.createRun(...args);
}

export async function getRun(...args: Parameters<typeof sqlite.getRun>) {
  return isPostgres() ? postgres.getPostgresRun(...args) : sqlite.getRun(...args);
}

export async function updateRun(...args: Parameters<typeof sqlite.updateRun>) {
  return isPostgres() ? postgres.updatePostgresRun(...args) : sqlite.updateRun(...args);
}

export async function saveMatchResult(...args: Parameters<typeof sqlite.saveMatchResult>) {
  return isPostgres() ? postgres.savePostgresMatchResult(...args) : sqlite.saveMatchResult(...args);
}

export async function recordRunStep(...args: Parameters<typeof sqlite.recordRunStep>) {
  return isPostgres() ? postgres.recordPostgresRunStep(...args) : sqlite.recordRunStep(...args);
}

export async function getRunSteps(...args: Parameters<typeof sqlite.getRunSteps>) {
  return isPostgres() ? postgres.getPostgresRunSteps(...args) : sqlite.getRunSteps(...args);
}

export async function getMatchResults(...args: Parameters<typeof sqlite.getMatchResults>) {
  return isPostgres() ? postgres.getPostgresMatchResults(...args) : sqlite.getMatchResults(...args);
}

export async function getSourceSnapshots(...args: Parameters<typeof sqlite.getSourceSnapshots>) {
  return isPostgres() ? postgres.getPostgresSourceSnapshots(...args) : sqlite.getSourceSnapshots(...args);
}

export async function saveArtifact(...args: Parameters<typeof sqlite.saveArtifact>) {
  return isPostgres() ? postgres.savePostgresArtifact(...args) : sqlite.saveArtifact(...args);
}

export async function getArtifact(...args: Parameters<typeof sqlite.getArtifact>) {
  return isPostgres() ? postgres.getPostgresArtifact(...args) : sqlite.getArtifact(...args);
}

export async function getArtifactsForRun(...args: Parameters<typeof sqlite.getArtifactsForRun>) {
  return isPostgres() ? postgres.getPostgresArtifactsForRun(...args) : sqlite.getArtifactsForRun(...args);
}

export async function getArtifactVersions(...args: Parameters<typeof sqlite.getArtifactVersions>) {
  return isPostgres() ? postgres.getPostgresArtifactVersions(...args) : sqlite.getArtifactVersions(...args);
}

export async function saveApproval(...args: Parameters<typeof sqlite.saveApproval>) {
  return isPostgres() ? postgres.savePostgresApproval(...args) : sqlite.saveApproval(...args);
}

export async function getApprovals(...args: Parameters<typeof sqlite.getApprovals>) {
  return isPostgres() ? postgres.getPostgresApprovals(...args) : sqlite.getApprovals(...args);
}

export async function saveShortlistEntry(...args: Parameters<typeof sqlite.saveShortlistEntry>) {
  return isPostgres() ? postgres.savePostgresShortlistEntry(...args) : sqlite.saveShortlistEntry(...args);
}

export async function getShortlist(...args: Parameters<typeof sqlite.getShortlist>) {
  return isPostgres() ? postgres.getPostgresShortlist(...args) : sqlite.getShortlist(...args);
}

export async function logAudit(...args: Parameters<typeof sqlite.logAudit>) {
  return isPostgres() ? postgres.logPostgresAudit(...args) : sqlite.logAudit(...args);
}

export async function createCvWorkspaceBundle(...args: Parameters<typeof sqlite.createCvWorkspaceBundle>) {
  return isPostgres() ? postgres.createPostgresCvWorkspaceBundle(...args) : sqlite.createCvWorkspaceBundle(...args);
}

export async function getCvWorkspaceBundle(...args: Parameters<typeof sqlite.getCvWorkspaceBundle>) {
  return isPostgres() ? postgres.getPostgresCvWorkspaceBundle(...args) : sqlite.getCvWorkspaceBundle(...args);
}

export async function listCvWorkspaces(...args: Parameters<typeof sqlite.listCvWorkspaces>) {
  return isPostgres() ? postgres.listPostgresCvWorkspaces(...args) : sqlite.listCvWorkspaces(...args);
}

export async function saveCvVariantRevision(...args: Parameters<typeof sqlite.saveCvVariantRevision>) {
  return isPostgres() ? postgres.savePostgresCvVariantRevision(...args) : sqlite.saveCvVariantRevision(...args);
}

export async function saveCvExportRecord(...args: Parameters<typeof sqlite.saveCvExportRecord>) {
  return isPostgres() ? postgres.savePostgresCvExportRecord(...args) : sqlite.saveCvExportRecord(...args);
}

export async function deleteCvWorkspace(...args: Parameters<typeof sqlite.deleteCvWorkspace>) {
  return isPostgres() ? postgres.deletePostgresCvWorkspace(...args) : sqlite.deleteCvWorkspace(...args);
}

export async function saveEmploymentApplication(...args: Parameters<typeof sqlite.saveEmploymentApplication>) {
  return isPostgres() ? postgres.savePostgresEmploymentApplication(...args) : sqlite.saveEmploymentApplication(...args);
}

export async function getEmploymentApplication(...args: Parameters<typeof sqlite.getEmploymentApplication>) {
  return isPostgres() ? postgres.getPostgresEmploymentApplication(...args) : sqlite.getEmploymentApplication(...args);
}

export async function listEmploymentApplications(...args: Parameters<typeof sqlite.listEmploymentApplications>) {
  return isPostgres() ? postgres.listPostgresEmploymentApplications(...args) : sqlite.listEmploymentApplications(...args);
}

export async function saveEmploymentBillingEntitlement(...args: Parameters<typeof sqlite.saveEmploymentBillingEntitlement>) {
  return isPostgres() ? postgres.savePostgresEmploymentBillingEntitlement(...args) : sqlite.saveEmploymentBillingEntitlement(...args);
}

export async function getEmploymentBillingEntitlement(...args: Parameters<typeof sqlite.getEmploymentBillingEntitlement>) {
  return isPostgres() ? postgres.getPostgresEmploymentBillingEntitlement(...args) : sqlite.getEmploymentBillingEntitlement(...args);
}

export async function getIdempotentResponse(...args: Parameters<typeof sqlite.getIdempotentResponse>) {
  return isPostgres() ? postgres.getPostgresIdempotentResponse(...args) : sqlite.getIdempotentResponse(...args);
}

export async function saveIdempotentResponse(...args: Parameters<typeof sqlite.saveIdempotentResponse>) {
  return isPostgres() ? postgres.savePostgresIdempotentResponse(...args) : sqlite.saveIdempotentResponse(...args);
}

export async function consumeEmploymentRateLimit(...args: Parameters<typeof sqlite.consumeEmploymentRateLimit>) {
  return isPostgres() ? postgres.consumePostgresRateLimit(...args) : sqlite.consumeEmploymentRateLimit(...args);
}

export async function exportProfileData(...args: Parameters<typeof sqlite.exportProfileData>) {
  return isPostgres() ? postgres.exportPostgresProfileData(...args) : sqlite.exportProfileData(...args);
}

export async function deleteProfileData(...args: Parameters<typeof sqlite.deleteProfileData>) {
  return isPostgres() ? postgres.deletePostgresProfileData(...args) : sqlite.deleteProfileData(...args);
}

export async function closeEmploymentRepositoryForTests() {
  if (employmentStorageDriver() === "postgres") return postgres.closeEmploymentPostgresPoolForTests();
  return sqlite.closeEmploymentDatabaseForTests();
}
