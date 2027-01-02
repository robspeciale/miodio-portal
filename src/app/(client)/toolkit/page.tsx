// The free toolkit (/toolkit) for clients and leads: templates, free
// automations and recommended tools, grouped by category.
//
// The database picks what each person sees by audience: a lead's company
// gets the "public" and "lead" items, a client's company also the "client"
// items. Every link goes through /api/toolkit/open/<id>, which counts the
// click (affiliate tracking) and then opens the tool in a new tab.
//
// The share kit: people in the partner or referral program also see the
// sample disclosures of their program terms.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listMyToolkit } from "@/lib/toolkit/queries";
import { byCategory, destinationOf, openPath } from "@/lib/toolkit/rules";
import { Card } from "@/components/client/parts";
import { ArrowIcon } from "@/components/client/icons";
import { SampleDisclosures } from "@/components/referrals/disclosures";
import { getCurrentOrg } from "@/lib/client/queries";
import { getPartnerProgram } from "@/lib/payouts/queries";
import { getProgram } from "@/lib/referrals/queries";

export default async function ToolkitPage() {
  await guardPage("/toolkit");
  const t = await getTranslations("toolkit.page");
  const tr = await getTranslations("referrals.disclosures");
  // Items without a usable link are left out (nothing to open).
  const items = (await listMyToolkit()).filter((item) => destinationOf(item) !== null);
  const org = await getCurrentOrg();
  const [partner, client] = await Promise.all([getPartnerProgram(), org ? getProgram(org.id) : null]);

  return (
    <>
      <header className="mb-6 lg:mb-8">
        <p className="font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="mt-3 max-w-2xl text-ink-2">{t("summary")}</p>
      </header>

      {partner?.status === "active" && partner.accepted && (
        <div className="mb-5"><Card title={tr("partnerTitle")}><SampleDisclosures program="partner" /></Card></div>
      )}
      {client?.status === "active" && client.accepted && (
        <div className="mb-5"><Card title={tr("clientTitle")}><SampleDisclosures program="client" /></Card></div>
      )}

      {items.length === 0 ? (
        <Card><p className="text-ink-2">{t("none")}</p></Card>
      ) : (
        <div className="flex flex-col gap-5">
          {byCategory(items).map(([category, group]) => (
            <Card key={category || "_"} title={category || t("noCategory")}>
              <ul className="grid gap-3 sm:grid-cols-2">
                {group.map((item) => (
                  <li key={item.id}>
                    {/* rel="noopener": the tool's page cannot reach back into the portal tab. */}
                    <a href={openPath(item.id, "portal")} target="_blank" rel="noopener noreferrer"
                      className="flex h-full flex-col gap-2 rounded-2xl border border-hair bg-surface-2 p-4 hover:border-ink-3">
                      <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-ink-3">{t(`kind.${item.kind}`)}</span>
                      <span className="font-medium">{item.title}</span>
                      {item.summary && <span className="text-sm text-ink-2">{item.summary}</span>}
                      <span className="mt-auto inline-flex items-center gap-1.5 pt-1 text-sm font-medium text-blue">{t("open")}<ArrowIcon /></span>
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
