// The open times and the call length for the booking page. A calendar that
// can't be read shows as "no times", with the team's email address instead.
import "server-only";
import { io } from "next/cache";
import { createAdminClient } from "../supabase/admin";
import { realCalendar } from "./real";
import { calendarStore } from "./store";

export async function openCalendar(): Promise<{ times: string[]; minutes: number }> {
  await io(); // real request work follows (the clock, the database, Google)
  try {
    const db = createAdminClient();
    const [times, rules] = await Promise.all([realCalendar(db).openTimes(), calendarStore(db).rules()]);
    return { times: times ?? [], minutes: rules.minutes };
  } catch (error) {
    console.error("booking page times failed", (error as { code?: string })?.code ?? "unknown");
    return { times: [], minutes: 20 };
  }
}
