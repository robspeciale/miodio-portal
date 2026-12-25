// Loaded into the portal's server ONLY for the browser tests
// (NODE_OPTIONS="--import ./tests/e2e/pretend-google.mjs"): what the server
// would send to Google Calendar goes to the pretend Google that
// tests/e2e/calendar.test.ts runs on this machine. Never used on Vercel.
const PRETEND = "http://127.0.0.1:8790";
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  return ["oauth2.googleapis.com", "www.googleapis.com"].includes(url.hostname)
    ? real(`${PRETEND}${url.pathname}${url.search}`, init)
    : real(input, init);
};
