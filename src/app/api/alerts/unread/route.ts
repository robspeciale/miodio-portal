// GET /api/alerts/unread -> { unread }: just the number on the bell. The bell
// asks once a minute while the portal is on the screen, so this stays small.
import { mayUseAlerts, readUnreadCount } from "@/lib/alerts/queries";

const headers = { "cache-control": "no-store" };

export async function GET() {
  if (!(await mayUseAlerts())) return Response.json({ error: "not_found" }, { status: 404, headers });
  const unread = await readUnreadCount();
  if (unread === null) return Response.json({ error: "failed" }, { status: 500, headers });
  return Response.json({ unread }, { headers });
}
