// The exact words customers read, tick and agree to when they buy (the legal
// expert's answers A2, A7 to A15 and C4, Rob's second answers file, points 8
// and 9, and the third one, points 1, 2 and 4, all 2027-01-02). Don't reword them:
// change them only when the legal expert or Rob gives new text, and change
// LEGAL_WORDS_VERSION with them. Every purchase saves the text it showed.
// Words in [BRACKETS] in the expert's text are the functions' arguments here.
// Pure: pages, the server, emails and tests share it.
export const LEGAL_WORDS_VERSION = "2027-01-02.3";

export const MIODIO_ADDRESS = "MioDio LLC, 755 Monroe Rd, Unit 470067, Sanford, FL 32747";
export const LEGAL_EMAIL = "corp@miodiollc.com";

// ---------------------------------------------------------------- A2: refunds
// Directly above the boxes and the pay button, in bold.
export const BUILD_REFUND_SUMMARY =
  "FINAL SALE AFTER WORK STARTS. If you cancel a build before MioDio starts work, MioDio keeps 25% of the order price or $500, whichever is more, but never more than half the order price, and refunds the rest. After work starts, payments are non-refundable if you cancel, and the full price is due. MioDio refunds any item that MioDio cancels or cannot deliver, and refunds whenever the law requires it.";
export const BUILD_REFUND_BOX =
  "I understand the refund rules for this build: if I cancel before work starts, MioDio keeps 25% of the order price or $500, whichever is more, but never more than half the order price; after work starts, there is no refund if I cancel, and the full price is due.";
// Shown before someone confirms a cancellation.
export const cancelBeforeWork = (fee: string, refund: string) => `If you cancel now, MioDio keeps ${fee} and refunds ${refund}.`;
// Nothing left to pay: the first answers file's sentence. Otherwise the third one's.
export const cancelAfterWork = (started: string, balance: string | null, due: string) =>
  balance ? `Work on this order started on ${started}. If you cancel now, there is no refund, and the remaining balance of ${balance} is due by ${due}.`
    : `Work on this order started on ${started}. If you cancel now, there is no refund.`;
// What they get after a late cancellation (from Terms 4.8).
export const FINISHED_WORK =
  "We will deliver to you whatever work is finished at the time you cancel, once you have paid in full. We have no duty to finish the rest.";

export const SESSION_REFUND_SUMMARY =
  "Your Strategy Session is fully non-refundable if you cancel, including before the session. MioDio refunds you only if MioDio cancels or cannot hold the session, or if the law requires it.";
export const SESSION_REFUND_BOX =
  "I understand that my Strategy Session is fully non-refundable if I cancel, and that MioDio refunds me only if MioDio cancels or cannot hold the session, or if the law requires a refund.";
// Wherever the session's price is shown.
export const SESSION_PRICE_WORDS =
  "Remote Strategy Session: $1,500. Onsite Strategy Session: $2,500. You get a $1,500 credit toward a build you buy within 30 days after your session. The extra $1,000 for an onsite visit covers travel and is not credited.";

// -------------------------------------------------------- A7 and A8: signing
export const SIGNING_NOTICE =
  "IMPORTANT: Payments are non-refundable except for the limited cases in Section 7.8 of the Terms. MioDio provides only what your Proposal lists. Monthly plans renew automatically. The Terms limit MioDio's liability and require disputes to be decided by a judge, without a jury, on an individual basis, in Florida.";
export const SIGNING_BOX =
  "I agree to the Proposal, the MioDio Nondisclosure Agreement and the Terms of Service, and I understand that my electronic signature covers all three. I am authorized to sign for the business named in the Proposal. I agree to use electronic records and signatures for this purchase.";
export const SIGN_BUTTON = "Sign and continue to payment";
export const BINDING_NOTE =
  "Your order becomes binding on MioDio when your payment clears and MioDio signs. MioDio may cancel and refund you in full if it cannot deliver the order as written.";

// What Rob accepts before the portal may sign anything by itself.
export const AUTHORIZATION_VERSION = "2027-01-02";
export const AUTHORIZATION =
  "I, Robert Speciale, am the Managing Member of MioDio LLC and am authorized to bind MioDio LLC. I authorize the MioDio portal at app.miodiollc.com to store my electronic signature and to apply it on behalf of MioDio LLC, with the same effect as if I signed by hand, to: (1) each agreement I issue or approve through the portal; and (2) each agreement that the portal generates by itself, without review by me, when a customer buys items from MioDio's published price list through the chat on miodiollc.com or through the portal. For agreements in (2), the portal may sign only after the customer has ticked all required boxes and signed, and only after the customer's first payment has cleared. Each such order must be $15,000 or less in total, before sales tax, and must contain only items and prices on the published price list. The portal must not sign any order over $15,000 or any order containing anything not on the price list unless I approve that order myself. This authorization starts when I accept it and continues until I revoke it in the portal or by removing my signature from the portal. Revoking it does not affect agreements already signed. I sign in my capacity as Managing Member of MioDio LLC only.";

// The bots of a Command Center, each by name.
export const starterBots = (names: string[]) =>
  `Starter includes up to 5 AI agent bots. Your bots: ${names.join(", ")}. Any bot added after you sign off on the build is a new order.`;
export const fullBots = (names: string[]) =>
  `Full includes as many bots as your business needs during setup. Each bot is listed by name in your Proposal before work starts, and any bot added after you sign off on the build is a new order. Your bots: ${names.join(", ")}.`;

// ------------------------------------------------ A12: buying without a call
export const SKIP_CALL_BOX = "I was offered a free Clarity Call with MioDio and I choose to skip it and order now.";
export const INCLUDED_BOX =
  'I have read my Proposal, including the "Included" and "Not included" lists. It lists everything MioDio will provide. MioDio will provide only what the "Included" list says.';
export const NOT_INCLUDED_BOX =
  'Anything not listed under "Included" is not part of this order, even if the chat, the website or someone else mentioned it. Extra work requires a new order or a written change with its own price.';

// The least that every "Not included" list says, one thing per line.
export const NOT_INCLUDED_LIST = [
  "Extra bots",
  "Extra features",
  "Third party subscriptions and usage fees",
  "Ongoing care, unless purchased",
  "Data cleanup, unless listed",
  "Copying or migrating unrelated systems",
  "Onsite work, unless listed",
  "Any business result",
];
// The boxes of a build order, in the order they are shown. The first one only
// for a customer who skipped the call.
export const orderBoxes = (skippedCall: boolean): string[] =>
  [...(skippedCall ? [SKIP_CALL_BOX] : []), INCLUDED_BOX, NOT_INCLUDED_BOX, BUILD_REFUND_BOX, SIGNING_BOX];

// ------------------------------------------------------------ A9: care plans
export const planPaidWords = (plan: string, price: string, method: string) =>
  `${plan}: ${price} per month, charged today and then automatically every month to your ${method} until you cancel. Cancel anytime in the portal or by email to ${LEGAL_EMAIL}. Your plan stays active until the end of the month you paid for.`;
export const planFreeWords = (plan: string, price: string, method: string, date: string) =>
  `${plan}: free until ${date}. On ${date}, and automatically every month after that, we will charge ${price} to your ${method} until you cancel. Cancel before ${date} and you will not be charged. Cancel anytime in the portal or by email to ${LEGAL_EMAIL}.`;
// Changing to another plan: the same words as a paid plan, with the day of the
// next renewal in place of "today" (a change is never charged at once).
export const planChangeWords = (plan: string, price: string, method: string, date: string) =>
  planPaidWords(plan, price, method).replace("charged today", `charged on ${date}`);
export const PLAN_BOX =
  "I agree that my care plan renews automatically each month and that MioDio will charge my payment method as described above until I cancel. I agree to the Care Plan Proposal, the Nondisclosure Agreement and the Terms of Service.";
export const PLAN_FREE_BUTTON = "Start free month";
export const planPayButton = (price: string) => `Subscribe and pay ${price}`;
export const planEndsWords = (date: string) => `Your plan will end on ${date}. You will not be charged again.`;
export const PLAN_CANCEL_BUTTON = "Confirm cancellation";
export const PLAN_KEEP_BUTTON = "Keep my plan";

// ------------------------------------------------------------- A10: card fee
export const BANK_NO_FEE = "Pay by bank, no card fee.";
export const regularPriceWords = (price: string) =>
  `Regular price: ${price}. This is the price for bank transfer, debit card and prepaid card.`;

// ------------------------------------------------ A11: Command Center prices
export const foundingWords = (founding: string, regular: string) => `Founding price: ${founding}. Regular price ${regular} starts March 31, 2027.`;

// --------------------------------------------------------------- A13: timing
export const estimatedTime = (starter: number, full: number) =>
  `Estimated time: about ${starter} business days for Starter and about ${full} business days for Full, counted after your payment clears and you give us everything we need. This is an estimate, not a guaranteed date.`;

// -------------------------------------------------------- A14: bank payments
export const BANK_NOTICE =
  "Bank transfer (ACH) usually takes up to 4 business days to clear. We will not book your call or start work until the payment clears. If you are buying a Strategy Session, we will email you a link to choose a time after it clears. If the payment fails, we will email you a link to pay again. If your bank later returns or reverses the payment, the amount will still be due and we may pause the Services. Want to book your call or have us start work today? Pay by card.";
export const bankOnceBox = (amount: string, order: string) =>
  `I am authorized to use this bank account, and I authorize a one time debit of ${amount} for order ${order} by MioDio LLC through Stripe.`;
export const bankMonthlyBox = (amount: string) =>
  `I am authorized to use this bank account, and I authorize MioDio LLC, through Stripe, to debit ${amount} each month for my care plan until I cancel.`;

// ------------------------------------------------------ A15: Strategy Session
export const SESSION_PREP_BOX =
  "I have read the Strategy Session preparation page. I understand that I pay in full now, that the payment is non-refundable unless MioDio cancels or cannot hold the session, and that I may reschedule only once with at least 48 hours' notice. I agree to the Strategy Session Proposal, the Nondisclosure Agreement and the Terms of Service.";

// --------------------------------------------- C4: the portal is in Spanish
export const SPANISH_NOTICE =
  "Los documentos del contrato, incluidos la Propuesta, el Acuerdo de Confidencialidad y los Términos de Servicio, están en inglés y son los únicos que se firman. La versión en español del portal es solo una traducción informativa. Si hay alguna diferencia, prevalece el texto en inglés. Si no entiende algún documento, no lo firme hasta que alguien se lo explique. Puede pedirnos ayuda escribiendo a corp@miodiollc.com.";
export const SPANISH_BOX =
  "Entiendo que los documentos que voy a firmar están en inglés, que los he leído y comprendido, o que alguien me los ha explicado, y que el texto en inglés prevalece.";
