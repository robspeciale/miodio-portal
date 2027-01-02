// The care plans on the order page. A plan runs every month, so it is not a
// line of an order: each has its own page, where they see what it costs and
// agree to it (/billing/plans/<key>). It is paid and changed in Billing.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { outline } from "./styles";
import { Box } from "./ui";

export type PlanChoice = { key: string; name: string; description: string | null; cents: number; free: boolean };

export async function CarePlans({ plans, state }: { plans: PlanChoice[]; state: "open" | "has" | "ownerOnly" }) {
  const t = await getTranslations("orderNew");
  const format = await getFormatter();
  const money = (cents: number) => format.number(cents / 100, { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0 });
  return (
    <Box title={t("list.groups.care_plan")} id="care-plans">
      <p className="mb-3 text-ink-2">{t("plans.intro")}</p>
      {state === "has" && <p className="mb-3">{t("plans.has")} <Link href="/billing#care-plan" className="font-medium text-blue hover:underline">{t("plans.billing")}</Link></p>}
      {state === "ownerOnly" && <p className="mb-3">{t("plans.ownerOnly")}</p>}
      <ul className="flex flex-col divide-y divide-hair">
        {plans.map((p) => (
          <li key={p.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
            <span className="min-w-0 flex-1 basis-56">
              <span className="block font-medium">{p.name}</span>
              <span className="block text-sm text-ink-2">{p.description}</span>
              {p.free && state === "open" && <span className="block text-sm text-ice">{t("plans.free")}</span>}
            </span>
            <span className="tabular-nums">{t("plans.month", { price: money(p.cents) })}</span>
            {state === "open" && <Link href={`/billing/plans/${p.key}`} className={outline}>{t("plans.choose")}</Link>}
          </li>
        ))}
      </ul>
    </Box>
  );
}
