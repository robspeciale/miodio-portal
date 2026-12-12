"use server";
// The button on /unsubscribe/<token>. Anyone holding a genuine link may
// press it; no sign-in (the signed link is the proof). The answer goes back
// to the same page as ?result=..., built here, never from the form.
import { redirect } from "next/navigation";
import { unsubscribeByToken } from "./unsubscribe";

export async function unsubscribeAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  const result = await unsubscribeByToken(token);
  const shown = result === "done" || result === "already" ? "done" : result === "invalid" ? "invalid" : "error";
  // The token only ever goes back to its own page, and only in its own shape.
  const safe = /^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/.test(token) ? token : "invalid";
  redirect(`/unsubscribe/${safe}?result=${shown}`);
}
