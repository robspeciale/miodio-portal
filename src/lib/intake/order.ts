// The visitor buys the order in their chat (or sends it to the team for a
// price). What is ordered is read from the chat we saved, never from the
// browser. The work is in src/lib/orders/place.ts.
// The outside world comes in through `deps`: tests/orders-place.test.ts.
import "server-only";
import type { OrderCard } from "../orders/card";
import { placeOrder, type PlaceDeps } from "../orders/place";
import type { SessionRow, TurnChanges } from "./chat";
import type { OrderBody } from "./validate";

export type ChatOrderDeps = PlaceDeps & {
  hadCall: (email: string) => Promise<boolean>; // has a free call, or had one
  loadSession: (id: string) => Promise<SessionRow | null>;
  saveTurn: (sessionId: string, userId: string, changes: TurnChanges) => Promise<void>;
  scheduleBrief: (sessionId: string) => void;
  now?: () => Date;
};
export type ChatOrderResult =
  | { status: "sign"; reply: string; url: string }
  | { status: "needs_price"; reply: string }
  | { status: "changed"; reply: string; order: OrderCard }
  | { status: "details" | "unavailable"; reply: string };

const first = (name: string) => name.split(/\s+/)[0];

export async function orderFromChat(
  input: OrderBody & { userId: string; ip: string | null; userAgent: string | null }, deps: ChatOrderDeps,
): Promise<ChatOrderResult | { notFound: true }> {
  const session = await deps.loadSession(input.intakeSessionId);
  const draft = session?.transcript.findLast((e) => e.order)?.order;
  if (!session || session.user_id !== input.userId || !draft) return { notFound: true };
  const { name, email, title, company, entity, address } = input;
  const result = await placeOrder({
    channel: "website", sessionId: session.id, orgId: session.org_id, userId: input.userId,
    draft: input.bots ? { ...draft, bots: input.bots } : draft,
    skippedCall: !session.review_starts_at && !(await deps.hadCall(email)),
    seen: { totalCents: input.totalCents },
    buyer: { name, email, title: title ?? undefined, company: company ?? undefined, entity: entity ?? undefined, address: address ?? undefined },
    ip: input.ip, userAgent: input.userAgent,
  }, deps);

  switch (result.status) {
    case "changed":
      return { ...result, reply: "Something about this order changed while you were looking at it, so here it is again. Please check it once more." };
    case "details":
      return { status: "details", reply: "Please fill in every field and pick your bots: the agreement needs them." };
    case "unavailable":
      return { status: "unavailable", reply: "I couldn't open the agreement just now, and nothing was charged. Try again in a minute, or email sales@miodiollc.com and the team will send it to you." };
  }
  const at = (deps.now ?? (() => new Date()))().toISOString();
  const [said, reply] = result.status === "sign"
    ? [`I'll skip the call and order this now: ${result.title}.`,
       `Thanks, ${first(name)}! Your order is ready. Open it to sign, and choose how you'd like to pay, on one secure page. We'll email a code to ${email} first, so only you can see it.`]
    : ["Please send this to the team for a price.",
       `Thanks, ${first(name)}! The team has your order and will email ${email} with a price. You don't pay anything until you've seen it and said yes.`];
  if (result.status === "needs_price" || result.fresh) {
    await deps.saveTurn(session.id, input.userId, { entries: [{ role: "user", text: said, at }, { role: "assistant", text: reply, at }] })
      .catch((e) => console.error("order chat lines failed", (e as { code?: string })?.code ?? "unknown"));
    deps.scheduleBrief(session.id);
  }
  return result.status === "sign" ? { status: "sign", reply, url: result.url } : { status: "needs_price", reply };
}
