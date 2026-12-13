// Checks that a translation kept the "moving parts" of its English text.
//
// Screen texts in messages/en.json use the ICU message format that next-intl
// reads: {name} is filled in by the code, {count, plural, one {...} other {...}}
// picks words by number, {kind, select, a {...} other {...}} picks words by a
// value, and <b>...</b> wraps words in a tag. If a translation renames,
// drops or adds one of these, the screen shows a wrong or broken text. So
// every translation (an AI draft or a person's edit) passes this check
// before it is saved, and again before the portal shows it.
//
// The check uses the same parser family as next-intl (@formatjs), so a text
// that passes here is one next-intl can read.
//
// No server-only import: pure code, used by the server and the tests.
import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";

// Why a translation was refused (the screen shows a message for each).
export type IcuProblem = "unreadable" | "placeholders" | "plural" | "select";
export type IcuCheck = { ok: true } | { ok: false; problem: IcuProblem; detail: string };

// One readable entry per moving part, e.g. "arg:name", "plural:count",
// "tag:b". Sorted, with repeats kept once, so two texts compare easily.
type Shape = { parts: Set<string>; plurals: Map<string, Set<string>>; selects: Map<string, Set<string>> };

function walk(elements: MessageFormatElement[], shape: Shape) {
  for (const el of elements) {
    switch (el.type) {
      case TYPE.argument: shape.parts.add(`arg:${el.value}`); break;
      case TYPE.number: shape.parts.add(`number:${el.value}`); break;
      case TYPE.date: shape.parts.add(`date:${el.value}`); break;
      case TYPE.time: shape.parts.add(`time:${el.value}`); break;
      case TYPE.tag:
        shape.parts.add(`tag:${el.value}`);
        walk(el.children, shape);
        break;
      case TYPE.plural:
      case TYPE.select: {
        const kind = el.type === TYPE.plural ? "plural" : "select";
        shape.parts.add(`${kind}:${el.value}`);
        const map = el.type === TYPE.plural ? shape.plurals : shape.selects;
        const keys = map.get(el.value) ?? new Set<string>();
        for (const [key, option] of Object.entries(el.options)) {
          keys.add(key);
          walk(option.value, shape);
        }
        map.set(el.value, keys);
        break;
      }
      default: break;   // plain words and "#" (the number inside a plural)
    }
  }
}

// The shape of one text, or null when it is not a valid message.
function shapeOf(text: string): Shape | null {
  try {
    const shape: Shape = { parts: new Set(), plurals: new Map(), selects: new Map() };
    walk(parse(text), shape);
    return shape;
  } catch {
    return null;
  }
}

const sorted = (s: Set<string>) => [...s].sort().join(", ");

// Compares a translation with its English source:
//   * it must be a valid message;
//   * the same placeholders, numbers, dates, plurals, selects and tags, by
//     name (nothing renamed, dropped or added);
//   * each plural keeps an "other" case and every exact case ("=0") of the
//     English (languages may add or skip "one", "many" and so on);
//   * each select keeps exactly the English's cases (the code passes those
//     values, so a renamed case would never be picked).
export function checkTranslation(source: string, translation: string): IcuCheck {
  const want = shapeOf(source);
  const got = shapeOf(translation);
  // An English text the parser cannot read is compared as plain text.
  if (!got) return { ok: false, problem: "unreadable", detail: "" };
  if (!want) return { ok: true };
  if (sorted(want.parts) !== sorted(got.parts)) {
    return { ok: false, problem: "placeholders", detail: sorted(want.parts) };
  }
  for (const [name, keys] of want.plurals) {
    const mine = got.plurals.get(name) ?? new Set<string>();
    const exact = [...keys].filter((k) => k.startsWith("="));
    if (!mine.has("other") || exact.some((k) => !mine.has(k))) {
      return { ok: false, problem: "plural", detail: name };
    }
  }
  for (const [name, keys] of want.selects) {
    if (sorted(keys) !== sorted(got.selects.get(name) ?? new Set())) {
      return { ok: false, problem: "select", detail: name };
    }
  }
  return { ok: true };
}
