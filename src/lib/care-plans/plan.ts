// A care plan, before it starts or changes: what it costs in words, the boxes
// to tick, and the Care Plan Proposal (the legal answer A9: every purchase has
// a Proposal, and a separate unticked box is enough for a care plan).
// Pure: tests/care-plans.test.ts.
import "server-only";
import { dayInNewYork, fillNda, longDate, NDA_VERSION, sha256Hex, termsText, TERMS_VERSION, usd } from "../agreements/proposal-docs";
import {
  bankMonthlyBox, PLAN_BOX, PLAN_FREE_BUTTON, planChangeWords, planFreeWords, planPaidWords, planPayButton, SPANISH_BOX,
} from "../legal/words";
import type { Business } from "../session-orders/order";

export type PlanMethod = "bank" | "card";
export const planNumber = (id: string) => `CP-${id.slice(0, 8).toUpperCase()}`;
const METHOD = { bank: "bank account", card: "card" } as const;

export type PlanFacts = {
  plan: string; description: string | null; cents: number;
  // A free month ends, or the running plan renews, on this day. Null: charged today.
  freeUntil: string | null; // an ISO time
  changeOn: string | null;
  spanish: boolean;
};
export type PlanWords = { disclosure: string; boxes: string[]; button: string };

// What the page shows for one way to pay. The server makes it again when they
// agree: other words by then (a new day, a new price) ask them again.
export function planWords(f: PlanFacts, method: PlanMethod, changeButton: string): PlanWords {
  const [price, day] = [usd(f.cents), (iso: string) => longDate(dayInNewYork(iso))];
  return {
    disclosure: f.changeOn ? planChangeWords(f.plan, price, METHOD[method], day(f.changeOn))
      : f.freeUntil ? planFreeWords(f.plan, price, METHOD[method], day(f.freeUntil))
      : planPaidWords(f.plan, price, METHOD[method]),
    boxes: [PLAN_BOX, ...(method === "bank" ? [bankMonthlyBox(price)] : []), ...(f.spanish ? [SPANISH_BOX] : [])],
    button: f.changeOn ? changeButton : f.freeUntil ? PLAN_FREE_BUTTON : planPayButton(price),
  };
}

export function planAgreement(f: PlanFacts & {
  number: string; name: string; email: string; business: Business; words: PlanWords; at: string;
}) {
  const part = (heading: string, body: string) => `## ${heading}\n\n${body}`;
  const proposal = [
    `# Proposal ${f.number}: ${f.plan} care plan`,
    `Prepared for ${f.business.company}.`,
    part("Included", f.description?.trim() || f.plan),
    part("Not included", ["Anything not listed above. It is a new order with its own price.", "Fees from other companies, such as AI, apps, hosting and phone services", "Any business result"].join("\n")),
    part("Price", `${f.words.disclosure}\n\nAny sales tax is added to this price.`),
  ].join("\n\n");
  const nda = fillNda({
    clientAddress: f.business.address, clientLegalName: f.business.company, clientEntity: f.business.entity,
    signerEmail: f.email, signerName: f.name, signerTitle: f.business.title,
    purpose: "the care plan MioDio provides to the Other Party",
  }, dayInNewYork(f.at));
  const terms = termsText();
  const body = [
    proposal,
    `# EXHIBIT A: MioDio Nondisclosure Agreement (version ${NDA_VERSION})\n\n${nda}`,
    `# EXHIBIT B: MioDio Terms of Service (${TERMS_VERSION})\n\n${terms}`,
    `# Acceptance\n\n${f.name}, ${f.business.title} of ${f.business.company}, agreed in the MioDio portal by checking each of these boxes: ${f.words.boxes.map((b) => `"${b}"`).join(" ")}`,
  ].join("\n\n---\n\n");
  return {
    title: `Care Plan Proposal ${f.number}, Nondisclosure Agreement and Terms of Service`,
    body, sha256: sha256Hex(body),
    documents: [
      { title: `Care Plan Proposal ${f.number}`, version: "as agreed", sha256: sha256Hex(proposal) },
      { title: "MioDio Nondisclosure Agreement", version: NDA_VERSION, sha256: sha256Hex(nda) },
      { title: "MioDio Terms of Service", version: TERMS_VERSION, sha256: sha256Hex(terms) },
    ],
  };
}
