// The "Comments" panel beside an approval item: every comment on the item
// (numbered pins for the version on screen), their replies, and forms to
// add a comment or reply when the person may comment.
import { getFormatter, getTranslations } from "next-intl/server";
import { authorLabel, type ApprovalDetail, type ApprovalVersion } from "@/lib/approvals/queries";
import { Avatar, TeamMark } from "@/components/people/avatar";
import { getPhotos } from "@/lib/profile/queries";
import { CommentForm } from "./comment-form";

type Props = {
  item: ApprovalDetail;
  shown: ApprovalVersion; // the version on screen
  pinNumbers: Map<string, number>; // comment id -> number shown in the text
};

export async function CommentsPanel({ item, shown, pinNumbers }: Props) {
  const t = await getTranslations("approvals");
  const format = await getFormatter();
  const versionNumber = new Map(item.versions.map((v) => [v.id, v.version]));
  const contentOf = new Map(item.versions.map((v) => [v.id, v.content ?? ""]));
  const topLevel = item.comments.filter((c) => !c.parentId);
  const replies = (id: string) => item.comments.filter((c) => c.parentId === id);
  const open = topLevel.filter((c) => !c.resolved).length;

  // "You", the person's name (or "Your colleague"), or "The team".
  function who(authorId: string | null) {
    const label = authorLabel(item.authors, authorId);
    if (label.kind === "member") return label.name ?? t("who.member");
    return t(`who.${label.kind}`);
  }
  // The small round picture before the name: a photo, or initials. The team
  // shows the MioDio mark when the writer has no photo, because clients never
  // see a team member's name.
  const photos = await getPhotos(item.comments.map((c) => c.authorId));
  function picture(authorId: string | null) {
    const photo = authorId && photos[authorId];
    if (!photo && authorLabel(item.authors, authorId).kind === "team") return <TeamMark className="size-7" />;
    return <Avatar name={(authorId && item.authors.members[authorId]) || who(authorId)} photo={photo} className="size-7 text-[10px]" />;
  }
  const when = (iso: string) => format.dateTime(new Date(iso), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  return (
    <section aria-labelledby="comments-heading" className="rounded-2xl border border-hair bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="comments-heading" className="font-display text-lg font-semibold">{t("comment.heading")}</h2>
        {open > 0 && (
          <span className="rounded-full border border-amber/40 px-2.5 py-0.5 text-xs text-amber">
            {t("comment.open", { count: open })}
          </span>
        )}
      </div>

      {topLevel.length === 0 && <p className="mt-3 text-sm text-ink-3">{t("comment.none")}</p>}
      <ol className="mt-4 flex flex-col gap-5">
        {topLevel.map((comment) => {
          const number = pinNumbers.get(comment.id);
          const otherVersion = comment.versionId !== shown.id;
          const quote = comment.anchor ? (contentOf.get(comment.versionId) ?? "").slice(comment.anchor.start, comment.anchor.end) : "";
          return (
            <li key={comment.id} data-testid="comment" className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {picture(comment.authorId)}
                <span className="font-medium">{who(comment.authorId)}</span>
                {number !== undefined && (
                  <span aria-hidden="true" className="grid size-5 place-items-center rounded-full bg-amber font-mono text-[11px] text-bg">
                    {number}
                  </span>
                )}
                {otherVersion && (
                  <span className="text-ink-3">{t("comment.onVersion", { n: versionNumber.get(comment.versionId) ?? 0 })}</span>
                )}
                {comment.resolved && (
                  <span className="rounded-full border border-hair px-2 py-0.5 text-xs text-ink-2">{t("comment.resolved")}</span>
                )}
                <span className="ml-auto text-xs text-ink-3">{when(comment.createdAt)}</span>
              </div>
              {quote && (
                <p className="border-l-2 border-amber/60 pl-2 text-xs text-ink-3">
                  {t("comment.quote", { quote: quote.length > 80 ? `${quote.slice(0, 80)}...` : quote })}
                </p>
              )}
              <p className="whitespace-pre-wrap break-words text-ink-2">{comment.body}</p>

              {replies(comment.id).map((reply) => (
                <div key={reply.id} className="ml-3 border-l border-hair pl-3">
                  <div className="flex items-center gap-2 text-sm">
                    {picture(reply.authorId)}
                    <span className="font-medium">{who(reply.authorId)}</span>
                    <span className="ml-auto text-xs text-ink-3">{when(reply.createdAt)}</span>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-ink-2">{reply.body}</p>
                </div>
              ))}

              {item.canComment && (
                // A plain disclosure: works without JavaScript.
                <details className="group">
                  <summary className="w-fit cursor-pointer list-none text-sm text-ice hover:underline">
                    {t("comment.reply")}
                  </summary>
                  <div className="mt-2">
                    <CommentForm
                      versionId={comment.versionId}
                      parentId={comment.id}
                      label={t("comment.replyPlaceholder")}
                      placeholder={t("comment.replyPlaceholder")}
                    />
                  </div>
                </details>
              )}
            </li>
          );
        })}
      </ol>

      {item.canComment && (
        <div className="mt-6 border-t border-hair pt-4">
          <CommentForm versionId={shown.id} label={t("comment.addLabel")} placeholder={t("comment.addPlaceholder")} />
        </div>
      )}
    </section>
  );
}
