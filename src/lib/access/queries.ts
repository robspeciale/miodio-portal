// Data for the client Owner's access page (/account/access): who opened the
// company's saved logins, and every time the team viewed the portal as the
// company. The plan's open question 6: the client can see both.
//
// Read with the Owner's own session. The database decides who gets rows:
//   * vault_access_log: vault.view_log (the Owner; the team for its own work),
//     policy "vault_access_log: read", migration 20261208000800;
//   * impersonation_sessions: the company's Owner (and audit.view holders),
//     policy "view-as sessions: read", migration 20261208000200.
// A Member gets no rows from either.
import "server-only";
import { createClient } from "@/lib/supabase/server";

export type VaultEvent = {
  id: number;
  at: string;
  system_name: string;
  action: "add" | "replace" | "reveal" | "delete" | "expired";
  actor_name: string | null;
  actor_is_staff: boolean;
  reason: string | null;
};

export type ViewAsSession = {
  id: string;
  superadmin_name: string;
  reason: string;
  started_at: string;
  expires_at: string;
  ended_at: string | null;
};

// The newest 200 of each, for one company.
export async function getAccessHistory(orgId: string) {
  const supabase = await createClient();
  const [vault, sessions] = await Promise.all([
    supabase.from("vault_access_log")
      .select("id, at, system_name, action, actor_name, actor_is_staff, reason")
      .eq("org_id", orgId).order("at", { ascending: false }).limit(200),
    supabase.from("impersonation_sessions")
      .select("id, superadmin_name, reason, started_at, expires_at, ended_at")
      .eq("org_id", orgId).order("started_at", { ascending: false }).limit(200),
  ]);
  if (vault.error || sessions.error) throw new Error("Access history query failed");
  return { vault: vault.data as VaultEvent[], sessions: sessions.data as ViewAsSession[] };
}
