"use client";

// A rounded pie chart: how one total splits into parts (AI cost per model,
// value per automation). One colour in steps, darkest for the biggest
// share. Pointing at a slice or its legend row lifts it and dims the rest.
//
// Adapted from Panelo UI's "Rounded Pie" chart (MIT licence, copyright
// (c) 2026 Raycanvas, https://github.com/raycanvas-ai/paneloui). Changed for
// the portal: the portal's colour variables (so it follows the dark and
// light themes), the server's own formatted amounts in the legend, and no
// style="..." in the server HTML (our Content Security Policy blocks it).
import { useState } from "react";

export type PieSlice = {
  label: string;
  // The size of the slice. Only the shares matter, so any unit works.
  value: number;
  // The amount shown in the legend, already formatted ("$12.40").
  display: string;
};

type Props = {
  slices: PieSlice[];
  // Read out by screen readers.
  label: string;
  testId?: string;
};

const SIZE = 240;
const R = 112; // outer radius, rounded corners included
const ROUND = 13; // corner radius
const GAP = 7; // space between slices

// Colour steps, darkest first: the main blue mixed into the page colour.
// Written out in full so Tailwind finds them and puts them in the stylesheet.
const SHADES = [
  { fill: "fill-[color-mix(in_oklab,var(--blue)_95%,var(--bg))] stroke-[color-mix(in_oklab,var(--blue)_95%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--blue)_95%,var(--bg))]", text: "fill-white" },
  { fill: "fill-[color-mix(in_oklab,var(--blue)_66%,var(--bg))] stroke-[color-mix(in_oklab,var(--blue)_66%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--blue)_66%,var(--bg))]", text: "fill-white" },
  { fill: "fill-[color-mix(in_oklab,var(--blue)_44%,var(--bg))] stroke-[color-mix(in_oklab,var(--blue)_44%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--blue)_44%,var(--bg))]", text: "fill-ink" },
  { fill: "fill-[color-mix(in_oklab,var(--blue)_28%,var(--bg))] stroke-[color-mix(in_oklab,var(--blue)_28%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--blue)_28%,var(--bg))]", text: "fill-ink" },
  { fill: "fill-[color-mix(in_oklab,var(--blue)_16%,var(--bg))] stroke-[color-mix(in_oklab,var(--blue)_16%,var(--bg))]", chip: "bg-[color-mix(in_oklab,var(--blue)_16%,var(--bg))]", text: "fill-ink" },
];

// Polar to x/y, with 0 at twelve o'clock going clockwise.
const at = (angle: number, radius: number) => [SIZE / 2 + radius * Math.sin(angle), SIZE / 2 - radius * Math.cos(angle)] as const;

// The slice shape, pulled in by the corner radius plus half the gap. A thick
// stroke of the same colour with round joins grows it back out, which
// rounds every corner and keeps the gaps the same width.
//
// Two cases need care, or the shape shoots far outside the circle:
//   * a thin slice (a few percent) has no room for rounded corners, so it
//     is drawn as a plain wedge with no thick stroke ("round: false");
//   * a slice over half the circle has its inner corner near the middle,
//     so that corner is kept close to the centre.
// Exported for the tests, which check every shape stays inside the chart.
export function wedge(start: number, end: number): { d: string; round: boolean } {
  const sweep = end - start;
  const half = sweep / 2;
  const inset = ROUND + GAP / 2;
  const r = R - ROUND;
  const trim = Math.asin(Math.min(1, inset / r));
  // How far from the centre the inner corner sits.
  const apexDistance = sweep >= Math.PI ? inset / Math.max(Math.sin(half), 0.7) : inset / Math.sin(Math.max(half, 1e-6));

  if (half <= trim * 1.2 || apexDistance > r * 0.55) {
    // Thin slice: a plain wedge from the centre, edges pulled in by half the gap.
    const g = Math.min(GAP / 2 / R, half / 3);
    const a = at(start + g, R);
    const b = at(end - g, R);
    const c = at(start + half, Math.min(GAP, R / 4));
    return { d: `M${c[0]},${c[1]} L${a[0]},${a[1]} A${R},${R} 0 0 1 ${b[0]},${b[1]} Z`, round: false };
  }

  const apex = at(start + half, apexDistance);
  const a = at(start + trim, r);
  const b = at(end - trim, r);
  const large = sweep - 2 * trim > Math.PI ? 1 : 0;
  return { d: `M${apex[0]},${apex[1]} L${a[0]},${a[1]} A${r},${r} 0 ${large} 1 ${b[0]},${b[1]} Z`, round: true };
}

export function RoundedPie({ slices, label, testId }: Props) {
  // The slice being pointed at; null = none.
  const [active, setActive] = useState<number | null>(null);
  // Zero and negative parts can't be drawn as slices.
  const data = slices.filter((s) => s.value > 0);
  const total = data.reduce((sum, d) => sum + d.value, 0);
  if (data.length === 0 || total <= 0) return null;

  // Rank by size: the biggest gets the darkest step. Past five slices the
  // lightest step repeats.
  const rank = [...data.keys()].sort((x, y) => data[y].value - data[x].value);
  const shade = (i: number) => SHADES[Math.min(SHADES.length - 1, rank.indexOf(i))];

  // Running totals: slice i starts where the slices before it end.
  const before = data.map((_, i) => data.slice(0, i).reduce((sum, d) => sum + d.value, 0));
  const drawn = data.map((d, i) => {
    const start = (before[i] / total) * 2 * Math.PI;
    const end = ((before[i] + d.value) / total) * 2 * Math.PI;
    const mid = (start + end) / 2;
    const share = d.value / total;
    // Small slices carry their label further out, where there is room.
    const pos = at(mid, R * (share < 0.1 ? 0.74 : share > 0.4 ? 0.5 : 0.64));
    const lift = at(mid, 7);
    // A single slice is a whole circle; the wedge maths needs a sliver less.
    const path = data.length === 1 ? null : wedge(start, end);
    return { ...d, i, path, pos, lift: [lift[0] - SIZE / 2, lift[1] - SIZE / 2], pct: Math.round(share * 100), shade: shade(i) };
  });

  return (
    // @container: the legend goes beside the pie only when the box it sits in
    // (not the whole screen) is wide enough, so it never spills out of a card.
    <div className="@container" data-testid={testId}>
    <div className="flex flex-col items-center gap-6 @lg:flex-row @lg:gap-8">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" className="w-full max-w-[220px] shrink-0 overflow-visible"
        aria-label={`${label}: ${drawn.map((s) => `${s.label} ${s.pct}%`).join(", ")}`}
        onPointerLeave={() => setActive(null)}>
        {drawn.map((s) => {
          const on = active === s.i;
          return (
            // The lift and dimming are set only in the browser, after a
            // pointer moves, so the server HTML has no inline style.
            <g key={s.label} onPointerEnter={() => setActive(s.i)}
              className="transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none"
              style={active === null ? undefined : { transform: on ? `translate(${s.lift[0]}px, ${s.lift[1]}px)` : undefined, opacity: on ? 1 : 0.5 }}>
              {s.path ? (
                <path d={s.path.d} className={s.shade.fill} strokeWidth={s.path.round ? ROUND * 2 : 0} strokeLinejoin="round" />
              ) : (
                <circle cx={SIZE / 2} cy={SIZE / 2} r={R} className={s.shade.fill} strokeWidth={0} />
              )}
              {/* Thin slices have no room for their number; the legend still shows it. */}
              {s.pct >= 8 && (
                <text x={data.length === 1 ? SIZE / 2 : s.pos[0]} y={data.length === 1 ? SIZE / 2 : s.pos[1]}
                  textAnchor="middle" dominantBaseline="central" aria-hidden="true"
                  className={`text-[11px] font-semibold tabular-nums ${s.shade.text}`}>
                  {s.pct}%
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* The legend, biggest first. Each row also lifts its slice. */}
      <ul className="grid w-full max-w-[360px] gap-1 @lg:flex-1">
        {[...drawn].sort((x, y) => y.value - x.value).map((s) => (
          <li key={s.label}>
            <button type="button"
              onPointerEnter={() => setActive(s.i)} onPointerLeave={() => setActive(null)}
              onFocus={() => setActive(s.i)} onBlur={() => setActive(null)}
              className={`flex h-9 w-full cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue ${active === s.i ? "bg-surface-2" : "hover:bg-surface-2/60"}`}>
              <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-[3px] ${s.shade.chip}`} />
              <span className="flex-1 truncate text-start text-ink-2">{s.label}</span>
              <span className="font-mono text-[12px] tabular-nums text-ink-2">{s.display}</span>
              <span className="w-9 text-right font-mono text-[12px] font-medium tabular-nums">{s.pct}%</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
    </div>
  );
}
