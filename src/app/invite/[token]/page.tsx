// The invitation page: where the link in an invitation email lands
// (/invite/<token>). It is public, because the person may not have signed in
// yet. What it shows:
//   * an unknown, expired, used or withdrawn link: what happened and what to do;
//   * signed in with the invited address: "Join <company>" and an Accept button;
//   * signed in with another address: sign out first;
//   * signed out, after Supabase's one-hour sign-in link ran out: a button to
//     get a fresh link (the invitation itself lasts 7 days);
//   * signed out otherwise: sign in first, then open the link again.
// New people usually never see this page: /auth/callback accepts for them.
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { getAuth } from "@/lib/auth/session";
import { previewInvitation, type InvitationPreview } from "@/lib/invitations/queries";
import { AuthShell } from "@/components/auth/auth-shell";
import { primaryButton } from "@/components/auth/form-bits";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { AcceptForm, FreshLinkForm } from "./invite-forms";

export default async function InvitePage({ params, searchParams }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const linkExpired = (await searchParams).link === "expired";
  const t = await getTranslations("invitations.accept");
  const roles = await getTranslations("invitations.roles");
  const { state, email } = await getAuth();

  // A database or configuration problem reads as "this link doesn't work".
  let invite: InvitationPreview | null = null;
  try {
    invite = await previewInvitation(token);
  } catch {
    invite = null;
  }

  if (!invite || invite.status !== "open") {
    const which = !invite ? "invalid" : invite.status;
    return (
      <AuthShell eyebrow={t("eyebrow")} title={t(`${which}Title`)} subtitle={t(which)}>
        <Link href="/sign-in" className={primaryButton}>{t("signIn")}</Link>
      </AuthShell>
    );
  }

  const title = invite.orgName ? t("titleOrg", { org: invite.orgName }) : t("titleTeam");
  const role = t("asRole", { role: roles(invite.role as "owner") });

  if (state.signedIn) {
    const sameAddress = email.toLowerCase() === invite.email;
    return (
      <AuthShell eyebrow={t("eyebrow")} title={title} subtitle={sameAddress ? role : t("wrongAccount")}>
        {sameAddress ? <AcceptForm token={token} /> : <SignOutButton />}
      </AuthShell>
    );
  }

  if (linkExpired) {
    return (
      <AuthShell eyebrow={t("eyebrow")} title={t("linkExpiredTitle")} subtitle={t("linkExpired")}>
        <FreshLinkForm token={token} />
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow={t("eyebrow")} title={title} subtitle={`${role} ${t("signInFirst")}`}>
      <Link href="/sign-in" className={primaryButton}>{t("signIn")}</Link>
    </AuthShell>
  );
}
