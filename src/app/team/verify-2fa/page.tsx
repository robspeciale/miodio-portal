// Team members who already have an authenticator app enter its code here at
// every sign-in, before the team dashboard opens. A passkey never replaces it.
//
// They also come back here, already signed in, when a step needs a FRESH
// code (revealing a saved login needs one from the last 5 minutes). Then the
// address carries "?next=<team page>", and the form sends them back there.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { safeReturnPath } from "@/lib/auth/route-for";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyForm } from "@/components/auth/verify-form";
import { SignOutButton } from "@/components/auth/sign-out-button";

export default async function TeamVerifyPage({ searchParams }: PageProps<"/team/verify-2fa">) {
  await guardPage("/team/verify-2fa");
  const t = await getTranslations("auth.verify2fa");
  const next = safeReturnPath((await searchParams).next) ?? undefined;
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={next ? t("freshSubtitle") : t("subtitle")}>
      <VerifyForm next={next} />
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
