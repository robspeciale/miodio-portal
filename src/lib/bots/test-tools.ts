// The test site's extra tools (MCC bots part 3, Rob 2026-12-21). On only
// where the environment variable PORTAL_TEST_TOOLS is "1" (the staging
// project). The live portal never shows them.
export const testToolsOn = () => process.env.PORTAL_TEST_TOOLS === "1";
