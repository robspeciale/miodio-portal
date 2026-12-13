// Reading help pages for the screens.
//
// Everything here uses the signed-in person's own session (publishable key),
// so the database's reading rules decide what comes back
// (migration 20261212108000_help_center.sql): a client gets public and client
// pages, a lead public and lead pages, and only content.manage (admins,
// superadmins) sees drafts. The pages never filter by audience themselves.
import "server-only";
import { createClient } from "@/lib/supabase/server";

export type Audience = "public" | "lead" | "client";
export const AUDIENCES: readonly Audience[] = ["public", "lead", "client"];

export type HelpListItem = { slug: string; title: string; body: string };
export type HelpArticle = { slug: string; title: string; body: string; updated_at: string };
export type TeamHelpRow = {
  id: string; slug: string; language: string; audience: Audience; title: string; body: string;
  published: boolean; starter: boolean; updated_at: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);
// The same shape the database checks for a slug.
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const isSlug = (s: string) => s.length <= 80 && SLUG.test(s);

// The Help screen's list: published pages in the reader's language, best
// match first for a search, by title otherwise. At most 50.
// A page not translated into the reader's language yet is listed in English
// (the same slug in the reader's language wins), so a Spanish reader never
// finds fewer pages than an English one.
export async function searchHelp(query: string, language: string): Promise<HelpListItem[]> {
  const supabase = await createClient();
  const search = async (lang: string) => {
    const { data, error } = await supabase.rpc("search_help_articles", {
      p_query: query.slice(0, 200), p_language: lang, p_audiences: null, p_limit: 50,
    });
    return error ? [] : ((data ?? []) as HelpListItem[]);
  };
  if (language === "en") return search("en");
  // The slugs that exist in the reader's language (published, readable).
  const [own, english, translated] = await Promise.all([
    search(language), search("en"),
    supabase.from("help_articles").select("slug").eq("language", language).eq("published", true),
  ]);
  const has = new Set(((translated.data ?? []) as { slug: string }[]).map((r) => r.slug));
  return [...own, ...english.filter((a) => !has.has(a.slug))].slice(0, 50);
}

// One published page, or null when there is none the reader may see. Falls
// back to the English page when it is not translated yet.
export async function getHelpArticle(slug: string, language: string): Promise<HelpArticle | null> {
  if (!isSlug(slug)) return null;
  const supabase = await createClient();
  const read = async (lang: string) => {
    const { data } = await supabase.from("help_articles").select("slug, title, body, updated_at")
      .eq("slug", slug).eq("language", lang).eq("published", true).maybeSingle();
    return (data as HelpArticle | null) ?? null;
  };
  return (await read(language)) ?? (language === "en" ? null : read("en"));
}

// ---------------------------------------------------------------------------
// The team's editor (content.manage). The rules show drafts to them only.
// ---------------------------------------------------------------------------

const TEAM_COLUMNS = "id, slug, language, audience, title, body, published, starter, updated_at";

export async function listAllHelp(): Promise<TeamHelpRow[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("help_articles").select(TEAM_COLUMNS)
    .order("language").order("title");
  return (data ?? []) as TeamHelpRow[];
}

export async function getHelpById(id: string): Promise<TeamHelpRow | null> {
  if (!isUuid(id)) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("help_articles").select(TEAM_COLUMNS).eq("id", id).maybeSingle();
  return (data as TeamHelpRow | null) ?? null;
}
