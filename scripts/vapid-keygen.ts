// Makes a NEW key pair for push alerts (VAPID) and prints it, for an admin
// to paste into Vercel's environment variables. Run it from the portal folder:
//
//   node --experimental-strip-types scripts/vapid-keygen.ts
//
// It prints four lines, ready to paste (or to add to .env.local):
//   VAPID_PUBLIC_KEY / NEXT_PUBLIC_VAPID_PUBLIC_KEY  the public half, twice
//       (the server signs with it; the browser subscribes with it);
//   VAPID_PRIVATE_KEY  the private half: mark it "Sensitive" in Vercel and
//       never put it in the code, a chat or an email;
//   VAPID_SUBJECT      how push services can reach us.
// The explanations go to the screen's error stream, so the four lines alone
// can be saved to a file: ... vapid-keygen.ts >> .env.local
//
// Replacing a pair that is in use turns off phone alerts on every device:
// each person then turns them on again on Settings > Alerts.
// Nothing is saved to disk and nothing is sent anywhere.
import { generateVAPIDKeys } from "web-push";

const { publicKey, privateKey } = generateVAPIDKeys();
console.error("New push (VAPID) key pair. Paste these into Vercel; mark VAPID_PRIVATE_KEY as Sensitive.\n");
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`NEXT_PUBLIC_VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log("VAPID_SUBJECT=mailto:sales@miodiollc.com");
console.error("\nThen clear this terminal.");
