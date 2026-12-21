"use client";
// The signature pad, used on the proposal link page (the client signs) and
// on Team > Quotes > Countersignature (Rob adopts MioDio's signature).
// Three ways to sign, as in miodio-sign:
//   * Type: the full name, shown in one of 6 handwriting styles;
//   * Draw: with a mouse, finger or pen;
//   * Upload: a picture of a signature (PNG or JPEG), shrunk to fit.
// It hands the current choice up through onChange (null = not ready yet).
// A typed name becomes a picture only when signing (typedSignaturePng).
import { useRef, useState, type ChangeEvent, type PointerEvent } from "react";
import { useTranslations } from "next-intl";
import { SIGNATURE_STYLES, type SignatureStyleId } from "./signature-fonts";
import { inputClass, secondaryButton } from "@/components/auth/form-bits";

export type PadMode = "typed" | "drawn" | "uploaded";
export type PadValue =
  | { method: "typed"; style: SignatureStyleId }
  | { method: "drawn" | "uploaded"; image: string };

const PAD_W = 600;
const PAD_H = 180;

// A typed name as a PNG picture in its style (for the signed record).
export async function typedSignaturePng(name: string, styleId: SignatureStyleId): Promise<string> {
  const style = SIGNATURE_STYLES.find((s) => s.id === styleId) ?? SIGNATURE_STYLES[0];
  const size = 96;
  const font = `${size}px ${style.family}`;
  // Wait for the font, or the picture would use a plain fallback font.
  await document.fonts.load(font, name).catch(() => document.fonts.ready);
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = font;
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(Math.max(Math.ceil(probe.measureText(name).width + size), 300), 2400);
  canvas.height = Math.round(size * 1.8);
  const ctx = canvas.getContext("2d")!;
  ctx.font = font;
  ctx.fillStyle = "#0D0E11";
  ctx.textBaseline = "middle";
  ctx.fillText(name, size / 2, canvas.height / 2, canvas.width - size);
  return canvas.toDataURL("image/png");
}

// A picture file as a PNG data URL no bigger than the pad (keeps it small).
async function pictureToPng(file: File): Promise<string> {
  if (!/^image\/(png|jpeg)$/.test(file.type) || file.size > 5_000_000) throw new Error("type");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, PAD_W / img.width, PAD_H / img.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function SignaturePad({ name, modes = ["typed", "drawn", "uploaded"], disabled, onChange }: {
  name: string; // the typed full name (shown in the Type preview)
  modes?: PadMode[];
  disabled?: boolean;
  onChange: (value: PadValue | null) => void;
}) {
  const t = useTranslations("proposal.pad");
  const [mode, setMode] = useState<PadMode>(modes[0]);
  const [style, setStyle] = useState<SignatureStyleId>("classic");
  const picked = SIGNATURE_STYLES.find((s) => s.id === style) ?? SIGNATURE_STYLES[0];
  const [drawn, setDrawn] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState(false);
  const drawing = useRef(false);

  // Tells the parent what the signature is now.
  const report = (next: { mode?: PadMode; style?: SignatureStyleId; drawn?: string | null; uploaded?: string | null }) => {
    const m = next.mode ?? mode;
    const d = next.drawn !== undefined ? next.drawn : drawn;
    const u = next.uploaded !== undefined ? next.uploaded : uploaded;
    if (m === "typed") onChange({ method: "typed", style: next.style ?? style });
    else if (m === "drawn") onChange(d ? { method: "drawn", image: d } : null);
    else onChange(u ? { method: "uploaded", image: u } : null);
  };

  // Drawing: the pointer's spot in the pad's own pixels.
  const spot = (ev: PointerEvent<HTMLCanvasElement>) => {
    const box = ev.currentTarget.getBoundingClientRect();
    return { x: ((ev.clientX - box.left) / box.width) * PAD_W, y: ((ev.clientY - box.top) / box.height) * PAD_H };
  };
  const down = (ev: PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const ctx = ev.currentTarget.getContext("2d");
    if (!ctx) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    drawing.current = true;
    const { x, y } = spot(ev);
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#0D0E11";
    ctx.beginPath();
    ctx.moveTo(x, y);
  };
  const move = (ev: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = ev.currentTarget.getContext("2d");
    const { x, y } = spot(ev);
    ctx?.lineTo(x, y);
    ctx?.stroke();
  };
  const up = (ev: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    drawing.current = false;
    const png = ev.currentTarget.toDataURL("image/png");
    setDrawn(png);
    report({ drawn: png });
  };
  const clear = (canvas: HTMLCanvasElement | null) => {
    canvas?.getContext("2d")?.clearRect(0, 0, PAD_W, PAD_H);
    setDrawn(null);
    report({ drawn: null });
  };
  const pad = useRef<HTMLCanvasElement>(null);

  const upload = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    setUploadError(false);
    try {
      const png = await pictureToPng(file);
      setUploaded(png);
      report({ uploaded: png });
    } catch {
      setUploadError(true);
      setUploaded(null);
      report({ uploaded: null });
    }
  };

  const tab = (m: PadMode) => (
    <button key={m} type="button" role="tab" aria-selected={mode === m} disabled={disabled}
      onClick={() => { setMode(m); report({ mode: m }); }}
      className={`rounded-md px-3 py-1.5 text-sm ${mode === m ? "bg-blue text-white" : "text-ink-2 hover:text-ink"}`}>
      {t(m)}
    </button>
  );

  return (
    <div className="flex flex-col gap-3">
      {modes.length > 1 && <div role="tablist" aria-label={t("how")} className="flex gap-1">{modes.map(tab)}</div>}

      {mode === "typed" && (
        <div className="flex flex-col gap-2">
          {/* The signature preview: always dark ink on white, like paper. */}
          <div className="flex h-24 items-center overflow-hidden rounded-md border border-line bg-white px-4 text-[#0D0E11]">
            <span className={`truncate ${picked.preview} ${picked.className}`}>
              {name || t("namePlaceholder")}
            </span>
          </div>
          {/* The styles: one tile each, the whole name in that hand on
              white paper, with the style's name under it. 2 across on a
              phone, 3 across on wider screens. */}
          <div role="radiogroup" aria-label={t("style")} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {SIGNATURE_STYLES.map((s) => (
              <label key={s.id} className={`flex cursor-pointer flex-col overflow-hidden rounded-md border-2 focus-within:ring-2 focus-within:ring-blue focus-within:ring-offset-2 ${style === s.id ? "border-blue" : "border-line hover:border-ink-3"}`}>
                {/* The real radio button stays for keyboards and screen readers, but is hidden. */}
                <input type="radio" name="sig-style" value={s.id} checked={style === s.id} disabled={disabled} className="sr-only"
                  onChange={() => { setStyle(s.id); report({ style: s.id }); }} />
                <span className={`flex h-16 items-center justify-center truncate bg-white px-2 text-[#0D0E11] ${s.sample} ${s.className}`}>
                  {name || t(`styles.${s.id}`)}
                </span>
                <span className={`px-2 py-1 text-center text-xs ${style === s.id ? "bg-blue text-white" : "text-ink-2"}`}>{t(`styles.${s.id}`)}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      {mode === "drawn" && (
        <div className="flex flex-col gap-2">
          <canvas ref={pad} width={PAD_W} height={PAD_H} aria-label={t("drawHere")}
            className="h-36 w-full touch-none rounded-md border border-line bg-white"
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
          <button type="button" className={`${secondaryButton} self-start`} disabled={disabled || !drawn}
            onClick={() => clear(pad.current)}>{t("clear")}</button>
        </div>
      )}

      {mode === "uploaded" && (
        <div className="flex flex-col gap-2">
          <input type="file" accept="image/png,image/jpeg" disabled={disabled} onChange={upload} className={inputClass} />
          {uploadError && <p role="alert" className="text-sm text-amber">{t("uploadError")}</p>}
          {uploaded && (
            // eslint-disable-next-line @next/next/no-img-element -- a picture made in this browser
            <img src={uploaded} alt={t("uploadedAlt")} className="max-h-36 self-start rounded-md border border-line bg-white p-2" />
          )}
        </div>
      )}
    </div>
  );
}
