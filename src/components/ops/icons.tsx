// The menu icon for the ops dashboard: three rising bars. Drawn in SVG (no
// image files, no outside requests); it takes the text color around it.
export const OpsIcon = () => (
  <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 20h16" />
    <rect x="5" y="12" width="3.5" height="6" rx="1" />
    <rect x="10.25" y="8" width="3.5" height="10" rx="1" />
    <rect x="15.5" y="4" width="3.5" height="14" rx="1" />
  </svg>
);
