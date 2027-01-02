// The required Terms box: on the create-account form and on the "accept our
// Terms" page. It always starts unticked. "required" makes the browser ask for
// the tick; the server checks it again (src/lib/auth/actions.ts and
// src/lib/terms/actions.ts) and saves these exact words with it.
//
// ticked: true only when the form comes back with some OTHER mistake, so the
// person does not have to tick it a second time.
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { PRIVACY_URL, TERMS_URL } from "@/lib/terms/links";

export function TermsCheckbox({ ticked = false }: { ticked?: boolean }) {
  const t = useTranslations("terms");
  return (
    <label className="flex cursor-pointer items-start gap-3 text-sm text-ink-2">
      <input type="checkbox" name="terms" required defaultChecked={ticked} className="mt-0.5 size-5 shrink-0 accent-blue" />
      <span>
        {t.rich("checkbox", {
          terms: (words) => <NewTab href={TERMS_URL}>{words}</NewTab>,
          privacy: (words) => <NewTab href={PRIVACY_URL}>{words}</NewTab>,
        })}
      </span>
    </label>
  );
}

// The links open in a new tab, so nothing typed in the form is lost.
function NewTab({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener" className="text-ice underline underline-offset-2 hover:text-ink">{children}</a>;
}
