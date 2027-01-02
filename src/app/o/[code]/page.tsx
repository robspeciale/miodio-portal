// The proposal link page (/o/<link code>): the one link a client gets to
// review, sign and pay a proposal (sign-and-pay flow, step 2 so far).
// Public on purpose: the client may have no account. The emailed code
// proves the visitor reads the signer's mailbox before anything is shown.
// What it shows (decided in src/lib/agreements/proposal-server.ts):
//   * an unknown, withdrawn or expired link: "not available";
//   * no session in this browser: the code form (CodeForms);
//   * an open session: the proposal, then "Before you sign", the NDA, the
//     Terms box and the signature (step 3); once signed, the pay card
//     (step 5). Stripe sends the client back here with ?paid=<Checkout id>.
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { loadProposalPage } from "@/lib/agreements/proposal-server";
import { proposalLabel } from "@/lib/agreements/proposal-link";
import { AuthShell } from "@/components/auth/auth-shell";
import { Card } from "@/components/client/parts";
import { LinesTable } from "@/components/agreements/parts";
import { Logo } from "@/components/logo";
import { CodeForms } from "./code-forms";
import { SignSection } from "./sign-section";
import { PaySection } from "./pay-section";
import { foundingNote } from "@/lib/billing/founding";
import { ScrollTop } from "./scroll-top";
import { OrderLifeCard } from "./order-life";
import { loadOrderLife } from "@/lib/orders/life";
import { factsOf, loadPayView } from "@/lib/agreements/proposal-server";
import { listSections } from "@/lib/agreements/list-sections";
import { BANK_NOTICE, BINDING_NOTE } from "@/lib/legal/words";
import { LegalText } from "@/components/agreements/legal-text";
import { CONTACT_EMAIL } from "@/lib/email/templates/layout";
import {
  CONSENT_STATEMENT, NDA_VERSION, TERMS_PATH, TERMS_VERSION, acceptanceText, dayInNewYork, disclosureSections, fillNda, longDate, todayInNewYork,
} from "@/lib/agreements/proposal-docs";

export default async function ProposalLinkPage({ params, searchParams }: PageProps<"/o/[code]">) {
  const { code } = await params;
  const { paid, pay: payParam } = await searchParams;
  // ?pay=ach or ?pay=card: the way to pay the client clicked in an email.
  const preferred = payParam === "ach" || payParam === "card" ? payParam : undefined;
  const t = await getTranslations("proposal");
  const format = await getFormatter();
  const page = await loadProposalPage(code);

  if (page.state === "unavailable") {
    return <AuthShell eyebrow={t("eyebrow")} title={t("unavailableTitle")} subtitle={t("unavailable")}>{null}</AuthShell>;
  }

  if (page.state === "code") {
    return (
      <AuthShell eyebrow={t("eyebrow")} title={t("codeTitle", { number: proposalLabel(page.proposalNumber) })}
        subtitle={t("codeIntro", { email: page.maskedEmail })}>
        <CodeForms link={code} pay={preferred} />
      </AuthShell>
    );
  }

  // The proposal, then signing (or, once signed, what comes next).
  const q = page.quote;
  const pay = page.signed ? await loadPayView(code, typeof paid === "string" ? paid : undefined) : null;
  // After the payments: a payment Stripe just sent back counts.
  const life = page.signed ? await loadOrderLife(code) : null;
  // When MioDio signed: at issuing, or when it was sent (older proposals).
  // An online order is signed by MioDio after the payment (null: not yet).
  const miodioLater = !!q.confirmations?.length && !q.countersigned_at;
  const countersignedAt = q.countersigned_at ?? q.sent_at;
  const date = (d: string) => format.dateTime(new Date(`${d}T00:00:00Z`), { dateStyle: "long", timeZone: "UTC" });
  const text = (title: string, body: string | null) =>
    body ? <Card title={title}><p className="whitespace-pre-wrap text-ink-2">{body}</p></Card> : null;
  // One item per line, with headings. A single line is shown as plain text.
  const list = (title: string, body: string | null) => (body ?? "").trim().split("\n").length < 2 ? text(title, body) : (
    <Card title={title}>
      {listSections(body).map((s, i) => (
        <div key={i} className="mt-4 first:mt-0">
          {s.heading && <h3 className="mb-1.5 font-medium">{s.heading}</h3>}
          <ul className="list-disc space-y-1.5 pl-5 text-ink-2">{s.items.map((l, j) => <li key={j}>{l}</li>)}</ul>
        </div>
      ))}
    </Card>
  );
  // Before signing, what a proposal the team made leaves open is filled in, as
  // in the text they sign. A signed one shows only what is in it.
  const facts = factsOf(q);
  const spanish = (await getLocale()) === "es";
  let ndaText: string | null = null;
  try {
    ndaText = fillNda(facts, todayInNewYork());
  } catch {
    ndaText = null; // a blank is missing: issuing checks this, so it should not happen
  }

  return (
    // Phones: narrower side padding, and long words (an email address, a web
    // address in the scope) wrap instead of pushing the page wider.
    <main className="mx-auto flex min-h-dvh w-full min-w-0 max-w-3xl flex-col gap-5 px-4 py-8 [overflow-wrap:anywhere] sm:px-6 sm:py-10">
      <header className="flex items-center justify-between"><Logo /></header>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-ink-3">{t("eyebrow")} {proposalLabel(q.proposal_number)}</p>
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{q.title}</h1>
        {q.client_legal_name && <p className="text-ink-2">{t("preparedFor", { name: q.client_legal_name })}</p>}
        {q.valid_until && !page.signed && <p className="text-sm text-ink-2">{t("validUntil", { date: date(q.valid_until) })}</p>}
        {q.is_test && <p className="text-sm font-medium text-amber">{t("testNote")}</p>}
      </div>
      {page.signed && (
        <Card>
          {/* After signing, show the top of the page (the payment choices). */}
          <ScrollTop />
          <p className="text-ink-2" data-testid="signed-note">{t(life?.cancelledAt ? "customerCancelledNote" : q.cancelled_at ? "cancelledNote" : miodioLater ? "orderSignedNote" : "signedNote")}</p>
          {/* The sealed PDF is made a few seconds after both sides signed. */}
          {!miodioLater && <p className="mt-2 text-sm">
            <a href={`/o/${code}/pdf`} className="text-blue hover:underline">{t("downloadPdf")}</a>
            {" · "}
            <a href="/verify" className="text-blue hover:underline">{t("verifyLink")}</a>
          </p>}
        </Card>
      )}
      {pay && !q.cancelled_at && (
        <Card title={t("pay.title")}>
          <PaySection link={code} number={proposalLabel(q.proposal_number)} view={pay} depositPercent={q.deposit_percent} preferred={preferred} bankNote={BANK_NOTICE} />
        </Card>
      )}
      {life && <OrderLifeCard link={code} life={life} />}
      {text(t("purpose"), q.purpose)}
      {text(t("scope"), q.scope)}
      {text(t("timeline"), q.timeline)}
      {/* What they get, what they don't, and the price of each item under it. */}
      {list(t("deliverables"), page.signed ? q.deliverables : facts.deliverables)}
      {list(t("notIncluded"), page.signed ? q.not_included : facts.notIncluded)}
      <Card title={t("price")}>
        <LinesTable lines={q.quote_items ?? []} totalCents={Number(q.total_cents)} depositPercent={q.deposit_percent} />
        {/* Until it is signed: a founding price says when it ends. */}
        {!page.signed && (q.quote_items ?? []).map((l) => {
          const o = l.offers;
          const note = o && l.unit_price_cents === o.founding_price_cents
            ? foundingNote({ list_price_cents: o.list_price_cents ?? null, founding_price_cents: o.founding_price_cents ?? null }) : null;
          return note && <p key={l.id} className="mt-3 text-sm text-ink-2">{note}</p>;
        })}
        {q.allow_pay_in_full && <p className="mt-3 text-sm text-ink-2">{t("payInFull")}</p>}
      </Card>
      {!page.signed && ndaText && (
        <SignSection
          link={code}
          consented={page.consented}
          disclosure={disclosureSections(CONTACT_EMAIL)}
          consentStatement={CONSENT_STATEMENT}
          nda={<LegalText source={ndaText} />}
          termsHref={TERMS_PATH}
          termsVersion={TERMS_VERSION}
          ndaVersion={NDA_VERSION}
          acceptance={acceptanceText()}
          confirmations={facts.confirmations}
          bindingNote={facts.signNote ?? BINDING_NOTE}
          spanish={spanish}
          signerName={q.signer_name ?? ""}
          signerTitle={q.signer_title}
          today={longDate(todayInNewYork())}
          countersign={miodioLater ? null : { image: page.countersign?.image ?? null, date: longDate(countersignedAt ? dayInNewYork(countersignedAt) : todayInNewYork()) }}
        />
      )}
      {!page.signed && !ndaText && <Card><p className="text-ink-2">{t("unavailable")}</p></Card>}
    </main>
  );
}
