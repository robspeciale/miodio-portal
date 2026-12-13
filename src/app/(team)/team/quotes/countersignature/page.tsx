// MioDio's countersignature (/team/quotes/countersignature). MioDio signs
// every proposal first, when it is issued, with the signature adopted
// here: "Robert Speciale, Managing Member". A superadmin adopts it once
// (and can adopt a new one later; every adoption is kept). Real proposals
// cannot be issued until one is adopted; test proposals show a SAMPLE.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { readNotices } from "@/lib/agreements/notices";
import { adoptionStatement, longDate, todayInNewYork } from "@/lib/agreements/proposal-docs";
import { AgreementNotices } from "@/components/agreements/notices";
import { PageHeader, Panel } from "@/components/team/parts";
import { AdoptForm } from "./adopt-form";

export default async function CountersignaturePage({ searchParams }: PageProps<"/team/quotes/countersignature">) {
  const { supabase, state } = await guardPage("/team/quotes/countersignature");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("agreements.countersign");
  const format = await getFormatter();
  const { data: current } = await supabase.from("countersignatures").select("image_png, adoption_text, adopted_at")
    .order("adopted_at", { ascending: false }).limit(1).maybeSingle();
  const superadmin = state.staffRole === "superadmin" && !state.viewingAs;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />
      <AgreementNotices {...notices} />
      <div className="flex flex-col gap-5">
        <Panel title={t("current")}>
          {current ? (
            <div className="flex flex-col gap-3">
              <div className="flex h-28 items-center justify-center self-start rounded-md bg-white px-6">
                {/* eslint-disable-next-line @next/next/no-img-element -- a data URL from the database */}
                <img src={current.image_png as string} alt={t("imageAlt")} className="max-h-24" />
              </div>
              <p className="text-sm text-ink-2">{current.adoption_text as string}</p>
              <p className="text-xs text-ink-3">{t("adoptedAt", { date: format.dateTime(new Date(current.adopted_at as string), { dateStyle: "medium", timeStyle: "short" }) })}</p>
            </div>
          ) : (
            <p className="text-sm text-amber">{t("none")}</p>
          )}
        </Panel>
        <Panel title={current ? t("adoptNew") : t("adoptFirst")}>
          {superadmin
            ? <AdoptForm statement={adoptionStatement(longDate(todayInNewYork()))} />
            : <p className="text-sm text-ink-3">{t("superadminOnly")}</p>}
        </Panel>
        <Link href="/team/quotes" className="text-sm text-blue hover:underline">{t("back")}</Link>
      </div>
    </>
  );
}
