// Enter sends a chat message; Shift + Enter starts a new line (Rob, 2026-12-22).
import { describe, expect, it } from "vitest";
import { isSendKey } from "../src/lib/bots/send-key";

const press = (key: string, extra = {}) => isSendKey({ key, shiftKey: false, isComposing: false, ...extra });

describe("the key that sends a chat message", () => {
  it("is Enter on its own", () => {
    expect(press("Enter")).toBe(true);
    expect(press("a")).toBe(false);
  });
  it("is not Shift + Enter, or Enter while picking a suggested word", () => {
    expect(press("Enter", { shiftKey: true })).toBe(false);
    expect(press("Enter", { isComposing: true })).toBe(false);
  });
});
