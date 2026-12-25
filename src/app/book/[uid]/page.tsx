// A visitor's own call (/book/<uid>): see it, change the time or cancel.
// The address holds the secret (32 random characters), so there is nothing to
// sign in to, and the page tells other sites nothing about its address.
import type { Metadata } from "next";
import { io } from "next/cache";
import { BookingPage } from "@/components/booking/booking-page";
import { calendarStore, isOn } from "@/lib/calendar/store";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function Page({ params }: PageProps<"/book/[uid]">) {
  await io();
  const call = await calendarStore(createAdminClient()).call((await params).uid);
  const live = call !== null && isOn(call);
  const minutes = call ? (Date.parse(call.ends) - Date.parse(call.starts)) / 60_000 : 20;
  // An unknown address and a call that is over look the same.
  return (
    <BookingPage times={[]} minutes={minutes} gone={!live}
      call={live ? { uid: call.uid, starts: call.starts, ends: call.ends, name: call.name, email: call.email, meetUrl: call.meetUrl } : null} />
  );
}
