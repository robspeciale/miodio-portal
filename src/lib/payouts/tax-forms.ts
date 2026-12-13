// The W-9 tax ID: sealed on the way in, opened only for the accountant's
// export (Build spec flow 8, step 11; "referrer_tax_forms": the tax ID is
// sealed like a vault secret and shown only as its last four digits).
//
//   saveTaxForm   seals the 9-digit tax ID with the vault's PUBLIC key
//                 (src/lib/crypto/seal.ts: ML-KEM-768 + X25519 wrapping an
//                 AES-256-GCM key) and hands the sealed bytes, the last 4
//                 digits and the rest of the form to
//                 public.referrer_tax_form_save, which runs as the signed-in
//                 person and checks they may sign for this referrer.
//   exportCsv     the accountant's file for one year: the totals paid in
//                 cash, each W-9's details and the FULL tax ID, opened with
//                 VAULT_SECRET_KEY. Needs billing.settings (superadmins);
//                 the database writes an audit entry for every export.
//
// The plain tax ID lives only in memory for the moment it is sealed or
// written to the file; it is never logged or stored as it is.
import "server-only";
import { open, seal, type SealedSecret } from "../crypto/seal";
import { readVaultKeyPair, readVaultPublicKey } from "../vault/keys";
import { ensureKeyRegistered, type RpcClient } from "../vault/service";
import type { W9Input } from "./validate";

// The text bound into the encryption: a sealed tax ID copied onto another
// referrer refuses to open.
export const taxIdContext = (referrerId: string) => `miodio-w9/referrer:${referrerId}`;

export type TaxFormResult = { ok: true } | { ok: false; error: "notAllowed" | "vault" | "badInput" | "generic" };

// db: the signed-in person's client (with the signed client-IP header
// already set by the caller); admin: the server's client, only to make sure
// the vault key is registered.
export async function saveTaxForm(db: RpcClient, admin: RpcClient, referrerId: string, input: W9Input): Promise<TaxFormResult> {
  let keys;
  try {
    keys = readVaultPublicKey();
  } catch {
    return { ok: false, error: "vault" };
  }
  if (!(await ensureKeyRegistered(admin, keys.publicKey, keys.fingerprint))) return { ok: false, error: "vault" };
  const { tin, ...form } = input;
  const sealed = seal(tin, keys.publicKey, taxIdContext(referrerId));
  const { error } = await db.rpc("referrer_tax_form_save", {
    p_referrer: referrerId, p_form: form, p_tin_last4: tin.slice(-4), p_key: keys.fingerprint, p_sealed: sealed,
  });
  if (!error) return { ok: true };
  if (error.code === "42501") return { ok: false, error: "notAllowed" };
  if (error.code === "23514" || error.code === "22023") return { ok: false, error: "badInput" };
  console.error("tax form save failed", error.code ?? "unknown");
  return { ok: false, error: "generic" };
}

type ExportRow = { referrer_id: string; paid_cents: number; form: Record<string, string | null> | null; key: string | null; sealed: SealedSecret | null };

// One CSV cell: quoted, inner quotes doubled, and a leading = + - @ made
// harmless so a spreadsheet never runs it as a formula.
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

// The accountant's CSV. Answers null when this person may not export
// (the database refused) or the vault cannot open tax IDs on this server.
export async function exportCsv(db: RpcClient, year: number): Promise<string | null> {
  let pair;
  try {
    pair = readVaultKeyPair();
  } catch {
    return null;
  }
  const { data, error } = await db.rpc("payout_tax_export", { p_year: year });
  if (error) return null;
  const header = ["referrer_id", "paid_usd", "legal_name", "business_name", "tax_classification", "classification_other",
    "address_line1", "address_line2", "city", "state", "postal_code", "tin_type", "tin", "signed_name", "signed_at", "form_version"];
  const lines = [header.map(csvCell).join(",")];
  for (const r of (data ?? []) as ExportRow[]) {
    let tin = "";
    if (r.sealed && r.key === pair.fingerprint) {
      try {
        tin = open(r.sealed, pair.secretKey, taxIdContext(r.referrer_id));
      } catch {
        tin = "UNREADABLE";
      }
    } else if (r.form) tin = "SEALED WITH AN OLDER KEY";
    const f = r.form ?? {};
    lines.push([
      r.referrer_id, (Number(r.paid_cents) / 100).toFixed(2), f.legal_name ?? "NO W-9 ON FILE", f.business_name, f.tax_classification,
      f.classification_other, f.address_line1, f.address_line2, f.city, f.state, f.postal_code, f.tin_type, tin,
      f.signed_name, f.signed_at, f.form_version,
    ].map(csvCell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
