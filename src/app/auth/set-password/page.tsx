// "Set your password": where invite links and password-reset links land.
// If the account already has two-factor on, Supabase only accepts a new
// password after the code, so the page asks for the code first.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyForm } from "@/components/auth/verify-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SetPasswordForm } from "./set-password-form";

export default async function SetPasswordPage() {
  const { state } = await guardPage("/auth/set-password");
  const t = await getTranslations("auth.setPassword");
  const needsCode = state.hasTwoFactor && state.aal !== "aal2";
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={needsCode ? t("codeFirst") : t("subtitle")}>
      {needsCode ? <VerifyForm from="set-password" /> : <SetPasswordForm />}
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
