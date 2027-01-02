// One care plan (/billing/plans/<key>): what it includes, what it costs and
// when, the documents, and the boxes to tick before it starts or changes.
// Reached from "Order something new", Billing, and a plan the team set up.
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { PageHeader, Panel } from "@/components/billing/parts";
import { AgreePlan } from "@/components/orders/agree-plan";
import { planWords } from "@/lib/care-plans/plan";
import { loadPlan } from "@/lib/care-plans/view";
import { lastDetails } from "@/lib/orders/portal";
import { getMyName } from "@/lib/profile/queries";
import { createAdminClient } from "@/lib/supabase/admin";

export default async function CarePlanPage({ params }: PageProps<"/billing/plans/[key]">) {
  const { key } = await params;
  await guardPage(`/billing/plans/${encodeURIComponent(key)}`);
  const t = await getTranslations("carePlan");
  const db = createAdminClient();
  const view = await loadPlan(db, key);
  const back = <p className="mt-6"><Link href="/billing" className="text-sm font-medium text-blue hover:underline">{t("back")}</Link></p>;
  if (typeof view === "string") {
    return <><PageHeader eyebrow={t("eyebrow")} title={t("title")} /><Panel><p>{t(`refused.${view}`)}</p></Panel>{back}</>;
  }
  const [name, details] = await Promise.all([getMyName(), lastDetails(db, view.who.orgId)]);
  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={view.offer.name} />
      <div className="max-w-3xl">
        {view.facts.description && <p className="mb-6 text-ink-2">{view.facts.description}</p>}
        <AgreePlan planKey={key} id={randomUUID()} spanish={view.facts.spanish}
          ways={view.methods.map((method) => ({ method, ...planWords(view.facts, method, t("change")) }))}
          start={{ ...details, name: name ?? "", company: details.company || view.who.orgName }} />
        {back}
      </div>
    </>
  );
}
