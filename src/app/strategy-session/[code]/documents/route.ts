// The agreement of one Strategy Session purchase, as a PDF:
//   POST  before signing: filled with what is on the page now, not signed.
//         A form post, so no name or address ends up in a web address.
//   GET   once paid: the copy they signed, with MioDio's signature once it is there.
// The code in the address is the key, as on the page itself.
import { getLocale } from "next-intl/server";
import { pdfAnswer, textPdf } from "@/lib/agreements/text-pdf";
import { underLimit } from "@/lib/capture/rate-limit";
import { sessionAgreement } from "@/lib/session-orders/agreement";
import { boxesFor, readDetails } from "@/lib/session-orders/details";
import { orderNumber } from "@/lib/session-orders/order";
import { signedSessionPdf } from "@/lib/session-orders/sign";
import { orderByCode, sessionLines, sessionMinutes, sessionOrderStore } from "@/lib/session-orders/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { clientIpFrom } from "@/lib/supabase/client-ip";

const no = (status: number, text: string) => new Response(text, { status, headers: { "Cache-Control": "no-store" } });

async function enter(request: Request, params: Promise<{ code: string }>) {
  const db = createAdminClient();
  if (!(await underLimit(db, "session_page", clientIpFrom(request.headers)))) return { refused: no(429, "Please wait a while and try again.") };
  const order = await orderByCode(db, (await params).code);
  return order ? { db, order } : { refused: no(404, "Not found") };
}

export async function POST(request: Request, { params }: RouteContext<"/strategy-session/[code]/documents">) {
  const on = await enter(request, params);
  if (on.refused) return on.refused;
  const { db, order } = on;
  const details = readDetails(order, Object.fromEntries(await request.formData()));
  const [all, minutes, language] = await Promise.all([sessionLines(db), sessionMinutes(db), getLocale()]);
  if (order.status !== "open" || !all || !details) return no(400, "Please go back and fill in every field first.");
  const lines = all[details.place];
  const number = orderNumber(order);
  const { title, body } = sessionAgreement({
    ...details, number, minutes: minutes[details.place], lines, boxes: boxesFor(order, lines, details.method, language), at: new Date().toISOString(),
  });
  return pdfAnswer(await textPdf(title, body), `${number}.pdf`);
}

export async function GET(request: Request, { params }: RouteContext<"/strategy-session/[code]/documents">) {
  const on = await enter(request, params);
  if (on.refused) return on.refused;
  const { db, order } = on;
  if (!order.paid_at || !order.agreement || !order.terms || !order.business) return no(404, "Not found");
  const png = order.countersignature_id ? await sessionOrderStore(db).signaturePng(order.countersignature_id) : null;
  return pdfAnswer(await signedSessionPdf(order, png), `${orderNumber(order)}-signed.pdf`);
}
