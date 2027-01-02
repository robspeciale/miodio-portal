// Booking from the website without chatting first (the "Book a call" button,
// Rob, 2026-12-30). The booking still gets a chat of its own, so it is saved,
// linked to the lead and shown to the team in the same way, and the visitor
// can go on chatting from there.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { onsiteCents } from "./format";
import { check, supabaseIntakeStore } from "./store";
import type { BookBody } from "./validate";
import { isBillingConfigured } from "../billing/config";

// The visitor's own chat, or a new one when they have none.
export async function chatFor(db: SupabaseClient, userId: string, input: Pick<BookBody, "intakeSessionId" | "referralCode" | "trafficSource">): Promise<string> {
  return input.intakeSessionId ?? supabaseIntakeStore(db).startSession(userId, input.referralCode, input.trafficSource);
}

export const ALREADY = "There's already a call coming up for this email address. The link in its invitation lets you change or cancel the time.";

// Does this address have a free call coming up? (The booking page and the website both ask.)
export async function hasComingCall(db: SupabaseClient, email: string): Promise<boolean> {
  const rows = check(await db.from("bookings").select("id").eq("booking_type", "plan_review").in("status", ["held", "confirmed"])
    .ilike("attendee_email", email.replace(/[\\%_]/g, "\\$&")).gt("starts_at", new Date().toISOString()).limit(1)) as unknown[];
  return rows.length > 0;
}

// Did this address book a free call, past or coming? Then they did not skip it.
export async function hadCall(db: SupabaseClient, email: string): Promise<boolean> {
  const rows = check(await db.from("bookings").select("id").eq("booking_type", "plan_review").in("status", ["held", "confirmed"])
    .ilike("attendee_email", email.replace(/[\\%_]/g, "\\$&")).limit(1)) as unknown[];
  return rows.length > 0;
}

// What a Strategy Session costs. Null: it can't be paid for online now (no
// Stripe keys, or no price in the catalog), so the website offers only the free call.
export async function sessionPrices(db: SupabaseClient): Promise<{ remoteCents: number; onsiteCents: number } | null> {
  if (!isBillingConfigured()) return null;
  const offers = await supabaseIntakeStore(db).loadOffers();
  const remote = offers.find((o) => o.key === "clarity_remote")?.priceCents ?? null;
  const onsite = onsiteCents(offers);
  return remote !== null && onsite !== null ? { remoteCents: remote, onsiteCents: onsite } : null;
}
