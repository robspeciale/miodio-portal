// The approval inbox (mockup 04-approvals): everything the team has sent the
// client to approve, waiting items first, then decided ones.
// The database's rules decide which items come back (only the person's own
// organization's). The client shell (sidebar and tab bar) comes from the
// (client) layout.
import { getTranslations } from "next-intl/server";
import { guardPage } from "@/lib/auth/session";
import { listApprovals } from "@/lib/approvals/queries";
import { ApprovalList } from "@/components/approvals/approval-list";

export default async function ApprovalsPage() {
  await guardPage("/approvals");
  const t = await getTranslations("approvals");
  const items = await listApprovals();

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header>
        <p className="font-mono text-xs uppercase tracking-widest text-ice">{t("eyebrow")}</p>
        <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">{t("title")}</h1>
      </header>
      <ApprovalList items={items} />
    </main>
  );
}
