// "Please accept our Terms": shown after signing in to anyone who still has to
// tick the Terms box, before anything else opens. That is every new Google
// account (Google skips our create-account form), every account made before the
// box existed, and everyone once new Terms take effect.
// Who sees it is decided in src/lib/auth/route-for.ts and src/lib/terms/rules.ts.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { TERMS_VERSION } from "@/lib/terms/rules";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { AcceptTermsForm } from "./accept-terms-form";

export default async function AcceptTermsPage() {
  await guardPage("/account/accept-terms");
  const t = await getTranslations("terms.page");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")}>
      <AcceptTermsForm version={TERMS_VERSION} />
      <div className="mt-6 flex justify-center"><SignOutButton subtle /></div>
    </AuthShell>
  );
}
