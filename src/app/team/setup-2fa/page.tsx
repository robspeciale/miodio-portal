// Required two-factor setup for team members (Rob's rule, 2026-12-07).
// There is no "skip": until this is done, every team page sends people back here.
// "?recovered=1": the person just used a recovery code, which removed their
// old authenticator app (src/lib/recovery/actions.ts); say so.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth/auth-shell";
import { Notice } from "@/components/auth/form-bits";
import { TotpSetup } from "@/components/auth/totp-setup";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function SetupTwoFactorPage({ searchParams }: PageProps<"/team/setup-2fa">) {
  await guardPage("/team/setup-2fa");
  const t = await getTranslations("auth.setup2fa");
  const r = await getTranslations("recovery");
  const recovered = (await searchParams).recovered === "1";
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      {recovered && <div className="mb-5"><Notice>{r("recoveredSetup")}</Notice></div>}
      <TotpSetup from="team" />
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
