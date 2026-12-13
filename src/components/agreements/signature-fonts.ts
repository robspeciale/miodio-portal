// The four handwriting styles for a typed signature (the same fonts
// miodio-sign used). All are SIL Open Font License fonts served from the
// portal itself (src/assets/fonts, licenses beside them), never from Google.
// None is preloaded: a page downloads a style only when it shows it.
import localFont from "next/font/local";

const greatVibes = localFont({ src: "../../assets/fonts/GreatVibes-Regular.ttf", display: "swap", preload: false });
const allura = localFont({ src: "../../assets/fonts/Allura-Regular.ttf", display: "swap", preload: false });
const alexBrush = localFont({ src: "../../assets/fonts/AlexBrush-Regular.ttf", display: "swap", preload: false });
const sacramento = localFont({ src: "../../assets/fonts/Sacramento-Regular.ttf", display: "swap", preload: false });

// id: what is stored with the signature (signatures.typed_style).
// className: puts the font on an element (no inline styles, see src/lib/csp.ts).
// family: the CSS font name, for drawing the name on a canvas.
export const SIGNATURE_STYLES = [
  { id: "classic", label: "Classic", className: greatVibes.className, family: greatVibes.style.fontFamily },
  { id: "flowing", label: "Flowing", className: allura.className, family: allura.style.fontFamily },
  { id: "brush", label: "Brush", className: alexBrush.className, family: alexBrush.style.fontFamily },
  { id: "light", label: "Light", className: sacramento.className, family: sacramento.style.fontFamily },
] as const;
export type SignatureStyleId = (typeof SIGNATURE_STYLES)[number]["id"];
