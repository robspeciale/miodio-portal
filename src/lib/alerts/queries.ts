// Reading the signed-in person's own in-app alerts, for the bell in the top
// bar and the alerts page. Uses their own sign-in, so row-level security
// returns only their rows ("notifications: read own", migration
// 20261208000900). Alerts they chose to get by email only (in_app = false)
// are left out.
import "server-only";
import { createClient } from "../supabase/server";
import type { Kind } from "../notifications/routing";

export type AlertRow = {
  id: string;
  kind: Kind;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
};

// How many alerts the page shows: the newest ones.
export const ALERTS_SHOWN = 50;

// The number on the bell. Any error counts as 0, so the top bar never breaks.
export async function countUnreadAlerts(): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase.from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("in_app", true).is("read_at", null);
  return error ? 0 : count ?? 0;
}

// The newest alerts, newest first. null when the database could not be read.
export async function listMyAlerts(): Promise<AlertRow[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("notifications")
    .select("id, kind, title, body, link, read_at, created_at")
    .eq("in_app", true)
    .order("created_at", { ascending: false })
    .limit(ALERTS_SHOWN);
  if (error) return null;
  return (data ?? []).map((r) => ({
    id: r.id as string,
    kind: r.kind as Kind,
    title: r.title as string,
    body: (r.body as string | null) ?? null,
    link: (r.link as string | null) ?? null,
    readAt: (r.read_at as string | null) ?? null,
    createdAt: r.created_at as string,
  }));
}
