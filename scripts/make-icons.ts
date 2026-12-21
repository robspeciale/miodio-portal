// Draws the phone app's icons (the PNG files in public/icons/) from the
// official MioDio Brand Kit v1.0 files in public/brand/. The kit rule is to
// use the supplied files as they are, so this only resizes them; it never
// redraws or recolors the mark. The PNGs are committed, so this only needs
// running again if the kit files change:
//
//   node --experimental-strip-types scripts/make-icons.ts
//
// It uses "sharp", the image library Next.js already installs for its own
// image resizing, so no new dependency is added for it.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const root = join(import.meta.dirname, "..");
const kit = (name: string) => readFileSync(join(root, "public", "brand", name));

// The kit's icons (all 1024 x 1024 drawings):
//   icon-dark-rounded.svg  the app icon with rounded corners: the "any" icons
//   icon-dark-square.svg   the same icon filling the whole square: phones cut
//                          their own shape from it (maskable, Apple). The mark
//                          already sits inside the middle safe zone.
//   mark-white.svg         the mark (M + cursor) in plain white on nothing:
//                          Android's small status-bar badge uses only its shape.
const files: [string, Buffer, number][] = [
  ["icon-192.png", kit("icon-dark-rounded.svg"), 192],
  ["icon-512.png", kit("icon-dark-rounded.svg"), 512],
  ["icon-maskable-512.png", kit("icon-dark-square.svg"), 512],
  ["apple-touch-icon.png", kit("icon-dark-square.svg"), 180],
  ["badge-96.png", kit("mark-white.svg"), 96],
];

const out = join(root, "public", "icons");
mkdirSync(out, { recursive: true });
for (const [name, image, size] of files) {
  // density 300: draw the SVG sharply before shrinking it to the icon size.
  await sharp(image, { density: 300 }).resize(size, size).png({ compressionLevel: 9 }).toFile(join(out, name));
  console.log(`wrote public/icons/${name}`);
}
