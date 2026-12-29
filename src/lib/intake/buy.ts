// The visitor picks a service in the chat and pays for it right away (Rob,
// 2026-12-29). They get the same one page every MioDio proposal has: it emails
// them a code, shows the agreement, takes the signature, and then the deposit
// or the full amount (src/app/o/). The price comes from the offer catalog, and
// the agreement's words from this file: nothing the AI wrote gets into it.
//
// Only services with a listed price that are marked "buy online" can be bought
// this way: MioDio Command Center Starter and Full. The database checks it.
// The outside world comes in through `deps`: tests/pay-or-book.test.ts.
import "server-only";
import type { SessionRow, TurnChanges } from "./chat";

export type Buyer = {
  name: string; title: string; email: string;
  company: string; // its legal name
  entity: string; // "Florida LLC": the agreement names it
  address: string;
};
export type BuyRequest = Buyer & { intakeSessionId: string; offer: string };
export type Words = { purpose: string; deliverables: string };
export type Purchase = {
  quoteId: string; proposalNumber: number; title: string; totalCents: number; validUntil: string | null;
  url: string; // where they sign and pay
  fresh: boolean; // false: the same purchase was already waiting
};

export type BuyDeps = {
  store: {
    loadSession(id: string): Promise<SessionRow | null>;
    saveTurn(sessionId: string, userId: string, changes: TurnChanges): Promise<void>;
  };
  // Makes the quote and its link. Null: online buying is not set up.
  purchase: (sessionId: string, userId: string, offer: string, buyer: Buyer, words: Words) => Promise<Purchase | null>;
  emailLink: (purchase: Purchase, buyer: Buyer) => Promise<unknown>;
  scheduleBrief: (sessionId: string) => void;
  now?: () => Date;
};

export type BuyOutcome = { status: "sign"; reply: string; url: string } | { status: "unavailable"; reply: string };

// What each service's agreement says it delivers. The exact bots are agreed
// with the team at kickoff, so no list from the chat is promised here.
const PURPOSE = "Set up MioDio Command Center, a team of AI agent bots, so the Client can hand over its repeating work.";
const BOTH = [
  "Setup in the Client's own accounts, with a walk-through for the people who will use it",
  "Free checkups for the first month after hand-off",
];
export const BUY_WORDS: Record<string, Words> = {
  mcc_starter: {
    purpose: PURPOSE,
    deliverables: [
      "Up to 5 AI agent bots for the Client's core jobs, with their instructions, skills and routines, and the automations they run",
      "The exact list of bots, agreed in writing at kickoff before the build starts", ...BOTH,
    ].join("\n"),
  },
  mcc_full: {
    purpose: PURPOSE,
    deliverables: [
      "AI agent bots for the whole business, tuned to the Client's voice, rules and pricing, with their instructions, skills and routines, and the automations they run",
      "The exact list of bots, agreed in writing at kickoff before the build starts", ...BOTH,
    ].join("\n"),
  },
};

const code = (error: unknown) => (error as { code?: string })?.code ?? "unknown";

export async function buyService(input: BuyRequest & { userId: string }, deps: BuyDeps): Promise<BuyOutcome | { notFound: true }> {
  const session = await deps.store.loadSession(input.intakeSessionId);
  if (!session || session.user_id !== input.userId) return { notFound: true };
  const { offer, userId, name, title, email, company, entity, address } = input;
  const buyer: Buyer = { name, title, email, company, entity, address };

  let purchase: Purchase | null = null;
  try {
    const words = BUY_WORDS[offer];
    purchase = words ? await deps.purchase(session.id, userId, offer, buyer, words) : null;
  } catch (error) {
    console.error("chat purchase failed", code(error));
  }
  if (!purchase) {
    return { status: "unavailable", reply: "I couldn't open the agreement just now, and nothing was charged. Try again in a minute, or email sales@miodiollc.com and the team will send it to you." };
  }

  const at = (deps.now ?? (() => new Date()))().toISOString();
  const reply = `Great choice, ${input.name.split(/\s+/)[0]}! Your ${purchase.title} agreement is ready. Open it to sign and pay on one secure page. We'll email a code to ${input.email} first, so only you can see it.`;
  if (purchase.fresh) {
    await deps.store.saveTurn(session.id, userId, { entries: [
      { role: "user", text: `I want to start with ${purchase.title}.`, at },
      { role: "assistant", text: reply, at },
    ] }).catch((e) => console.error("purchase chat lines failed", code(e)));
    // The link by email too, for someone who closes the page or needs a partner to look first.
    await deps.emailLink(purchase, buyer).catch((e) => console.error("purchase email failed", code(e)));
    deps.scheduleBrief(session.id);
  }
  return { status: "sign", reply, url: purchase.url };
}
