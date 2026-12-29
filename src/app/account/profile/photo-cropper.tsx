"use client";
// The box for placing a new photo: drag the picture to move it, and use the
// slider (or two fingers) to zoom. With a keyboard, the arrow keys move it.
// What is inside the circle becomes the photo.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslations } from "next-intl";
import { buttonPrimary, buttonSecondary } from "@/components/team/parts";
import { PHOTO_SIZE, START_VIEW, ZOOM_MAX, cutSquare, drag, keepInside, type View } from "@/lib/profile/photo";

const BOX = 576; // the box's own pixels: twice its size on screen, so it looks sharp

// Draws the chosen square of the picture so it fills the whole canvas.
function paint(canvas: HTMLCanvasElement, picture: ImageBitmap, view: View) {
  const pen = canvas.getContext("2d")!;
  const { x, y, size } = cutSquare(picture, view);
  // A JPEG cannot be see-through, so a see-through picture gets white behind it.
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.imageSmoothingQuality = "high";
  pen.drawImage(picture, x, y, size, size, 0, 0, canvas.width, canvas.height);
  return pen;
}

type Props = {
  picture: ImageBitmap;
  onUse: (photo: string) => void; // the finished photo, written out as text
  onCancel: () => void;
};

export function PhotoCropper({ picture, onUse, onCancel }: Props) {
  const t = useTranslations("profile.crop");
  const [view, setView] = useState<View>(START_VIEW);
  const box = useRef<HTMLCanvasElement>(null);
  // Where each finger (or the mouse) that is pressed down was last seen.
  const fingers = useRef(new Map<number, { x: number; y: number }>());

  // Draw the picture again after every change, darker outside the circle.
  useEffect(() => {
    const pen = paint(box.current!, picture, view);
    pen.fillStyle = "rgba(3, 7, 24, 0.6)";
    pen.beginPath();
    pen.rect(0, 0, BOX, BOX);
    pen.arc(BOX / 2, BOX / 2, BOX / 2, 0, Math.PI * 2, true);
    pen.fill("evenodd");
  }, [picture, view]);

  // Start on the box, so the arrow keys work at once.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);

  function onMove(e: PointerEvent<HTMLCanvasElement>) {
    const before = fingers.current.get(e.pointerId);
    if (!before) return; // the mouse is only passing over
    const now = { x: e.clientX, y: e.clientY };
    const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1];
    fingers.current.set(e.pointerId, now);
    if (other) {
      // Two fingers: moving them apart zooms in, together zooms out.
      const gap = (p: typeof now) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
      const closer = gap(now) / gap(before);
      setView((v) => keepInside(picture, { ...v, zoom: v.zoom * closer }));
      return;
    }
    const width = e.currentTarget.clientWidth;
    setView((v) => drag(picture, v, (now.x - before.x) / width, (now.y - before.y) / width));
  }
  const onLift = (e: PointerEvent) => { fingers.current.delete(e.pointerId); };

  function onArrow(e: KeyboardEvent) {
    const step = { ArrowLeft: [-0.05, 0], ArrowRight: [0.05, 0], ArrowUp: [0, -0.05], ArrowDown: [0, 0.05] }[e.key];
    if (!step) return;
    e.preventDefault(); // the page itself must not scroll
    setView((v) => drag(picture, v, step[0], step[1]));
  }

  function use() {
    const small = document.createElement("canvas");
    small.width = small.height = PHOTO_SIZE;
    paint(small, picture, view);
    onUse(small.toDataURL("image/jpeg", 0.88));
  }

  return (
    <div role="group" aria-label={t("title")} data-testid="photo-cropper" className="flex w-full max-w-72 flex-col gap-4"
      // Enter on the slider must not send the whole form.
      onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault(); }}>
      {/* touch-none: a finger on the box moves the picture, not the page. */}
      <canvas ref={box} width={BOX} height={BOX} tabIndex={0} role="img" aria-label={t("box")}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY }); }}
        onPointerMove={onMove} onPointerUp={onLift} onPointerCancel={onLift} onKeyDown={onArrow}
        className="aspect-square w-full cursor-grab touch-none rounded-2xl border border-hair select-none active:cursor-grabbing" />
      <p className="text-xs text-ink-3">{t("hint")}</p>
      <label className="flex items-center gap-3 text-sm">
        <span className="text-ink-2">{t("zoom")}</span>
        <input type="range" min={1} max={ZOOM_MAX} step={0.01} value={view.zoom} className="h-6 min-w-0 flex-1 accent-blue"
          onChange={(e) => { const zoom = Number(e.target.value); setView((v) => keepInside(picture, { ...v, zoom })); }} />
      </label>
      <div className="flex gap-2">
        <button type="button" onClick={use} className={buttonPrimary}>{t("use")}</button>
        <button type="button" onClick={onCancel} className={buttonSecondary}>{t("cancel")}</button>
      </div>
    </div>
  );
}
