// The two referral programs' terms: which version is current, when it took
// effect, and the exact words next to each checkbox.
//
// A new version: change the text (partner.ts or customer.ts), the version
// here, and private.program_terms_version in a new database migration,
// together. Everyone must then accept again before they earn new rewards.

export const PARTNER_TERMS_VERSION = "2027-01-partner";
export const CUSTOMER_TERMS_VERSION = "2027-01-referral";

// The day these terms are published, for example "January 5, 2027". Empty
// until then: the page shows the supplied "[date posted]" and
// tests/program-terms.test.ts fails on GitHub, so it can't be forgotten.
export const PROGRAM_TERMS_EFFECTIVE = "";

// The checkbox words. The database keeps its own copy with each acceptance
// (private.program_checkbox_text); tests/db/program-terms.test.ts compares.
export const PARTNER_CHECKBOX =
  "I have read and agree to the MioDio Partner Program Terms. I understand I am an independent contractor, I must clearly disclose that I earn a commission whenever I promote MioDio, and MioDio may change or end the program at any time. I understand that a reward taken as MioDio credit cannot be switched back to cash.";
export const CUSTOMER_CHECKBOX =
  "I have read and agree to the MioDio Customer Referral Terms. I understand rewards are account credit only, with no cash value, and that unused credit will end if I close my account after confirming the warning shown in the portal.";
