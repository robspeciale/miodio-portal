"use server";
// Server actions for invitations: send, withdraw, accept, and "send me a
// fresh link". The permission rules live in the database functions
// (migration 20261208000900): these actions call them as the signed-in
// person, so the database decides who may invite whom.
//
// Each action returns a small state with a message KEY (the words live in
// messages/en.json under "invitations"), never raw text.
import { cookies, headers } from "next/headers";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth } from "../auth/session";
import { createAdminClient } from "../supabase/admin";
import { readPortalClaims } from "../auth/claims";
import { homeFor } from "../auth/route-for";
import { previewInvitation } from "./queries";
import { sendInvitation, sendSupabaseInvite, type SentVia } from "./send";
import { hashInviteToken, newInviteToken } from "./token";
import { alertAfter } from "../alerts/dispatch";
import { creditInvitedLead } from "../capture/writes";
import { linksFromCookies } from "../referrals/links";

export type InviteErrorKey =
  | "notAllowed" | "alreadyIn" | "invalid" | "notValid" | "wrongEmail" | "tooSoon" | "hasAccount" | "generic";

export type InviteState = { error?: InviteErrorKey; sent?: SentVia; revoked?: boolean; freshSent?: boolean };

const CLIENT_ROLES = ["owner", "member"];
const STAFF_ROLES = ["superadmin", "admin", "manager"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// The portal's address, for the link in the email. Browsers send it with
// every server action, and Next.js checks it matches our own host.
async function siteOrigin() {
  const h = await headers();
  return h.get("origin") ?? `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
}

// Turns a database refusal into a message key. Postgres error codes:
// 42501 not allowed, 23505 already in, 23514 a rule on the data.
function toErrorKey(error: { code?: string; message?: string }): InviteErrorKey {
  if (error.message?.includes("different email")) return "wrongEmail";
  if (error.message?.includes("no longer valid")) return "notValid";
  switch (error.code) {
    case "42501": return "notAllowed";
    case "23505": return "alreadyIn";
    case "23514": case "22P02": return "invalid";
  }
  return "generic";
}

// Send an invitation. The form has: email, role, and either org_id (a
// company invitation: role owner or member) or nothing (a team invitation:
// role superadmin, admin or manager, plus full_name).
export async function createInvitation(_prev: InviteState, form: FormData): Promise<InviteState> {
  const email = text(form, "email").toLowerCase();
  const role = text(form, "role");
  const orgId = text(form, "org_id") || null;
  const fullName = text(form, "full_name") || null;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) return { error: "invalid" };
  if (orgId ? !UUID.test(orgId) || !CLIENT_ROLES.includes(role) : !STAFF_ROLES.includes(role) || !fullName) {
    return { error: "invalid" };
  }

  const { supabase, state } = await getAuth();
  if (!state.signedIn) return { error: "notAllowed" };

  // The secret for the link. Only its fingerprint goes to the database.
  const token = newInviteToken();
  const { data: id, error } = await supabase.rpc("create_invitation", {
    p_org: orgId,
    p_email: email,
    p_client_role: orgId ? role : null,
    p_staff_role: orgId ? null : role,
    p_full_name: fullName,
    p_token_hash: hashInviteToken(token),
  });
  if (error || !id) return { error: error ? toErrorKey(error) : "generic" };

  // The company's name for the email (the inviter can read it).
  let orgName: string | null = null;
  if (orgId) {
    const { data } = await supabase.from("organizations").select("name").eq("id", orgId).maybeSingle();
    orgName = data?.name ?? null;
  }
  const sent = await sendInvitation({ id: id as string, email, token, origin: await siteOrigin(), orgName, role });
  return { sent };
}

// "Send portal invite" on a call (form: booking). The person who booked
// becomes the Owner of their lead company once they accept. Their address and
// company come from the booking itself, read as the signed-in team member, so
// the button can only ever invite the person on a call they may see.
export async function invitePersonOnCall(prev: InviteState, form: FormData): Promise<InviteState> {
  const id = text(form, "booking");
  if (!UUID.test(id)) return { error: "invalid" };
  const { supabase, state } = await getAuth();
  if (!state.staffRole) return { error: "notAllowed" };
  const { data } = await supabase.from("bookings").select("org_id, attendee_name, attendee_email").eq("id", id).maybeSingle();
  const call = data as { org_id: string | null; attendee_name: string | null; attendee_email: string | null } | null;
  if (!call?.org_id || !call.attendee_email) return { error: "invalid" };
  const invite = new FormData();
  invite.set("org_id", call.org_id);
  invite.set("email", call.attendee_email);
  invite.set("role", "owner");
  invite.set("full_name", (call.attendee_name ?? "").slice(0, 120));
  const result = await createInvitation(prev, invite);
  if (!result.error) refresh(); // the page behind the button now says "Invited"
  return result;
}

// Withdraw an open invitation (form: id).
export async function revokeInvitation(_prev: InviteState, form: FormData): Promise<InviteState> {
  const id = text(form, "id");
  if (!UUID.test(id)) return { error: "invalid" };
  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("revoke_invitation", { p_id: id });
  return error ? { error: toErrorKey(error) } : { revoked: true };
}

// Accept an invitation while signed in (form: token). The database checks
// that the signed-in email is the invited one. Then on to the person's start
// page, with a fresh sign-in token so a new team role takes effect at once.
export async function acceptInvitation(_prev: InviteState, form: FormData): Promise<InviteState> {
  const token = text(form, "token");
  const { supabase, state, claims: me } = await getAuth();
  if (!state.signedIn) return { error: "notAllowed" };
  const { data: invitationId, error } = await supabase.rpc("accept_invitation", { p_token_hash: hashInviteToken(token) });
  if (error) return { error: toErrorKey(error) };
  // Tell whoever sent the invitation, after the answer has gone back.
  if (typeof invitationId === "string") {
    alertAfter({ type: "inviteAccepted", invitationId, actorId: (me?.sub as string | undefined) ?? null });
    const jar = await cookies();
    if (me?.sub) await creditInvitedLead(invitationId, me.sub as string, linksFromCookies((name) => jar.get(name)?.value));
  }

  const { data } = await supabase.auth.refreshSession();
  const { data: claims } = await supabase.auth.getClaims(data.session?.access_token);
  redirect(homeFor({ signedIn: true, ...readPortalClaims(claims?.claims) }));
}

// "Send me a fresh link": for a new person whose one-hour sign-in link from
// Supabase ran out while the invitation (7 days) is still open (form: token).
// Holding the invitation link is what allows it; the new email goes only to
// the invited address. At most one a minute.
export async function resendInviteLink(_prev: InviteState, form: FormData): Promise<InviteState> {
  const token = text(form, "token");
  const invite = await previewInvitation(token);
  if (!invite || invite.status !== "open") return { error: "notValid" };
  if (invite.lastSentAt && Date.now() - Date.parse(invite.lastSentAt) < 60_000) return { error: "tooSoon" };

  const result = await sendSupabaseInvite(invite.email, `${await siteOrigin()}/invite/${token}`);
  if (result === "exists") return { error: "hasAccount" };
  if (result === "failed") return { error: "generic" };
  await createAdminClient().from("invitations")
    .update({ sent_via: "supabase_invite", last_sent_at: new Date().toISOString() }).eq("id", invite.id);
  return { freshSent: true };
}
