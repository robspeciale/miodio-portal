"use client";
// The signing part of the proposal link page (step 3), as in miodio-sign:
//   * "Before you sign": the electronic-records disclosure opens over the
//     page until the signer reads it to the end and agrees;
//   * the NDA in a scroll box: the boxes can be ticked only once it was
//     scrolled to the end;
//   * the refund rules, the three documents with their versions to open or
//     save, the legal notice, and the boxes, each saved with its time. They
//     all start empty (the exact words: src/lib/legal/words.ts);
//   * in Spanish: that the documents are in English, with a box of its own;
//   * the acceptance words, the signature pad (Type, Draw, Upload), and
//     MioDio's countersignature beside it;
//   * "Sign": one signature for the Proposal, the NDA and the Terms.
// The server checks everything again (src/lib/agreements/proposal-actions.ts).
import { startTransition, useActionState, useEffect, useRef, useState, useTransition, type ReactNode, type UIEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { consentProposal, noteProposal, signProposal, type SignState } from "@/lib/agreements/proposal-actions";
import { SignaturePad, typedSignaturePng, type PadValue } from "@/components/agreements/signature-pad";
import { BUILD_REFUND_SUMMARY, SIGN_BUTTON, SIGNING_NOTICE, SPANISH_BOX, SPANISH_NOTICE } from "@/lib/legal/words";
import { ErrorNote, inputClass, primaryButton } from "@/components/auth/form-bits";

// True once a scroll box is at (or within a few pixels of) its end.
export const atEnd = (box: { clientHeight: number; scrollHeight: number; scrollTop: number }) =>
  box.scrollTop + box.clientHeight >= box.scrollHeight - 4;

type Props = {
  link: string;
  consented: boolean;
  disclosure: { heading: string; text: string }[];
  consentStatement: string;
  nda: ReactNode; // the filled NDA, drawn on the server
  termsHref: string;
  termsVersion: string;
  ndaVersion: string;
  acceptance: string[];
  signerName: string;
  signerTitle: string | null;
  today: string; // "December 13, 2026"
  countersign: { image: string | null; date: string } | null; // null: MioDio signs after the payment
  confirmations: string[]; // the words next to each box
  bindingNote: string; // when the order binds MioDio, next to the button
  spanish: boolean;
};

// "Before you sign": over the page until agreed.
function ConsentDialog({ link, sections, statement }: { link: string; sections: Props["disclosure"]; statement: string }) {
  const t = useTranslations("proposal.sign");
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [read, setRead] = useState(false);
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pending, start] = useTransition();
  // Short text that fits without scrolling counts as read.
  useEffect(() => { if (box.current && atEnd(box.current)) setRead(true); }, []);

  const agree = () => start(async () => {
    setFailed(false);
    const { ok } = await consentProposal(link);
    if (ok) router.refresh();
    else setFailed(true);
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="consent-title"
        className="flex max-h-[90dvh] w-full max-w-xl flex-col gap-4 rounded-xl border border-line bg-bg p-6">
        <h2 id="consent-title" className="font-display text-xl font-semibold">{t("beforeTitle")}</h2>
        <p className="text-sm text-ink-2">{t("beforeIntro")}</p>
        <div ref={box} tabIndex={0} onScroll={(e: UIEvent<HTMLDivElement>) => atEnd(e.currentTarget) && setRead(true)}
          className="flex max-h-72 flex-col gap-3 overflow-y-auto rounded-md border border-line p-4 text-sm text-ink-2">
          {sections.map((s) => (
            <div key={s.heading}>
              <h3 className="font-semibold text-ink">{s.heading}</h3>
              <p>{s.text}</p>
            </div>
          ))}
        </div>
        <label className={`flex gap-2 text-sm ${read ? "" : "opacity-60"}`}>
          <input type="checkbox" checked={checked} disabled={!read} onChange={(e) => setChecked(e.target.checked)} />
          <span>{statement}{!read && <em className="text-ink-3"> {t("scrollFirst")}</em>}</span>
        </label>
        {failed && <ErrorNote>{t("errors.failed")}</ErrorNote>}
        <button type="button" className={primaryButton} disabled={!checked || pending} onClick={agree}>
          {pending ? t("saving") : t("agree")}
        </button>
      </div>
    </div>
  );
}

const newTab = { target: "_blank", rel: "noopener noreferrer", className: "text-blue hover:underline" };

// One box, with the time it was ticked.
const Tick = ({ at, set, children }: { at: string; set: (at: string) => void; children: ReactNode }) => (
  <label className="flex items-start gap-3">
    <input type="checkbox" className="mt-1.5" checked={!!at} onChange={(e) => set(e.target.checked ? new Date().toISOString() : "")} />
    <span>{children}</span>
  </label>
);

export function SignSection(props: Props) {
  const t = useTranslations("proposal.sign");
  const [ndaReadAt, setNdaReadAt] = useState<string | null>(null);
  const [spanishAt, setSpanishAt] = useState("");
  // When each box was ticked ("" when it is not).
  const [confirmed, setConfirmed] = useState<string[]>(() => props.confirmations.map(() => ""));
  const [name, setName] = useState(props.signerName);
  const [signature, setSignature] = useState<PadValue | null>({ method: "typed", style: "classic" });
  const [preparing, setPreparing] = useState(false);
  const [state, action, pending] = useActionState<SignState, FormData>(signProposal, {});
  const ndaBox = useRef<HTMLDivElement>(null);
  const noted = useRef(false);

  // A short NDA that fits without scrolling counts as read.
  const markRead = () => {
    if (noted.current) return;
    noted.current = true;
    setNdaReadAt(new Date().toISOString());
    void noteProposal(props.link, "nda_read");
  };
  useEffect(() => { if (ndaBox.current && atEnd(ndaBox.current)) markRead(); });

  // Signing: a typed name becomes its picture first, then the form goes.
  const submit = async (form: FormData) => {
    if (!signature) return;
    setPreparing(true);
    try {
      form.set("method", signature.method);
      if (signature.method === "typed") {
        form.set("style", signature.style);
        form.set("image", await typedSignaturePng(name.trim(), signature.style).catch(() => ""));
      } else {
        form.set("image", signature.image);
      }
    } finally {
      setPreparing(false);
    }
    startTransition(() => action(form));
  };
  const busy = pending || preparing;
  const ready = confirmed.every(Boolean) && (!props.spanish || !!spanishAt) && !!ndaReadAt && name.trim().length >= 2 && !!signature && !busy;

  return (
    <section className="flex flex-col gap-5">
      {!props.consented && <ConsentDialog link={props.link} sections={props.disclosure} statement={props.consentStatement} />}
      <h2 className="font-display text-xl font-semibold">{t("agreeTitle")}</h2>

      {props.spanish && <p lang="es" className="rounded-2xl border border-amber/30 bg-amber/10 p-4">{SPANISH_NOTICE}</p>}

      {/* The NDA, read to its end before the boxes can be ticked. */}
      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">{t("ndaTitle")}</h3>
        <div ref={ndaBox} tabIndex={0} role="region" aria-label={t("ndaTitle")} data-testid="nda-box"
          onScroll={(e: UIEvent<HTMLDivElement>) => atEnd(e.currentTarget) && markRead()}
          className="max-h-96 overflow-y-auto rounded-md border border-line bg-surface p-4">
          {props.nda}
        </div>
        <p className="text-xs text-ink-3">{ndaReadAt ? t("ndaRead") : t("ndaScroll")}</p>
      </div>

      <form action={submit} className="flex flex-col gap-4">
        <input type="hidden" name="link" value={props.link} />
        <input type="hidden" name="ndaReadAt" value={ndaReadAt ?? ""} />
        {confirmed.map((at, i) => <input key={i} type="hidden" name="confirmed" value={at} />)}
        <input type="hidden" name="spanish" value={spanishAt} />
        <p className="font-bold" data-testid="refund-rules">{BUILD_REFUND_SUMMARY}</p>
        <div>
          <h3 className="font-semibold">{t("documents")}</h3>
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            <li><a href={`/o/${props.link}/documents/proposal`} {...newTab}>{t("proposalName")}</a></li>
            <li><a href={`/o/${props.link}/documents/nda`} {...newTab}>{t("ndaTitle")}</a>, {t("version", { version: props.ndaVersion })}</li>
            <li>
              <a href={props.termsHref} {...newTab} onClick={() => void noteProposal(props.link, "terms_opened")}>{t("termsName")}</a>, {props.termsVersion}
              {" · "}<a href={`${props.termsHref}/pdf`} {...newTab}>{t("pdf")}</a>
            </li>
          </ul>
        </div>
        <p className="font-bold" data-testid="signing-notice">{SIGNING_NOTICE}</p>
        <fieldset disabled={!ndaReadAt} className={`flex flex-col gap-3 rounded-2xl border border-line p-5 ${ndaReadAt ? "" : "opacity-60"}`} data-testid="confirmations">
          <legend className="px-1 text-sm font-semibold">{t("confirmTitle")}</legend>
          {props.confirmations.map((words, i) => (
            <Tick key={i} at={confirmed[i]} set={(at) => setConfirmed(confirmed.map((was, j) => (j === i ? at : was)))}>{words}</Tick>
          ))}
          {props.spanish && <Tick at={spanishAt} set={setSpanishAt}><span lang="es">{SPANISH_BOX}</span></Tick>}
        </fieldset>
        <div className="flex flex-col gap-2 rounded-md border border-line p-4 text-sm text-ink-2">
          {props.acceptance.map((line) => <p key={line}>{line}</p>)}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {/* The client's signature. */}
          <div className="flex flex-col gap-3 rounded-md border border-line p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-3">{t("clientSignature")}</p>
            <label className="flex flex-col gap-1 text-sm">
              {t("fullName")}
              <input name="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required
                autoComplete="name" className={inputClass} />
            </label>
            <SignaturePad name={name} disabled={busy} onChange={setSignature} />
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-ink-3">
              <dt>{t("signer")}</dt><dd>{props.signerName}{props.signerTitle ? `, ${props.signerTitle}` : ""}</dd>
              <dt>{t("date")}</dt><dd>{props.today}</dd>
            </dl>
          </div>

          {/* MioDio's signature: applied when the proposal was issued, or after an order is paid. */}
          {props.countersign ? (
          <div className="flex flex-col gap-3 rounded-md border border-line p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-3">{t("miodioSigned")}</p>
            <div className="flex h-28 items-center justify-center rounded-md bg-white p-2">
              {props.countersign.image
                // eslint-disable-next-line @next/next/no-img-element -- a data URL from the server
                ? <img src={props.countersign.image} alt={t("countersignAlt")} className="max-h-24" />
                : <span className="font-semibold tracking-widest text-[#b42318]">{t("sample")}</span>}
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-xs text-ink-3">
              <dt>{t("signedFor")}</dt><dd>Robert Speciale, Managing Member</dd>
              <dt>{t("miodioDate")}</dt><dd>{props.countersign.date}</dd>
            </dl>
          </div>
          ) : (
          <div className="flex flex-col gap-3 rounded-md border border-line p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-3">{t("miodioLaterTitle")}</p>
            <p className="text-sm text-ink-2">{t("miodioLater")}</p>
          </div>
          )}
        </div>

        {state.error && <ErrorNote>{t(`errors.${state.error}`)}</ErrorNote>}
        <button type="submit" className={primaryButton} disabled={!ready} data-testid="sign-button">
          {busy ? t("signing") : SIGN_BUTTON}
        </button>
        <p className="text-sm text-ink-2" data-testid="binding-note">{props.bindingNote}</p>
        <p className="text-xs text-ink-3">
          {!confirmed.every(Boolean) || (props.spanish && !spanishAt) ? t("hintAllBoxes") : !signature ? t("hintSignature") : t("hintReady")}
        </p>
      </form>
    </section>
  );
}
