// Small helpers for message files (messages/<language>.json).
//
// A message file is a tree: { "client": { "nav": { "home": "Home" } } }.
// The translation screens work with flat keys instead ("client.nav.home"),
// one text each. This file turns one form into the other and builds the
// texts a page is shown with:
//
//   English  <-  the language's file  <-  approved database rows
//
// Each layer only REPLACES texts that exist in English, and only when the
// replacement keeps the English placeholders (./icu.ts). So a key that is
// missing or broken in a translation simply shows the English text: a
// person never sees a raw key or a formatting error.
//
// No server-only import: pure code, used by the server and the tests.
import { createHash } from "node:crypto";
import { checkTranslation } from "./icu";

export type MessageTree = { [key: string]: string | MessageTree };
export type FlatMessages = Record<string, string>;

// { a: { b: "x" } } -> { "a.b": "x" }
export function flatten(tree: MessageTree, prefix = ""): FlatMessages {
  const out: FlatMessages = {};
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out[path] = value;
    else Object.assign(out, flatten(value, path));
  }
  return out;
}

// { "a.b": "x" } -> { a: { b: "x" } }
export function unflatten(flat: FlatMessages): MessageTree {
  const out: MessageTree = {};
  for (const [path, value] of Object.entries(flat)) {
    const parts = path.split(".");
    let node = out;
    for (const part of parts.slice(0, -1)) {
      const next = node[part];
      if (typeof next !== "object") node[part] = {};
      node = node[part] as MessageTree;
    }
    node[parts[parts.length - 1]] = value;
  }
  return out;
}

// SHA-256 (hex) of an English text: stored with a translation so the team
// sees when the English changed afterwards. The same function is used for
// screen texts and (title + "\n\n" + text) of help pages.
export const sourceHash = (english: string) => createHash("sha256").update(english, "utf8").digest("hex");

// The translated texts that may be shown: those whose key exists in English
// and whose placeholders match the English. Everything else is left out
// (and so falls back to English).
export function usableTranslations(english: FlatMessages, translated: FlatMessages): FlatMessages {
  const out: FlatMessages = {};
  for (const [key, text] of Object.entries(translated)) {
    const source = english[key];
    if (source === undefined || typeof text !== "string" || text === "") continue;
    if (checkTranslation(source, text).ok) out[key] = text;
  }
  return out;
}

// The full tree a page is shown with: English, then each layer in order
// (the language's file, then approved database rows), each checked first.
export function buildMessages(english: MessageTree, ...layers: FlatMessages[]): MessageTree {
  const flatEnglish = flatten(english);
  const merged: FlatMessages = { ...flatEnglish };
  for (const layer of layers) Object.assign(merged, usableTranslations(flatEnglish, layer));
  return unflatten(merged);
}
