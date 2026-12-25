// The browser tests' picture helper: tries again only for the browser's own hiccup.
import { expect, it, vi } from "vitest";
import { savePicture } from "./e2e/picture";

const hiccup = new Error("Protocol error (Page.captureScreenshot): Unable to capture screenshot");
const at = { path: "x.png" };

it("tries again after the browser's hiccup", async () => {
  const screenshot = vi.fn().mockRejectedValueOnce(hiccup).mockResolvedValue(null);
  await savePicture({ screenshot }, at);
  expect(screenshot).toHaveBeenCalledTimes(2);
});

it("gives up after three tries, and at once for any other error", async () => {
  const always = vi.fn().mockRejectedValue(hiccup);
  await expect(savePicture({ screenshot: always }, at)).rejects.toThrow("Unable to capture");
  expect(always).toHaveBeenCalledTimes(3);
  const other = vi.fn().mockRejectedValue(new Error("Target page has been closed"));
  await expect(savePicture({ screenshot: other }, at)).rejects.toThrow("closed");
  expect(other).toHaveBeenCalledTimes(1);
});
