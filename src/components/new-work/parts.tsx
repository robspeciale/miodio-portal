// Small shared pieces of the new-work screens: the status pill and the
// message bar after an action. They only draw what they are given.
import { getTranslations } from "next-intl/server";
import { isProblem, type Notice } from "@/lib/new-work/notices";
import type { RequestStatus } from "@/lib/new-work/queries";

const TONE: Record<RequestStatus, string> = {
  interviewing: "border-amber/30 bg-amber/10 text-amber",
  submitted: "border-blue/30 bg-blue/10 text-blue",
  quoted: "border-ice/30 bg-ice/10 text-ice",
};

export async function RequestStatusPill({ status }: { status: RequestStatus }) {
  const t = await getTranslations("newWork.status");
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE[status]}`}>
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {t(status)}
    </span>
  );
}

export async function NoticeBar({ notice }: { notice?: Notice }) {
  if (!notice) return null;
  const t = await getTranslations("newWork.notices");
  return isProblem(notice)
    ? <p role="alert" className="mb-5 rounded-xl border border-red/40 bg-red/10 px-4 py-2.5 text-sm text-red">{t(notice)}</p>
    : <p role="status" className="mb-5 rounded-xl border border-blue/40 bg-blue/10 px-4 py-2.5 text-sm">{t(notice)}</p>;
}
