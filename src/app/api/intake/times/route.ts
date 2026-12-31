// GET /api/intake/times: every open time, for the booking calendar on the
// website. The contract is in docs/intake-chat-api.md.
// It only reads, and the free call's times are public on /book, so there is no
// Turnstile or sign-in here: only the allowed-sites check and a rate limit.
import { checkOrigin } from "@/lib/capture/cors";
import { fail, reply } from "@/lib/capture/public-route";
import { underLimit } from "@/lib/capture/rate-limit";
import { calendarStore } from "@/lib/calendar/store";
import { reviewCalendar } from "@/lib/intake/calendar";
import { sessionPrices } from "@/lib/intake/no-chat";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";

export async function GET(request: Request) {
  if (checkOrigin(request.headers.get("origin")) === "forbidden") return fail(request, 403, "forbidden_origin");
  try {
    const db = createAdminClient();
    if (!(await underLimit(db, "intake_times", clientIpFrom(request.headers)))) return fail(request, 429, "rate_limited");
    const calendar = reviewCalendar(); // keeps its answer for a minute, so Google isn't asked every time
    const review = await calendar.openTimes();
    // A price that can't be read must not hide the free call: then there is just no paid choice.
    const prices = sessionPrices(db).catch((error) => {
      console.error("session prices failed", (error as { code?: string })?.code ?? "unknown");
      return null;
    });
    const [sessions, rules, session] = await Promise.all([calendar.sessionTimes(), calendarStore(db).rules(), prices]);
    // The calendar can't be read: say so, so the website doesn't show "fully booked".
    if (!review || !sessions) return fail(request, 500, "server_error");
    return reply(request, 200, {
      ok: true,
      times: { review, ...sessions },
      minutes: { review: rules.minutes, remote: rules.remoteMinutes, onsite: rules.onsiteMinutes },
      session,
    });
  } catch (error) {
    console.error("intake times failed", (error as { code?: string })?.code ?? "unknown");
    return fail(request, 500, "server_error");
  }
}
