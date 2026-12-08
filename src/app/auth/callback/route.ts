// Where every emailed link and the Google sign-in come back to.
// (Its address must be on Supabase Auth's redirect allow-list.)
// It turns the one-time code in the address into a signed-in session
// (stored in cookies), then sends the person on:
//   * invite or password-reset links -> /auth/set-password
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
import { hashInviteToken, inviteTokenFromUrl } from "@/lib/invitations/token";
import { finishLeadSignup } from "@/lib/capture/writes";

// The kinds of emailed links that carry a token_hash (see supabase/templates/).
const LINK_TYPES: readonly EmailOtpType[] = ["invite", "recovery", "magiclink", "email"];

export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const go = (path: string) => NextResponse.redirect(new URL(path, url.origin));
  const supabase = await createClient();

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

  if (inviteToken) {
    const { error } = await supabase.rpc("accept_invitation", { p_token_hash: hashInviteToken(inviteToken) });
    // A fresh token, so a new team role shows up in its claims straight away.
    if (!error) await supabase.auth.refreshSession();
    // If it could not be accepted (withdrawn or expired in the meantime), the
    // person still sets a password; the invitation page explains the rest.
  }
  // The person just proved they own this email address. If a plan or a
  // booking from the marketing site is waiting for it, this creates their
  // free lead account (plan, flow 1). Does nothing for everyone else.
  await finishLeadSignup(session.user.id);
  if (setPassword) return go(SET_PASSWORD);

  const { data } = await supabase.auth.getClaims(session.access_token);
  return go(homeFor({ signedIn: true, ...readPortalClaims(data?.claims) }));
}
