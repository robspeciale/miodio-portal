// The unsubscribe step shared by the page (/unsubscribe/<token>) and the
// mail apps' one-click route: check the link's signature, then take the
// contact off the list. The database cuts the row down at once to the
// address, the status and the date (the retention rule, migration
// 20261212107000). No sign-in is needed: the signed link is the proof.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { readUnsubscribeToken, unsubscribeSecret } from "./token";

export type UnsubscribeResult = "done" | "already" | "invalid" | "not_configured" | "error";

export async function unsubscribeByToken(token: string): Promise<UnsubscribeResult> {
  const secret = unsubscribeSecret();
  if (!secret || !process.env.SUPABASE_SECRET_KEY) return "not_configured";
  const id = typeof token === "string" && token.length <= 100 ? readUnsubscribeToken(token, secret) : null;
  if (!id) return "invalid";
  const { data, error } = await createAdminClient().rpc("newsletter_unsubscribe", { p_id: id });
  if (error) {
    console.error("unsubscribe failed", error.code ?? "unknown");
    return "error";
  }
  // "not_found": the contact was removed altogether. Nothing left to stop.
  return data === "done" ? "done" : data === "already" || data === "not_found" ? "already" : "error";
}
