// Two-factor recovery codes. People land here right after setting up their
// first authenticator app or security key (from the team's required setup, or from Account
// security), see their 10 codes once, save them, and move on.
// "?from=team" goes on to the team dashboard; "?from=security" back to
// Account security. Opened any other way, it goes back to Account security.
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { guardPage } from "@/lib/auth/session";
import { homeFor, TEAM_HOME } from "@/lib/auth/route-for";
import { myMethods } from "@/lib/auth/two-factor";
import { recoveryCodesDue } from "@/lib/recovery/due";
import { AuthShell } from "@/components/auth/auth-shell";
import { SetupCodes } from "@/components/recovery/setup-codes";

export default async function RecoveryCodesPage({ searchParams }: PageProps<"/account/recovery-codes">) {
  const { supabase, state } = await guardPage("/account/recovery-codes");
  const t = await getTranslations("recovery");
  const c = await getTranslations("auth.common");
  const v = await getTranslations("viewAs");

  // Viewing as a client: hidden, like the rest of the security settings.
  if (state.viewingAs) {
    return (
      <AuthShell eyebrow={t("eyebrow")} title={t("pageTitle")} subtitle={v("hidden")} wide>
        <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>
      </AuthShell>
    );
  }

  const from = (await searchParams).from;
  const doneHref =
    from === "team" && state.staffRole ? TEAM_HOME
    : from === "security" ? "/account/security?done=app"
    : from === "security-key" ? "/account/security?done=key"
    : "/account/security";

  // Just added a security key, and the codes saved earlier still work: nothing
  // to show here, go straight back.
  if (from === "security-key" && (await recoveryCodesDue(supabase)) === false) redirect(doneHref);

  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("pageTitle")} subtitle={t("pageSubtitle")} wide>
      <SetupCodes doneHref={doneHref} methods={await myMethods(supabase)} />
    </AuthShell>
  );
}
