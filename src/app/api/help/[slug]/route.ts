// GET /api/help/<slug>: one public help page, for the marketing site.
//   ?lang=  optional language code (default "en")
//   200 { ok: true, article: { slug, title, markdown, updatedAt } }
//   404 { ok: false, error: "not_found" }   no such public page
//   500 { ok: false, error: "server_error" }
// "markdown" is the page text as written; the site draws it itself and must
// treat it as text (never as HTML). Only published "public" pages come back.
import { json, languageFrom, publicArticle } from "@/lib/help/public";

export async function GET(request: Request, { params }: RouteContext<"/api/help/[slug]">) {
  const { slug } = await params;
  try {
    const article = await publicArticle(slug, languageFrom(new URL(request.url)));
    if (!article) return json(request, 404, { ok: false, error: "not_found" });
    return json(request, 200, { ok: true, article });
  } catch (error) {
    console.error("help api failed", (error as { code?: string })?.code ?? "unknown");
    return json(request, 500, { ok: false, error: "server_error" });
  }
}
