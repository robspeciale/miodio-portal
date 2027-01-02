// The server's writes for the public capture routes and the Cal.com webhook.
// Each one calls a narrow database function from migration 20261208001200
// (or a table right service_role holds), using the secret-key client.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ConsentShown, SubscribeSource } from "./validate";
import { scheduleBriefForOrg } from "../intake/brief";
import type { UsedLink } from "@/lib/referrals/links";
import { attributeReferral } from "../referrals/attribute";

// Turns a Supabase error into a thrown error that carries only its code
// (the message can contain the visitor's data, and is never logged).
function check<T>(result: { data: T; error: { code?: string } | null }): T {
  if (result.error) throw Object.assign(new Error("Database call failed"), { code: result.error.code });
  return result.data;
}

// Newsletter signup with its consent record (wording version, time, IP,
// and what was shown: was the box pre-ticked, for which country).
export async function subscribe(
  db: SupabaseClient,
  email: string,
  source: SubscribeSource,
  consentVersion: string,
  ip: string | null,
  shown: ConsentShown = {},
): Promise<void> {
  check(await db.rpc("capture_subscribe", {
    p_email: email, p_source: source, p_consent_version: consentVersion, p_ip: ip,
    p_prechecked: shown.prechecked ?? null, p_country: shown.country ?? null,
  }));
}

// Puts the visitor's email on their chat. See capture_attach_plan_email.
export async function attachPlanEmail(
  db: SupabaseClient,
  intakeSessionId: string | null,
  livePlanId: string | null,
  email: string,
): Promise<"pending" | "already_linked" | "not_found"> {
  return check(
    await db.rpc("capture_attach_plan_email", { p_session: intakeSessionId, p_plan: livePlanId, p_email: email }),
  ) as "pending" | "already_linked" | "not_found";
}

// Emails a "set up your account" link through Supabase Auth.
// Supabase creates the account (not yet confirmed) and sends its invite
// email, whose link goes to this portal's /auth/callback with a one-time
// token (supabase/templates/invite.html). When the visitor clicks it, the
// callback signs them in, asks for a password, and finishLeadSignup()
// below creates their free lead account.
// Someone who already has an account gets no email here ("exists"): they
// sign in as usual, and their waiting plan is linked the next time they
// sign in through an emailed link or Google.
export async function sendAccountLink(
  db: SupabaseClient,
  email: string,
  portalOrigin: string,
): Promise<"sent" | "exists" | "rate_limited"> {
  const { error } = await db.auth.admin.inviteUserByEmail(email, { redirectTo: `${portalOrigin}/auth/callback` });
  if (!error) return "sent";
  if (error.code === "email_exists" || error.status === 422) return "exists";
  if (error.status === 429) return "rate_limited";
  throw Object.assign(new Error("Account email failed"), { code: error.code });
}

// Called by /auth/callback after a person proved they own their email.
// Creates the free lead account: linked to a plan or booking waiting for
// that address (capture_finish_lead_signup), or else from the name and
// company typed on the sign-up page (signup_create_lead, which tries the
// first one itself). Team members and people already in a company are left
// alone. Never blocks the sign-in: if
// the server is not set up or the call fails, the person still gets in and
// the next emailed-link sign-in tries again.
// links: the referral links and codes they used (src/lib/referrals/links.ts).
export async function finishLeadSignup(userId: string, links: UsedLink[] = []): Promise<void> {
  if (!process.env.SUPABASE_SECRET_KEY) return;
  try {
    const db = createAdminClient();
    const orgId = check(await db.rpc("signup_create_lead", { p_user: userId })) as string | null;
    // A chat became a lead account: write the session host's brief after
    // the response (nothing happens when the company has no chat).
    if (orgId) scheduleBriefForOrg(orgId);
    // A NEW lead account: link it to whoever referred it (flow 8, step 2).
    if (orgId) await attributeReferral(db, orgId, userId, links);
  } catch (error) {
    console.error("lead account setup failed", (error as { code?: string })?.code ?? "unknown");
  }
}

// Called after someone accepted a team invitation. When they are the first
// person of a lead (it was made by their booking, so nobody was in it yet),
// whoever referred them gets the credit now, as for any other new lead.
// Never throws: attributeReferral only logs its problems.
export async function creditInvitedLead(invitationId: string, userId: string, links: UsedLink[]): Promise<void> {
  if (!process.env.SUPABASE_SECRET_KEY) return;
  const db = createAdminClient();
  const { data } = await db.from("invitations").select("org_id, organizations(status)").eq("id", invitationId).maybeSingle();
  const invite = data as { org_id: string | null; organizations: { status: string } | null } | null;
  if (!invite?.org_id || invite.organizations?.status !== "lead") return;
  const { count } = await db.from("org_members").select("user_id", { count: "exact", head: true }).eq("org_id", invite.org_id);
  if (count === 1) await attributeReferral(db, invite.org_id, userId, links);
}

// Saves one Cal.com booking event. See capture_record_booking.
export async function recordBooking(
  db: SupabaseClient,
  args: Record<string, string | null>,
): Promise<{ result: string; booking_id?: string; org_id?: string | null; needs_account: boolean }> {
  return check(await db.rpc("capture_record_booking", args)) as {
    result: string;
    booking_id?: string;
    org_id?: string | null;
    needs_account: boolean;
  };
}

// A plan review the website chat booked: saved and tied to its chat, also when
// the chat's own save failed. Null when that chat is unknown (then save it as
// any other booking). A repeat changes nothing. See intake_plan_review_save.
export async function recordChatReview(
  db: SupabaseClient, chatId: string,
  b: { uid: string; eventTypeId: string | null; starts: string | null; ends: string | null; attendeeName: string | null; attendeeEmail: string | null; hostEmail: string | null; hostName: string | null },
): Promise<Awaited<ReturnType<typeof recordBooking>> | null> {
  const chat = check(await db.from("intake_sessions").select("user_id").eq("id", chatId).maybeSingle()) as { user_id: string | null } | null;
  if (!chat?.user_id) return null;
  const saved = check(await db.rpc("intake_plan_review_save", {
    p_session: chatId, p_user: chat.user_id, p_uid: b.uid, p_event_type_id: b.eventTypeId, p_starts: b.starts, p_ends: b.ends,
    p_name: b.attendeeName, p_email: b.attendeeEmail, p_host_email: b.hostEmail, p_host_name: b.hostName,
  })) as { booking_id: string; org_id: string | null; needs_account: boolean };
  return { result: "created", ...saved };
}

// A plan review booked on Cal.com itself, without a chat: the person becomes a
// lead, as on our own booking page. A repeat changes nothing. See calendar_record_call.
export async function recordPlanReview(
  db: SupabaseClient,
  b: { uid: string; eventTypeId: string | null; starts: string | null; ends: string | null; attendeeName: string | null; attendeeEmail: string | null; hostEmail: string | null; hostName: string | null },
): Promise<Awaited<ReturnType<typeof recordBooking>>> {
  const saved = check(await db.rpc("calendar_record_call", {
    p_uid: b.uid, p_event_type_id: b.eventTypeId, p_starts: b.starts, p_ends: b.ends,
    p_name: b.attendeeName, p_email: b.attendeeEmail, p_host_email: b.hostEmail, p_host_name: b.hostName,
  })) as { booking_id: string; org_id: string | null };
  return { result: "created", needs_account: false, ...saved };
}

export { check };
