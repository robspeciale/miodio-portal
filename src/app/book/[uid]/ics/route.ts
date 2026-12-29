// GET /book/<uid>/ics: the call as a file for Apple Calendar and Outlook.
// The secret in the address is the visitor's own (see the page beside this).
import { icsFile } from "@/lib/calendar/add-links";
import { mine } from "@/lib/calendar/my-call";
import { calendarStore, isOn } from "@/lib/calendar/store";
import { portalUrl } from "@/lib/email/templates/layout";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(_request: Request, { params }: RouteContext<"/book/[uid]/ics">) {
  const { uid } = await params;
  const call = await calendarStore(createAdminClient()).call(uid).catch(() => null);
  if (!call || !isOn(call)) return new Response("Not found", { status: 404 });
  return new Response(icsFile(mine(call), portalUrl(`/book/${uid}`)), {
    headers: {
      "content-type": "text/calendar; charset=utf-8", "cache-control": "no-store",
      "content-disposition": 'attachment; filename="miodio-call.ics"',
    },
  });
}
