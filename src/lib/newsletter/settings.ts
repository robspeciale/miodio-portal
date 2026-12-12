// The "newsletter" settings row (migration 20261212107000): who the
// newsletter comes from, where replies go, and MioDio's mailing address.
//
// The sender must be on the newsletter's own subdomain, never on
// e.miodiollc.com (alerts and receipts), so a newsletter complaint cannot
// hurt receipt delivery (Build spec, "Two sending subdomains").
import type { SupabaseClient } from "@supabase/supabase-js";
import { readEmail } from "@/lib/capture/validate";

export type NewsletterSettings = { from_address: string; reply_to: string; mailing_address: string };

export const DEFAULT_SETTINGS: NewsletterSettings = {
  from_address: "MioDio <news@news.miodiollc.com>",
  reply_to: "sales@miodiollc.com",
  mailing_address: "",
};

// The transactional subdomain (src/lib/email/resend.ts sends from it).
const TRANSACTIONAL_DOMAIN = "e.miodiollc.com";

// Reads the row; anything missing or odd falls back to the defaults (an
// empty mailing address then blocks sending, which is the safe side).
export async function readNewsletterSettings(db: Pick<SupabaseClient, "from">): Promise<NewsletterSettings> {
  const { data } = await db.from("settings").select("value").eq("key", "newsletter").maybeSingle();
  const value = (data?.value ?? {}) as Partial<Record<keyof NewsletterSettings, unknown>>;
  const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
  return {
    from_address: str(value.from_address, DEFAULT_SETTINGS.from_address),
    reply_to: str(value.reply_to, DEFAULT_SETTINGS.reply_to),
    mailing_address: str(value.mailing_address, ""),
  };
}

// The address inside "Name <address>" (or the whole value when there are no brackets).
export function addressOf(from: string): string {
  const match = /<([^<>]+)>\s*$/.exec(from);
  return (match ? match[1] : from).trim().toLowerCase();
}

// Checks the settings form. Null = refuse.
//   from_address: "Name <address>" or a bare address, not on e.miodiollc.com
//   reply_to:     an address, or empty
//   mailing_address: 10 to 300 characters (a real postal address), lines kept
export function readSettingsForm(form: FormData): NewsletterSettings | null {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const from = text("from_address");
  const replyTo = text("reply_to");
  const mailing = text("mailing_address").replace(/\r\n?/g, "\n");
  const fromAddress = readEmail(addressOf(from));
  if (!from || from.length > 200 || !fromAddress || /[\r\n]/.test(from)) return null;
  if (fromAddress.endsWith(`@${TRANSACTIONAL_DOMAIN}`)) return null;
  if (replyTo && !readEmail(replyTo)) return null;
  if (mailing.length < 10 || mailing.length > 300) return null;
  return { from_address: from, reply_to: replyTo.toLowerCase(), mailing_address: mailing };
}
