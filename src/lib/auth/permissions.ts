// Server-side permission check. Every server action and route calls this
// BEFORE it touches data, so the rule lives in one place: the database's
// has_permission function (see supabase/migrations/..._permission_core.sql).
import "server-only";
import { createClient } from "@/lib/supabase/server";

export class PermissionDenied extends Error {
  constructor(public readonly key: string) {
    super(`Not allowed: ${key}`);
  }
}

// Asks the database: may the signed-in user do `key` for this organization?
// orgId is null for team-wide actions such as roles.manage.
export async function can(key: string, orgId: string | null = null): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("can", { perm: key, target_org: orgId });
  // Any error (signed out, network, unknown key) counts as "no".
  return !error && data === true;
}

// Same question, but stops the action with an error when the answer is no.
export async function requirePermission(key: string, orgId: string | null = null): Promise<void> {
  if (!(await can(key, orgId))) throw new PermissionDenied(key);
}
