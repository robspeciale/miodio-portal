// One quote (/team/quotes/<id>): the quote builder.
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
import { createAdminClient } from "@/lib/supabase/admin";
import { CopyLink } from "@/components/agreements/copy-link";
import { ProposalSend, type ProposalBalance } from "@/components/agreements/proposal-send";
import { formatCents } from "@/lib/agreements/merge";
import { Empty, Field, PageHeader, Panel, Pill, buttonDanger, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { EventTrail, LinesTable, StatusPill } from "@/components/agreements/parts";
import { AgreementNotices } from "@/components/agreements/notices";
import { DateField } from "@/components/ui/date-field";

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
  const [mayDraft, mayApprove, catalog, templates] = await Promise.all([
    can("quotes.draft", quote.org_id), can("quotes.approve_send", quote.org_id), listCatalog(), listActiveTemplateKeys(),
  ]);
  const editable = mayDraft && (quote.status === "ai_draft" || quote.status === "draft");
  const unpriced = lines.filter((l) => l.unit_price_cents === null).length;
  const live = contracts.find((c) => c.status !== "void");
  const liveDetail = live ? await getContract(live.id) : null;
  // The proposal's link, once issued (opened on the server for the team).
  // It stays shown after signing ("accepted"): the client pays the balance on
  // the same link, so the team may need to send it again.
  const linkShown = (quote.status === "sent" || quote.status === "accepted") && mayApprove;
  const link = linkShown ? await openProposalLink(adminLinkReader(createAdminClient()), quote.id) : null;
  // After signing: what is left to pay, for the payment request form.
  const balance = linkShown && quote.status === "accepted"
    ? ((await supabase.rpc("proposal_balance", { p_quote: quote.id })).data as ProposalBalance[] | null)?.[0] ?? null
    : null;
  // What issuing needs: who signs, and every blank of the NDA (step 3).
  const signerReady = Boolean(quote.signer_name && quote.signer_email && quote.client_legal_name)
    && ndaMissing({ signerTitle: quote.signer_title, clientEntity: quote.client_entity, clientAddress: quote.client_address, purpose: quote.purpose }).length === 0;
  // MioDio's adopted countersignature (a real proposal needs one to be issued).
  const { data: counter } = await createAdminClient().from("countersignatures").select("adopted_at")
    .order("adopted_at", { ascending: false }).limit(1).maybeSingle();

  // A status step button (one small form each).
  const step = (move: "approve" | "reopen" | "void", label: string, look = buttonSecondary) => (
    <form action={moveQuote}>
      <input type="hidden" name="quote" value={quote.id} />
      <input type="hidden" name="move" value={move} />
      <button type="submit" className={look}>{label}</button>
    </form>
  );

  return (
    <>
      <PageHeader
        eyebrow={`${t("proposal", { number: proposalLabel(quote.proposal_number) })} · ${quote.organizations?.name ?? t("eyebrow")}`}
        title={quote.title}
        summary={t("quoteSummary", { total: formatCents(Number(quote.total_cents)), source: t(`source.${quote.source}`) })}
        right={<span className="flex items-center gap-2">{quote.is_test && <Pill tone="amber">{t("testPill")}</Pill>}<StatusPill status={quote.status} /></span>}
      />
      <AgreementNotices {...notices} />

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-5">
          {/* The lines. */}
          <Panel title={t("lines")}>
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
            {editable && unpriced > 0 && <p className="mt-3 text-sm text-amber">{t("unpriced", { count: unpriced })}</p>}

            {editable && (
              <form action={addLine} className="mt-4 grid gap-2 border-t border-hair pt-4 sm:grid-cols-[minmax(0,1fr)_80px_140px]">
                <input type="hidden" name="quote" value={quote.id} />
                <Field label={t("offer")}>
                  <select name="offer" required className={input}>
                    {catalog.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} · {o.pricing === "quoted" ? t("pricing.quoted") : formatCents(o.founding_price_cents ?? o.list_price_cents ?? 0)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t("quantity")}><input name="quantity" type="number" min={1} max={1000} defaultValue={1} className={input} /></Field>
                <Field label={t("unitPrice")}><input name="price" inputMode="decimal" placeholder={t("catalogPrice")} className={input} /></Field>
                <Field label={t("lineNote")} className="sm:col-span-2"><input name="description" maxLength={2000} className={input} /></Field>
                <button type="submit" className={`${buttonPrimary} self-end`}>{t("addLine")}</button>
              </form>
            )}
          </Panel>

          {/* The agreement, once accepted. */}
          {liveDetail && (
            <Panel title={t("agreement")} pill={<StatusPill status={liveDetail.contract.status} />}>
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
                {mayApprove && liveDetail.contract.status === "signed" && (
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
        </div>

        <div className="flex flex-col gap-5">
          {/* Status steps. */}
          <Panel title={t("steps")}>
            <div className="flex flex-wrap gap-2">
              {(quote.status === "ai_draft" || quote.status === "draft") && mayApprove && step("approve", t("approve"), buttonPrimary)}
              {quote.status === "approved" && mayApprove && (
                <form action={issueQuote}>
                  <input type="hidden" name="quote" value={quote.id} />
                  <button type="submit" className={buttonPrimary} disabled={!signerReady}>{t("issue")}</button>
                </form>
              )}
              {quote.status === "approved" && mayDraft && step("reopen", t("reopen"))}
              {(quote.status === "ai_draft" || quote.status === "draft") && mayDraft && step("void", t("void"), buttonDanger)}
              {(quote.status === "approved" || quote.status === "sent") && mayApprove && step("void", t("void"), buttonDanger)}
            </div>
            {!signerReady && quote.status !== "sent" && quote.status !== "accepted" && (
              <p className="mt-3 text-sm text-amber">{t("issueNeeds")}</p>
            )}
            {!counter && !quote.is_test && (quote.status === "draft" || quote.status === "approved" || quote.status === "ai_draft") && (
              <p className="mt-3 text-sm text-amber">
                {t("needsCountersign")}{" "}
                <Link href="/team/quotes/countersignature" className="text-blue hover:underline">{t("adoptCountersign")}</Link>
              </p>
            )}
            {!mayApprove && (quote.status === "draft" || quote.status === "ai_draft") && (
              <p className="mt-3 text-sm text-ink-3">{t("adminApproves")}</p>
            )}
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-ink-3">
              {quote.approved_at && <><dt>{t("approvedAt")}</dt><dd>{format.dateTime(new Date(quote.approved_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
              {quote.sent_at && <><dt>{t("issuedAt")}</dt><dd>{format.dateTime(new Date(quote.sent_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
              {quote.accepted_at && <><dt>{t("acceptedAt")}</dt><dd>{format.dateTime(new Date(quote.accepted_at), { dateStyle: "medium", timeStyle: "short" })}</dd></>}
            </dl>
          </Panel>

          {/* The proposal link, once issued (and still after signing). */}
          {linkShown && (
            <Panel title={t("proposalLink")}>
              {link ? <CopyLink url={link} copyLabel={t("copy")} copiedLabel={t("copied")} /> : <p className="text-sm text-ink-3">{t("linkHidden")}</p>}
              <p className="mt-2 text-xs text-ink-3">{t("linkHint")}</p>
              {link && <ProposalSend quoteId={quote.id} status={quote.status} signerEmail={quote.signer_email} balance={balance} />}
            </Panel>
          )}

          {/* The quote's details. */}
          <Panel title={t("details")}>
            <form action={saveQuote} className="flex flex-col gap-3">
              <input type="hidden" name="quote" value={quote.id} />
              <Field label={t("quoteTitle")}><input name="title" required maxLength={200} defaultValue={quote.title} disabled={!editable} className={input} /></Field>
              <Field label={t("scope")}>
                <textarea name="scope" rows={8} maxLength={20000} defaultValue={quote.scope ?? ""} disabled={!editable} className={`${input} resize-y`} />
              </Field>
              <Field label={t("depositPercent")}>
                <input name="deposit" type="number" min={1} max={100} defaultValue={quote.deposit_percent} disabled={!editable} className={input} />
              </Field>
              <Field label={t("agreementTemplate")}>
                <select name="template" defaultValue={quote.contract_template_key} disabled={!editable} className={input}>
                  {templates.map((tpl) => <option key={tpl.key} value={tpl.key}>{tpl.title}</option>)}
                  {!templates.some((tpl) => tpl.key === quote.contract_template_key) && (
                    <option value={quote.contract_template_key}>{quote.contract_template_key}</option>
                  )}
                </select>
              </Field>
              <Field label={t("validUntil")}>
                <DateField name="valid_until" defaultValue={quote.valid_until ?? ""} disabled={!editable} className={input} />
              </Field>

              {/* What the client reads on the proposal page. */}
              <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("proposalDetails")}</p>
              <Field label={t("purpose")}>
                <textarea name="purpose" rows={2} maxLength={2000} defaultValue={quote.purpose ?? ""} disabled={!editable} className={`${input} resize-y`} />
              </Field>
              <Field label={t("deliverables")}>
                <textarea name="deliverables" rows={4} maxLength={20000} defaultValue={quote.deliverables ?? ""} disabled={!editable} className={`${input} resize-y`} />
              </Field>
              <Field label={t("timeline")}>
                <textarea name="timeline" rows={4} maxLength={20000} defaultValue={quote.timeline ?? ""} disabled={!editable} className={`${input} resize-y`} />
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="allow_pay_in_full" defaultChecked={quote.allow_pay_in_full} disabled={!editable} />
                {t("allowPayInFull")}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="is_test" defaultChecked={quote.is_test} disabled={!editable} />
                {t("isTest")}
              </label>

              {/* Who signs for the client. */}
              <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-ink-3">{t("signer")}</p>
              <Field label={t("signerName")}><input name="signer_name" maxLength={200} defaultValue={quote.signer_name ?? ""} disabled={!editable} className={input} /></Field>
              <Field label={t("signerEmail")}><input name="signer_email" type="email" maxLength={320} defaultValue={quote.signer_email ?? ""} disabled={!editable} className={input} /></Field>
              <Field label={t("signerTitle")}><input name="signer_title" maxLength={200} defaultValue={quote.signer_title ?? ""} disabled={!editable} className={input} /></Field>
              <Field label={t("clientLegalName")}><input name="client_legal_name" maxLength={300} defaultValue={quote.client_legal_name ?? ""} disabled={!editable} className={input} /></Field>
              <Field label={t("clientEntity")}><input name="client_entity" maxLength={200} placeholder={t("clientEntityHint")} defaultValue={quote.client_entity ?? ""} disabled={!editable} className={input} /></Field>
              <Field label={t("clientAddress")}>
                <textarea name="client_address" rows={2} maxLength={1000} defaultValue={quote.client_address ?? ""} disabled={!editable} className={`${input} resize-y`} />
              </Field>
              {editable && <button type="submit" className={buttonPrimary}>{t("saveQuote")}</button>}
            </form>
          </Panel>
          <Link href="/team/quotes" className="text-sm text-blue hover:underline">{t("backToQuotes")}</Link>
        </div>
      </div>
    </>
  );
}
