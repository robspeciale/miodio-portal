// The MioDio logo, from the official MioDio Brand Kit v1.0 (public/brand/).
// Kit rule: always use the supplied files. Never retype, recolor or stretch
// the name; the blue cursor between "Mio" and "Dio" is part of the logo.
//
// The portal has a dark and a light theme, so both kit files are on the page
// and the theme picks one with CSS (no script, no inline style, so the
// portal's Content Security Policy is happy):
//   - logo-light.svg: the "Color" logo (dark "Mio"), for light backgrounds
//   - logo-dark.svg:  the "Reversed for dark" logo (white "Mio"), for dark ones
// The kit's minimum size is 100 px wide on screen; this draws it at 116 px.

type Props = {
  /** true = the logo always sits on a dark background, whatever the theme
   *  (the sign-in page's fiber panel). */
  onDark?: boolean;
};

// The kit files are 4517 x 1533, so 116 px wide is about 39 px tall.
const W = 116;
const H = 39;

export function Logo({ onDark = false }: Props) {
  if (onDark) {
    // eslint-disable-next-line @next/next/no-img-element -- a plain <img> shows the kit SVG exactly as supplied
    return <img src="/brand/logo-dark.svg" alt="MioDio" width={W} height={H} className="block h-auto w-[116px]" />;
  }
  return (
    <span className="inline-flex">
      {/* Light theme: the Color logo. Hidden when the dark theme is on. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> shows the kit SVG exactly as supplied */}
      <img src="/brand/logo-light.svg" alt="MioDio" width={W} height={H} className="block h-auto w-[116px] dark:hidden" />
      {/* Dark theme: the Reversed-for-dark logo. Hidden in the light theme. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- a plain <img> shows the kit SVG exactly as supplied */}
      <img src="/brand/logo-dark.svg" alt="MioDio" width={W} height={H} className="hidden h-auto w-[116px] dark:block" />
    </span>
  );
}
