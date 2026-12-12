// Sends an invitation email, and records how it went out.
//
// Two cases:
//   * New to the portal: Supabase Auth's own invite (admin API). Supabase
//     creates the account and emails a sign-in link (template:
//     supabase/templates/invite.html). That link carries our invitation link
//     along ("redirect_to"), so /auth/callback can accept the invitation as
//     soon as the person arrives, then ask them to set a password.
//     Supabase's sign-in link lasts one hour; our invitation lasts 7 days.
//     If the hour has passed, the invite page offers a fresh link.
//   * Already has an account (Supabase answers "email_exists"): our own email
//     through Resend, with the invitation link. They sign in as usual and
//     accept on the invite page.
//
// Server only: it uses the server secret key. Callers have already created
// the invitation through public.create_invitation, which checked permission.
import "server-only";
import { createTranslator } from "next-intl";
import messages from "../../../messages/en.json";
import { escapeHtml, sendEmail } from "../email/resend";
import { createAdminClient } from "../supabase/admin";

export type SentVia = "supabase_invite" | "resend" | "skipped_no_key" | "failed";

type Invite = {
  id: string;
  email: string;
  token: string;
  origin: string;          // the portal's address, e.g. https://app.miodiollc.com
  orgName: string | null;  // null for a team invitation
  role: string;            // owner, member, superadmin, admin or manager
};

const t = createTranslator({ locale: "en", messages, namespace: "invitations" });

// The Resend email for someone who already has an account.
function inviteEmail(invite: Invite, link: string) {
  const role = t(`roles.${invite.role}` as "roles.owner");
  const org = invite.orgName ?? "";
  const subject = invite.orgName ? t("email.subjectOrg", { org }) : t("email.subjectTeam");
  const body = invite.orgName ? t("email.bodyOrg", { org, role }) : t("email.bodyTeam", { role });
  const html = [
    `<h2>${escapeHtml(subject)}</h2>`,
    `<p>${escapeHtml(body)}</p>`,
    `<p><a href="${escapeHtml(link)}">${escapeHtml(t("email.button"))}</a></p>`,
    `<p>${escapeHtml(t("email.expires"))}</p>`,
    `<p>${escapeHtml(t("email.help"))}</p>`,
  ].join("\n");
  const text = [subject, "", body, "", `${t("email.button")}: ${link}`, "", t("email.expires"), t("email.help")].join("\n");
  return { to: invite.email, subject, html, text };
}

// Supabase's invite, for a new account. "redirect_to" in its email is our
// invitation link. Returns "exists" when the person already has an account.
export async function sendSupabaseInvite(email: string, link: string): Promise<"sent" | "exists" | "failed"> {
  const { error } = await createAdminClient().auth.admin.inviteUserByEmail(email, { redirectTo: link });
  if (!error) return "sent";
  return error.code === "email_exists" ? "exists" : "failed";
}

export async function sendInvitation(invite: Invite): Promise<SentVia> {
  const link = `${invite.origin}/invite/${invite.token}`;
  let via: SentVia;
  const supabaseResult = await sendSupabaseInvite(invite.email, link);
  if (supabaseResult === "sent") via = "supabase_invite";
  else if (supabaseResult === "failed") via = "failed";
  else {
    const result = await sendEmail(inviteEmail(invite, link));
    via = result.status === "sent" ? "resend" : result.status === "skipped" ? "skipped_no_key" : "failed";
  }
  // Record it on the invitation (the server key may change only these two columns).
  await createAdminClient().from("invitations")
    .update({ sent_via: via, last_sent_at: new Date().toISOString() }).eq("id", invite.id);
  return via;
}
