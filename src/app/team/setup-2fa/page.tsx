// Required two-factor setup for team members (Rob's rule, 2026-12-07).
// There is no "skip": until this is done, every team page sends people back here.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth/auth-shell";
import { TotpSetup } from "@/components/auth/totp-setup";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function SetupTwoFactorPage() {
  await guardPage("/team/setup-2fa");
  const t = await getTranslations("auth.setup2fa");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <TotpSetup from="team" />
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
