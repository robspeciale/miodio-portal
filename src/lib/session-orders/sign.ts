// MioDio's signature on a paid Strategy Session, and the signed copy by email
// to both sides (the legal expert's answers A1 and A7):
//   * by itself, only while Rob's written authorization stands and the switch
//     is on (the database decides: session_order_countersign);
//   * otherwise the team is told, and someone presses "Sign for MioDio" on the
//     Orders page (orders/actions.ts).
// A copy that could not be made or sent is tried again every 5 minutes
// (api/jobs/release-holds), and the team is told once.
// Tests: tests/session-orders.test.ts.
import "server-only";
import { buildSignedPdf } from "../agreements/pdf";
import { COUNTERSIGNER, dayInNewYork, DISCLOSURE_VERSION, longDate } from "../agreements/proposal-docs";
import { errorCode, type BillingDeps } from "../billing/deps";
import { CONTACT_EMAIL } from "../email/templates/layout";
import { signedCopyEmail } from "./emails";
import { orderNumber, type SessionOrder } from "./order";
import type { SessionOrderStore } from "./store";

// The signed agreement as a PDF. Without MioDio's signature it shows theirs only.
export async function signedSessionPdf(order: SessionOrder, signaturePng: string | null): Promise<Uint8Array> {
  const s = order.terms!, who = order.business!;
  return buildSignedPdf({
    contractId: order.id, title: s.title, body: order.agreement!, sha256: s.sha256, clientCompany: who.company,
    signature: { typedName: s.signature, method: "typed", drawnPng: null, signedAt: s.at, email: order.email, consentVersion: DISCLOSURE_VERSION },
    events: [
      { event: "signed", at: s.at, who: order.email, ip: s.ip, ipSource: s.ip ? "edge" : null, userAgent: s.device },
      ...(order.countersigned_at ? [{ event: "countersigned", at: order.countersigned_at, who: null, ip: null, ipSource: null, userAgent: null }] : []),
    ],
    ...(order.countersigned_at && {
      countersign: { png: signaturePng, name: COUNTERSIGNER.name, title: COUNTERSIGNER.title, date: longDate(dayInNewYork(order.countersigned_at)) },
    }),
    proposal: {
      number: orderNumber(order), title: `Strategy Session, ${order.place}`,
      signer: { name: order.name ?? s.signature, title: who.title, email: order.email },
      client: { name: who.company, entity: who.entity }, totalCents: s.totalCents,
      confirmations: s.boxes, boxesCoverAll: true, documents: s.documents,
    },
  });
}

// tell: the first time only, so the team gets one alert. Never throws: a paid
// session stays booked whatever happens here.
export async function signSession(deps: Pick<BillingDeps, "email" | "alert" | "now"> & { sessionOrders?: SessionOrderStore }, orderId: string, tell = false): Promise<boolean> {
  const orders = deps.sessionOrders;
  let orgId: string | null = null;
  try {
    let order = orders ? await orders.byId(orderId) : null;
    if (!orders || !order?.agreement || !order.terms || !order.business || order.agreement_sent_at) return false;
    orgId = order.org_id;
    if (!(await orders.countersign(orderId))) {
      if (tell) deps.alert({ type: "sessionToSign", orgId });
      return false;
    }
    order = (await orders.byId(orderId))!;
    const png = order.countersignature_id ? await orders.signaturePng(order.countersignature_id) : null;
    const pdf = Buffer.from(await signedSessionPdf(order, png)).toString("base64");
    for (const to of [order.email!, CONTACT_EMAIL]) {
      const sent = await deps.email(signedCopyEmail(order, to, order.terms!.title, pdf));
      if ((sent as { status?: string } | undefined)?.status === "failed") throw new Error("email");
    }
    await orders.update(orderId, ["paid", "booked"], { agreement_sent_at: deps.now().toISOString() });
    return true;
  } catch (error) {
    console.error("signing a session failed", errorCode(error));
    if (tell) deps.alert({ type: "signedCopyFailed", orgId });
    return false;
  }
}

// Part of the 5-minute job.
export async function finishUnsent(deps: BillingDeps): Promise<number> {
  let done = 0;
  for (const order of (await deps.sessionOrders?.unsent()) ?? []) if (await signSession(deps, order.id)) done++;
  return done;
}
