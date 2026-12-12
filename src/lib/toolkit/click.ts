// Records one click on a toolkit link (public.toolkit_clicks), so the team
// can see which tools people open and track affiliate income.
//
// A click row holds the item, who clicked (only when signed in: their user
// and company), and where ("portal" or "site"). Never the IP address.
// Kept 2 years (Build spec, Housekeeping); the deletion job is stage 3.
//
// The rate limit stops one visitor from inflating the counts: past it the
// click still goes through to the tool, it just is not counted.
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { underLimit } from "@/lib/capture/rate-limit";

export type Click = {
  itemId: string;
  userId: string | null;
  orgId: string | null;
  from: "portal" | "site";
  ip: string | null;
};

// Returns true when the click was saved. Never throws: a click that cannot
// be counted must not stop the visitor from reaching the tool.
export async function recordClick(db: Pick<SupabaseClient, "rpc" | "from">, click: Click): Promise<boolean> {
  try {
    if (!(await underLimit(db, "toolkit_click", click.ip))) return false;
    const { error } = await db.from("toolkit_clicks").insert({
      toolkit_item_id: click.itemId,
      user_id: click.userId,
      org_id: click.orgId,
      page: click.from,
    });
    return !error;
  } catch {
    return false;
  }
}

// "from" in the link: anything but "site" counts as the portal.
export function readFrom(value: string | null): "portal" | "site" {
  return value === "site" ? "site" : "portal";
}
