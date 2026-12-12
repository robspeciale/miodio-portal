// "Set your password". Three ways in:
//   * invite links and password-reset links land here (plain form);
//   * "?from=security": opened from Account > Security, returns there;
//   * "?from=prompt": offered once after an emailed-link sign-in to someone
//     with no password yet (src/app/auth/callback/route.ts); "Not now" skips it.
// If the account already has two-factor on, Supabase only accepts a new
// password after the code, so the page asks for the code first.
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { guardPage } from "@/lib/auth/session";
import { skipPasswordPrompt } from "@/lib/auth/actions";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyForm } from "@/components/auth/verify-form";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SetPasswordForm } from "./set-password-form";

export default async function SetPasswordPage({ searchParams }: PageProps<"/auth/set-password">) {
  const { state } = await guardPage("/auth/set-password");
  const fromParam = (await searchParams).from;
  const from = fromParam === "security" || fromParam === "prompt" ? fromParam : undefined;
  const t = await getTranslations("auth.setPassword");
  const needsCode = state.hasTwoFactor && state.aal !== "aal2";
  const prompt = from === "prompt" && !needsCode;
  return (
    <AuthShell
      eyebrow={prompt ? t("promptEyebrow") : t("eyebrow")}
      title={prompt ? t("promptTitle") : t("title")}
      subtitle={needsCode ? t("codeFirst") : prompt ? t("promptSubtitle") : t("subtitle")}
    >
      {needsCode
        ? <VerifyForm from={from === "security" ? "set-password-security" : "set-password"} />
        : <SetPasswordForm from={from} />}
      <div className="mt-6 flex justify-center">
        {from === "security" ? (
          <Link href="/account/security" className="text-sm text-ice hover:underline">{t("backToSecurity")}</Link>
        ) : prompt ? (
          // "Not now": remembered, so the offer does not come back.
          <form action={skipPasswordPrompt}>
            <button type="submit" className="text-sm text-ice hover:underline">{t("notNow")}</button>
          </form>
        ) : (
          <SignOutButton subtle />
        )}
      </div>
    </AuthShell>
  );
}
