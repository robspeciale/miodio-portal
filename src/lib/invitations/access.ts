// Who can already sign in to the portal, for the "Send portal invite" button.
// Read as the signed-in team member, so the database decides what they see.
import "server-only";
import { getAuth } from "../auth/session";

// in: someone of the company has an account there. invited: the team sent an
// invitation that is still open (date: when). none: nobody was invited yet.
export type PortalAccess = { state: "none" | "in" } | { state: "invited"; date: string };

export async function portalAccess(orgIds: string[]): Promise<Map<string, PortalAccess>> {
  if (!orgIds.length) return new Map();
  const { supabase } = await getAuth();
  const [members, invites] = await Promise.all([
    supabase.from("org_members").select("org_id").in("org_id", orgIds).eq("status", "active"),
    supabase.from("invitations").select("org_id, created_at").in("org_id", orgIds).is("accepted_at", null).is("revoked_at", null)
      .gt("expires_at", new Date().toISOString()).order("created_at"),
  ]);
  if (members.error || invites.error) throw new Error(`portal access: ${(members.error ?? invites.error)!.code}`);
  const inside = new Set((members.data as { org_id: string }[]).map((m) => m.org_id));
  const invited = new Map((invites.data as { org_id: string; created_at: string }[]).map((i) => [i.org_id, i.created_at]));
  return new Map(orgIds.map((id): [string, PortalAccess] => {
    const date = invited.get(id);
    return [id, inside.has(id) ? { state: "in" } : date ? { state: "invited", date } : { state: "none" }];
  }));
}
