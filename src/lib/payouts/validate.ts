// Strict checks of what people type for the partner program: the partner
// application (portal form and POST /api/partners/apply) and the W-9.
// Pure functions (no database, no network): tests/payouts-rules.test.ts.
// Each answers the cleaned value, or null meaning "refuse it".
import { isObject, onlyKeys, readEmail, readToken } from "../capture/validate";

// The partner terms version people accept (the words are in
// messages/en.json "partners.terms"; the draft for the attorney is
// docs/partner-terms.md). Change it whenever the words change.
export const PARTNER_TERMS_VERSION = "2026-12-draft";

const text = (v: unknown, max: number, required: boolean): string | null | undefined => {
  if (v === undefined || v === null || v === "") return required ? null : undefined;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return required ? null : undefined;
  return s.length <= max ? s : null;
};

export type ApplicationInput = { name: string; brand: string | null; website: string | null; promotion: string | null };

// The fields both doors share. A website must be a plain http(s) address.
export function parseApplicationFields(get: (k: string) => unknown): ApplicationInput | null {
  const name = text(get("name"), 120, true);
  const brand = text(get("brand"), 100, false);
  const website = text(get("website"), 300, false);
  const promotion = text(get("promotion"), 1000, false);
  if (name === null || name === undefined || brand === null || website === null || promotion === null) return null;
  if (website !== undefined && !/^https?:\/\/[^\s<>"]+$/i.test(website)) return null;
  return { name, brand: brand ?? null, website: website ?? null, promotion: promotion ?? null };
}

export type PublicApplication = ApplicationInput & { email: string; termsVersion: string; turnstileToken: string };

// POST /api/partners/apply's body: unknown fields refused; the terms must
// be the current version (the site shows the same words).
export function parsePublicApplication(body: unknown): PublicApplication | null {
  if (!isObject(body) || !onlyKeys(body, ["email", "name", "brand", "website", "promotion", "termsVersion", "turnstileToken"])) return null;
  const fields = parseApplicationFields((k) => body[k]);
  const email = readEmail(body.email);
  const turnstileToken = readToken(body.turnstileToken);
  if (!fields || !email || !turnstileToken || body.termsVersion !== PARTNER_TERMS_VERSION) return null;
  return { ...fields, email, termsVersion: PARTNER_TERMS_VERSION, turnstileToken };
}

// ---------------------------------------------------------------------
// The W-9
// ---------------------------------------------------------------------
export const TAX_CLASSES = ["individual", "c_corp", "s_corp", "partnership", "trust_estate", "llc_c", "llc_s", "llc_p", "other"] as const;
export type TaxClass = (typeof TAX_CLASSES)[number];
// The IRS form revision the portal's W-9 follows.
export const W9_FORM_VERSION = "W-9 (Rev. March 2024)";

export type W9Input = {
  legal_name: string; business_name: string | null; tax_classification: TaxClass; classification_other: string | null;
  address_line1: string; address_line2: string | null; city: string; state: string; postal_code: string;
  tin_type: "ssn" | "ein"; signed_name: string; form_version: string;
  // The full tax ID: digits only. It is SEALED right away and never stored
  // or logged as it is (src/lib/payouts/tax-forms.ts).
  tin: string;
};

// A US tax ID: 9 digits, typed with or without dashes. An SSN never starts
// with 000, 666 or 9, and has no 00 group or 0000 serial; an EIN never
// starts with 00. (Simple checks against typos, not a lookup.)
export function parseTin(raw: unknown, type: "ssn" | "ein"): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^\d{9}$/.test(digits)) return null;
  if (type === "ssn") {
    if (/^(000|666|9)/.test(digits) || digits.slice(3, 5) === "00" || digits.slice(5) === "0000") return null;
  } else if (digits.startsWith("00")) return null;
  return digits;
}

export function parseW9(get: (k: string) => unknown): W9Input | null {
  const legal = text(get("legal_name"), 200, true);
  const business = text(get("business_name"), 200, false);
  const klass = get("tax_classification");
  const other = text(get("classification_other"), 100, false);
  const line1 = text(get("address_line1"), 200, true);
  const line2 = text(get("address_line2"), 200, false);
  const city = text(get("city"), 100, true);
  const state = typeof get("state") === "string" ? (get("state") as string).trim().toUpperCase() : "";
  const zip = typeof get("postal_code") === "string" ? (get("postal_code") as string).trim() : "";
  const tinType = get("tin_type");
  const signed = text(get("signed_name"), 200, true);
  if (!legal || business === null || !line1 || line2 === null || !city || !signed || other === null) return null;
  if (!TAX_CLASSES.includes(klass as TaxClass) || (klass === "other" && !other)) return null;
  if (!/^[A-Z]{2}$/.test(state) || !/^\d{5}(-\d{4})?$/.test(zip)) return null;
  if (tinType !== "ssn" && tinType !== "ein") return null;
  // The certification box must be ticked.
  if (get("certify") !== "on") return null;
  const tin = parseTin(get("tin"), tinType);
  if (!tin) return null;
  return {
    legal_name: legal, business_name: business ?? null, tax_classification: klass as TaxClass,
    classification_other: klass === "other" ? other ?? null : null, address_line1: line1, address_line2: line2 ?? null,
    city, state, postal_code: zip, tin_type: tinType, signed_name: signed, form_version: W9_FORM_VERSION, tin,
  };
}
