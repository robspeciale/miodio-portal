// The MioDio brand mark: three threads tightening into one line, plus the word mark.
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-display text-lg font-semibold tracking-tight">
      <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <path d="M1 5c5 0 6 6 11 6h9" stroke="var(--ice)" strokeWidth="1.4" strokeLinecap="round" opacity=".75" />
        <path d="M1 11h20" stroke="var(--blue)" strokeWidth="1.8" strokeLinecap="round" />
        <path d="M1 17c5 0 6-6 11-6h9" stroke="var(--ice)" strokeWidth="1.4" strokeLinecap="round" opacity=".75" />
      </svg>
      <span>
        Mio<b className="text-blue">Dio</b>
      </span>
    </span>
  );
}
