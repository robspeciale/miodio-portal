// Draws the phone app's icons (the PNG files in public/icons/) from the
// MioDio mark in src/components/logo.tsx: three threads tightening into one line.
// The PNGs are committed, so this only needs running again if the logo changes:
//
//   node --experimental-strip-types scripts/make-icons.ts
//
// It uses "sharp", the image library Next.js already installs for its own
// image resizing, so no new dependency is added for it.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

// Colors from src/app/globals.css (dark theme): page background, ice, blue.
const BG = "#060607";
const ICE = "#7cc4ff";
const BLUE = "#0a84ff";

// The mark itself, exactly the paths of logo.tsx (a 22 x 22 drawing),
// moved and scaled so it is `size` wide with its center at (cx, cy).
function mark(cx: number, cy: number, size: number, ice = ICE, blue = BLUE) {
  const s = size / 22;
  return `<g transform="translate(${cx - 11 * s} ${cy - 11 * s}) scale(${s})" fill="none" stroke-linecap="round">
    <path d="M1 5c5 0 6 6 11 6h9" stroke="${ice}" stroke-width="1.4" opacity=".75"/>
    <path d="M1 11h20" stroke="${blue}" stroke-width="1.8"/>
    <path d="M1 17c5 0 6-6 11-6h9" stroke="${ice}" stroke-width="1.4" opacity=".75"/>
  </g>`;
}

const svg = (size: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;

// "any" icon: a rounded dark tile with a faint edge, the mark filling most of it.
const tile = (n: number) => svg(n,
  `<rect x="0" y="0" width="${n}" height="${n}" rx="${n * 0.22}" fill="${BG}"/>
   <rect x="${n * 0.005}" y="${n * 0.005}" width="${n * 0.99}" height="${n * 0.99}" rx="${n * 0.218}"
     fill="none" stroke="#ffffff" stroke-opacity=".1" stroke-width="${n * 0.01}"/>
   ${mark(n / 2, n / 2, n * 0.62)}`);

// "maskable" and Apple icons: the phone cuts its own shape, so the tile fills
// the whole square and the mark stays inside the middle 60% (the safe zone).
const fullBleed = (n: number) => svg(n, `<rect width="${n}" height="${n}" fill="${BG}"/>${mark(n / 2, n / 2, n * 0.5)}`);

// The small badge Android shows in the status bar: only its shape is used,
// so it is the mark in plain white on a see-through background.
const badge = (n: number) => svg(n, mark(n / 2, n / 2, n * 0.84, "#ffffff", "#ffffff"));

const out = join(import.meta.dirname, "..", "public", "icons");
mkdirSync(out, { recursive: true });
const files: [string, string][] = [
  ["icon-192.png", tile(192)],
  ["icon-512.png", tile(512)],
  ["icon-maskable-512.png", fullBleed(512)],
  ["apple-touch-icon.png", fullBleed(180)],
  ["badge-96.png", badge(96)],
];
for (const [name, image] of files) {
  await sharp(Buffer.from(image)).png({ compressionLevel: 9 }).toFile(join(out, name));
  console.log(`wrote public/icons/${name}`);
}
