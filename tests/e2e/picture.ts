// Saves a picture of a page under .shots/, for a person to look at later.
// The pictures check nothing themselves. Now and then the test browser answers
// "Unable to capture screenshot" for no reason of ours, and that used to stop
// a test halfway and fail every test after it. So for exactly that error the
// picture is tried again, twice at most. Any other error fails the test at once.
type Pictured = { screenshot(options: { path: string; fullPage?: boolean }): Promise<unknown> };

export async function savePicture(page: Pictured, options: { path: string; fullPage?: boolean }) {
  for (let left = 2; ; left--) {
    try {
      await page.screenshot(options);
      return;
    } catch (error) {
      if (left === 0 || !String(error).includes("Unable to capture screenshot")) throw error;
      console.log(`Picture failed, trying again: ${options.path}`);
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}
