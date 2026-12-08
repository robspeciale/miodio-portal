// "Set your password": where invite links and password-reset links land.
// If the account already has two-factor on, Supabase only accepts a new
// password after the code, so the page asks for the code first.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyForm } from "@/components/auth/verify-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import Link from "next/link";
import { SetPasswordForm } from "./set-password-form";

export default async function SetPasswordPage({ searchParams }: PageProps<"/auth/set-password">) {
  const { state } = await guardPage("/auth/set-password");
  // "?from=security": opened from Account > Security, so go back there after.
  const fromSecurity = (await searchParams).from === "security";
  const t = await getTranslations("auth.setPassword");
  const needsCode = state.hasTwoFactor && state.aal !== "aal2";
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={needsCode ? t("codeFirst") : t("subtitle")}>
      {needsCode ? <VerifyForm from={fromSecurity ? "set-password-security" : "set-password"} /> : <SetPasswordForm fromSecurity={fromSecurity} />}
      <div className="mt-6 flex justify-center">
        {fromSecurity
          ? <Link href="/account/security" className="text-sm text-ice hover:underline">{t("backToSecurity")}</Link>
          : <SignOutButton subtle />}
      </div>
    </AuthShell>
  );
}
