// Data for the vault part of the Files screen: the saved logins' labels,
// when each was last opened, and the Owner's access log.
//
// Only labels are read here (system name, a masked hint of the username,
// type, last replaced). A secret, sealed or plain, never comes through this
// file. Every query runs with the signed-in person's own session, so
// row-level security decides:
//   * vault_items: the company's people (and the team, after two-factor);
//   * vault_access_log: only people with vault.view_log (the client's Owner);
//   * impersonation_sessions ("view as"): the client's Owner for their own
//     company (migration 20261208000200).
// While a superadmin is viewing as a client, the database hides all three.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import type { VaultType } from "./sealing";

export type VaultItem = {
  id: string;
  system_name: string;
  username_hint: string | null;
  type: VaultType;
  last_replaced_at: string;
  project_id: string | null;  // the project it is for; null = all of the work
  delete_on: string | null;   // the day it will be deleted; null = no day yet
};

// One "opened" line: who, when and why.
export type VaultOpen = { item_id: string; actor_name: string | null; at: string; reason: string | null };

// One entry of the Owner's access log: a saved login opened by the team, or
// a superadmin viewing the portal as the client.
export type AccessEntry =
  | { kind: "reveal"; at: string; name: string | null; system: string; reason: string | null }
  | { kind: "viewAs"; at: string; name: string; reason: string; endedAt: string | null };

function must<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(`Vault query failed: ${result.error.message}`);
  return result.data as T;
}

// The company's saved logins, by name, each with the day it will be deleted
// (public.vault_item_dates works the day out: 30 days after its work ends).
export async function listVaultItems(orgId: string): Promise<VaultItem[]> {
  const { supabase } = await getAuth();
  const [items, dates] = await Promise.all([
    supabase.from("vault_items").select("id, system_name, username_hint, type, last_replaced_at, project_id")
      .eq("org_id", orgId).order("system_name"),
    supabase.rpc("vault_item_dates", { p_org: orgId }),
  ]);
  const days = new Map((must(dates) as { item_id: string; delete_on: string | null }[]).map((d) => [d.item_id, d.delete_on]));
  return (must(items) as Omit<VaultItem, "delete_on">[]).map((i) => {
    const day = days.get(i.id) ?? null;
    // A day already behind us means the 30-day warning is not written yet:
    // the next daily run sets the real day, so none is shown until then.
    return { ...i, delete_on: day && Date.parse(day) > Date.now() ? day : null };
  });
}

// The company's projects, for "Which project is it for?" in the login form.
export async function listVaultProjects(orgId: string): Promise<{ id: string; name: string }[]> {
  const { supabase } = await getAuth();
  return must(await supabase.from("projects").select("id, name").eq("org_id", orgId).order("created_at", { ascending: false })) as
    { id: string; name: string }[];
}

// The newest "opened" entry of each saved login (people without
// vault.view_log get none: the database shows them no log rows).
export async function lastOpens(orgId: string): Promise<Map<string, VaultOpen>> {
  const { supabase } = await getAuth();
  const rows = must(
    await supabase.from("vault_access_log").select("item_id, actor_name, at, reason")
      .eq("org_id", orgId).eq("action", "reveal").order("at", { ascending: false }).limit(500),
  ) as VaultOpen[];
  const latest = new Map<string, VaultOpen>();
  for (const r of rows) if (!latest.has(r.item_id)) latest.set(r.item_id, r);
  return latest;
}

// The Owner's "who opened your saved logins" list (plan decision Q6): saved
// logins opened by the team, and view-as sessions, each with the name and
// the time, newest first.
export async function accessLog(orgId: string, limit = 50): Promise<AccessEntry[]> {
  const { supabase } = await getAuth();
  const [opens, sessions] = await Promise.all([
    supabase.from("vault_access_log").select("actor_name, at, system_name, reason")
      .eq("org_id", orgId).eq("action", "reveal").order("at", { ascending: false }).limit(limit),
    supabase.from("impersonation_sessions").select("superadmin_name, started_at, ended_at, reason")
      .eq("org_id", orgId).order("started_at", { ascending: false }).limit(limit),
  ]);
  const entries: AccessEntry[] = [
    ...(must(opens) as { actor_name: string | null; at: string; system_name: string; reason: string | null }[])
      .map((r) => ({ kind: "reveal" as const, at: r.at, name: r.actor_name, system: r.system_name, reason: r.reason })),
    ...(must(sessions) as { superadmin_name: string; started_at: string; ended_at: string | null; reason: string }[])
      .map((s) => ({ kind: "viewAs" as const, at: s.started_at, name: s.superadmin_name, reason: s.reason, endedAt: s.ended_at })),
  ];
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, limit);
}

// What the signed-in person may do in the vault here. The screen only uses
// this to show or hide buttons; the database checks every action again.
export async function vaultPermissions(orgId: string) {
  const [add, del, log] = await Promise.all([
    can("vault.add", orgId), can("vault.delete", orgId), can("vault.view_log", orgId),
  ]);
  return { canAdd: add, canDelete: del, canViewLog: log };
}

// ---------------------------------------------------------------------------
// The team's vault page (/team/clients/<company id>/vault)
// ---------------------------------------------------------------------------

// The company's name, or null when the person may not open the company
// (the database answers "no such company" and "not yours" the same way).
export async function getVaultOrg(orgId: string): Promise<{ id: string; name: string } | null> {
  const { supabase } = await getAuth();
  const row = must(await supabase.from("organizations").select("id, name").eq("id", orgId).maybeSingle()) as
    { id: string; name: string } | null;
  return row;
}

// Every line of the company's vault access log (add, replace, reveal,
// delete, and the daily clean-up), newest first. Only people with
// vault.view_log get rows: the database shows nobody else any.
export type TeamLogEntry = {
  action: "add" | "replace" | "reveal" | "delete" | "expired";
  at: string;
  name: string | null;
  isStaff: boolean;
  system: string;
  reason: string | null;
};
export async function teamAccessLog(orgId: string, limit = 100): Promise<TeamLogEntry[]> {
  const { supabase } = await getAuth();
  const rows = must(
    await supabase.from("vault_access_log").select("action, at, actor_name, actor_is_staff, system_name, reason")
      .eq("org_id", orgId).order("at", { ascending: false }).limit(limit),
  ) as { action: TeamLogEntry["action"]; at: string; actor_name: string | null; actor_is_staff: boolean | null; system_name: string; reason: string | null }[];
  return rows.map((r) => ({
    action: r.action, at: r.at, name: r.actor_name, isStaff: !!r.actor_is_staff, system: r.system_name, reason: r.reason,
  }));
}
