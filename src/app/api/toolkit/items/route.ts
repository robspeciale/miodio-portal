// GET /api/toolkit/items: the public toolkit for the marketing site (the
// toolkit page and the exit-intent offer). Contract: docs/toolkit-newsletter-api.md.
//
// Answer: 200 { "ok": true, "items": [ { id, slug, title, summary, kind,
//   category, link } ] } where "link" is the portal address that counts the
// click and then opens the tool. The real affiliate address is never sent:
// clicks must pass through the portal to be counted.
//
// Only published items with audience "public": read with the publishable
// key and nobody signed in, so the database's rule for signed-out visitors
// (row-level security rule 6) decides, not this code.
// Public content, so no Turnstile; the answer is cached for 5 minutes at
// Vercel's edge, which also keeps the database load flat.
import { checkOrigin, corsHeaders } from "@/lib/capture/cors";
import { listPublicToolkit } from "@/lib/toolkit/queries";
import { destinationOf, openPath } from "@/lib/toolkit/rules";

export async function GET(request: Request) {
  const origin = request.headers.get("origin");
  const headers = corsHeaders(origin);
  if (checkOrigin(origin) === "forbidden") {
    return Response.json({ ok: false, error: "forbidden_origin" }, { status: 403, headers });
  }
  try {
    const portal = new URL(request.url).origin;
    const items = (await listPublicToolkit())
      .filter((item) => destinationOf(item) !== null)
      .map((item) => ({
        id: item.id, slug: item.slug, title: item.title, summary: item.summary, kind: item.kind,
        category: item.category, link: `${portal}${openPath(item.id, "site")}`,
      }));
    return Response.json({ ok: true, items }, {
      headers: { ...headers, "cache-control": "public, s-maxage=300, stale-while-revalidate=600" },
    });
  } catch {
    return Response.json({ ok: false, error: "server_error" }, { status: 500, headers });
  }
}

// The browser's "may I?" question. A plain GET needs none, but answering it
// keeps the route friendly to sites that add headers.
export function OPTIONS(request: Request) {
  const origin = request.headers.get("origin");
  return new Response(null, { status: checkOrigin(origin) === "allowed" ? 204 : 403, headers: corsHeaders(origin) });
}
