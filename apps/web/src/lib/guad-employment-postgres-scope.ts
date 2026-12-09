import "server-only";

import type { EmploymentContext } from "@/lib/guad-employment-auth";

type QueryResult<Row extends Record<string, unknown> = Record<string, unknown>> = { rows: Row[] };

export type EmploymentPostgresClient = {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(sql: string, values?: readonly unknown[]): Promise<QueryResult<Row>>;
  release(destroy?: boolean): void;
};

export type EmploymentPostgresPool = {
  connect(): Promise<EmploymentPostgresClient>;
};

export class EmploymentPostgresScopeError extends Error {
  constructor(public readonly code: "AUTHENTICATED_CONTEXT_REQUIRED" | "SCOPE_SETUP_FAILED" | "SCOPE_LEAK_DETECTED" | "UNSAFE_DATABASE_ROLE", options?: ErrorOptions) {
    super(code, options);
    this.name = "EmploymentPostgresScopeError";
  }
}

const SAFE_SCOPE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
const SET_SCOPE_SQL = `SELECT
  set_config('app.tenant_id', $1, true) AS tenant_id,
  set_config('app.workspace_id', $2, true) AS workspace_id,
  set_config('app.user_id', $3, true) AS user_id`;
const READ_SCOPE_SQL = `SELECT
  guad_employment_tenant_id() AS tenant_id,
  guad_employment_workspace_id() AS workspace_id,
  guad_employment_user_id() AS user_id`;
const ROLE_SAFETY_SQL = `SELECT
  current_user AS role_name,
  role.rolsuper AS is_superuser,
  role.rolbypassrls AS bypasses_rls,
  EXISTS (
    SELECT 1
    FROM pg_class relation
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = current_schema()
      AND relation.relname LIKE 'employment_%'
      AND relation.relowner = role.oid
  ) AS owns_employment_table
FROM pg_roles role
WHERE role.rolname = current_user`;

export function assertEmploymentPostgresContext(context: EmploymentContext) {
  if (context.isAnonymous || context.authMethod !== "signed_assertion") throw new EmploymentPostgresScopeError("AUTHENTICATED_CONTEXT_REQUIRED");
  if (![context.tenantId, context.workspaceId, context.userId].every((value) => SAFE_SCOPE.test(value))) throw new EmploymentPostgresScopeError("SCOPE_SETUP_FAILED");
}

function scopeMatches(row: Record<string, unknown> | undefined, context: EmploymentContext) {
  return row?.tenant_id === context.tenantId && row.workspace_id === context.workspaceId && row.user_id === context.userId;
}

function scopeIsClear(row: Record<string, unknown> | undefined) {
  return row?.tenant_id == null && row?.workspace_id == null && row?.user_id == null;
}

export async function assertEmploymentPostgresRole(client: EmploymentPostgresClient) {
  const result = await client.query<{ role_name: string; is_superuser: boolean; bypasses_rls: boolean; owns_employment_table: boolean }>(ROLE_SAFETY_SQL);
  const role = result.rows[0];
  if (!role || role.is_superuser || role.bypasses_rls || role.owns_employment_table) throw new EmploymentPostgresScopeError("UNSAFE_DATABASE_ROLE");
  return role.role_name;
}

export async function withEmploymentPostgresScope<Result>(pool: EmploymentPostgresPool, context: EmploymentContext, operation: (client: EmploymentPostgresClient) => Promise<Result>) {
  assertEmploymentPostgresContext(context);
  const client = await pool.connect();
  let transactionOpen = false;
  let destroyConnection = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    const configured = await client.query<{ tenant_id: string; workspace_id: string; user_id: string }>(SET_SCOPE_SQL, [context.tenantId, context.workspaceId, context.userId]);
    if (!scopeMatches(configured.rows[0], context)) throw new EmploymentPostgresScopeError("SCOPE_SETUP_FAILED");
    const result = await operation(client);
    await client.query("COMMIT");
    transactionOpen = false;
    const cleared = await client.query<{ tenant_id: string | null; workspace_id: string | null; user_id: string | null }>(READ_SCOPE_SQL);
    if (!scopeIsClear(cleared.rows[0])) {
      destroyConnection = true;
      throw new EmploymentPostgresScopeError("SCOPE_LEAK_DETECTED");
    }
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
        transactionOpen = false;
      } catch (rollbackError) {
        destroyConnection = true;
        throw new EmploymentPostgresScopeError("SCOPE_LEAK_DETECTED", { cause: rollbackError });
      }
    }
    try {
      const cleared = await client.query<{ tenant_id: string | null; workspace_id: string | null; user_id: string | null }>(READ_SCOPE_SQL);
      if (!scopeIsClear(cleared.rows[0])) {
        destroyConnection = true;
        throw new EmploymentPostgresScopeError("SCOPE_LEAK_DETECTED", { cause: error });
      }
    } catch (probeError) {
      destroyConnection = true;
      if (probeError instanceof EmploymentPostgresScopeError) throw probeError;
      throw new EmploymentPostgresScopeError("SCOPE_LEAK_DETECTED", { cause: probeError });
    }
    throw error;
  } finally {
    if (transactionOpen) destroyConnection = true;
    client.release(destroyConnection);
  }
}

export const employmentPostgresScopeSql = { set: SET_SCOPE_SQL, read: READ_SCOPE_SQL, roleSafety: ROLE_SAFETY_SQL } as const;
