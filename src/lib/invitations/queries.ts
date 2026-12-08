// Reading invitations, for pages.
import "server-only";
import { createAdminClient } from "../supabase/admin";
import { createClient } from "../supabase/server";
import { INVITE_TOKEN, hashInviteToken } from "./token";

export type InvitationStatus = "open" | "expired" | "used" | "revoked";

export type InvitationPreview = {
  id: string;
  email: string;            // server use only: never shown to a signed-out visitor
  orgId: string | null;     // null = a team invitation
  orgName: string | null;
  role: string;             // owner, member, superadmin, admin or manager
  status: InvitationStatus;
  lastSentAt: string | null;
};

// What the invite page needs to know about one link. Reads with the server
// key, because the person opening the link may not be signed in yet; holding
// the link is what lets them see which company invited them.
export async function previewInvitation(token: string): Promise<InvitationPreview | null> {
  if (!INVITE_TOKEN.test(token)) return null;
  const { data } = await createAdminClient()
    .from("invitations")
    .select("id, email, org_id, client_role, staff_role, expires_at, accepted_at, revoked_at, last_sent_at, organizations(name)")
    .eq("token_hash", hashInviteToken(token))
    .maybeSingle();
  if (!data) return null;
  const org = data.organizations as unknown as { name: string } | null;
  const status: InvitationStatus = data.accepted_at ? "used" : data.revoked_at ? "revoked"
    : new Date(data.expires_at) <= new Date() ? "expired" : "open";
  return {
    id: data.id, email: data.email, orgId: data.org_id, orgName: org?.name ?? null,
    role: (data.client_role ?? data.staff_role) as string, status, lastSentAt: data.last_sent_at,
  };
}

export type InvitationRow = {
  id: string; email: string; client_role: string | null; staff_role: string | null; full_name: string | null;
  created_at: string; expires_at: string; sent_via: string | null; accepted_at: string | null; revoked_at: string | null;
};

// The invitations of one company (orgId), or of the team (orgId null), as the
// signed-in person may see them (row-level security decides), newest first.
// For the team and company settings screens.
export async function listInvitations(orgId: string | null): Promise<InvitationRow[]> {
  const supabase = await createClient();
  let query = supabase.from("invitations")
    .select("id, email, client_role, staff_role, full_name, created_at, expires_at, sent_via, accepted_at, revoked_at")
    .order("created_at", { ascending: false });
  query = orgId ? query.eq("org_id", orgId) : query.is("org_id", null);
  const { data, error } = await query;
  if (error) throw new Error(`invitations: ${error.message}`);
  return data;
}
