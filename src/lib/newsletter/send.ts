// Sends one newsletter to everyone on the list. Server only.
//
// Why batch sending (Resend's POST /emails/batch, up to 100 emails a call)
// and not Resend Broadcasts: Broadcasts need every contact copied into a
// Resend audience and kept in step with our table. With batch sending our
// own subscribers table stays the one list, each person gets their own
// signed unsubscribe link, and Resend still handles delivery.
//
// The order of work:
//   1. Read the "newsletter" settings row. No mailing address yet -> refuse
//      (every newsletter must carry it). No Resend key or no unsubscribe
//      secret -> refuse ("not set up"), nothing changes.
//   2. Claim the issue: draft -> "sending", in one update that only matches
//      a draft, so two clicks on Send can never send it twice.
//   3. Read everyone whose status is "subscribed".
//   4. Send in batches of 100, each with its own retry key, so a network
//      retry within 24 hours is not sent twice. A short pause between calls
//      keeps under Resend's request rate.
//   5. Record the result: "sent" (with the counts) or "failed" when nothing
//      went out. A failed issue is not sent again automatically; the team
//      makes a new draft (so nobody gets it twice by accident).
// Every email carries the unsubscribe link and the mailing address in the
// text, plus the List-Unsubscribe headers mail apps use for their own
// "Unsubscribe" button (one click, RFC 8058).
import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { renderNewsletter } from "./render";
import { makeUnsubscribeToken, unsubscribeSecret } from "./token";
import { readNewsletterSettings, type NewsletterSettings } from "./settings";

export const BATCH_ENDPOINT = "https://api.resend.com/emails/batch";
export const BATCH_SIZE = 100;      // Resend's limit per batch call
const PAGE_SIZE = 1000;             // rows per database read
const PAUSE_MS = 600;               // between batch calls (Resend allows a few calls a second)

export type SendDeps = {
  db: Pick<SupabaseClient, "from">;   // the server's admin client
  fetchFn: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  env: Record<string, string | undefined>;
  portalUrl: (path: string) => string; // absolute portal address for a path
};

export type SendOutcome =
  | { result: "sent"; recipients: number; sent: number; failed: number }
  | { result: "failed"; recipients: number; sent: 0; failed: number }
  | { result: "needsAddress" | "notConfigured" | "alreadySent" | "noSubscribers" };

type Recipient = { id: string; email: string };

// Everyone on the list, page by page.
async function readRecipients(db: SendDeps["db"]): Promise<Recipient[]> {
  const all: Recipient[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db.from("subscribers").select("id, email")
      .eq("status", "subscribed").order("created_at").order("id").range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error("Subscribers could not be read");
    all.push(...((data ?? []) as Recipient[]));
    if (!data || data.length < PAGE_SIZE) return all;
  }
}

// One person's email.
export function buildEmail(
  issue: { subject: string; body: string },
  person: Recipient,
  settings: NewsletterSettings,
  secret: string,
  portalUrl: (path: string) => string,
) {
  const token = makeUnsubscribeToken(person.id, secret);
  const pageLink = portalUrl(`/unsubscribe/${token}`);          // the link in the text
  const oneClick = portalUrl(`/api/newsletter/unsubscribe/${token}`); // mail apps' button
  const { html, text } = renderNewsletter({
    subject: issue.subject, body: issue.body, unsubscribeUrl: pageLink, mailingAddress: settings.mailing_address,
  });
  return {
    from: settings.from_address,
    to: [person.email],
    subject: issue.subject,
    html,
    text,
    ...(settings.reply_to ? { reply_to: settings.reply_to } : {}),
    headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    tags: [{ name: "stream", value: "newsletter" }],
  };
}

export async function sendNewsletter(issueId: string, userId: string, deps: SendDeps): Promise<SendOutcome> {
  const { db, env } = deps;
  // 1. Settings and keys.
  const settings = await readNewsletterSettings(db);
  if (!settings.mailing_address.trim()) return { result: "needsAddress" };
  const secret = unsubscribeSecret(env);
  const key = env.RESEND_API_KEY;
  if (!secret || !key) return { result: "notConfigured" };

  // 2. Claim the draft (only a draft matches, so this happens once).
  const { data: claimed, error: claimError } = await db.from("newsletter_issues")
    .update({ status: "sending", sent_by: userId })
    .eq("id", issueId).eq("status", "draft")
    .select("id, subject, body");
  if (claimError) throw new Error("Newsletter could not be claimed");
  const issue = (claimed as { subject: string; body: string }[] | null)?.[0];
  if (!issue) return { result: "alreadySent" };

  // 3. The list. Nobody on it: put the draft back as it was.
  let recipients: Recipient[];
  try {
    recipients = await readRecipients(db);
  } catch (e) {
    await db.from("newsletter_issues").update({ status: "draft", sent_by: null }).eq("id", issueId);
    throw e;
  }
  if (recipients.length === 0) {
    await db.from("newsletter_issues").update({ status: "draft", sent_by: null }).eq("id", issueId);
    return { result: "noSubscribers" };
  }

  // 4. Batches of 100.
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const chunk = recipients.slice(i, i + BATCH_SIZE);
    if (i > 0) await deps.sleep(PAUSE_MS);
    let ok = false;
    try {
      const res = await deps.fetchFn(BATCH_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          // Same batch, same key: a retry is never sent twice.
          "Idempotency-Key": `newsletter/${issueId}/${i / BATCH_SIZE}`,
        },
        body: JSON.stringify(chunk.map((person) => buildEmail(issue, person, settings, secret, deps.portalUrl))),
      });
      ok = res.ok;
    } catch {
      ok = false; // network trouble: counted as failed, the rest still goes
    }
    if (ok) sent += chunk.length;
    else failed += chunk.length;
  }

  // 5. The record of what went out.
  const status = sent === 0 ? "failed" : "sent";
  await db.from("newsletter_issues").update({
    status, sent_at: new Date().toISOString(), recipient_count: recipients.length, sent_count: sent, failed_count: failed,
  }).eq("id", issueId);
  return sent === 0
    ? { result: "failed", recipients: recipients.length, sent: 0, failed }
    : { result: "sent", recipients: recipients.length, sent, failed };
}
