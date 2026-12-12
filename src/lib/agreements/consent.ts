// The consent to sign electronically (US ESIGN Act and Florida's Uniform
// Electronic Transaction Act), shown to the Owner before they sign.
//
// The words live in messages/en.json under agreements.consent. Each change
// to those words needs a NEW version here, because every signature stores
// the version the person agreed to (signatures.consent_version and the
// "consented" event). Keep old versions' wording in git history.
//
// DRAFT: the wording needs attorney review (docs/review/agreements.md).
export const CONSENT_VERSION = "esign-2026-12-12";

// The parts of the disclosure, in the order they are shown. Each is a key
// under agreements.consent.points in messages/en.json.
export const CONSENT_POINTS = ["scope", "paper", "withdraw", "update", "hardware", "copy"] as const;
