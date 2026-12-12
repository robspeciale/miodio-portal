// Sign-in screen: Google, passkey, or email (password, emailed link, reset).
// Signed-in visitors never see it: src/proxy.ts sends them to their start page.
import { getTranslations } from "next-intl/server";
import { AuthSplitShell } from "@/components/auth/auth-split-shell";
import Link from "next/link";
import { Notice } from "@/components/auth/form-bits";
import { SIGN_UP } from "@/lib/auth/route-for";
import { SignInForm } from "./sign-in-form";

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const t = await getTranslations("signIn");
  // /auth/callback sends people here with ?error=link when a link has expired.
  const params = await searchParams;
  const linkFailed = params.error === "link";
  // A recovery code removed the person's authenticator app and Supabase
  // signed them out (src/lib/recovery/actions.ts): say what happened.
  const recovered = params.recovered === "1";
  const r = await getTranslations("recovery");

  return (
    // The same two-panel look as the sign-up page (Rob, December 11, 2026).
    <AuthSplitShell
      eyebrow={t("eyebrow")}
      title={t("title")}
      subtitle={t("subtitle")}
      footer={
        <p className="text-center text-sm text-ink-2">
          {t("noAccount")} <Link href={SIGN_UP} className="font-medium text-ice hover:underline">{t("createAccount")}</Link>
        </p>
      }
    >
      {recovered && <div className="mb-4"><Notice>{r("recoveredSignIn")}</Notice></div>}
      <SignInForm initialError={linkFailed ? "linkInvalid" : undefined} />
    </AuthSplitShell>
  );
}
