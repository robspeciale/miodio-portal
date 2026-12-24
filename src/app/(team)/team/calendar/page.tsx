// Team > Calendar (/team/calendar): the week's calls, dragging one to
// another time, and the open hours visitors can book in. ?week=2027-01-04
// opens another week. The data: src/lib/calendar/week.ts.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { loadWeek } from "@/lib/calendar/week";
import { portalUrl } from "@/lib/email/templates/layout";
import { Connection } from "@/components/calendar/connection";
import { TeamCalendar } from "@/components/calendar/team-calendar";
import { PageHeader } from "@/components/team/parts";
import { Toast } from "@/components/ui/toast";

const PROBLEMS = ["declined", "expired", "permission", "failed"] as const;

export default async function CalendarPage({ searchParams }: PageProps<"/team/calendar">) {
  await guardPage("/team/calendar");
  const params = await searchParams;
  const t = await getTranslations("calendar");
  const week = await loadWeek(params.week);
  const mine = week.people.find((p) => p.id === week.me);
  const problem = PROBLEMS.find((p) => p === params.problem);
  const noHours = !Object.values(week.rules.hours).some((h) => h.length);
  // The one thing to do next, until bookings can come in.
  const next = !week.setUp ? null : !week.people.length ? "connect" : !week.people.some((p) => p.working && p.takesCalls) ? "nobody" : noHours ? "hours" : null;

  return (
    <>
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} summary={t("summary", { count: week.calls.length })}
        right={<Connection state={!week.setUp ? "notSetUp" : !mine ? "none" : mine.working ? "working" : "broken"} email={mine?.googleEmail ?? ""} />} />
      {params.connected && <Toast clear={["connected"]}>{t("google.connected")}</Toast>}
      {problem && <p role="alert" className="mb-5 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(`google.problem.${problem}`)}</p>}
      {next && <p className="mb-5 rounded-xl border border-ice/30 bg-ice/10 px-4 py-3 text-sm text-ink">{t(`next.${next}`)}</p>}

      <TeamCalendar week={week} />
      {!next && week.setUp && (
        <p className="mt-5 text-sm text-ink-2">{t("bookingPage")} <a className="text-blue hover:underline" href="/book" target="_blank">{portalUrl("/book").replace(/^https?:\/\//, "")}</a></p>
      )}
    </>
  );
}
