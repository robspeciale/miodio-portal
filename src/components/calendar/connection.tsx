"use client";
// The Google Calendar pill at the top of Team > Calendar: connect, connect
// again, or see which account is connected and disconnect it.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { disconnectCalendar } from "@/lib/calendar/actions";

export function Connection({ state, email }: { state: "notSetUp" | "none" | "working" | "broken"; email: string }) {
  const t = useTranslations("calendar.google");
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const [busy, start] = useTransition();
  const pill = "inline-flex min-h-10 items-center gap-2.5 rounded-full border border-hair px-4 text-sm";
  if (state === "notSetUp") return <p className={`${pill} text-ink-2`}>{t("notSetUp")}</p>;
  if (state !== "working") {
    // A plain link, not a form: the security policy lets forms go only to our own pages.
    return (
      <a href="/team/calendar/connect" className="inline-flex min-h-11 items-center rounded-xl bg-blue px-4 text-sm font-medium text-white hover:opacity-90">
        {state === "broken" ? t("reconnect") : t("connect")}
      </a>
    );
  }
  return (
    <details className="relative">
      <summary className={`${pill} cursor-pointer list-none hover:border-ink-3 [&::-webkit-details-marker]:hidden`}>
        <i aria-hidden="true" className="size-2 rounded-full bg-ice shadow-[0_0_12px_var(--ice)]" />{t("working")}
      </summary>
      <div className="absolute right-0 z-20 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-hair bg-bg p-4 text-sm shadow-lg max-sm:left-0 max-sm:right-auto">
        <p className="[overflow-wrap:anywhere]">{email}</p>
        <p className="mt-1.5 text-ink-2">{t("about")}</p>
        {failed && <p role="alert" className="mt-2 text-red">{t("failed")}</p>}
        <button type="button" disabled={busy} className="mt-3 min-h-10 rounded-lg border border-red/40 px-3 text-red hover:bg-red/10"
          onClick={() => start(async () => { setFailed(!(await disconnectCalendar())); router.refresh(); })}>{t("disconnect")}</button>
      </div>
    </details>
  );
}
