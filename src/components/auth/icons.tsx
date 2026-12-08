// Small line icons used on the sign-in screen. Drawn in SVG (no image files,
// no outside requests), and they take the text color around them.
const base = {
  width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true,
};

export function GoogleIcon() {
  // Google's "G" in a white disc, as on the mockup.
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="#fff" stroke="#0b1220" strokeOpacity=".2" />
      <text x="12" y="16.4" textAnchor="middle" fontSize="13" fontWeight="700" fontFamily="Arial, sans-serif" fill="#0b1220">G</text>
    </svg>
  );
}

export function FingerprintIcon() {
  return (
    <svg {...base}>
      <path d="M12 11v3a7 7 0 0 1-1.2 4" />
      <path d="M8.5 10.5a3.5 3.5 0 0 1 7 0V13a11 11 0 0 1-.7 4" />
      <path d="M5.3 8.5A7.5 7.5 0 0 1 19.5 11v1.5" />
      <path d="M5 12.5v.5a10 10 0 0 0 1 4.4" />
      <path d="M7.5 4.5a8.5 8.5 0 0 1 9 0" />
    </svg>
  );
}

export function MailIcon() {
  return (
    <svg {...base}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 6 8.5-6" />
    </svg>
  );
}

export function SignInIcon() {
  return (
    <svg {...base}>
      <path d="M10 17l5-5-5-5" />
      <path d="M15 12H3" />
      <path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5" />
    </svg>
  );
}
