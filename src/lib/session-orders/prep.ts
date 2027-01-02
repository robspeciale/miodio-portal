// The preparation page of a Strategy Session: what everyone reads, answers and
// confirms before paying, with or without a Clarity Call (the legal expert's
// answer A15, 2027-01-02, word for word). Everyone who books gets it by email too.
// Change PREP_VERSION with its words: each purchase keeps the version they
// read and the words they ticked.
export const PREP_VERSION = "2027-01-02.2";

export const PREP_TITLE = "Preparing for your Strategy Session";
export const PREP_POINTS: { title: string; text: string }[] = [
  { title: "Price and payment", text: "The remote Strategy Session costs $1,500. The onsite Strategy Session costs $2,500. You pay the full price before the session. Your session is confirmed after your payment clears and, if you pay by bank, after you choose a time from the link we email you." },
  { title: "No refunds", text: "The session is fully non-refundable if you cancel, even before the session. MioDio refunds you only if MioDio cancels or cannot hold the session, or if the law requires a refund." },
  { title: "Rescheduling", text: "You may move your session once, at no charge, if you tell us at least 48 hours before the scheduled start. If you give less than 48 hours' notice, ask to move it a second time, or do not attend, you lose the session and the payment." },
  { title: "Credit", text: "You get a $1,500 credit toward a build you buy within 30 days after your session. The extra $1,000 for an onsite visit covers travel and is not credited." },
  { title: "What to prepare", text: "Have ready your answers to the preparation questions, a short description of the tasks you want MioDio to improve, and the names of the main tools your business uses. Please make sure the people who need to make decisions attend." },
  { title: "If you are not prepared", text: "We will hold the session at the scheduled time with the information available. If you choose not to go ahead, your payment is not refunded. You may use your one reschedule if you still have it and it is at least 48 hours before the start." },
  { title: "Sensitive information", text: "Do not include passwords, payment card numbers, Social Security numbers, health information or other sensitive personal information in your answers." },
  { title: "Your agreement", text: "By paying, you agree to the Strategy Session Proposal, the Nondisclosure Agreement and the Terms of Service." },
];

export type PrepQuestion = { id: string; question: string; hint: string; required: boolean };
export const PREP_QUESTIONS: PrepQuestion[] = [
  { id: "slow", question: "What takes up the most time in your business, or keeps getting missed?", hint: "For example: answering calls, sending quotes, chasing payments", required: true },
  { id: "tools", question: "Which apps or tools do you use every day?", hint: "For example: Gmail, QuickBooks, a shared spreadsheet", required: true },
  { id: "success", question: "What would make this session worth it for you?", hint: "One sentence is enough", required: true },
  { id: "people", question: "Who else will join, and what do they do?", hint: "Leave empty if it's just you", required: false },
];
export const PREP_ANSWER_MAX = 1000;

// Next to the box that closes the page. The full box is at the payment button.
export const PREP_CONFIRM = "I have read the Strategy Session preparation page.";

// "90 minutes", "3 hours".
export function lengthWords(minutes: number): string {
  return minutes >= 120 && minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
}

export type PrepAnswer = { question: string; answer: string };
// What they typed, checked. Null: a question that needs an answer has none.
export function readAnswers(value: unknown): PrepAnswer[] | null {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out: PrepAnswer[] = [];
  for (const q of PREP_QUESTIONS) {
    const raw = v[q.id];
    const answer = typeof raw === "string" ? raw.trim() : "";
    if (answer.length > PREP_ANSWER_MAX || (q.required && !answer)) return null;
    if (answer) out.push({ question: q.question, answer });
  }
  return out;
}
