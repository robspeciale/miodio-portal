// MioDio's countersignature (/team/quotes/countersignature). MioDio signs
// each proposal the team issues, and a paid online order, with the signature adopted
// here: "Robert Speciale, Managing Member". A superadmin adopts it once
// (and can adopt a new one later; every adoption is kept). Real proposals
// cannot be issued until one is adopted; test proposals show a SAMPLE.
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { readNotices } from "@/lib/agreements/notices";
import { revokeCountersignature } from "@/lib/agreements/team-actions";
import { AUTHORIZATION, AUTHORIZATION_VERSION } from "@/lib/legal/words";
import { AgreementNotices } from "@/components/agreements/notices";
import { buttonDanger, PageHeader, Panel } from "@/components/team/parts";
import { AdoptForm } from "./adopt-form";

export default async function CountersignaturePage({ searchParams }: PageProps<"/team/quotes/countersignature">) {
  const { supabase, state } = await guardPage("/team/quotes/countersignature");
  const notices = readNotices(await searchParams);
  const t = await getTranslations("agreements.countersign");
  const format = await getFormatter();
  const { data: current } = await supabase.from("countersignatures").select("image_png, adoption_text, adopted_at, authorization_version, countersignature_revocations(revoked_at)")
    .order("adopted_at", { ascending: false }).limit(1).maybeSingle();
  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const taken = current?.countersignature_revocations as unknown as { revoked_at: string } | null;
  const superadmin = state.staffRole === "superadmin" && !state.viewingAs;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} />
      <AgreementNotices {...notices} />
      <div className="flex flex-col gap-5">
        <Panel title={t(taken ? "last" : "current")}>
          {current ? (
            <div className="flex flex-col gap-3">
              <div className="flex h-28 items-center justify-center self-start rounded-md bg-white px-6">
                {/* eslint-disable-next-line @next/next/no-img-element -- a data URL from the database */}
                <img src={current.image_png as string} alt={t("imageAlt")} className="max-h-24" />
              </div>
              <p className="text-sm text-ink-2">{current.adoption_text as string}</p>
              <p className="text-xs text-ink-3">{t("adoptedAt", { date: date(current.adopted_at as string) })}</p>
              {taken
                ? <p className="text-sm text-amber">{t("revokedAt", { date: date(taken.revoked_at) })}</p>
                : <>
                    {!current.authorization_version && <p className="text-sm text-amber">{t("oldStatement")}</p>}
                    {superadmin && (
                      <details className="text-sm text-ink-2">
                        <summary className="cursor-pointer">{t("revoke.title")}</summary>
                        <form action={revokeCountersignature} className="mt-2 flex flex-col items-start gap-3 rounded-xl border border-line p-3">
                          <p>{t("revoke.intro")}</p>
                          <button type="submit" className={buttonDanger}>{t("revoke.button")}</button>
                        </form>
                      </details>
                    )}
                  </>}
            </div>
          ) : (
            <p className="text-sm text-amber">{t("none")}</p>
          )}
        </Panel>
        <Panel title={current ? t("adoptNew") : t("adoptFirst")}>
          {superadmin
            ? <AdoptForm statement={AUTHORIZATION} version={AUTHORIZATION_VERSION} />
            : <p className="text-sm text-ink-3">{t("superadminOnly")}</p>}
        </Panel>
        <Link href="/team/quotes" className="text-sm text-blue hover:underline">{t("back")}</Link>
      </div>
    </>
  );
}
