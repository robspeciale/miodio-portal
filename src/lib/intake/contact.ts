// The visitor leaves their name and email (and a phone number if they like),
// so a person on the team can get in touch. The chat shows this form when the
// calendar has no open times, and when the AI is paused. Before this, such a
// visitor could only write an email themselves, and a lead who did not was lost.
//
//   1. The chat must be this visitor's own.
//   2. Their details are saved on the chat (and noted on the lead's deal when
//      the chat already belongs to a company).
//   3. The team's admins get an alert that opens the chat.
//   4. A visitor with no account gets the "set up your account" email.
// The outside world comes in through `deps`: tests/intake-contact.test.ts.
import "server-only";
import type { SessionRow, TurnChanges } from "./chat";

export type Contact = { intakeSessionId: string; name: string; email: string; phone: string | null };

export type ContactDeps = {
  store: {
    loadSession(id: string): Promise<SessionRow | null>;
    saveTurn(sessionId: string, userId: string, changes: TurnChanges): Promise<void>;
    // first: false when they had already left details (this is a correction).
    saveContact(sessionId: string, userId: string, contact: Contact): Promise<{ orgId: string | null; needsAccount: boolean; first: boolean }>;
  };
  sendAccountLink: (email: string) => Promise<unknown>;
  alertTeam: (sessionId: string, orgId: string | null) => void;
  scheduleBrief: (sessionId: string) => void;
  now?: () => Date;
};

const code = (error: unknown) => (error as { code?: string })?.code ?? "unknown";

export async function saveContact(input: Contact & { userId: string }, deps: ContactDeps): Promise<{ reply: string } | { notFound: true }> {
  const { store } = deps;
  const session = await store.loadSession(input.intakeSessionId);
  if (!session || session.user_id !== input.userId) return { notFound: true };

  const saved = await store.saveContact(session.id, input.userId, input);
  // Saved: from here on the visitor always hears "thank you", whatever else fails.
  if (saved.first) deps.alertTeam(session.id, saved.orgId);

  const at = (deps.now ?? (() => new Date()))().toISOString();
  const reply = `Thanks, ${input.name.split(/\s+/)[0]}! Our team has everything you told me, and someone will write to ${input.email} to find a time for your free Clarity Call.`;
  try {
    await store.saveTurn(session.id, input.userId, { entries: [
      { role: "user", text: `Please get in touch with me. ${[input.name, input.email, input.phone].filter(Boolean).join(", ")}`, at },
      { role: "assistant", text: reply, at },
    ] });
  } catch (error) {
    console.error("chat contact lines failed", code(error));
  }
  if (session.org_id) deps.scheduleBrief(session.id);
  if (saved.needsAccount) {
    await deps.sendAccountLink(input.email).catch((error) => console.error("chat contact account email failed", code(error)));
  }
  return { reply };
}
