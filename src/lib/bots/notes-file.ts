// Reads the text out of an uploaded Strategy Session notes file, so the AI
// can write the proposal's bots from it (MCC bots, part 2).
//
// Takes: plain text (.txt), Markdown (.md) and Word (.docx). A .docx file is
// a zip folder; the words are in word/document.xml. This reads that one
// entry with Node's own zip tools (no extra package), then turns the Word
// paragraphs into lines. Other types (PDF, old .doc, images) are refused
// with "unsupported", and the screen asks to paste the text instead.
//
// Nothing here is kept: the text goes to the AI once and is then dropped.
import { inflateRawSync } from "node:zlib";

export const NOTES_MAX_BYTES = 3 * 1024 * 1024; // the file itself
export const NOTES_MAX_CHARS = 60_000; // the text sent to the AI

export type NotesResult = { ok: true; text: string } | { ok: false; reason: "unsupported" | "tooBig" | "empty" | "unreadable" };

// Picks the reader from the file name's ending.
export function readNotes(fileName: string, bytes: Uint8Array): NotesResult {
  if (bytes.byteLength > NOTES_MAX_BYTES) return { ok: false, reason: "tooBig" };
  const ending = fileName.toLowerCase().split(".").pop() ?? "";
  let text: string | null;
  if (ending === "txt" || ending === "md" || ending === "markdown") text = new TextDecoder("utf-8").decode(bytes);
  else if (ending === "docx") text = docxText(bytes);
  else return { ok: false, reason: "unsupported" };
  if (text === null) return { ok: false, reason: "unreadable" };
  return cleanNotes(text);
}

// Tidies pasted or extracted text: same line endings, no runs of blank lines,
// cut to the size the AI is sent.
export function cleanNotes(raw: string): NotesResult {
  const text = raw.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, NOTES_MAX_CHARS);
  return text ? { ok: true, text } : { ok: false, reason: "empty" };
}

// ---------------------------------------------------------------------
// .docx: find word/document.xml in the zip and turn it into lines.
// ---------------------------------------------------------------------
function docxText(bytes: Uint8Array): string | null {
  const xml = zipEntry(bytes, "word/document.xml");
  if (xml === null) return null;
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n") // each Word paragraph ends a line
    .replace(/<[^>]+>/g, "") // drop every other tag
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

// One file inside a zip, as text, or null when it is not there or broken.
// A zip ends with a "central directory": a list of its files, each pointing
// at a "local header" that comes just before the file's (usually deflated) bytes.
export function zipEntry(bytes: Uint8Array, name: string): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end-of-directory record (signature 0x06054b50) sits in the last 64 KB.
  let end = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true); // where the directory starts
  for (let n = 0; n < count && at + 46 <= bytes.byteLength; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) return null;
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const entryName = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    if (entryName === name) {
      if (view.getUint32(local, true) !== 0x04034b50) return null;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + size);
      try {
        // 0: stored as is; 8: deflated. Word uses 8.
        const raw = method === 0 ? data : method === 8 ? inflateRawSync(data, { maxOutputLength: 20 * 1024 * 1024 }) : null;
        return raw ? new TextDecoder("utf-8").decode(raw) : null;
      } catch {
        return null;
      }
    }
    at += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}
