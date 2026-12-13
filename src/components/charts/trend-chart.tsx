"use client";

// An interactive line-and-area chart: one value per point (a month, a day),
// with a crosshair and a small card that follow the pointer. Arrow keys,
// Home and End move it too, so it works without a mouse.
//
// Adapted from Panelo UI's "Revenue Lines" chart (MIT licence, copyright
// (c) 2026 Raycanvas, https://github.com/raycanvas-ai/paneloui). Changed for
// the portal: it takes its data as props instead of sample numbers, uses
// the portal's colour variables so it follows the dark and light themes,
// and draws nothing with style="..." in the server HTML (our Content
// Security Policy blocks that; see css-size.tsx). Everything placed by
// percentage is drawn only after the page has loaded in the browser.
//
// The server formats every word and number (months, money, hours), so this
// file has no text of its own and works in every language.
import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

export type TrendPoint = {
  // The number the line follows.
  value: number;
  // Short label under the chart ("Nov").
  label: string;
  // First line of the card ("November 2026").
  title: string;
  // The rows of the card: [label, value] pairs. The first row is shown in bold.
  rows: [string, string][];
};

type Props = {
  points: TrendPoint[];
  // Gridlines up the side: value plus its label ("10 h").
  ticks: { value: number; label: string }[];
  // Read out by screen readers for the chart as a whole.
  label: string;
  // True when the last point is a period still running (this month so far).
  // Its segment is drawn dashed, so it doesn't read as a drop.
  lastIsPartial?: boolean;
  // Label under the last point when it is partial ("So far").
  partialLabel?: string;
  testId?: string;
};

// The drawing area in SVG units. The <svg> stretches to its box, so HTML
// parts placed with the same percentages line up at any width.
const VW = 1000;
const VH = 300;

// False on the server and during hydration, true once the page runs in the
// browser. Used to hold back the parts that need inline sizes.
const noop = () => () => {};
function useInBrowser() {
  return useSyncExternalStore(noop, () => true, () => false);
}

export function TrendChart({ points, ticks, label, lastIsPartial = false, partialLabel, testId }: Props) {
  const gradient = `trend-${useId().replace(/[^\w-]/g, "")}`;
  const plot = useRef<HTMLDivElement>(null);
  const inBrowser = useInBrowser();
  // The point under the pointer or chosen with the keyboard; null = resting.
  const [hover, setHover] = useState<number | null>(null);

  const last = points.length - 1;
  // The top of the scale: the highest tick or the highest value, whichever is bigger.
  const max = Math.max(1, ...ticks.map((t) => t.value), ...points.map((p) => p.value));
  const clamp = (i: number) => Math.min(last, Math.max(0, i));
  const index = clamp(hover ?? last);
  const point = points[index];

  // Point i's position: x as a share of the width, y in SVG units.
  const pct = (i: number) => (last === 0 ? 50 : (i / last) * 100);
  const y = (v: number) => (1 - v / max) * VH;
  const top = (v: number) => `${(y(v) / VH) * 100}%`;
  const xy = (i: number) => `${((pct(i) / 100) * VW).toFixed(1)} ${y(points[i].value).toFixed(1)}`;

  // The solid line stops one point early when the last period is still running.
  const solidEnd = lastIsPartial && last > 0 ? last - 1 : last;
  const solid = points.slice(0, solidEnd + 1).map((_, i) => `${i ? "L" : "M"}${xy(i)}`).join(" ");
  const full = points.map((_, i) => `${i ? "L" : "M"}${xy(i)}`).join(" ");

  // Turns a pointer position into the nearest point.
  const track = (clientX: number) => {
    const box = plot.current?.getBoundingClientRect();
    if (box && last > 0) setHover(clamp(Math.round(((clientX - box.left) / box.width) * last)));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const next = ({ ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setHover(clamp(next));
  };

  if (points.length === 0) return null;

  // Every how many points a label is shown: about 8 labels at most.
  const labelStep = Math.max(1, Math.ceil(points.length / 8));

  // The card sits beside the crosshair, never on it, and flips sides past the middle.
  const at = pct(index);
  const cardLeft = at > 50 ? `max(0px, calc(${at}% - 12rem - 12px))` : `min(calc(100% - 12rem), calc(${at}% + 12px))`;
  // What a screen reader hears for the chosen point.
  const spoken = [point.title, ...point.rows.map(([k, v]) => `${k} ${v}`)].join(", ");

  return (
    <div className="select-none" data-testid={testId}>
      <div className="flex gap-3">
        <div
          ref={plot}
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index}
          aria-valuetext={spoken}
          onPointerDown={(e) => track(e.clientX)}
          onPointerMove={(e) => track(e.clientX)}
          onPointerLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={onKeyDown}
          // pan-y: a vertical swipe still scrolls the page, a sideways one scrubs.
          className="relative h-48 min-w-0 flex-1 cursor-crosshair touch-pan-y rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue focus-visible:ring-offset-4 focus-visible:ring-offset-bg sm:h-56"
        >
          <svg viewBox={`0 0 ${VW} ${VH}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden="true">
            <defs>
              <linearGradient id={gradient} className="text-blue" x1="0" y1="0" x2="0" y2={VH} gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>
            {/* Gridlines: dashed, with a solid baseline. */}
            {[...ticks.map((t) => t.value), 0].map((v) => (
              <line key={v} x1={0} x2={VW} y1={y(v)} y2={y(v)} className="text-hair" stroke="currentColor"
                strokeWidth={v === 0 ? 1.5 : 1} strokeDasharray={v === 0 ? undefined : "2 4"} vectorEffect="non-scaling-stroke" />
            ))}
            {/* The soft area under the whole line. */}
            <path d={`${full} L${VW} ${VH} L0 ${VH} Z`} fill={`url(#${gradient})`} />
            {/* The line: solid for whole periods, dashed into a period still running. */}
            <path d={solid} className="text-blue" fill="none" stroke="currentColor" strokeWidth={2.5}
              strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            {solidEnd < last && (
              <path d={`M${xy(solidEnd)} L${xy(last)}`} className="text-blue" fill="none" stroke="currentColor" strokeWidth={2.5}
                strokeDasharray="5 5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            )}
            {hover !== null && (
              <line x1={(at / 100) * VW} x2={(at / 100) * VW} y1={0} y2={VH} className="text-ink-3" stroke="currentColor"
                strokeOpacity={0.5} vectorEffect="non-scaling-stroke" />
            )}
          </svg>

          {/* The dot (round even though the SVG stretches) and the card.
              Browser only: they are placed with inline sizes. */}
          {inBrowser && (
            <span className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-bg bg-blue shadow-sm"
              style={{ left: `${at}%`, top: top(point.value) }} />
          )}
          {inBrowser && hover !== null && (
            <div aria-hidden="true" style={{ left: cardLeft }}
              className="pointer-events-none absolute top-1 z-10 w-48 rounded-xl border border-hair bg-bg/95 p-2.5 shadow-lg backdrop-blur">
              <p className="text-[11px] font-medium text-ink-3">{point.title}</p>
              <dl className="mt-1.5 flex flex-col gap-1 text-xs">
                {point.rows.map(([k, v], i) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <dt className="flex items-center gap-1.5 text-ink-2">
                      {i === 0 && <span className="h-0.5 w-3 rounded-full bg-blue" />}
                      {k}
                    </dt>
                    <dd className={`tabular-nums ${i === 0 ? "font-semibold" : "text-ink-2"}`}>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>

        {/* Tick labels up the right side. */}
        <div aria-hidden="true" className="relative w-10 shrink-0 text-[11px] tabular-nums text-ink-3">
          {inBrowser && ticks.map((t) => (
            <span key={t.value} className="absolute start-0 -translate-y-1/2 whitespace-nowrap" style={{ top: top(t.value) }}>{t.label}</span>
          ))}
        </div>
      </div>

      {/* Point labels along the bottom; mr-13 = the tick column (w-10) + gap-3.
          With many points (days of a month) only every few get a label,
          counted back from the last, so they never run into each other. */}
      <div aria-hidden="true" className="relative mr-13 mt-2.5 h-4 text-[11px] text-ink-3">
        {inBrowser && points.map((p, i) => ((last - i) % labelStep !== 0 && i !== index) ? null : (
          <span key={i} style={{ left: `${pct(i)}%` }}
            className={`absolute whitespace-nowrap ${i === last ? "-translate-x-full" : i === 0 ? "" : "-translate-x-1/2"} ${i === index ? "font-medium text-ink" : ""}`}>
            {i === last && lastIsPartial && partialLabel ? partialLabel : p.label}
          </span>
        ))}
      </div>
    </div>
  );
}
