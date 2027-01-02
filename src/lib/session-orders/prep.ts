// The preparation page of a Strategy Session: what someone reads, answers and
// confirms before paying when they skip the free Clarity Call (Rob,
// 2027-01-02). Everyone who books gets it by email too.
// All of its words are here, so they are easy to change. Change VERSION with
// them: each purchase keeps the version they read and the words they ticked.
export const PREP_VERSION = "2027-01-02";

export const PREP_TITLE = "Get ready for your Strategy Session";
export const PREP_INTRO = "You're skipping the free Clarity Call, where we'd normally explain all this. Please read it first, so you know what you're paying for and we can make the most of your time.";

export type PrepPart = { title: string; lines: string[] };
// minutes: how long each kind of session is, from the calendar's settings.
export const prepParts = (place: "remote" | "onsite", minutes: number): PrepPart[] => [
  {
    title: "What it is",
    lines: [
      `A working session of about ${lengthWords(minutes)}, ${place === "onsite" ? "at your business" : "by video on Google Meet"}.`,
      "We go through how your business runs today, step by step, and find where time and money are lost.",
      "You leave knowing what we recommend building first, and why.",
    ],
  },
  {
    title: "What it isn't",
    lines: [
      "It isn't a sales call, and nothing gets built during the session.",
      "Anything we recommend is a separate order with its own price. You decide if you want it.",
      "If you start a build within 30 days, $1,500 of what you paid counts toward it. Travel isn't credited.",
    ],
  },
  {
    title: "What to have ready",
    lines: [
      "The two or three jobs that take the most time, and about how often they happen.",
      "The apps, spreadsheets and paper forms you use, open or close by, so you can show us.",
      "The people who do the daily work, for at least part of the session.",
      "A rough idea of your budget, and any date that matters.",
      "Please don't send us passwords, or customers' health or payment details.",
    ],
  },
  {
    title: "Good to know",
    lines: [
      "You pay in full up front. We refund it only if MioDio cancels or can't deliver the session.",
      "You can move your session once, up to 48 hours before it starts.",
      "If you miss it, or tell us later than that, the session is used up.",
    ],
  },
];

export type PrepQuestion = { id: string; question: string; hint: string; required: boolean };
export const PREP_QUESTIONS: PrepQuestion[] = [
  { id: "slow", question: "What takes up the most time in your business, or keeps getting missed?", hint: "For example: answering calls, sending quotes, chasing payments", required: true },
  { id: "tools", question: "Which apps or tools do you use every day?", hint: "For example: Gmail, QuickBooks, a shared spreadsheet", required: true },
  { id: "success", question: "What would make this session worth it for you?", hint: "One sentence is enough", required: true },
  { id: "people", question: "Who else will join, and what do they do?", hint: "Leave empty if it's just you", required: false },
];
export const PREP_ANSWER_MAX = 1000;

export const PREP_CONFIRM = "I've read this page. I understand what a Strategy Session is, what it isn't, and what to have ready. I'm choosing to skip the free Clarity Call.";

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
