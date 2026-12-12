// POST /api/newsletter/unsubscribe/<token>: the one-click unsubscribe that
// mail apps (Gmail, Apple Mail, Outlook...) call from their own
// "Unsubscribe" button, through the List-Unsubscribe and
// List-Unsubscribe-Post headers on every newsletter (RFC 8058). The mail
// app sends "List-Unsubscribe=One-Click" as the form body; no sign-in.
//
// GET is not accepted here on purpose: link checkers in mail systems open
// links on their own, and must not unsubscribe anyone. A person clicking
// the link in the email lands on the page /unsubscribe/<token> and presses
// one button there.
//
// Answers 200 for a genuine token (also when already off the list), 400
// for anything else, 503 when the secret is not set.
import { unsubscribeByToken } from "@/lib/newsletter/unsubscribe";

export async function POST(_request: Request, ctx: RouteContext<"/api/newsletter/unsubscribe/[token]">) {
  const { token } = await ctx.params;
  const result = await unsubscribeByToken(token);
  const status = result === "done" || result === "already" ? 200 : result === "not_configured" ? 503 : 400;
  return Response.json({ ok: status === 200 }, { status, headers: { "cache-control": "no-store" } });
}
