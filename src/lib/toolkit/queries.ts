// Reading toolkit items, three ways:
//   * listMyToolkit:     the signed-in person's own toolkit (client or lead
//                        screen). The database's rules pick the rows by
//                        audience (public + lead for a lead company; public +
//                        lead + client for a client company).
//   * listTeamToolkit:   every item, drafts and retired ones too, with each
//                        item's click count (Content > Toolkit).
//   * listPublicToolkit: what a signed-out visitor may see (published,
//                        audience "public"), for the marketing site's API.
//                        Uses the publishable key with nobody signed in, so
//                        row-level security rule 6 applies.
import "server-only";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import type { ToolkitItem } from "./rules";

const COLUMNS = "id, slug, title, summary, kind, category, url, affiliate_url, audience, published, position";

export async function listMyToolkit(): Promise<ToolkitItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("toolkit_items")
    .select(COLUMNS)
    .eq("published", true)
    .order("position")
    .order("title");
  if (error) throw new Error("Toolkit could not be loaded");
  return (data ?? []) as ToolkitItem[];
}

export type TeamToolkitItem = ToolkitItem & { clicks: number };

export async function listTeamToolkit(): Promise<TeamToolkitItem[]> {
  const supabase = await createClient();
  const [{ data, error }, clicks] = await Promise.all([
    supabase.from("toolkit_items").select(COLUMNS).order("published", { ascending: false }).order("position").order("title"),
    // Click counts per item. toolkit_clicks rows are small (no personal
    // text), and stage 2 volumes are low, so counting here is fine.
    supabase.from("toolkit_clicks").select("toolkit_item_id").limit(50000),
  ]);
  if (error) throw new Error("Toolkit could not be loaded");
  const counts = new Map<string, number>();
  for (const row of (clicks.data ?? []) as { toolkit_item_id: string }[]) {
    counts.set(row.toolkit_item_id, (counts.get(row.toolkit_item_id) ?? 0) + 1);
  }
  return ((data ?? []) as ToolkitItem[]).map((item) => ({ ...item, clicks: counts.get(item.id) ?? 0 }));
}

// A database client with the publishable key and no sign-in: exactly what
// a signed-out visitor's browser could do.
function visitorClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Supabase is not configured");
  return createSupabase(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function listPublicToolkit(): Promise<ToolkitItem[]> {
  const { data, error } = await visitorClient()
    .from("toolkit_items")
    .select(COLUMNS)
    .eq("published", true)
    .eq("audience", "public")
    .order("position")
    .order("title");
  if (error) throw new Error("Toolkit could not be loaded");
  return (data ?? []) as ToolkitItem[];
}

// One item, if the person (or the signed-out visitor) may see it, for the
// click route. Signed in: through their own session. Signed out: as a
// visitor. Either way the database decides.
export async function findOpenableItem(id: string, signedIn: boolean): Promise<ToolkitItem | null> {
  const supabase = signedIn ? await createClient() : visitorClient();
  const { data } = await supabase.from("toolkit_items").select(COLUMNS).eq("id", id).eq("published", true).maybeSingle();
  return (data as ToolkitItem | null) ?? null;
}
