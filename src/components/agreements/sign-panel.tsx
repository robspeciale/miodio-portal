"use client";
// Signing an agreement (the Owner only; the database checks again).
//
// Three steps on one form:
//   1. The consent to sign electronically (ESIGN / Florida UETA
//      disclosure), with a box the person ticks. Its version is stored with
//      the signature (src/lib/agreements/consent.ts).
//   2. The person types their full name. This IS the signature, and works
//      with a keyboard alone.
//   3. Optionally they also draw their signature on a small pad (mouse,
//      finger or pen). The drawing goes with the form as a PNG picture.
// The server action records the time, IP address and device.
import { useActionState, useRef, useState, type PointerEvent } from "react";
import { useTranslations } from "next-intl";
import { signAgreement, type ClientActionState } from "@/lib/agreements/client-actions";
import { CONSENT_POINTS, CONSENT_VERSION } from "@/lib/agreements/consent";
import { ErrorNote, inputClass, primaryButton, secondaryButton } from "@/components/auth/form-bits";

const PAD_WIDTH = 480;
const PAD_HEIGHT = 140;

export function SignPanel({ contractId }: { contractId: string }) {
  const t = useTranslations("agreements.sign");
  const c = useTranslations("agreements.consent");
  const e = useTranslations("agreements.errors");
  const v = useTranslations("viewAs");
  const [state, action, pending] = useActionState<ClientActionState, FormData>(signAgreement, {});
  const [method, setMethod] = useState<"typed" | "drawn">("typed");
  const [drawing, setDrawing] = useState("");
  const pad = useRef<HTMLCanvasElement>(null);
  const drawingNow = useRef(false);

  // Where the pointer is on the pad, in the pad's own pixels.
  const point = (ev: PointerEvent<HTMLCanvasElement>) => {
    const box = ev.currentTarget.getBoundingClientRect();
    return { x: ((ev.clientX - box.left) / box.width) * PAD_WIDTH, y: ((ev.clientY - box.top) / box.height) * PAD_HEIGHT };
  };
  const start = (ev: PointerEvent<HTMLCanvasElement>) => {
    const ctx = ev.currentTarget.getContext("2d");
    if (!ctx) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    drawingNow.current = true;
    const { x, y } = point(ev);
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#14161a";
    ctx.beginPath();
    ctx.moveTo(x, y);
  };
  const move = (ev: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingNow.current) return;
    const ctx = ev.currentTarget.getContext("2d");
    const { x, y } = point(ev);
    ctx?.lineTo(x, y);
    ctx?.stroke();
  };
  // When a stroke ends, keep the picture so far for the form.
  const end = (ev: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingNow.current) return;
    drawingNow.current = false;
    setDrawing(ev.currentTarget.toDataURL("image/png"));
  };
  const clear = () => {
    const canvas = pad.current;
    canvas?.getContext("2d")?.clearRect(0, 0, PAD_WIDTH, PAD_HEIGHT);
    setDrawing("");
  };

  if (state.done) {
    return (
      <section className="rounded-2xl border border-mint/40 bg-surface p-5">
        <p role="status" className="text-mint">{t("done")}</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="sign-heading" className="rounded-2xl border border-hair bg-surface p-5">
      <h2 id="sign-heading" className="font-display text-lg font-semibold">{t("heading")}</h2>
      <form action={action} className="mt-4 flex flex-col gap-5">
        <input type="hidden" name="contract" value={contractId} />
        <input type="hidden" name="method" value={method} />
        <input type="hidden" name="drawing" value={method === "drawn" ? drawing : ""} />

        {/* 1. The consent disclosure. */}
        <div className="rounded-xl border border-hair bg-surface-2 p-4 text-sm text-ink-2">
          <h3 className="font-semibold text-ink">{c("title")}</h3>
          <ul className="mt-2 list-disc space-y-1.5 pl-5">
            {CONSENT_POINTS.map((p) => <li key={p}>{c(`points.${p}`)}</li>)}
          </ul>
          <p className="mt-2 font-mono text-xs text-ink-3">{c("version", { version: CONSENT_VERSION })}</p>
          <label className="mt-3 flex items-start gap-3 text-ink">
            <input type="checkbox" name="consent" value="yes" required className="mt-1 size-4" />
            <span>{c("agree")}</span>
          </label>
        </div>

        {/* 2. The typed name (always needed). */}
        <label className="text-sm text-ink-2">
          <span className="mb-1 block">{t("nameLabel")}</span>
          <input name="name" required minLength={2} maxLength={120} autoComplete="name" className={`${inputClass} text-ink`} />
          <span className="mt-1 block text-xs text-ink-3">{t("nameHint")}</span>
        </label>

        {/* 3. Typed only, or drawn as well. */}
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 text-ink-2">{t("methodLabel")}</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="method-choice" checked={method === "typed"} onChange={() => setMethod("typed")} />
            {t("methodTyped")}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="method-choice" checked={method === "drawn"} onChange={() => setMethod("drawn")} />
            {t("methodDrawn")}
          </label>
        </fieldset>
        {method === "drawn" && (
          <div className="flex flex-col gap-2">
            <canvas
              ref={pad}
              width={PAD_WIDTH}
              height={PAD_HEIGHT}
              role="img"
              aria-label={t("padLabel")}
              onPointerDown={start}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
              className="w-full max-w-[480px] touch-none rounded-xl border border-hair bg-white"
            />
            <div className="flex items-center gap-3">
              <button type="button" onClick={clear} className={`${secondaryButton} w-auto px-3 py-1.5 text-sm`}>{t("clear")}</button>
              <span className="text-xs text-ink-3">{t("padHint")}</span>
            </div>
          </div>
        )}

        {state.error && <ErrorNote>{state.error === "readOnly" ? v("readOnly") : e(state.error)}</ErrorNote>}
        <button type="submit" disabled={pending || (method === "drawn" && !drawing)} className={primaryButton}>
          {t("submit")}
        </button>
      </form>
    </section>
  );
}
