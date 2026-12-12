// Type notes for the two parts of the "web-push" library the portal uses
// (version 4 ships without its own). See src/lib/push/send.ts.
declare module "web-push" {
  export type VapidDetails = { subject: string; publicKey: string; privateKey: string };
  export type RequestDetails = {
    method: "POST";
    headers: Record<string, string | number>;
    body: Buffer | null;
    endpoint: string;
  };
  // Encrypts the message for one device and signs the request with our VAPID
  // key. Nothing is sent: it returns the request to make.
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload?: string | Buffer | null,
    options?: { vapidDetails?: VapidDetails; TTL?: number; urgency?: "very-low" | "low" | "normal" | "high"; topic?: string },
  ): RequestDetails;
  // A new VAPID key pair (scripts/vapid-keygen.ts).
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
}
