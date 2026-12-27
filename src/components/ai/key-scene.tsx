// The picture shown while an API key is being tested: strands of light run
// into a glass lens and out again, and the lens turns. When the key is
// saved the lens lights up and a tick draws itself.
//
// It is decoration, not a measure of progress: it plays for as long as the
// test takes. The words next to it say what is happening.
//
// How it moves: every strand is drawn twice, once as a faint line and once
// as a short bright dash. Sliding the dash along the line looks like light
// travelling. All movement is in globals.css (.key-scene), because the
// portal's security rules block style="..." in the page. People who ask
// their device for less motion get a slow, soft glow instead.

// The strands, as curves in a 320 x 120 box. They meet at the lens (160, 60).
const STRANDS = [
  "M-10 14 C60 14 100 56 160 60 S260 100 330 104",
  "M-10 36 C50 38 104 60 160 60 S266 78 330 80",
  "M-10 60 C60 56 104 62 160 60 S260 64 330 58",
  "M-10 84 C54 80 100 62 160 60 S264 44 330 36",
  "M-10 106 C60 106 100 64 160 60 S258 22 330 14",
];

export function KeyScene({ done }: { done: boolean }) {
  return (
    <svg viewBox="0 0 320 120" preserveAspectRatio="xMidYMid slice" aria-hidden="true"
      className={`key-scene h-28 w-full ${done ? "key-scene-done" : ""}`}>
      {/* pathLength={100}: every strand counts as 100 long, so one rule in the CSS fits all. */}
      <g className="key-strands">{STRANDS.map((d) => <path key={d} d={d} pathLength={100} />)}</g>
      <g className="key-glow">{STRANDS.map((d) => <path key={d} d={d} pathLength={100} />)}</g>
      <g className="key-light">{STRANDS.map((d) => <path key={d} d={d} pathLength={100} />)}</g>
      {/* The lens: a soft halo, the glass, and two arcs that turn against each other. */}
      <circle className="key-halo" cx="160" cy="60" r="40" />
      <circle className="key-glass" cx="160" cy="60" r="25" />
      <circle className="key-arc" cx="160" cy="60" r="25" pathLength={100} />
      <circle className="key-arc key-arc-back" cx="160" cy="60" r="31" pathLength={100} />
      {done
        ? <path className="key-tick" d="M149.5 60.5 L157 68 L171 52.5" pathLength={100} />
        : <circle className="key-core" cx="160" cy="60" r="5" />}
    </svg>
  );
}
