// "Create your account": open to any visitor (Rob, December 8, 2026).
// Signed-in visitors never see it: src/proxy.ts sends them to their start page.
// What happens after the email link is clicked: src/app/auth/callback/route.ts.
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { AuthSplitShell } from "@/components/auth/auth-split-shell";
import { SIGN_IN } from "@/lib/auth/route-for";
import { ReferralCode } from "./referral-code";
import { SignUpForm } from "./sign-up-form";

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const { code } = await searchParams;
  const t = await getTranslations("signUp");
  return (
    <AuthSplitShell
      eyebrow={t("eyebrow")}
      title={t("title")}
      subtitle={t("subtitle")}
      footer={
        <p className="text-center text-sm text-ink-2">
          {t("haveAccount")} <Link href={SIGN_IN} className="font-medium text-ice hover:underline">{t("signIn")}</Link>
        </p>
      }
    >
      <SignUpForm />
      <ReferralCode result={typeof code === "string" ? code : undefined} />
    </AuthSplitShell>
  );
}
