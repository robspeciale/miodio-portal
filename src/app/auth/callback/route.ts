// Where every emailed link and the Google sign-in come back to.
// (Its address must be on Supabase Auth's redirect allow-list.)
// It turns the one-time code in the address into a signed-in session
// (stored in cookies), then sends the person on:
//   * invite or password-reset links -> /auth/set-password
//   * a client who signed in with an emailed link and has no password yet ->
//     /auth/set-password?from=prompt, which offers (once) to add one and
//     can be skipped with "Not now"
//   * "confirm it's you" links and "Connect Google" -> Account > Security
//   * a client who has not accepted the Terms yet (every new Google account)
//     -> /account/accept-terms (see homeFor)
//   * everything else -> the person's start page (team or client)
// A link that has expired or was already used goes back to sign-in with a message.
//
// Invitations into a company or the team (src/lib/invitations): Supabase's
// invite email also carries our invitation link as "redirect_to"
// (https://<portal>/invite/<token>). After the sign-in link checks out, the
// invitation is accepted right here, as the newly signed-in person; the
// database makes sure the invited address is theirs. If Supabase's one-hour
// link has run out, the person goes to the invitation page instead, which
// can send a fresh link while the invitation (7 days) is still open.
import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { readPortalClaims } from "@/lib/auth/claims";
import { homeFor, SET_PASSWORD } from "@/lib/auth/route-for";
import { editPath, readEdit } from "@/lib/auth/fresh";
import { recordChange } from "@/lib/auth/security-log";
import { hashInviteToken, inviteTokenFromUrl } from "@/lib/invitations/token";
import { creditInvitedLead, finishLeadSignup } from "@/lib/capture/writes";
import { linkSignupAcceptance } from "@/lib/terms/record";
import { REF_COOKIE } from "@/lib/referrals/code";

// The kinds of emailed links that carry a token_hash (see supabase/templates/).
const LINK_TYPES: readonly EmailOtpType[] = ["invite", "recovery", "magiclink", "email"];

export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const go = (path: string) => NextResponse.redirect(new URL(path, url.origin));
  const supabase = await createClient();

  // Coming back from Google after "Connect Google" in Account > Security.
  if (url.searchParams.get("next") === "google") return go(await googleConnected(supabase, url.searchParams));

  let session = null;
  let setPassword = false;

  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  // Our invitation link, when this is an invite email sent by the portal.
  const inviteToken = type === "invite" ? inviteTokenFromUrl(url.searchParams.get("redirect_to")) : null;

  if (code) {
    // Google, sign-in links and password resets started on this site (PKCE:
    // the code only works in the browser that asked for it).
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      session = data.session;
      // Password resets ask to come back with ?next=set-password (see
      // signInWithEmail). Only this one fixed value is honored, so the
      // address cannot send anyone to some other site.
      setPassword = url.searchParams.get("next") === "set-password";
    }
  } else if (tokenHash && type && LINK_TYPES.includes(type)) {
    // Invites sent by the team (scripts/invite-superadmin.ts), via the invite
    // email template, which links here with a one-time token.
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) {
      session = data.session;
      setPassword = type === "invite" || type === "recovery";
    } else if (inviteToken) {
      return go(`/invite/${inviteToken}?link=expired`);
    }
  }

  if (!session) return go("/sign-in?error=link");

  const refCode = request.cookies.get(REF_COOKIE)?.value ?? null;
  if (inviteToken) {
    const { data: invitationId, error } = await supabase.rpc("accept_invitation", { p_token_hash: hashInviteToken(inviteToken) });
    // A fresh token, so a new team role shows up in its claims straight away.
    if (!error) await supabase.auth.refreshSession();
    if (typeof invitationId === "string") await creditInvitedLead(invitationId, session.user.id, refCode);
    // If it could not be accepted (withdrawn or expired in the meantime), the
    // person still sets a password; the invitation page explains the rest.
  }
  // The person just proved they own this email address. If a plan or a
  // booking from the marketing site is waiting for it, this creates their
  // free lead account (plan, flow 1). Does nothing for everyone else.
  // The referral cookie from a /r/<code> link, if any, links a new lead to
  // whoever referred them (flow 8, step 2).
  await finishLeadSignup(session.user.id, refCode);
  // They ticked the Terms box on the sign-up form: now that the email is proved
  // to be theirs, the saved tick belongs to this account. The fresh token says
  // so, or the portal would ask them to tick it again.
  if (await linkSignupAcceptance(session.user.id, session.user.user_metadata?.terms_record)) {
    session = (await supabase.auth.refreshSession()).data.session ?? session;
  }
  if (setPassword) return go(SET_PASSWORD);
  // "Confirm it's you" by emailed link, on the way to a change in Account >
  // Security. "to" is one of a few fixed words (src/lib/auth/fresh.ts).
  if (code && url.searchParams.get("next") === "confirm") return go(editPath(readEdit(url.searchParams.get("to"))));

  const { data } = await supabase.auth.getClaims(session.access_token);
  const state = { signedIn: true, ...readPortalClaims(data?.claims) };
  if (shouldOfferPassword(session.user.user_metadata, data?.claims)) {
    return go(`${SET_PASSWORD}?from=prompt`);
  }
  return go(homeFor(state));
}

// "Connect Google": by the time Google sends the person back here, Supabase has
// already joined the Google account to theirs (or refused). The one-time code
// in the address is deliberately NOT used: it would swap this sign-in for a
// new one without the second step. We only look at how it went.
async function googleConnected(supabase: Awaited<ReturnType<typeof createClient>>, params: URLSearchParams): Promise<string> {
  const page = "/account/security";
  if (params.get("error_code") === "identity_already_exists") return `${page}?problem=google-taken`;
  const { data } = await supabase.auth.getUserIdentities();
  const google = data?.identities.find((i) => i.provider === "google");
  if (params.get("error") || !google) return `${page}?problem=google-failed`;
  // Write it down once: opening this address again later is not a new change.
  if (google.created_at && Date.now() - Date.parse(google.created_at) < 5 * 60_000) {
    await recordChange(google.user_id, "google_connected");
  }
  return `${page}?done=google`;
}

// How Supabase names an emailed-link sign-in in the token's "amr" list.
const LINK_METHODS = ["otp", "magiclink", "email/signup"];

// Offer to add a password only when all of these are true:
//   * this sign-in used an emailed link (Google sign-ins are left alone,
//     they have no need for one),
//   * the person is not on the team (team members always set a password
//     when invited, and go straight on to two-factor) and has no two-factor,
//   * they have not chosen a password in the portal yet and have not said
//     "Not now" (both kept in their own account settings, user_metadata:
//     password_set and password_prompt).
// Why a flag and not "does the account have a password?": Supabase gives
// accounts made by the team or the website a long random password nobody
// knows, so the account always "has" one. The flag means the PERSON chose one
// (setPassword and signUpWithEmail set it). It is only about this offer, so
// it is fine that people can change their own settings.
function shouldOfferPassword(
  metadata: Record<string, unknown> | undefined,
  claims: Record<string, unknown> | undefined,
): boolean {
  const methods = Array.isArray(claims?.amr) ? (claims.amr as { method?: unknown }[]) : [];
  if (!methods.some((m) => LINK_METHODS.includes(m?.method as string))) return false;
  const portal = readPortalClaims(claims);
  // (Someone with two-factor would have to enter a code first: not worth it
  // for an optional step.)
  if (portal.staffRole || portal.hasTwoFactor) return false;
  return metadata?.password_set !== true && metadata?.password_prompt !== "skipped";
}
