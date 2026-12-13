// The public help center for the marketing site (GET /api/help and
// GET /api/help/<slug>). Signed-out visitors may read published "public"
// pages only (Build spec, RLS rule 6).
//
// Safety comes from the database, not from this file: the reads below use
// the PUBLISHABLE key with nobody signed in (the "anon" role), so the
// database's reading rules return public pages only, whatever is asked.
// The server's secret key is never used here.
import "server-only";
import { createClient } from "@supabase/supabase-js";
import { locales } from "@/i18n/locales";
import { corsHeaders } from "@/lib/capture/cors";
import { excerpt } from "./markdown";
import { isSlug } from "./queries";

// A database client that is always signed out.
function anonClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw Object.assign(new Error("help"), { code: "not_configured" });
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// ?lang= : a language we have, else English.
export function languageFrom(url: URL): string {
  const lang = url.searchParams.get("lang") ?? "en";
  return (locales as readonly string[]).includes(lang) ? lang : "en";
}

// A JSON answer the marketing site may read (CORS: only our own sites, see
// src/lib/capture/cors.ts). Public pages change rarely, so browsers and
// Vercel's edge may keep an answer for 5 minutes.
export function json(request: Request, status: number, body: object): Response {
  return Response.json(body, {
    status,
    headers: {
      ...corsHeaders(request.headers.get("origin")),
      "Cache-Control": status === 200 ? "public, max-age=300, s-maxage=300" : "no-store",
    },
  });
}

// The list (or a search): slug, title and a short excerpt of each page.
export async function publicList(query: string, language: string) {
  const { data, error } = await anonClient().rpc("search_help_articles", {
    p_query: query.slice(0, 200), p_language: language, p_audiences: ["public"], p_limit: 50,
  });
  if (error) throw Object.assign(new Error("help"), { code: error.code });
  return ((data ?? []) as { slug: string; title: string; body: string }[])
    .map((a) => ({ slug: a.slug, title: a.title, excerpt: excerpt(a.body) }));
}

// One page, with its Markdown text (the site draws it). Null when there is
// no such public page.
export async function publicArticle(slug: string, language: string) {
  if (!isSlug(slug)) return null;
  const { data, error } = await anonClient().from("help_articles")
    .select("slug, title, body, updated_at").eq("slug", slug).eq("language", language)
    .eq("published", true).eq("audience", "public").maybeSingle();
  if (error) throw Object.assign(new Error("help"), { code: error.code });
  if (!data) return null;
  return { slug: data.slug as string, title: data.title as string, markdown: data.body as string, updatedAt: data.updated_at as string };
}
