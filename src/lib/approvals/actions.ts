"use server";
// Server actions for the approval screens: deciding (approve / request
// changes) and commenting. They run on our server with the person's own
// sign-in cookies, so the database applies that person's own rights.
//
// Each action returns a small state: an error KEY (words live in
// messages/en.json under approvals.errors), never raw text.
import { headers } from "next/headers";
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { CLIENT_IP_HEADER, clientIpFrom, signClientIp } from "@/lib/supabase/client-ip";
import { isUuid } from "./queries";
import { refusalKey } from "@/lib/view-as/session";
import { alertAfter } from "@/lib/alerts/dispatch";

// "readOnly": a superadmin viewing as the client tried to change something
// (the database refuses every change while viewing as).
export type ApprovalErrorKey = "notAllowed" | "readOnly" | "notWaiting" | "commentEmpty" | "tooLong" | "generic";
// body (a comment's or note's text) comes back with an error, so it is not lost.
export type ActionState = {
  error?: ApprovalErrorKey;
  done?: "approved" | "changes_requested" | "comment";
  body?: string;
};

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

// ---------------------------------------------------------------------------
// Approve or request changes
// ---------------------------------------------------------------------------

// The form sends: item (the item id), decision ("approved" or
// "changes_requested") and an optional note. The database function
// public.decide_approval does the real work in one step: it checks
// approvals.decide, checks the item is still waiting, stores the decision
// with the person, time, IP address and device, updates the item and writes
// an audit entry.
export async function decideApproval(_prev: ActionState, form: FormData): Promise<ActionState> {
  const itemId = text(form, "item");
  const decision = text(form, "decision");
  const note = text(form, "note");
  if (!isUuid(itemId) || (decision !== "approved" && decision !== "changes_requested")) return { error: "generic" };
  if (note.length > 4000) return { error: "tooLong", body: note };

  const { supabase, claims } = await getAuth();
  const userId = (claims?.sub as string | undefined) ?? null;
  if (!userId) return { error: "notAllowed" };

  // Check permission first (the database checks again inside the function).
  const { data: item } = await supabase.from("approval_items").select("org_id").eq("id", itemId).maybeSingle();
  if (!item || !(await can("approvals.decide", item.org_id as string))) return { error: "notAllowed" };

  let call = supabase.rpc("decide_approval", { p_item: itemId, p_decision: decision, p_note: note || null });

  // Evidence: the client's IP address, signed so the database can trust it
  // (see src/lib/supabase/client-ip.ts). Without the key, the call goes
  // without the header and the database records the best address it has.
  const requestHeaders = await headers();
  const ip = clientIpFrom(requestHeaders);
  const key = process.env.PORTAL_CLIENT_IP_KEY;
  if (ip && key) call = call.setHeader(CLIENT_IP_HEADER, signClientIp(ip, userId, key));
  // The device: pass on the person's own browser description. Without this
  // the database would record our server's ("node") instead.
  const userAgent = requestHeaders.get("user-agent");
  if (userAgent) call = call.setHeader("user-agent", userAgent.slice(0, 400));

  const { error } = await call;
  if (error) {
    // 42501: not allowed. 23514: the item is no longer waiting (someone
    // else decided first, or the team posted a new version).
    if (error.code === "42501") return { error: await refusalKey(), body: note };
    if (error.code === "23514") return { error: "notWaiting", body: note };
    return { error: "generic", body: note };
  }
  // Tell the company's assigned managers, after the answer has gone back.
  alertAfter({ type: "approvalDecided", orgId: item.org_id as string, decision, actorId: userId });
  // Show the page again with the new status and the stored decision.
  refresh();
  return { done: decision };
}

// ---------------------------------------------------------------------------
// Comments (pinned to words in a version, general, or a reply)
// ---------------------------------------------------------------------------

// The form sends: version (the version id), body, and optionally parent (the
// comment being answered) or start/end (the selected words, as character
// positions in the version's text).
export async function addComment(_prev: ActionState, form: FormData): Promise<ActionState> {
  const versionId = text(form, "version");
  const parentId = text(form, "parent");
  const body = text(form, "body");
  if (!isUuid(versionId) || (parentId && !isUuid(parentId))) return { error: "generic" };
  if (!body) return { error: "commentEmpty" };
  if (body.length > 4000) return { error: "tooLong", body };

  const { supabase } = await getAuth();
  // The item and organization come from the database, never from the form.
  const { data: version } = await supabase
    .from("approval_versions")
    .select("id, item_id, org_id, content")
    .eq("id", versionId)
    .maybeSingle();
  if (!version || !(await can("approvals.comment", version.org_id as string))) return { error: "notAllowed", body };

  // A reply sits on the same version as the comment it answers.
  let anchor: { type: "text"; start: number; end: number } | null = null;
  if (parentId) {
    const { data: parent } = await supabase
      .from("approval_comments")
      .select("version_id")
      .eq("id", parentId)
      .maybeSingle();
    if (!parent || parent.version_id !== versionId) return { error: "generic", body };
  } else if (form.get("start") !== null && form.get("start") !== "") {
    // Pinned to words: the positions must fall inside this version's text.
    const start = Number(form.get("start"));
    const end = Number(form.get("end"));
    const length = ((version.content as string | null) ?? "").length;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > length) {
      return { error: "generic", body };
    }
    anchor = { type: "text", start, end };
  }

  const { error } = await supabase.from("approval_comments").insert({
    org_id: version.org_id,
    item_id: version.item_id,
    version_id: versionId,
    parent_id: parentId || null,
    body,
    anchor,
  });
  if (error) return { error: error.code === "42501" ? await refusalKey() : "generic", body };
  refresh();
  return { done: "comment" };
}
