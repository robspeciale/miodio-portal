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

// The sample disclosures, word for word from section 7.2 of each program's
// terms. tests/program-terms.test.ts checks that the terms contain them.
export const PARTNER_DISCLOSURES = [
  { where: "Social media post or video caption, near the start:", words: "Ad: I'm a MioDio partner and earn a commission if you buy through my link." },
  { where: "Video or audio: say it out loud and show it on screen:", words: "I'm a paid MioDio partner and earn a commission if you sign up." },
  { where: "Email or message: at the top, before your link:", words: "Disclosure: I'm a MioDio partner and earn a commission if you buy through my link." },
  { where: "In person, on a call, or in a meeting: say it before or while you recommend MioDio:", words: "Just so you know, I'm a MioDio partner, and I earn a commission if you become a customer." },
] as const;
export const CUSTOMER_DISCLOSURE = "I earn MioDio account credit if you sign up through my link.";

// The approved request to clean up old posts (legal answer of 2027-01-02,
// point 3). Shown when a code is dropped, when someone leaves, and in the
// confirmation email. Word for word; always in English.
export const CLEAN_UP = "Please update or remove old posts that share this code or say you earn a reward from MioDio.";
