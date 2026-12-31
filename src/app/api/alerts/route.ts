// The signed-in person's own notifications, for the bell's dropdown and the
// Notifications page (src/lib/alerts). Never cached.
//
//   GET  /api/alerts?status=&type=&range=&sort=&q=&after=&limit=
//        -> { items, next, unread }   one part of the list; "next" is the
//           bookmark to pass as "after" for the following part.
//   POST /api/alerts { action, ids }  or  { action: "read", all: true }
//        -> { unread }   marks read or unread, archives, or brings back.
//
// Anyone who may not use them gets 404, like the team's search.
import { changeMyAlerts, listMyAlerts, mayUseAlerts, readUnreadCount } from "@/lib/alerts/queries";
import { ACTIONS, MAX_IDS, PAGE_SIZE, isId, readCursor, readFilters, type Action, type Change } from "@/lib/alerts/list";

const headers = { "cache-control": "no-store" };
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers });

export async function GET(request: Request) {
  if (!(await mayUseAlerts())) return answer({ error: "not_found" }, 404);
  const params = new URL(request.url).searchParams;
  const after = params.get("after");
  const cursor = readCursor(after);
  if (after && !cursor) return answer({ error: "bad_request" }, 400);
  const limit = Math.min(Math.max(Math.trunc(Number(params.get("limit"))) || PAGE_SIZE, 1), 50);
  const [page, unread] = await Promise.all([
    listMyAlerts(readFilters(Object.fromEntries(params)), limit, cursor), readUnreadCount(),
  ]);
  if (!page || unread === null) return answer({ error: "failed" }, 500);
  return answer({ ...page, unread });
}

// Reads the request's change, or null when it is not one we know.
function readChange(body: unknown): Change | null {
  const { action, ids, all } = (body ?? {}) as { action?: unknown; ids?: unknown; all?: unknown };
  if (!ACTIONS.includes(action as Action)) return null;
  if (all === true) return action === "read" ? { action, ids: null } : null;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS || !ids.every(isId)) return null;
  return { action: action as Action, ids };
}

export async function POST(request: Request) {
  // Only JSON: another website cannot send that here without the browser
  // asking us first, and we never say yes.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return answer({ error: "bad_request" }, 415);
  if (!(await mayUseAlerts())) return answer({ error: "not_found" }, 404);
  const change = readChange(await request.json().catch(() => null));
  if (!change) return answer({ error: "bad_request" }, 400);
  if (!(await changeMyAlerts(change))) return answer({ error: "failed" }, 500);
  return answer({ unread: await readUnreadCount() });
}
