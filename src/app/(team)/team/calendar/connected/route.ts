// GET /team/calendar/connected: Google sends the team member back here with a
// one-time code. We swap it for the key to their calendar, seal it, and save it.
// Then the Calendar page opens with ?connected=1, or ?problem=<what>.
import { after, NextResponse, type NextRequest } from "next/server";
import { googleCalendar } from "@/lib/calendar/google";
import { auditCalendar, teamMember } from "@/lib/calendar/member";
import { realCalendar } from "@/lib/calendar/real";
import { calendarStore } from "@/lib/calendar/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { CONNECT_COOKIE } from "../cookie";

export async function GET(request: NextRequest) {
  const { origin, searchParams } = request.nextUrl;
  const back = (query: string) => {
    const response = NextResponse.redirect(new URL(`/team/calendar?${query}`, origin));
    response.cookies.set(CONNECT_COOKIE, "", { path: "/team/calendar", maxAge: 0 }); // it works once
    return response;
  };
  const me = await teamMember();
  if (!me) return NextResponse.redirect(new URL("/team", origin));

  const [state, verifier] = (request.cookies.get(CONNECT_COOKIE)?.value ?? "").split(".");
  const code = searchParams.get("code");
  if (searchParams.get("error")) return back("problem=declined"); // they pressed Cancel at Google
  if (!state || !verifier || !code || searchParams.get("state") !== state) return back("problem=expired");

  try {
    const google = googleCalendar();
    const { refreshToken, email } = await google.exchange({ code, redirectUri: `${origin}/team/calendar/connected`, verifier });
    // One look before saving: a key that can't read the calendar is no use.
    await google.forHost(refreshToken).list(Date.now(), Date.now() + 86_400_000);
    await calendarStore(createAdminClient()).connect(me.id, email, refreshToken);
    await auditCalendar("calendar.connected", me.id, `${me.name} connected their Google Calendar`);
    // Send calls that were waiting for this calendar.
    after(() => realCalendar().sync().catch(() => console.error("calendar sync after connecting failed")));
    return back("connected=1");
  } catch (error) {
    console.error("calendar connect failed", (error as { status?: number })?.status ?? (error as { code?: string })?.code ?? "unknown");
    return back(`problem=${(error as { status?: number })?.status === 403 ? "permission" : "failed"}`);
  }
}
