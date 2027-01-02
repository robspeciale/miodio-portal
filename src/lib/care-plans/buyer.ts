// Who the care plan is for, as filled in on the page, checked. Null: something is missing.
import { readLine, readPersonName } from "../intake/validate";
import type { Business } from "../session-orders/order";
import type { PlanMethod } from "./plan";

// id: made with the page, so the number in the documents they read is the one they agree to.
export type PlanBuyerInput = { id: string; method: string; name: string; title: string; company: string; entity: string; businessAddress: string };
export type PlanBuyer = { id: string; method: PlanMethod; name: string; business: Business };

export function readPlanBuyer(input: Partial<Record<keyof PlanBuyerInput, unknown>> | null): PlanBuyer | null {
  const id = typeof input?.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.id) ? input.id : null;
  const method = input?.method === "bank" || input?.method === "card" ? input.method : null;
  const name = readLine(input?.name, 1, 100) && readPersonName(input?.name);
  const [title, company, entity, address] = [readLine(input?.title, 1, 100), readLine(input?.company, 1, 200), readLine(input?.entity, 2, 100), readLine(input?.businessAddress, 5, 300)];
  return id && method && name && title && company && entity && address ? { id, method, name, business: { title, company, entity, address } } : null;
}
