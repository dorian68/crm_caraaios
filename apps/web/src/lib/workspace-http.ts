import { NextRequest, NextResponse } from "next/server";
import { ensureWorkspace, getWorkspaceRetentionDays, WORKSPACE_COOKIE, type WorkspaceContext } from "@/lib/workspace-db";

const runtimeEnv = (process as unknown as { env: Record<string, string | undefined> }).env;

export function workspaceCookieUsesSecureTransport(environment: Record<string, string | undefined> = runtimeEnv) {
  return environment.NODE_ENV === "production" && environment.GUAD_INSECURE_LOCAL_PREVIEW !== "1";
}

const workspaceCookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  // Production stays secure by default. The escape hatch exists only for a
  // loopback production preview where TLS termination is deliberately absent.
  secure: workspaceCookieUsesSecureTransport(),
  path: "/",
  maxAge: 60 * 60 * 24 * getWorkspaceRetentionDays()
};

export function getWorkspaceContext(request: NextRequest) {
  return ensureWorkspace(request.cookies.get(WORKSPACE_COOKIE)?.value);
}

export function attachWorkspaceCookie(response: NextResponse, context: WorkspaceContext) {
  if (context.isNew) response.cookies.set(WORKSPACE_COOKIE, context.token, workspaceCookieOptions);
  return response;
}

export function workspaceError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}
