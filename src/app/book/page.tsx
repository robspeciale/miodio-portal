// The public booking page (/book): a visitor picks a time for the free Clarity
// Call. The page reads the team's real open times; booking itself is in
// src/lib/calendar/public-actions.ts.
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { BookingPage } from "@/components/booking/booking-page";
import { openCalendar } from "@/lib/calendar/open";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("book");
  return { title: t("metaTitle"), description: t("lead") };
}

export default async function Page() {
  const { times, minutes } = await openCalendar();
  return <BookingPage times={times} minutes={minutes} />;
}
