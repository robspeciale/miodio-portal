// What the team's quick search (Ctrl+K) finds besides the menu pages:
// companies (leads, clients and past clients) by name, and quotes by
// title. Runs with the signed-in person's own rights, so row-level
// security decides what they may find, exactly as on the list pages.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { TEAM_HOME, homeFor } from "@/lib/auth/route-for";
import { likePattern } from "./pattern";

export { likePattern };

export type SearchHit = {
  kind: "lead" | "client" | "quote";
  // Where the hit opens.
  href: string;
  title: string;
  // A second, quieter line (the company of a quote, a status).
  detail: string | null;
};

// Up to this many hits of each kind.
const LIMIT = 6;

// null when the caller is not a team member past two-factor.
export async function searchTeam(text: string): Promise<SearchHit[] | null> {
  const { supabase, state } = await getAuth();
  if (!state.signedIn || homeFor(state) !== TEAM_HOME) return null;
  if (text.trim().length < 2) return [];
  const pattern = likePattern(text);

  const [orgs, quotes] = await Promise.all([
    supabase.from("organizations").select("id, name, status")
      .in("status", ["lead", "client", "past"]).ilike("name", pattern).order("name").limit(LIMIT * 2),
    supabase.from("quotes").select("id, title, status, org:organizations(name)")
      .ilike("title", pattern).order("created_at", { ascending: false }).limit(LIMIT),
  ]);

  const hits: SearchHit[] = [];
  for (const o of (orgs.data ?? []) as { id: string; name: string; status: string }[]) {
    const lead = o.status === "lead";
    hits.push({
      kind: lead ? "lead" : "client",
      href: lead ? `/team/leads/${o.id}` : `/team/clients/${o.id}`,
      title: o.name,
      detail: o.status,
    });
  }
  for (const q of (quotes.data ?? []) as unknown as { id: string; title: string; status: string; org: { name: string } | null }[]) {
    hits.push({ kind: "quote", href: `/team/quotes/${q.id}`, title: q.title, detail: q.org?.name ?? null });
  }
  return hits;
}
