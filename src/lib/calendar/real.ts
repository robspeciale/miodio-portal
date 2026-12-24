// The booking calendar with the real outside world plugged in: our database,
// Google, and Resend for the emails.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import { sendEmail } from "../email/resend";
import { googleCalendar } from "./google";
import { bookingCalendar, type BookingCalendar } from "./service";
import { calendarStore } from "./store";

export const realCalendar = (db: SupabaseClient = createAdminClient()): BookingCalendar =>
  bookingCalendar({ store: calendarStore(db), google: googleCalendar(), sendEmail });
