// The strict input check for POST /api/referrals/click (same rules as the
// other public routes, src/lib/capture/validate.ts): unknown fields refused,
// every value shaped and bounded, null means "refuse it".
import { isObject, onlyKeys, readToken } from "@/lib/capture/validate";
import { parseCode, parsePage } from "./code";

export type ClickInput = { code: string; page: string | null; turnstileToken: string };

export function parseClick(body: unknown): ClickInput | null {
  if (!isObject(body) || !onlyKeys(body, ["code", "page", "turnstileToken"])) return null;
  const code = parseCode(body.code);
  const turnstileToken = readToken(body.turnstileToken);
  const page = body.page === undefined || body.page === null ? null : parsePage(body.page);
  if (!code || !turnstileToken || page === null && body.page !== undefined && body.page !== null) return null;
  return { code, page, turnstileToken };
}
