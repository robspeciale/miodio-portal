// Team members who already have an authenticator app enter its code here at
// every sign-in, before the team dashboard opens. A passkey never replaces it.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyForm } from "@/components/auth/verify-form";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function TeamVerifyPage() {
  await guardPage("/team/verify-2fa");
  const t = await getTranslations("auth.verify2fa");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <VerifyForm />
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
