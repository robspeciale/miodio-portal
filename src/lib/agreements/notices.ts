// The short messages the quote and template screens show after a change.
// Actions put one of these keys in the page address (?ok=... or ?error=...);
// pages show the matching words from messages/en.json (agreements.notices).
// Only keys on these lists are ever shown, so a hand-typed address cannot
// make a page display anything else.
export const OK_KEYS = [
  "quoteCreated", "quoteSaved", "lineAdded", "lineSaved", "lineRemoved", "approved", "sent", "reopened",
  "voided", "contractRebuilt", "finished", "templateCreated", "templateSaved", "templateActivated", "templateDeleted", "issued", "countersignAdopted", "countersignRevoked", "proposalEmailed", "paymentRequested",
  // MCC bots (src/lib/bots/actions.ts).
  "botsAdded", "botSaved", "botApproved", "botRemoved", "botMoved", "standardBotAdded", "standardBotSaved", "standardBotRemoved", "botsSuggested", "botsSuggestedChat", "noNewBots",
  // Online orders (src/lib/orders/actions.ts).
  "orderSettingsSaved", "orderSigned", "orderCancelled",
  // The life of an order (src/lib/orders/life-actions.ts).
  "workStarted", "readySent", "handedOver", "customerCancelled",
] as const;
export const ERROR_KEYS = [
  "notAllowed", "invalid", "needsPrice", "needsLines", "locked", "unknownFields", "needsSigner", "expiredDate",
  "notConfigured", "needsNda", "needsCountersign", "generic", "emailFailed", "amountTooHigh", "noBalance",
  "tooManyBots", "suggestedBots", "duplicateBot",
  "notesUnsupported", "notesTooBig", "notesEmpty", "notesUnreadable", "notMcc", "aiPaused", "noBotsFound", "noChat",
  "orderClearing", "orderRefundFailed", "orderChanged", "readyEmailFailed", "needsPreview", "unpaidRest", "startsAfterPayment",
] as const;

export type OkKey = (typeof OK_KEYS)[number];
export type ErrorKey = (typeof ERROR_KEYS)[number];

// Reads ?ok= and ?error= from a page's search params, keeping only known keys.
export function readNotices(params: Record<string, string | string[] | undefined>) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return {
    ok: OK_KEYS.find((k) => k === one(params.ok)),
    error: ERROR_KEYS.find((k) => k === one(params.error)),
  };
}

// Turns a database refusal into a message key. Postgres error codes:
// 42501 not allowed; 23514 a rule on the data (the message says which).
export function errorFor(error: { code?: string; message?: string } | null): ErrorKey {
  const message = error?.message ?? "";
  if (/at most 5 bots/.test(message)) return "tooManyBots";
  if (/suggested bot/.test(message)) return "suggestedBots";
  if (error?.code === "23505") return "duplicateBot";
  if (/needs a price/.test(message)) return "needsPrice";
  if (/at least one line/.test(message)) return "needsLines";
  if (/locked|in use/.test(message)) return "locked";
  if (/needs a preview/.test(message)) return "needsPreview";
  if (/after everything is paid/.test(message)) return "unpaidRest";
  if (/after the first payment clears/.test(message)) return "startsAfterPayment";
  if (/NDA needs/.test(message)) return "needsNda";
  if (/countersignature/.test(message)) return "needsCountersign";
  if (/no more than the balance/.test(message)) return "amountTooHigh";
  if (/no balance to request/.test(message)) return "noBalance";
  if (/signer/.test(message)) return "needsSigner";
  if (/expiry date has passed/.test(message)) return "expiredDate";
  if (error?.code === "42501") return "notAllowed";
  if (error?.code === "23514" || error?.code === "22P02" || error?.code === "23502") return "invalid";
  return "generic";
}
