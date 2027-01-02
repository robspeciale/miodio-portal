// POST: the Care Plan Proposal, the Nondisclosure Agreement and the Terms,
// filled with what is on the page now, to read before agreeing. A form post,
// so no name or address ends up in a web address.
import { getTranslations } from "next-intl/server";
import { pdfAnswer, textPdf } from "@/lib/agreements/text-pdf";
import { underLimit } from "@/lib/capture/rate-limit";
import { readPlanBuyer } from "@/lib/care-plans/buyer";
import { planAgreement, planNumber, planWords } from "@/lib/care-plans/plan";
import { loadPlan } from "@/lib/care-plans/view";
import { createAdminClient } from "@/lib/supabase/admin";

const no = (status: number, text: string) => new Response(text, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request, { params }: RouteContext<"/billing/plans/[key]/documents">) {
  const db = createAdminClient();
  const view = await loadPlan(db, (await params).key);
  if (typeof view === "string") return no(404, "Not found");
  if (!(await underLimit(db, "session_page", view.who.userId))) return no(429, "Please wait a while and try again.");
  const buyer = readPlanBuyer(Object.fromEntries(await request.formData()));
  if (!buyer) return no(400, "Please go back and fill in every field first.");
  const number = planNumber(buyer.id);
  const words = planWords(view.facts, buyer.method, (await getTranslations("carePlan"))("change"));
  const { title, body } = planAgreement({ ...view.facts, number, name: buyer.name, email: view.who.email, business: buyer.business, words, at: new Date().toISOString() });
  return pdfAnswer(await textPdf(title, body), `${number}.pdf`);
}
