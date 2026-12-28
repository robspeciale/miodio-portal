// One lead (/team/leads/<company id>): what the site chat recommended (the
// live plan and the budget range), the session host's brief with staff
// notes (src/components/intake/brief-panel.tsx), the bookings with Confirm / Decline for a
// held Strategy Session, the deal, and its activity timeline with a note form.
// A lead the person does not work on is shown as "not found": the database
// hides it, so there is nothing to show.
import Link from "next/link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { getLead, type PlanOffer } from "@/lib/team/queries";
import { chatsOfLead } from "@/lib/intake/team-chats";
import { portalAccess } from "@/lib/invitations/access";
import { readNotices } from "@/lib/team/notices";
import { dollars, moment, stamp } from "@/lib/team/format";
import { addLeadNote } from "@/lib/team/actions";
import { Empty, Field, Notices, PageHeader, Panel, Pill, buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { BookingPill, DecideButtons, StagePill } from "@/components/team/lead-bits";
import { BackIcon } from "@/components/client/icons";
import { LeadBriefPanel } from "@/components/intake/brief-panel";
import { PortalInvite } from "@/components/team/portal-invite";

// Offer keys from the plan ("ai_fibers") shown as words ("Ai fibers").
const offerName = (key: string) => key.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

export default async function LeadPage({ params, searchParams }: PageProps<"/team/leads/[orgId]">) {
  const { orgId } = await params;
  await guardPage(`/team/leads/${orgId}`);
  const query = await searchParams;
  const notices = readNotices(query);
  const lead = await getLead(orgId);
  if (!lead) notFound();
  const chats = await chatsOfLead(lead.orgId);
  const c = await getTranslations("intake.chats");
  // Portal access: only for those who may open the company (they may invite).
  // The invitation goes to whoever booked the newest call.
  const access = lead.status ? (await portalAccess([lead.orgId])).get(lead.orgId) : undefined;
  const newestCall = [...lead.bookings].sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
  const i = await getTranslations("invitations.call");

  const t = await getTranslations("team.lead");
  const d = await getTranslations("team.dashboard");
  const b = await getTranslations("team.booking");
  const format = await getFormatter();
  const deal = lead.mainDeal;

  return (
    <>
      <Link href="/team/leads" className="inline-flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink">
        <BackIcon />
        {t("back")}
      </Link>
      <div className="mt-4">
        <PageHeader eyebrow={t("eyebrow")} title={lead.name}
          summary={lead.createdAt ? t("since", { date: stamp(format, lead.createdAt) }) : undefined}
          right={
            <div className="flex items-center gap-2">
              {deal?.stage && <StagePill stage={deal.stage} />}
              {lead.status && lead.status !== "lead" && (
                <Link href={`/team/clients/${lead.orgId}`} className="text-sm font-medium text-blue hover:underline">
                  {t("openWorkspace")}
                </Link>
              )}
            </div>
          } />
      </div>
      <Notices {...notices} />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel title={t("plan.title")}
            pill={lead.budget ? <Pill tone="ice">{budgetText(lead.budget, (n) => dollars(format, n), t)}</Pill> : undefined}>
            {!lead.plan ? <Empty>{t("plan.none")}</Empty> : (
              <div className="flex flex-col gap-5">
                <OfferList title={t("plan.recommended")} offers={lead.plan.recommendations} picks={lead.plan.picks}
                  picked={t("plan.picked")} empty={t("plan.empty")} />
                {lead.plan.alternatives.length > 0 && (
                  <OfferList title={t("plan.alternatives")} offers={lead.plan.alternatives} picks={lead.plan.picks}
                    picked={t("plan.picked")} empty={t("plan.empty")} />
                )}
                <p className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                  {t("plan.updated", { date: stamp(format, lead.plan.updatedAt) })}
                </p>
              </div>
            )}
          </Panel>

          {/* The session host's brief and staff notes beside it (never shown to the lead). */}
          <LeadBriefPanel orgId={lead.orgId} notice={typeof query.intake === "string" ? query.intake : undefined} />

          <Panel title={t("timeline.title")}>
            {deal ? (
              <form action={addLeadNote} className="mb-5 flex flex-col gap-2">
                <input type="hidden" name="org" value={lead.orgId} />
                <input type="hidden" name="deal" value={deal.id} />
                <Field label={t("timeline.noteLabel")}>
                  <textarea name="body" required maxLength={5000} rows={3} className={input}
                    placeholder={t("timeline.notePlaceholder")} />
                </Field>
                <div>
                  <button type="submit" className={buttonPrimary}>{t("timeline.addNote")}</button>
                </div>
              </form>
            ) : <Empty>{t("timeline.noDeal")}</Empty>}
            {lead.activities.length === 0 ? <Empty>{t("timeline.none")}</Empty> : (
              <ol className="flex flex-col gap-4 border-l border-hair pl-5">
                {lead.activities.map((a) => (
                  <li key={a.id} className="relative">
                    <span aria-hidden="true" className="absolute top-1.5 -left-[23px] size-2 rounded-full bg-blue" />
                    <p className="font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">
                      {t(`timeline.kinds.${a.kind}`)} · {stamp(format, a.createdAt)}
                      {a.authorName ? ` · ${a.authorName}` : ""}
                    </p>
                    <p className="mt-1 whitespace-pre-line text-sm">
                      {a.kind === "stage_change"
                        ? t("timeline.moved", { from: a.fromStage ?? "-", to: a.toStage ?? "-" })
                        : a.body}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Panel title={t("bookings.title")}>
            {lead.bookings.length === 0 ? <Empty>{t("bookings.none")}</Empty> : (
              <ul className="flex flex-col divide-y divide-hair">
                {lead.bookings.map((bk) => (
                  <li key={bk.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center gap-2">
                      <span className="flex-1 text-sm font-medium">{b(`types.${bk.type}`)}</span>
                      <BookingPill status={bk.status} />
                    </div>
                    <p className="text-sm text-ink-2">{moment(format, bk.startsAt)}</p>
                    <p className="text-sm text-ink-3">
                      {t("bookings.attendee", { name: bk.attendeeName, email: bk.attendeeEmail })}
                      {bk.hostName ? ` · ${t("bookings.host", { name: bk.hostName })}` : ""}
                    </p>
                    {bk.status === "held" && (
                      <>
                        <p className="text-xs text-amber">{t("bookings.heldHint")}</p>
                        <DecideButtons bookingId={bk.id} orgId={lead.orgId} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {access && newestCall && (
            <Panel title={i("title")}>
              <PortalInvite bookingId={newestCall.id} access={access} className={buttonSecondary} />
            </Panel>
          )}

          {/* What they said, word for word: their conversations on the website. */}
          {chats.length > 0 && (
            <Panel title={c("title")}>
              <ul className="flex flex-col gap-2 text-sm">
                {chats.map((chat) => (
                  <li key={chat.id}>
                    <Link href={`/team/leads/chats/${chat.id}`} className="font-medium text-blue hover:underline">{c("readChat")}</Link>
                    <span className="text-ink-3"> · {stamp(format, chat.lastActivity)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <Panel title={t("deal.title")}>
            {!deal ? <Empty>{t("deal.none")}</Empty> : (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <dt className="text-ink-3">{t("deal.stage")}</dt><dd>{deal.stage?.name ?? "-"}</dd>
                <dt className="text-ink-3">{t("deal.source")}</dt><dd>{d(`sources.${deal.source}`)}</dd>
                <dt className="text-ink-3">{t("deal.owner")}</dt><dd>{deal.ownerName ?? t("deal.noOwner")}</dd>
                <dt className="text-ink-3">{t("deal.nextStep")}</dt><dd>{deal.nextStep ?? "-"}</dd>
              </dl>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

// "$3,000 to $6,000" / "Over $6,000" / "Up to $3,000": which sentence to use.
function budgetText(range: { low: number | null; high: number | null }, money: (n: number) => string,
  t: (key: "plan.budgetRange" | "plan.budgetOver" | "plan.budgetUpTo", values: Record<string, string>) => string) {
  if (range.low !== null && range.high !== null) return t("plan.budgetRange", { low: money(range.low), high: money(range.high) });
  if (range.low !== null) return t("plan.budgetOver", { low: money(range.low) });
  return t("plan.budgetUpTo", { high: money(range.high ?? 0) });
}

// The plan's offers with the reason for each, and which ones the visitor picked.
function OfferList({ title, offers, picks, picked, empty }: {
  title: string; offers: PlanOffer[]; picks: string[]; picked: string; empty: string;
}) {
  return (
    <div>
      <h3 className="mb-2 font-mono text-[11px] uppercase tracking-[0.15em] text-ink-3">{title}</h3>
      {offers.length === 0 ? <p className="text-sm text-ink-3">{empty}</p> : (
        <ul className="flex flex-col gap-2">
          {offers.map((o) => (
            <li key={o.offer} className="rounded-xl border border-hair bg-surface-2 px-3 py-2.5">
              <p className="flex items-center gap-2 text-sm font-medium">
                {offerName(o.offer)}
                {picks.includes(o.offer) && <Pill tone="blue">{picked}</Pill>}
              </p>
              {o.reason && <p className="mt-0.5 text-sm text-ink-2">{o.reason}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
