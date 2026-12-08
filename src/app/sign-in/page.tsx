// Sign-in screen: Google, passkey, or email (password, emailed link, reset).
// Signed-in visitors never see it: src/proxy.ts sends them to their start page.
import { getTranslations } from "next-intl/server";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignInForm } from "./sign-in-form";

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const t = await getTranslations("signIn");
  // /auth/callback sends people here with ?error=link when a link has expired.
  const linkFailed = (await searchParams).error === "link";

  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <SignInForm initialError={linkFailed ? "linkInvalid" : undefined} />
    </AuthShell>
  );
}
