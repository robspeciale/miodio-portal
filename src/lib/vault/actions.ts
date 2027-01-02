"use server";
// Server actions for saved logins: add or replace, delete, and the team's
// reveal. They run on our server with the person's own sign-in cookies, so
// the database checks THEIR rights and writes THEIR name in the access log.
// The real work is in src/lib/vault/service.ts.
//
// Safety rules kept here:
//   * a typed secret is sealed on the server (saveLogin) and never logged,
//     never put in an error and never sent back to the browser;
//   * a revealed secret goes back ONLY to the team member who asked, once,
//     as this action's answer; it is not stored or logged anywhere here.
//
// Each action answers with a fixed error word (messages/en.json,
// "vault.errors"), never raw text.
import { refresh } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { VERIFY_2FA, safeReturnPath } from "@/lib/auth/route-for";
import { createAdminClient } from "@/lib/supabase/admin";
import { isUuid } from "@/lib/approvals/queries";
import { deleteLogin, revealLogin, saveLogin, type RpcClient, type VaultErrorCode } from "./service";
import { VAULT_TYPES, type LoginValue, type VaultType } from "./sealing";
import { alertAfter } from "@/lib/alerts/dispatch";

export type VaultFormState = { error?: VaultErrorCode; done?: "add" | "replace" | "delete" };

const text = (form: FormData, name: string) => String(form.get(name) ?? "");

// Add a saved login, or replace one (when the form carries "item").
// The form sends: org, item (to replace), project (or empty), systemName,
// type, username, secret.
// On an error only the error word comes back: the form keeps what was typed
// in the browser, and the secret never makes a round trip.
export async function saveLoginAction(_prev: VaultFormState, form: FormData): Promise<VaultFormState> {
  const orgId = text(form, "org");
  const itemId = text(form, "item");
  const projectId = text(form, "project");
  const type = text(form, "type") as VaultType;
  if (!isUuid(orgId) || (projectId && !isUuid(projectId)) || (itemId && !isUuid(itemId)) || !VAULT_TYPES.includes(type)) return { error: "invalid" };

  let admin: RpcClient;
  try {
    // Used only to register the vault's PUBLIC key (once per server).
    admin = createAdminClient();
  } catch {
    return { error: "not_configured" };
  }
  const { supabase } = await getAuth();
  const result = await saveLogin(supabase, admin, {
    orgId,
    itemId: itemId || undefined,
    projectId: projectId || null,
    systemName: text(form, "systemName"),
    type,
    username: text(form, "username"),
    secret: text(form, "secret"),
  });
  if (!result.ok) return { error: result.code };
  refresh();
  return { done: result.value.action };
}

// Delete a saved login with every sealed version of it. Needs vault.delete.
export async function deleteLoginAction(_prev: VaultFormState, form: FormData): Promise<VaultFormState> {
  const itemId = text(form, "item");
  if (!isUuid(itemId)) return { error: "invalid" };
  const { supabase } = await getAuth();
  const result = await deleteLogin(supabase, itemId);
  if (!result.ok) return { error: result.code };
  refresh();
  return { done: "delete" };
}

// The team's reveal (src/components/vault/reveal-button.tsx). The database
// checks vault.reveal, a code from the last 5 minutes and the reason, and
// writes the access log BEFORE anything is opened.
// "back" is the team page the button sits on. When the code is too old, the
// answer carries the code page's address with "?next=<back>", so the person
// enters a fresh code there and comes straight back.
export type RevealResult =
  | { ok: true; value: LoginValue }
  | { ok: false; code: VaultErrorCode; verifyUrl?: string };

export async function revealLoginAction(input: { itemId: string; reason: string; back: string }): Promise<RevealResult> {
  if (!isUuid(input.itemId)) return { ok: false, code: "invalid" };
  const { supabase, claims } = await getAuth();
  const result = await revealLogin(supabase, input.itemId, input.reason);
  if (result.ok) {
    // A security alert to the company's Owners (cannot be switched off).
    // It says only that a saved login was opened, never which or what.
    const { data: item } = await supabase.from("vault_items").select("org_id").eq("id", input.itemId).maybeSingle();
    if (item?.org_id) {
      alertAfter({ type: "loginRevealed", orgId: item.org_id as string, actorId: (claims?.sub as string | undefined) ?? null });
    }
    return result;
  }
  if (result.code === "fresh_two_factor") {
    const back = safeReturnPath(input.back);
    return { ok: false, code: result.code, verifyUrl: back ? `${VERIFY_2FA}?next=${encodeURIComponent(back)}` : VERIFY_2FA };
  }
  return { ok: false, code: result.code };
}
