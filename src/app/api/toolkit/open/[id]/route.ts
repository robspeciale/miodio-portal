// GET /api/toolkit/open/<item id>?from=portal|site
//
// Every toolkit link goes through here (the portal's toolkit page, and the
// public list the marketing site shows). It:
//   1. finds the item, as the person asking may see it: signed in, through
//      their own session (the database picks by audience); signed out, only
//      published "public" items (row-level security rule 6);
//   2. records a click in toolkit_clicks (affiliate tracking), unless a
//      superadmin is only viewing as a client;
//   3. sends the browser on to the item's affiliate link (or plain link).
// Only http(s) addresses are ever redirected to (src/lib/toolkit/rules.ts).
// An unknown item, one the person may not see, or one with no usable link
// all get the same "not found", so ids cannot be probed.
import type { NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/approvals/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";
import { findOpenableItem } from "@/lib/toolkit/queries";
import { destinationOf } from "@/lib/toolkit/rules";
import { readFrom, recordClick } from "@/lib/toolkit/click";

export async function GET(request: NextRequest, ctx: RouteContext<"/api/toolkit/open/[id]">) {
  const { id } = await ctx.params;
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (!isUuid(id)) return notFound();

  const { supabase, claims, state } = await getAuth();
  const item = await findOpenableItem(id, state.signedIn);
  const destination = item ? destinationOf(item) : null;
  if (!item || !destination) return notFound();

  if (!state.viewingAs && process.env.SUPABASE_SECRET_KEY) {
    const userId = (claims?.sub as string | undefined) ?? null;
    // The person's company (clients and leads belong to one; team members
    // and signed-out visitors do not).
    let orgId: string | null = null;
    if (userId && !state.staffRole) {
      const { data } = await supabase.from("org_members").select("org_id")
        .eq("user_id", userId).eq("status", "active").order("created_at").limit(1).maybeSingle();
      orgId = (data?.org_id as string | undefined) ?? null;
    }
    await recordClick(createAdminClient(), {
      itemId: item.id, userId, orgId, from: readFrom(request.nextUrl.searchParams.get("from")), ip: clientIpFrom(request.headers),
    });
  }

  // 302: a plain "go there now". no-store, so every click is counted.
  return new Response(null, { status: 302, headers: { location: destination, "cache-control": "no-store" } });
}
