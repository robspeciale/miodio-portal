// The names of the typed-signature styles a new signature may use.
// Kept in a plain file (no fonts) so the server can check a style
// without loading any font. The fonts themselves are in
// src/components/agreements/signature-fonts.ts, in this same order.
// The database checks the same list (migration 20261221020000_signature_styles.sql).
export const SIGNATURE_STYLE_IDS = ["classic", "autograph", "quick", "neat", "fine", "ink"] as const;
export type SignatureStyleId = (typeof SIGNATURE_STYLE_IDS)[number];

// True when a value from a form is one of the styles above.
export function isSignatureStyle(value: string): value is SignatureStyleId {
  return (SIGNATURE_STYLE_IDS as readonly string[]).includes(value);
}
