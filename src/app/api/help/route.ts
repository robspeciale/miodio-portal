// GET /api/help: the public help center's list, for the marketing site.
//   ?q=     optional search words (best match first; empty: all, by title)
//   ?lang=  optional language code (default "en")
//   200 { ok: true, articles: [{ slug, title, excerpt }] }
//   500 { ok: false, error: "server_error" }
// Only published "public" pages ever come back: the read is made signed
// out, and the database's rules decide (src/lib/help/public.ts).
import { json, languageFrom, publicList } from "@/lib/help/public";

export async function GET(request: Request) {
  const url = new URL(request.url);
  try {
    const articles = await publicList(url.searchParams.get("q") ?? "", languageFrom(url));
    return json(request, 200, { ok: true, articles });
  } catch (error) {
    // The error's code only, never data.
    console.error("help api failed", (error as { code?: string })?.code ?? "unknown");
    return json(request, 500, { ok: false, error: "server_error" });
  }
}
