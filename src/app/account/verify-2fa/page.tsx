// Clients who turned on two-factor enter their code (or use their security key) here at every sign-in,
// before their home opens. (The same form the team uses.)
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyStep, verifySubtitle } from "@/components/auth/verify-step";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function ClientVerifyPage() {
  await guardPage("/account/verify-2fa");
  const t = await getTranslations("auth.verify2fa");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={await verifySubtitle()}>
      <VerifyStep />
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
