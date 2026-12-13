// The proposal link page (/o/<link code>): the one link a client gets to
// review, sign and pay a proposal (sign-and-pay flow, step 2 so far).
// Public on purpose: the client may have no account. The emailed code
// proves the visitor reads the signer's mailbox before anything is shown.
// What it shows (decided in src/lib/agreements/proposal-server.ts):
//   * an unknown, withdrawn or expired link: "not available";
//   * no session in this browser: the code form (CodeForms);
//   * an open session: the proposal itself. Signing and payment are added
//     here in the next steps.
import { getFormatter, getTranslations } from "next-intl/server";
import { loadProposalPage } from "@/lib/agreements/proposal-server";
import { proposalLabel } from "@/lib/agreements/proposal-link";
import { AuthShell } from "@/components/auth/auth-shell";
import { Card } from "@/components/client/parts";
import { LinesTable } from "@/components/agreements/parts";
import { Logo } from "@/components/logo";
import { CodeForms } from "./code-forms";

export default async function ProposalLinkPage({ params }: PageProps<"/o/[code]">) {
  const { code } = await params;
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
        <CodeForms link={code} />
      </AuthShell>
    );
  }

  // The proposal, read-only for now.
  const q = page.quote;
  const date = (d: string) => format.dateTime(new Date(`${d}T00:00:00Z`), { dateStyle: "long", timeZone: "UTC" });
  const text = (title: string, body: string | null) =>
    body ? <Card title={title}><p className="whitespace-pre-wrap text-ink-2">{body}</p></Card> : null;

  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-5 px-6 py-10">
      <header className="flex items-center justify-between"><Logo /></header>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-ink-3">{t("eyebrow")} {proposalLabel(q.proposal_number)}</p>
        <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{q.title}</h1>
        {q.client_legal_name && <p className="text-ink-2">{t("preparedFor", { name: q.client_legal_name })}</p>}
        {q.valid_until && <p className="text-sm text-ink-2">{t("validUntil", { date: date(q.valid_until) })}</p>}
        {q.is_test && <p className="text-sm font-medium text-amber">{t("testNote")}</p>}
      </div>
      {text(t("purpose"), q.purpose)}
      {text(t("scope"), q.scope)}
      {text(t("deliverables"), q.deliverables)}
      {text(t("timeline"), q.timeline)}
      <Card title={t("price")}>
        <LinesTable lines={q.quote_items ?? []} totalCents={Number(q.total_cents)} depositPercent={q.deposit_percent} />
        {q.allow_pay_in_full && <p className="mt-3 text-sm text-ink-2">{t("payInFull")}</p>}
      </Card>
      <Card><p className="text-ink-2">{t("nextStep")}</p></Card>
    </main>
  );
}
