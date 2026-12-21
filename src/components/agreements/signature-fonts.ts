// The six handwriting styles for a typed signature. Rob asked (2026-12-20)
// for styles that look clearly different from each other, so each one is a
// different kind of hand: formal script, bold autograph, quick pen, neat
// marker, fine nib and loose real ink.
// All are free fonts (SIL Open Font License, Homemade Apple: Apache 2.0)
// served from the portal itself (src/assets/fonts, licenses beside them),
// never from Google. None is preloaded: a page downloads a style only when
// it shows it.
import localFont from "next/font/local";
import type { SignatureStyleId } from "@/lib/agreements/signature-styles";

const greatVibes = localFont({ src: "../../assets/fonts/GreatVibes-Regular.ttf", display: "swap", preload: false });
const mrDafoe = localFont({ src: "../../assets/fonts/MrDafoe-Regular.ttf", display: "swap", preload: false });
const nothingYouCouldDo = localFont({ src: "../../assets/fonts/NothingYouCouldDo-Regular.ttf", display: "swap", preload: false });
// Caveat is one "variable" file holding every weight from 400 to 700.
const caveat = localFont({ src: "../../assets/fonts/Caveat-Variable.ttf", weight: "400 700", display: "swap", preload: false });
const herrVonMuellerhoff = localFont({ src: "../../assets/fonts/HerrVonMuellerhoff-Regular.ttf", display: "swap", preload: false });
const homemadeApple = localFont({ src: "../../assets/fonts/HomemadeApple-Regular.ttf", display: "swap", preload: false });

// id: what is stored with the signature (signatures.typed_style).
// Its name on the Type tab is in messages/*.json, proposal.pad.styles.<id>.
// className: puts the font on an element (no inline styles, see src/lib/csp.ts).
// family: the CSS font name, for drawing the name on a canvas.
// sample / preview: text sizes for the small tile and the big preview.
//   Some hands are much wider than others, so each gets its own size to
//   keep a usual full name inside its box.
export const SIGNATURE_STYLES: readonly { id: SignatureStyleId; className: string; family: string; sample: string; preview: string }[] = [
  { id: "classic", className: greatVibes.className, family: greatVibes.style.fontFamily, sample: "text-2xl sm:text-3xl", preview: "text-5xl" },
  { id: "autograph", className: mrDafoe.className, family: mrDafoe.style.fontFamily, sample: "text-2xl sm:text-3xl", preview: "text-5xl" },
  { id: "quick", className: nothingYouCouldDo.className, family: nothingYouCouldDo.style.fontFamily, sample: "text-xl sm:text-2xl", preview: "text-4xl" },
  { id: "neat", className: caveat.className, family: caveat.style.fontFamily, sample: "text-2xl sm:text-3xl", preview: "text-5xl" },
  { id: "fine", className: herrVonMuellerhoff.className, family: herrVonMuellerhoff.style.fontFamily, sample: "text-3xl sm:text-4xl", preview: "text-6xl" },
  { id: "ink", className: homemadeApple.className, family: homemadeApple.style.fontFamily, sample: "text-base sm:text-xl", preview: "text-3xl" },
];
export type { SignatureStyleId };
