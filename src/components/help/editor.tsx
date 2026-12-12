"use client";
// The team's help page editor: the fields on the left, and on the right a
// live preview drawn by the same Markdown reader the client's Help page
// uses, so what the team sees is what clients will see.
//
// It runs in the browser only for the preview (the text is kept in React
// state as it is typed). Saving is a normal form post to the server action
// saveHelpArticle (src/lib/help/actions.ts); the database decides whether
// the person may save.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Markdown } from "./markdown";

type Props = {
  action: (form: FormData) => Promise<void>;
  article: { id: string; slug: string; language: string; audience: string; title: string; body: string };
  languages: readonly string[];
  // Shared form styles from src/components/team/parts.tsx (a server file).
  styles: { input: string; button: string };
};

export function HelpEditor({ action, article, languages, styles }: Props) {
  const t = useTranslations("help.team");
  const [title, setTitle] = useState(article.title);
  const [body, setBody] = useState(article.body);
  const label = (text: string) => <span className="text-xs text-ink-3">{text}</span>;

  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="id" value={article.id} />
        <label className="flex flex-col gap-1">{label(t("titleLabel"))}
          <input name="title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={styles.input} />
        </label>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1">{label(t("slug"))}
            <input name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" defaultValue={article.slug} className={`${styles.input} font-mono`} />
          </label>
          <label className="flex flex-col gap-1">{label(t("audience"))}
            <select name="audience" defaultValue={article.audience} className={styles.input}>
              {(["public", "lead", "client"] as const).map((a) => <option key={a} value={a}>{t(`audienceName.${a}`)}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">{label(t("language"))}
            <select name="language" defaultValue={article.language} className={styles.input}>
              {languages.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1">{label(t("body"))}
          <textarea name="body" rows={24} maxLength={50000} value={body} onChange={(e) => setBody(e.target.value)}
            className={`${styles.input} resize-y font-mono text-xs leading-relaxed`} />
        </label>
        <p className="text-xs text-ink-3">{t("markdownHint")}</p>
        <div><button type="submit" className={styles.button}>{t("save")}</button></div>
      </form>

      <section aria-label={t("preview")} className="rounded-2xl border border-hair bg-surface p-5">
        <p className="mb-3 font-mono text-xs uppercase tracking-[0.2em] text-ice">{t("preview")}</p>
        <h2 className="mb-4 font-display text-2xl font-semibold tracking-tight">{title || t("untitled")}</h2>
        <Markdown source={body} />
      </section>
    </div>
  );
}
