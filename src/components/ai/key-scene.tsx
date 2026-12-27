// The small picture shown while an API key is being tested: MioDio on the
// left, the AI provider on the right, and a dotted line between them. A soft
// light goes back and forth along the line, like a question and its answer.
// When the key is saved the line becomes solid and a small tick appears.
//
// It is decoration, not a measure of progress: it plays for as long as the
// test takes. The words under it say what is happening.
//
// All movement is in globals.css (.key-scene), because the portal's security
// rules block style="..." in the page. People who ask their device for less
// motion see the same picture standing still.

// The M of the MioDio logo (from public/brand/mark-white.svg).
const M = "M225.28 278.04H326.77L458.79 558.94L590.81 278.04H692.29V727.1H597.1V480.59L481.24 727.1H436.33L320.48 480.59V727.1H225.28Z";

// The line between the two tiles.
const LINE = "M42 18 H158";

export function KeyScene({ name, done }: { name: string; done: boolean }) {
  return (
    <svg viewBox="0 0 200 36" aria-hidden="true" className={`key-scene h-9 w-50 ${done ? "key-scene-done" : ""}`}>
      {/* MioDio's tile. The logo is drawn on a big sheet, so it is moved and made smaller. */}
      <rect className="key-tile" x="1" y="2" width="32" height="32" rx="9" />
      <path className="key-letter" d={M} transform="translate(17 18) scale(0.032) translate(-458.8 -502.6)" />
      {/* The provider's tile, with the first letter of its name. */}
      <rect className="key-tile" x="167" y="2" width="32" height="32" rx="9" />
      <text className="key-letter" x="183" y="18" fontSize="15" fontWeight="600" textAnchor="middle" dominantBaseline="central">
        {name.charAt(0).toUpperCase()}
      </text>
      <path className="key-dots" d={LINE} />
      {/* pathLength={100}: the line counts as 100 long, which keeps the numbers in the CSS simple. */}
      <path className="key-light" d={LINE} pathLength={100} />
      {done && (
        <g className="key-tick">
          <circle cx="100" cy="18" r="8" />
          <path d="M96.5 18.2 L99 20.7 L103.7 15.6" />
        </g>
      )}
    </svg>
  );
}
