// Close account (/account/close): for a company's Owner and for a partner.
//
// The program terms promise this page shows, before anything closes: the
// current credit balance, a warning that unused credit ends, what happens
// to their referral code (when they have one), and a SEPARATE
// confirmation. The confirmation is saved (who, when, the balance and the
// exact warning). The team then finishes closing the account: open projects,
// care plans and files are handled by people, not by this button.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { homeFor } from "@/lib/auth/route-for";
import { getCurrentOrg } from "@/lib/client/queries";
import { closePreview, type ClosePreview } from "@/lib/referrals/program-queries";
import { CLEAN_UP } from "@/lib/referrals/terms/versions";
import { closeAccountAction } from "@/lib/referrals/program-actions";
import { AuthShell } from "@/components/auth/auth-shell";
import { NeverReuse } from "@/components/referrals/never-reuse";
import { ReferralForm } from "@/components/referrals/action-form";

export default async function CloseAccountPage() {
  const { state } = await guardPage("/account/close");
  const t = await getTranslations("referrals.close");
  const c = await getTranslations("auth.common");
  const back = <Link href={homeFor(state)} className="text-sm text-ice hover:underline">{c("backHome")}</Link>;
  // Viewing as a client: nothing can be closed for them.
  if (state.viewingAs) {
    const v = await getTranslations("viewAs");
    return <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={v("hidden")} wide>{back}</AuthShell>;
  }

  const org = state.staffRole ? null : await getCurrentOrg();
  const [company, partner] = state.staffRole ? [null, null] : await Promise.all([
    org ? closePreview("client", org.id) : null, closePreview("partner", null),
  ]);
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t("title")} subtitle={company || partner ? t("subtitle") : t("ownerOnly")} wide>
      <div className="flex flex-col gap-8">
        {org && company && <CloseSection kind="client" name={org.name} orgId={org.id} preview={company} />}
        {partner && <CloseSection kind="partner" preview={partner} />}
        {back}
      </div>
    </AuthShell>
  );
}

async function CloseSection({ kind, name, orgId, preview }: { kind: "client" | "partner"; name?: string; orgId?: string; preview: ClosePreview }) {
  const t = await getTranslations("referrals.close");
  const format = await getFormatter();
  const amount = format.number(preview.balance_cents / 100, { style: "currency", currency: "USD" });
  const heading = kind === "client" ? t("company", { name: name ?? "" }) : t("partner");
  return (
    <section aria-label={heading} data-testid={`close-${kind}`} className="flex flex-col gap-4 rounded-2xl border border-hair bg-surface-2 p-5">
      <h2 className="font-display text-lg font-semibold">{heading}</h2>
      {preview.closed_at ? (
        <p role="status" className="text-sm text-ink-2">
          {t("waiting", { date: format.dateTime(new Date(preview.closed_at), { dateStyle: "long" }) })}
        </p>
      ) : (
        <>
          <p className="text-sm text-ink-2">{kind === "client" ? t("companyHelp") : t("partnerHelp")}</p>
          <div>
            <p className="text-sm text-ink-3">{t("balance")}</p>
            <p className="mt-1 font-mono text-2xl font-semibold">{amount}</p>
          </div>
          {/* The saved wording, always in English. */}
          <p role="note" lang="en" className="rounded-xl border border-amber/40 p-3 text-sm text-amber">{preview.warning}</p>
          {preview.code_notice && <p role="note" lang="en" className="rounded-xl border border-amber/40 p-3 text-sm text-amber">{preview.code_notice} {CLEAN_UP}</p>}
          <ReferralForm action={closeAccountAction} submitLabel={kind === "client" ? t("submitCompany") : t("submitPartner")} variant="danger">
            <input type="hidden" name="kind" value={kind} />
            {orgId && <input type="hidden" name="org" value={orgId} />}
            <input type="hidden" name="balance" value={preview.balance_cents} />
            <label className="flex cursor-pointer items-start gap-3 text-sm">
              <input type="checkbox" name="confirm" required className="mt-0.5 size-5 shrink-0 accent-blue" />
              <span>{preview.balance_cents > 0 ? t("confirm", { amount }) : t("confirmNone")}</span>
            </label>
          </ReferralForm>
        </>
      )}
      <NeverReuse orgId={orgId ?? null} leaving />
    </section>
  );
}
