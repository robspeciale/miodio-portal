// One quote (/team/quotes/<id>): the quote builder.
// Layout (option D, Rob 2026-12-14): one page of numbered sections (client
// and signer, pricing, what the client reads, payment and terms), a section
// list on the left and a status panel on the right that always says what is
// left and what to press next. A live preview of the client's page opens on
// demand (ProposalWorkspace), and Issue shows that page one last time first
// (IssueCheck). The details fields sit in different sections but all belong
// to one form (id "quote-details", joined with the form="" attribute), so
// saving works exactly as before.
//   * While it is a draft (or an AI draft): edit title, scope, deposit
//     share, agreement and valid-until date; add lines from the offer
//     catalog; price quoted lines (AI Fibers, custom software).
//   * Proposal details for the one-link sign-and-pay page: purpose,
//     deliverables, timeline, who signs, pay in full, test.
//   * Status steps: approve and issue (admins and superadmins), reopen,
//     withdraw. Issuing sends the quote and makes its one link, which the
//     team can copy here afterwards. The database refuses approval while a quoted line has no
//     price, and refuses every step to people without the right key.
//   * Once accepted: the agreement, its signing record, the signed PDF, and
//     buttons to rebuild an unsigned agreement or finish the signing steps.
// Buttons are only hidden for people who cannot use them; the database
// checks every action again.
import { currentPriceCents } from "@/lib/billing/founding";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getContract, getQuote, listActiveTemplateKeys, listCatalog } from "@/lib/agreements/queries";
import { readNotices } from "@/lib/agreements/notices";
import { addLine, finishSigning, issueQuote, moveQuote, rebuildContract, removeLine, saveLine, saveQuote } from "@/lib/agreements/team-actions";
import { proposalLabel } from "@/lib/agreements/proposal-link";
import { ndaMissing } from "@/lib/agreements/proposal-docs";
import { adminLinkReader, openProposalLink } from "@/lib/agreements/proposal-issue";
import type { OrderLife } from "@/lib/orders/life";
import { OrderSteps } from "@/components/agreements/order-steps";
import { createAdminClient } from "@/lib/supabase/admin";
import { CopyLink } from "@/components/agreements/copy-link";
import { ProposalSend, type ProposalBalance } from "@/components/agreements/proposal-send";
import { formatCents } from "@/lib/agreements/merge";
import { Empty, Field, PageHeader, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { EventTrail, LinesTable, StatusPill } from "@/components/agreements/parts";
import { AgreementNotices } from "@/components/agreements/notices";
import { DateField } from "@/components/ui/date-field";
import { PreviewToggle, ProposalWorkspace } from "@/components/agreements/proposal-workspace";
import { IssueCheck } from "@/components/agreements/issue-check";
import type { PreviewData } from "@/components/agreements/proposal-preview";
import { QuoteBots } from "@/components/bots/quote-bots";
import { clientChatAt, listQuoteBots, listStandardBots } from "@/lib/bots/queries";
import { STARTER_MAX, mccPlan } from "@/lib/bots/rules";

// Cents as a plain amount for a price box ("1250.00"), or "" when empty.
const dollars = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));

export default async function QuoteBuilderPage({ params, searchParams }: PageProps<"/team/quotes/[id]">) {
  const { id } = await params;
  const { supabase } = await guardPage(`/team/quotes/${id}`);
  const notices = readNotices(await searchParams);
  const t = await getTranslations("agreements.team");
  const format = await getFormatter();
  const found = await getQuote(id);
  if (!found) {
    return <Panel><Empty>{t("notFound")}</Empty> <Link href="/team/quotes" className="text-sm text-blue hover:underline">{t("backToQuotes")}</Link></Panel>;
  }
  const { quote, contracts } = found;
  const lines = quote.quote_items ?? [];
  const [mayDraft, mayApprove, catalog, templates, bots, standardBots, chatAt] = await Promise.all([
    can("quotes.draft", quote.org_id), can("quotes.approve_send", quote.org_id), listCatalog(), listActiveTemplateKeys(),
    listQuoteBots(quote.id), listStandardBots(true), clientChatAt(quote.org_id),
  ]);
  // MCC quotes get a bot list (Starter: at most 5). Its approved bots fill
  // the Deliverables text, so that box is read-only while there are bots.
  const plan = mccPlan(lines.map((l) => l.offers?.key));
  const botsFill = bots.length > 0;
  const editable = mayDraft && (quote.status === "ai_draft" || quote.status === "draft");
  const unpriced = lines.filter((l) => l.unit_price_cents === null).length;
  const live = contracts.find((c) => c.status !== "void");
  const liveDetail = live ? await getContract(live.id) : null;
  // The proposal's link, once issued (opened on the server for the team).
  // It stays shown after signing ("accepted"): the client pays the balance on
  // the same link, so the team may need to send it again.
  const linkShown = (quote.status === "sent" || quote.status === "accepted") && mayApprove;
  const link = linkShown ? await openProposalLink(adminLinkReader(createAdminClient()), quote.id) : null;
  // The work on it (start, ready notice, hand over), once it is signed.
  const life = linkShown && quote.status === "accepted" && !!quote.sent_at
    ? (await supabase.rpc("order_team_state", { p_quote: quote.id })).data as OrderLife | null : null;
  const mayRefund = life ? await can("refunds.issue", quote.org_id) : false;
  // After signing: what is left to pay, for the payment request form.
  const balance = linkShown && quote.status === "accepted"
    ? ((await supabase.rpc("proposal_balance", { p_quote: quote.id })).data as ProposalBalance[] | null)?.[0] ?? null
    : null;
  // What issuing needs: who signs, and every blank of the NDA (step 3).
  const signerReady = Boolean(quote.signer_name && quote.signer_email && quote.client_legal_name)
    && ndaMissing({ signerTitle: quote.signer_title, clientEntity: quote.client_entity, clientAddress: quote.client_address, purpose: quote.purpose }).length === 0;
  // MioDio's adopted countersignature (a real proposal needs one to be issued).
  const { data: counter } = await createAdminClient().rpc("countersignature_in_use");

  // A status step button (one small form each).
  const step = (move: "approve" | "reopen" | "void", label: string, look = buttonSecondary) => (
    <form action={moveQuote}>
      <input type="hidden" name="quote" value={quote.id} />
      <input type="hidden" name="move" value={move} />
      <button type="submit" className={look}>{label}</button>
    </form>
  );
  const tl = await getTranslations("agreements.team.layout");

  // ---- What is done and what is left (the checklist and the section dots) ----
  const has = (v: string | null | undefined) => Boolean(v?.trim());
  const signerDone = has(quote.signer_name) && has(quote.signer_email) && has(quote.signer_title)
    && has(quote.client_legal_name) && has(quote.client_entity) && has(quote.client_address);
  const pricingDone = lines.length > 0 && unpriced === 0;
  const contentDone = has(quote.purpose);
  const agreementDone = has(quote.contract_template_key);
  const countersignDone = Boolean(counter) || quote.is_test;
  // Bots: at least one, none waiting for approval, and within Starter's 5.
  const botsDone = bots.length > 0 && bots.every((b) => b.approved) && (plan !== "starter" || bots.length <= STARTER_MAX);
  const checks = [
    { key: "signer", done: signerDone, href: "#signer" },
    { key: "pricing", done: pricingDone, href: "#pricing" },
    { key: "content", done: contentDone, href: "#content" },
    ...(plan || botsFill ? [{ key: "bots", done: botsDone, href: "#bots" }] : []),
    { key: "agreement", done: agreementDone, href: "#terms" },
    ...(quote.is_test ? [] : [{ key: "countersign", done: countersignDone, href: "/team/quotes/countersignature" }]),
  ];
  const left = checks.filter((c) => !c.done).length;
  const before = quote.status === "ai_draft" || quote.status === "draft" || quote.status === "approved";
  const agreementTitle = templates.find((tpl) => tpl.key === quote.contract_template_key)?.title ?? quote.contract_template_key;

  // ---- Where it stands: draft, approved, issued, signed ----
  const track = ["draft", "approved", "sent", "accepted"] as const;
  const STEP: Record<string, number> = { ai_draft: 0, draft: 0, approved: 1, sent: 2, accepted: 3 };
  const at = STEP[quote.status] ?? -1; // -1: withdrawn, declined, expired
  const stopped = at === -1;

  // ---- The client's page, for the preview (the saved values; the workspace follows typing) ----
  const preview: PreviewData = {
    number: proposalLabel(quote.proposal_number),
    title: quote.title,
    preparedFor: quote.client_legal_name ?? null,
    validUntil: quote.valid_until ?? null,
    isTest: quote.is_test,
    purpose: quote.purpose ?? null,
    scope: quote.scope ?? null,
    deliverables: quote.deliverables ?? null,
    notIncluded: quote.not_included ?? null,
    timeline: quote.timeline ?? null,
    lines: lines.map((l) => ({
      id: l.id, name: l.offers?.name ?? "", quantity: l.quantity, unitCents: l.unit_price_cents, items: l.price_items,
      description: l.description && l.description !== l.offers?.name ? l.description : null,
    })),
    totalCents: Number(quote.total_cents),
    depositPercent: quote.deposit_percent,
    allowPayInFull: quote.allow_pay_in_full,
  };

  // ---- Small pieces used below ----
  const F = "quote-details"; // the details form's id
  const save = editable && (
    <div className="mt-4 flex justify-end"><button type="submit" form={F} className={buttonPrimary}>{t("saveQuote")}</button></div>
  );
  // A numbered section title, like "2  Pricing".
  const numbered = (n: number, label: string) => (
    <span className="flex items-center gap-2.5">
      <span className="grid size-6 place-items-center rounded-md border border-blue/30 bg-blue/10 font-mono text-xs text-ice">{n}</span>
      {label}
    </span>
  );
  const donePill = (done: boolean, todo: string) => done ? <Pill tone="mint">{tl("done")}</Pill> : <Pill tone="amber">{todo}</Pill>;
  const seeIt = <PreviewToggle command="open" label={tl("seeOnPage")} className="ml-auto text-sm font-medium text-blue hover:underline" />;

  // The next step's button: approve while a draft, issue once approved.
  const nextStep = (block: boolean) => (
    <>
      {(quote.status === "ai_draft" || quote.status === "draft") && mayApprove && step("approve", t("approve"), `${buttonPrimary}${block ? " w-full" : ""}`)}
      {quote.status === "approved" && mayApprove && (
        <IssueCheck data={preview} signerEmail={quote.signer_email ?? ""} agreement={agreementTitle} disabled={!signerReady || !countersignDone}
          buttonClass={`${buttonPrimary}${block ? " w-full" : ""} disabled:opacity-50`}>
          <form action={issueQuote}>
            <input type="hidden" name="quote" value={quote.id} />
            <button type="submit" className={`${buttonPrimary} w-full`}>{tl("issueSend")}</button>
          </form>
        </IssueCheck>
      )}
    </>
  );

  // ---- The section list (left) ----
  const tocItems = [
    { id: "signer", label: tl("secSigner"), done: signerDone },
    { id: "pricing", label: tl("secPricing"), done: pricingDone },
    { id: "content", label: tl("secContent"), done: contentDone },
    { id: "terms", label: tl("secTerms"), done: agreementDone },
    ...(liveDetail ? [{ id: "agreement", label: t("agreement"), done: liveDetail.contract.status === "signed" }] : []),
    { id: "history", label: tl("secHistory"), done: null },
  ];
  const toc = (
    <ul className="flex flex-col gap-0.5 text-sm">
      {tocItems.map((i) => (
        <li key={i.id}>
          <a href={`#${i.id}`} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-ink-2 hover:bg-surface-2 hover:text-ink">
            <span aria-hidden="true" className={`size-2 rounded-full ${i.done === null ? "border border-hair" : i.done ? "bg-mint" : "bg-amber"}`} />
            {i.label}
          </a>
        </li>
      ))}
    </ul>
  );

  // ---- The status track (big in the side panel, small in the top bar) ----
  const trackBig = (
    <ol className="flex flex-col gap-3">
      {track.map((s, i) => (
        <li key={s} className={`flex items-center gap-3 text-sm ${i === at ? "font-medium text-ink" : i < at ? "text-ink-2" : "text-ink-3"}`}>
          <span aria-hidden="true" className={`size-3 rounded-full border ${i === at ? "border-blue bg-blue" : i < at ? "border-mint bg-mint" : "border-hair"}`} />
          {tl(`track.${s}`)}
          {i === at && <span className="ml-auto text-xs text-ink-3">{tl("now")}</span>}
        </li>
      ))}
    </ol>
  );
  const trackSmall = (
    <ol className="flex flex-wrap items-center gap-1.5">
      {track.map((s, i) => (
        <li key={s} className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${i === at ? "border-blue bg-blue text-white" : i < at ? "border-mint/30 bg-mint/10 text-mint" : "border-hair text-ink-3"}`}>{tl(`track.${s}`)}</li>
      ))}
    </ol>
  );

  // ---- The checklist ----
  const checklist = (
    <ul className="flex flex-col gap-1">
      {checks.map((c) => (
        <li key={c.key}>
          <a href={c.href} className="flex items-center gap-2.5 rounded-lg py-1.5 text-sm hover:text-ink">
            <span aria-hidden="true" className={`grid size-5 place-items-center rounded-full text-[11px] ${c.done ? "bg-mint/15 text-mint" : "bg-amber/15 text-amber"}`}>{c.done ? "✓" : "!"}</span>
            <span className={c.done ? "text-ink-2" : "text-ink"}>{tl(`check.${c.key}`)}</span>
            {!c.done && <span className="ml-auto text-xs text-blue">{tl(c.key === "countersign" ? "adopt" : "fix")}</span>}
          </a>
        </li>
      ))}
    </ul>
  );

  // ---- The side panel (right) ----
  const side = (
    <>
      <Panel title={tl("whereItStands")}>
        {stopped ? <StatusPill status={quote.status} /> : trackBig}
      </Panel>
      {before && (
        <Panel title={tl("beforeIssue")} pill={<span className="ml-auto text-xs text-ink-3">{tl("leftCount", { count: left })}</span>}>
          {checklist}
          <div className="mt-4 flex flex-col gap-2">
            {nextStep(true)}
            <PreviewToggle command="open" label={tl("preview")} className={`${buttonSecondary} w-full`} />
            {quote.status === "approved" && mayDraft && step("reopen", t("reopen"), `${buttonSecondary} w-full`)}
          </div>
          {!mayApprove && (quote.status === "draft" || quote.status === "ai_draft") && <p className="mt-3 text-sm text-ink-3">{t("adminApproves")}</p>}
        </Panel>
      )}
      {/* The proposal link, once issued (and still after signing: the balance is paid on it). */}
      {linkShown && (
        <Panel title={t("proposalLink")}>
          {link ? <CopyLink url={link} copyLabel={t("copy")} copiedLabel={t("copied")} /> : <p className="text-sm text-ink-3">{t("linkHidden")}</p>}
          <p className="mt-2 text-xs text-ink-3">{t("linkHint")}</p>
          {/* Email the proposal (issued) or send a payment request (signed). */}
          {link && <ProposalSend quoteId={quote.id} status={quote.status} signerEmail={quote.signer_email} balance={balance} />}
        </Panel>
      )}
      {/* Withdraw stays apart from the main buttons, so it isn't pressed by mistake. */}
      <div className="flex flex-wrap gap-2 px-1">
        {(quote.status === "ai_draft" || quote.status === "draft") && mayDraft && step("void", t("void"), buttonDanger)}
        {(quote.status === "approved" || quote.status === "sent") && mayApprove && step("void", t("void"), buttonDanger)}
      </div>
    </>
  );

  // ---- The slim top bar while the preview is open ----
  const strip = (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-hair bg-surface px-4 py-3">
      {stopped ? <StatusPill status={quote.status} /> : trackSmall}
      <span className="ml-auto" />
      {before && left > 0 && <span className="text-sm font-medium text-amber">{tl("leftCount", { count: left })}</span>}
      <PreviewToggle command="close" label={tl("closePreview")} className={buttonSecondary} />
      {nextStep(false)}
    </div>
  );

  // ---- The sections (middle) ----
  const main = (
    <>
      {/* The details form. Its fields are spread over the sections below and join it with form="quote-details". */}
      <form id={F} action={saveQuote} className="hidden"><input type="hidden" name="quote" value={quote.id} /></form>

      {/* 1. Client and signer (these fill the NDA and the agreement). */}
      <Panel id="signer" title={numbered(1, tl("secSigner"))} pill={<span className="ml-auto">{donePill(signerDone, tl("missing"))}</span>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("signerName")}><input form={F} name="signer_name" maxLength={200} defaultValue={quote.signer_name ?? ""} disabled={!editable} className={input} /></Field>
          <Field label={t("signerEmail")}><input form={F} name="signer_email" type="email" maxLength={320} defaultValue={quote.signer_email ?? ""} disabled={!editable} className={input} /></Field>
          <Field label={t("signerTitle")}><input form={F} name="signer_title" maxLength={200} defaultValue={quote.signer_title ?? ""} disabled={!editable} className={input} /></Field>
          <Field label={t("clientLegalName")}><input form={F} name="client_legal_name" maxLength={300} defaultValue={quote.client_legal_name ?? ""} disabled={!editable} className={input} /></Field>
          <Field label={t("clientEntity")}><input form={F} name="client_entity" maxLength={200} placeholder={t("clientEntityHint")} defaultValue={quote.client_entity ?? ""} disabled={!editable} className={input} /></Field>
          <Field label={t("clientAddress")}>
            <textarea form={F} name="client_address" rows={2} maxLength={1000} defaultValue={quote.client_address ?? ""} disabled={!editable} className={`${input} resize-y`} />
          </Field>
        </div>
        <p className="mt-2 text-xs text-ink-3">{tl("signerHint")}</p>
        {save}
      </Panel>

      {/* 2. Pricing: the lines (each line has its own small form). */}
      <Panel id="pricing" title={numbered(2, tl("secPricing"))} pill={seeIt}>
        {lines.length === 0 ? <Empty>{t("noLines")}</Empty> : editable ? (
          <ul className="flex flex-col divide-y divide-hair">
            {lines.map((l) => (
              <li key={l.id} className="flex flex-col gap-2 py-3">
                <p className="text-sm font-medium">
                  {l.offers?.name}{" "}
                  <span className="text-xs text-ink-3">{t(`pricing.${l.pricing}`)}</span>
                </p>
                <form action={saveLine} className="grid gap-2 sm:grid-cols-[80px_140px_minmax(0,1fr)_auto]">
                  <input type="hidden" name="quote" value={quote.id} />
                  <input type="hidden" name="line" value={l.id} />
                  <Field label={t("quantity")}><input name="quantity" type="number" min={1} max={1000} defaultValue={l.quantity} className={input} /></Field>
                  <Field label={t("unitPrice")}>
                    <input name="price" inputMode="decimal" defaultValue={dollars(l.unit_price_cents)}
                      placeholder={t("pricePlaceholder")} className={`${input} ${l.unit_price_cents === null ? "border-amber" : ""}`} />
                  </Field>
                  <Field label={t("lineNote")}><input name="description" maxLength={2000} defaultValue={l.description ?? ""} className={input} /></Field>
                  <button type="submit" className={`${buttonSecondary} self-end`}>{t("saveLine")}</button>
                </form>
                <form action={removeLine}>
                  <input type="hidden" name="quote" value={quote.id} />
                  <input type="hidden" name="line" value={l.id} />
                  <button type="submit" className="text-xs text-red hover:underline">{t("removeLine")}</button>
                </form>
              </li>
            ))}
          </ul>
        ) : (
          <LinesTable lines={lines} totalCents={Number(quote.total_cents)} depositPercent={quote.deposit_percent} />
        )}
        {editable && lines.length > 0 && (
          <p className="mt-2 flex justify-end gap-6 border-t border-hair pt-3 text-sm">
            <span className="text-ink-2">{tl("totalSoFar")}</span><span className="font-mono font-semibold">{formatCents(Number(quote.total_cents))}</span>
          </p>
        )}
        {editable && unpriced > 0 && <p className="mt-3 text-sm text-amber">{t("unpriced", { count: unpriced })}</p>}
        {editable && (
          <details className="mt-4 border-t border-hair pt-4">
            <summary className="cursor-pointer text-sm font-medium text-blue">{tl("addLine")}</summary>
            <form action={addLine} className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_80px_140px]">
              <input type="hidden" name="quote" value={quote.id} />
              <Field label={t("offer")}>
                <select name="offer" required className={input}>
                  {catalog.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} · {o.pricing === "quoted" ? t("pricing.quoted") : formatCents(currentPriceCents(o) ?? 0)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("quantity")}><input name="quantity" type="number" min={1} max={1000} defaultValue={1} className={input} /></Field>
              <Field label={t("unitPrice")}><input name="price" inputMode="decimal" placeholder={t("catalogPrice")} className={input} /></Field>
              <Field label={t("lineNote")} className="sm:col-span-2"><input name="description" maxLength={2000} className={input} /></Field>
              <button type="submit" className={`${buttonPrimary} self-end`}>{t("addLine")}</button>
            </form>
          </details>
        )}
      </Panel>

      {/* 3. What the client reads, in the order the client's page shows it. */}
      <Panel id="content" title={numbered(3, tl("secContent"))} pill={<>{seeIt}{donePill(contentDone, tl("purposeMissing"))}</>}>
        <div className="flex flex-col gap-3">
          <Field label={t("quoteTitle")}><input form={F} name="title" required maxLength={200} defaultValue={quote.title} disabled={!editable} className={input} /></Field>
          <Field label={t("purpose")}>
            <textarea form={F} name="purpose" rows={2} maxLength={2000} defaultValue={quote.purpose ?? ""} disabled={!editable} className={`${input} resize-y`} />
          </Field>
          <Field label={tl("scope")}>
            <textarea form={F} name="scope" rows={5} maxLength={20000} defaultValue={quote.scope ?? ""} disabled={!editable} className={`${input} resize-y`} />
          </Field>
          {(plan || botsFill) && <QuoteBots quoteId={quote.id} plan={plan} bots={bots} standard={standardBots} editable={editable} chatAt={chatAt} />}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("deliverables")}>
              {/* With bots, this text is written from them (read-only here; saving skips it). */}
              <textarea form={F} name="deliverables" rows={5} maxLength={20000} placeholder={tl("deliverablesHint")} defaultValue={quote.deliverables ?? ""}
                disabled={!editable} readOnly={botsFill} className={`${input} resize-y ${botsFill ? "opacity-70" : ""}`} />
              {botsFill && <span className="text-xs text-ink-3">{tl("bots.deliverablesFromBots")}</span>}
            </Field>
            <Field label={t("notIncluded")}>
              <textarea form={F} name="not_included" rows={5} maxLength={20000} defaultValue={quote.not_included ?? ""} disabled={!editable} className={`${input} resize-y`} />
            </Field>
            <Field label={t("timeline")} className="sm:col-span-2">
              <textarea form={F} name="timeline" rows={5} maxLength={20000} defaultValue={quote.timeline ?? ""} disabled={!editable} className={`${input} resize-y`} />
            </Field>
          </div>
        </div>
        {save}
      </Panel>

      {/* 4. Payment and terms. */}
      <Panel id="terms" title={numbered(4, tl("secTerms"))}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("depositPercent")}>
            <input form={F} name="deposit" type="number" min={1} max={100} defaultValue={quote.deposit_percent} disabled={!editable} className={input} />
          </Field>
          <Field label={t("validUntil")}>
            <DateField form={F} name="valid_until" defaultValue={quote.valid_until ?? ""} disabled={!editable} className={input} />
          </Field>
          <Field label={t("agreementTemplate")} className="sm:col-span-2">
            <select form={F} name="template" defaultValue={quote.contract_template_key} disabled={!editable} className={input}>
              {templates.map((tpl) => <option key={tpl.key} value={tpl.key}>{tpl.title}</option>)}
              {!templates.some((tpl) => tpl.key === quote.contract_template_key) && (
                <option value={quote.contract_template_key}>{quote.contract_template_key}</option>
              )}
            </select>
          </Field>
        </div>
        <div className="mt-3 flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input form={F} type="checkbox" name="allow_pay_in_full" defaultChecked={quote.allow_pay_in_full} disabled={!editable} />
            {t("allowPayInFull")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input form={F} type="checkbox" name="is_test" defaultChecked={quote.is_test} disabled={!editable} />
            {t("isTest")}
          </label>
        </div>
        {save}
      </Panel>

      {/* The agreement, once accepted. */}
      {liveDetail && (
        <Panel id="agreement" title={t("agreement")} pill={<StatusPill status={liveDetail.contract.status} />}>
          <details>
            <summary className="cursor-pointer text-sm text-blue">{t("showText")}</summary>
            <pre className="mt-3 max-h-[480px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-2 p-3 font-sans text-sm">{liveDetail.contract.body}</pre>
          </details>
          <p className="mt-3 break-all font-mono text-xs text-ink-3">SHA-256 {liveDetail.contract.sha256}</p>
          <p className="mt-1 text-xs text-ink-3">
            {t("templateUsed", { key: liveDetail.contract.template_key, version: liveDetail.contract.template_version })}
          </p>
          <div className="mt-4"><EventTrail events={liveDetail.events} /></div>
          <div className="mt-4 flex flex-wrap gap-2">
            {liveDetail.contract.signed_pdf_file_id && (
              <a href={`/team/contracts/${liveDetail.contract.id}/pdf`} className={buttonSecondary}>{t("downloadPdf")}</a>
            )}
            {/* "Finish signing steps" re-runs the steps after signing (PDF, emails, and for a
                portal agreement the deposit invoice) when one did not finish. A one-link
                proposal's deposit is paid on its link, so once its PDF exists nothing is
                left for the button to do: it is hidden then (src/lib/agreements/after-sign.ts). */}
            {mayApprove && liveDetail.contract.status === "signed"
              // An online order waiting for MioDio's signature is signed on the Orders page.
              && !(quote.confirmations?.length && !quote.countersigned_at)
              && !(liveDetail.contract.template_key === "miodio_proposal" && liveDetail.contract.signed_pdf_file_id) && (
              <form action={finishSigning}>
                <input type="hidden" name="quote" value={quote.id} />
                <input type="hidden" name="contract" value={liveDetail.contract.id} />
                <button type="submit" className={buttonSecondary}>{t("finishSigning")}</button>
              </form>
            )}
            {mayApprove && liveDetail.contract.status === "awaiting_signature" && (
              <form action={rebuildContract}>
                <input type="hidden" name="quote" value={quote.id} />
                <button type="submit" className={buttonSecondary}>{t("rebuild")}</button>
              </form>
            )}
          </div>
        </Panel>
      )}
      {!live && quote.status === "accepted" && mayApprove && (
        <Panel>
          <form action={rebuildContract}>
            <input type="hidden" name="quote" value={quote.id} />
            <button type="submit" className={buttonPrimary}>{t("buildAgreement")}</button>
          </form>
        </Panel>
      )}

      {life && liveDetail?.contract.status === "signed" && (
        <OrderSteps quoteId={quote.id} life={life} bothSigned={quote.source !== "buy_online" || !!quote.countersigned_at} mayRefund={mayRefund} />
      )}

      {/* History: when each step happened. */}
      <Panel id="history" title={tl("secHistory")}>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-ink-3">{tl("madeBy")}</dt><dd>{t(`source.${quote.source}`)}</dd>
          {quote.approved_at && <><dt className="text-ink-3">{t("approvedAt")}</dt><dd>{format.dateTime(new Date(quote.approved_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
          {quote.sent_at && <><dt className="text-ink-3">{t("issuedAt")}</dt><dd>{format.dateTime(new Date(quote.sent_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
          {quote.accepted_at && <><dt className="text-ink-3">{t("acceptedAt")}</dt><dd>{format.dateTime(new Date(quote.accepted_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
        </dl>
      </Panel>
      <Link href="/team/quotes" className="text-sm text-blue hover:underline">{t("backToQuotes")}</Link>
    </>
  );

  return (
    <>
      <PageHeader
        eyebrow={`${t("proposal", { number: proposalLabel(quote.proposal_number) })} · ${quote.organizations?.name ?? t("eyebrow")}`}
        title={quote.title}
        summary={t("quoteSummary", { total: formatCents(Number(quote.total_cents)), source: t(`source.${quote.source}`) })}
        right={(
          <span className="flex items-center gap-2">
            {quote.is_test && <Pill tone="amber">{t("testPill")}</Pill>}
            <StatusPill status={quote.status} />
            <PreviewToggle label={tl("preview")} className={buttonSecondary} />
            <kbd className="hidden rounded border border-hair px-1.5 py-0.5 font-mono text-[10px] text-ink-3 sm:inline">P</kbd>
          </span>
        )}
      />
      <AgreementNotices {...notices} />
      <ProposalWorkspace formId={F} data={preview} toc={toc} main={main} side={side} strip={strip} />
    </>
  );
}
