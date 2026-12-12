// What Team > Content > Newsletter shows: how many contacts are in each
// status, the newest contacts, the newsletters written so far, and the
// "newsletter" settings row. All read through the team member's own
// session: the database shows subscribers and newsletters to content.manage
// only, and settings to the team.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { readNewsletterSettings, type NewsletterSettings } from "./settings";

export const STATUSES = ["subscribed", "unsubscribed", "bounced", "complained"] as const;
export type SubscriberStatus = (typeof STATUSES)[number];

export type SubscriberRow = { id: string; email: string; source: string; status: SubscriberStatus; created_at: string; consented_at: string | null };
export type IssueRow = {
  id: string; subject: string; body: string; status: "draft" | "sending" | "sent" | "failed";
  created_at: string; updated_at: string; sent_at: string | null;
  recipient_count: number | null; sent_count: number | null; failed_count: number | null;
};

// Count per status (one small "count only" query each).
export async function subscriberCounts(): Promise<Record<SubscriberStatus, number>> {
  const supabase = await createClient();
  const counts = await Promise.all(STATUSES.map((status) =>
    supabase.from("subscribers").select("id", { count: "exact", head: true }).eq("status", status)));
  return Object.fromEntries(STATUSES.map((s, i) => [s, counts[i].count ?? 0])) as Record<SubscriberStatus, number>;
}

// The newest contacts (export is not needed; the list is for a quick look).
export async function recentSubscribers(limit = 50): Promise<SubscriberRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("subscribers")
    .select("id, email, source, status, created_at, consented_at")
    .order("created_at", { ascending: false }).limit(limit);
  return (data ?? []) as SubscriberRow[];
}

export async function listIssues(): Promise<IssueRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("newsletter_issues")
    .select("id, subject, body, status, created_at, updated_at, sent_at, recipient_count, sent_count, failed_count")
    .order("created_at", { ascending: false }).limit(50);
  return (data ?? []) as IssueRow[];
}

export async function getSettings(): Promise<NewsletterSettings> {
  return readNewsletterSettings(await createClient());
}
