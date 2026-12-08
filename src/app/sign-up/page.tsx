// "Create your account": open to any visitor (Rob, December 8, 2026).
// Signed-in visitors never see it: src/proxy.ts sends them to their start page.
// What happens after the email link is clicked: src/app/auth/callback/route.ts.
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthShell } from "@/components/auth/auth-shell";
import { SIGN_IN } from "@/lib/auth/route-for";
import { SignUpForm } from "./sign-up-form";

export default async function SignUpPage() {
  const t = await getTranslations("signUp");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <SignUpForm />
      <p className="mt-6 text-center text-sm text-ink-2">
        {t("haveAccount")} <Link href={SIGN_IN} className="text-ice hover:underline">{t("signIn")}</Link>
      </p>
    </AuthShell>
  );
}
