// What they filled in on the purchase page, checked: for the documents they
// read before signing, and for the payment. Null: something is missing.
import "server-only";
import { usd } from "../agreements/proposal-docs";
import { readEmail } from "../capture/validate";
import { readLine, readPersonName } from "../intake/validate";
import { baseCents, orderNumber, sessionBoxes, type Business, type Method, type Place, type SessionLine, type SessionOrder } from "./order";

export type DetailsInput = {
  place: string; address: string; name: string; email: string; method: string;
  title: string; company: string; entity: string; businessAddress: string;
};
export type Details = { place: Place; method: Method; address: string | null; name: string; email: string; business: Business };

export function readDetails(order: Pick<SessionOrder, "channel" | "email">, input: Partial<Record<keyof DetailsInput, unknown>> | null): Details | null {
  const place = input?.place === "onsite" || input?.place === "remote" ? input.place : null;
  const method = input?.method === "bank" || input?.method === "card" ? input.method : null;
  const address = place === "onsite" ? readLine(input?.address, 5, 300) : null;
  // It is written into the agreement, so it is one plain line.
  const name = readLine(input?.name, 1, 100) && readPersonName(input?.name);
  // In the portal it is always the address they signed in with.
  const email = order.channel === "portal" ? order.email : readEmail(input?.email)?.toLowerCase() ?? null;
  const [title, company, entity, businessAddress] = [readLine(input?.title, 1, 100), readLine(input?.company, 1, 200), readLine(input?.entity, 2, 100), readLine(input?.businessAddress, 5, 300)];
  if (!place || !method || !name || !email || (place === "onsite" && !address) || !title || !company || !entity || !businessAddress) return null;
  return { place, method, address, name, email, business: { title, company, entity, address: businessAddress } };
}

// The boxes for one way to pay, with the exact total in the bank's words.
export const boxesFor = (order: { id: string }, lines: SessionLine[], method: Method, language: string) =>
  sessionBoxes({ method, total: usd(baseCents(lines)), number: orderNumber(order), spanish: language === "es" });
