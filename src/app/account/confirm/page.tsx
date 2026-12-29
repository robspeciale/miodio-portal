// "Confirm it's you": asked before a change in Account > Security when the
// person last proved who they are more than 15 minutes ago.
//   * with two-step verification: a code from their app, or their security key
//   * without it: their password, or a link sent to their email
// "?to=" is the change they were on their way to (one of a few fixed words,
// see src/lib/auth/fresh.ts); afterwards they land right on it.
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { guardPage } from "@/lib/auth/session";
import { editPath, needsConfirm, readEdit } from "@/lib/auth/fresh";
import { AuthShell } from "@/components/auth/auth-shell";
import { VerifyStep, verifySubtitle } from "@/components/auth/verify-step";
import { ConfirmForm } from "./confirm-form";

export default async function ConfirmPage({ searchParams }: PageProps<"/account/confirm">) {
  const { claims, state, email } = await guardPage("/account/confirm");
  if (state.viewingAs) redirect("/account/security");
  const to = readEdit((await searchParams).to) ?? "manage";
  // Already confirmed (for example the Back button): straight on.
  if (!needsConfirm(claims, state)) redirect(editPath(to));

  const t = await getTranslations("auth.confirm");
  const s = await getTranslations("auth.setPassword");
  const hasPassword = (claims?.user_metadata as { password_set?: unknown } | undefined)?.password_set === true;
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={state.hasTwoFactor ? await verifySubtitle() : t("subtitle")}>
      {state.hasTwoFactor
        ? <VerifyStep from="confirm" to={to} />
        : <ConfirmForm to={to} email={email} hasPassword={hasPassword} />}
      <div className="mt-6 flex justify-center">
        <Link href="/account/security" className="text-sm text-ice hover:underline">{s("backToSecurity")}</Link>
      </div>
    </AuthShell>
  );
}
