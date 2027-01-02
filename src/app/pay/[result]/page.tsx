// Where a visitor lands after Stripe Checkout for a Strategy Session
// (flow 2, part A): /pay/done after paying by card, /pay/submitted when they
// could also pay by bank (that takes days to confirm), /pay/cancelled when they left
// the payment page, /pay/unavailable when the link cannot be paid (already
// paid, released, waiting for approval, or billing not set up).
// Public on purpose (the visitor may have no account yet), and it shows no
// personal data: just what happens next.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthShell } from "@/components/auth/auth-shell";
import { primaryButton } from "@/components/auth/form-bits";

const RESULTS = ["done", "submitted", "cancelled", "unavailable"] as const;

export default async function PayResultPage({ params }: PageProps<"/pay/[result]">) {
  const { result } = await params;
  if (!RESULTS.includes(result as (typeof RESULTS)[number])) notFound();
  const key = result as (typeof RESULTS)[number];
  const t = await getTranslations("billing.payPage");
  return (
    <AuthShell eyebrow={t("eyebrow")} title={t(`${key}.title`)} subtitle={t(`${key}.body`)}>
      <Link href="/home" className={primaryButton}>{t("portal")}</Link>
    </AuthShell>
  );
}
