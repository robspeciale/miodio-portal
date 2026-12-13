// GET /api/team/search?q=<text>: the quick search's companies and quotes
// (src/lib/search/team.ts). Team members past two-factor only; anyone else
// gets 404, so the address tells nothing. Never cached.
import { searchTeam } from "@/lib/search/team";

const noStore = { "cache-control": "no-store" };

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const hits = await searchTeam(q);
  if (hits === null) return new Response("Not found", { status: 404, headers: noStore });
  return Response.json({ hits }, { headers: noStore });
}
