// The menu icon for the pipeline board: three columns of cards, drawn in SVG
// (no image file); it takes the text color around it.
export const PipelineIcon = () => (
  <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3.5" y="4" width="5" height="11" rx="1.2" />
    <rect x="9.5" y="4" width="5" height="16" rx="1.2" />
    <rect x="15.5" y="4" width="5" height="7" rx="1.2" />
  </svg>
);
