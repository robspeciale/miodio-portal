// Buying a Strategy Session (/strategy-session/<code>): the website and the
// portal both send people here (Rob, 2027-01-02). The 32 random characters in
// the address are the key to this one purchase, so there is no sign-in and the
// page tells other sites nothing about its address. What it shows:
//   open      a free Clarity Call first, or buy now: where, who, bank or card,
//             the preparation pop-up and (by card) the time
//   clearing  the bank payment is on its way
//   paid      the bank payment cleared: pick a time
//   booked    when it is
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { io } from "next/cache";
import { getTranslations } from "next-intl/server";
import { Card } from "@/components/client/parts";
import { Logo } from "@/components/logo";
import { BuySession } from "@/components/session/buy-session";
import { Confirming } from "@/components/session/confirming";
import { PickPaidTime } from "@/components/session/pick-time";
import { primary } from "@/components/orders/styles";
import { timeWords } from "@/lib/calendar/words";
import { CONTACT_EMAIL } from "@/lib/email/templates/layout";
import { loadSessionPage } from "@/lib/session-orders/view";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("session");
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

export default async function Page({ params, searchParams }: PageProps<"/strategy-session/[code]">) {
  await io();
  const { code } = await params;
  const { paid } = await searchParams;
  const t = await getTranslations("session");
  const view = await loadSessionPage(code, typeof paid === "string" ? paid : null);
  // What they signed, with MioDio's signature once it is there.
  const agreement = (signed: boolean) => signed && <p><a href={`/strategy-session/${code}/documents`} target="_blank" className="font-medium text-blue hover:underline">{t("signedCopy")}</a></p>;
  const callLink = <Link href="/book" className="font-medium text-blue hover:underline">{t("call.button")}</Link>;
  const note = (title: string, children: ReactNode) => <Card title={title}><div className="flex flex-col gap-3 text-ink-2">{children}</div></Card>;

  return (
    <main className="mx-auto flex min-h-dvh w-full min-w-0 max-w-3xl flex-col gap-5 px-4 py-8 [overflow-wrap:anywhere] sm:px-6 sm:py-10">
      <header><Logo /></header>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-ink-3">{t("eyebrow")}</p>
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("title")}</h1>
        {view.state === "open" && <p className="text-ink-2">{t("lead")}</p>}
      </div>
      {view.state === "gone" && note(t("gone.title"), <p>{t("gone.text", { email: CONTACT_EMAIL })}</p>)}
      {view.state === "unavailable" && <Card><p className="text-ink-2">{t("unavailable", { email: CONTACT_EMAIL })}</p></Card>}
      {view.state === "confirming" && <Confirming />}
      {view.state === "clearing" && note(t("clearing.title"), <><p>{t("clearing.text")}</p><p>{t("clearing.call")} {callLink}</p></>)}
      {view.state === "refunded" && note(t("refunded.title"), <p>{t("refunded.text")}</p>)}
      {view.state === "paid" && note(t("paid.title"), view.times.length
        ? <><p>{t("paid.text")}</p><PickPaidTime code={code} times={view.times} />{agreement(view.signed)}</>
        : <><p>{t("paid.noTimes", { email: CONTACT_EMAIL })}</p>{agreement(view.signed)}</>)}
      {view.state === "booked" && note(t("booked.title"), view.call
        ? <>
            <p className="font-medium text-ink">{timeWords(view.call.starts, view.timeZone)}</p>
            <p>{t("booked.text", { email: view.email })}</p>
            <p><Link href={`/book/${view.call.uid}`} className="font-medium text-blue hover:underline">{t("booked.manage")}</Link></p>
            {agreement(view.signed)}
          </>
        : <p>{t("booked.problem", { email: CONTACT_EMAIL })}</p>)}
      {view.state === "open" && (
        <>
          {view.bankFailed && <p role="status" className="rounded-2xl border border-amber/30 bg-amber/10 px-4 py-3 text-amber">{t("bankFailed")}</p>}
          {!view.hasCall && (
            <Card title={t("call.title")}>
              <p className="text-ink-2">{t("call.text")}</p>
              <p className="mt-4"><Link href="/book" className={primary}>{t("call.button")}</Link></p>
              <p className="mt-4 text-sm text-ink-3">{t("call.skip")}</p>
            </Card>
          )}
          <BuySession key={view.formKey} code={code} view={view} />
        </>
      )}
    </main>
  );
}
