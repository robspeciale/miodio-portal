// Records which English each text in a translation file was written from.
//
//   node --experimental-strip-types scripts/i18n-sources.ts es
//
// Writes src/i18n/sources/<language>.json: for every key in
// messages/<language>.json, the SHA-256 hash of the English text in
// messages/en.json right now. Team > Content > Translations compares these
// hashes with the English to show which file texts are out of date.
//
// Run it ONLY after checking that messages/<language>.json matches the
// current English (for example after editing the file, or after copying
// approved translations into it). Keys that are not in English are reported
// and left out: the file must not hold stray keys (a test checks this).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Tree = { [key: string]: string | Tree };
const flatten = (tree: Tree, prefix = ""): Record<string, string> =>
  Object.entries(tree).reduce<Record<string, string>>((out, [k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    return typeof v === "string" ? { ...out, [path]: v } : { ...out, ...flatten(v, path) };
  }, {});

const language = process.argv[2];
if (!language || !/^[a-z]{2}$/.test(language) || language === "en") {
  console.error("Usage: i18n-sources.ts <language code, not en>");
  process.exit(1);
}
const root = join(import.meta.dirname, "..");
const read = (file: string) => flatten(JSON.parse(readFileSync(join(root, file), "utf8")) as Tree);
const english = read("messages/en.json");
const translated = read(`messages/${language}.json`);

const out: Record<string, string> = {};
for (const key of Object.keys(translated)) {
  if (english[key] === undefined) {
    console.error(`not in English, skipped: ${key}`);
    continue;
  }
  out[key] = createHash("sha256").update(english[key], "utf8").digest("hex");
}
writeFileSync(join(root, `src/i18n/sources/${language}.json`), JSON.stringify(out, null, 1) + "\n");
console.log(`${Object.keys(out).length} texts recorded for ${language}`);
