// Calls a database function as the signed-in person, with their real address
// signed by our server (see ./client-ip.ts). For calls that save evidence:
// accepting terms, confirming an account closing, signing a tax form.
import "server-only";
import { headers } from "next/headers";
import type { getAuth } from "@/lib/auth/session";
import { CLIENT_IP_HEADER, clientIpFrom, signClientIp } from "./client-ip";

export async function signedCaller(auth: Awaited<ReturnType<typeof getAuth>>) {
  const sent = await headers();
  const ip = clientIpFrom(sent);
  const userId = auth.claims?.sub;
  const key = process.env.PORTAL_CLIENT_IP_KEY;
  return {
    // The browser they used, saved with the evidence.
    userAgent: sent.get("user-agent"),
    rpc: (fn: string, args?: Record<string, unknown>) => {
      const call = auth.supabase.rpc(fn, args);
      return ip && key && typeof userId === "string" ? call.setHeader(CLIENT_IP_HEADER, signClientIp(ip, userId, key)) : call;
    },
  };
}
