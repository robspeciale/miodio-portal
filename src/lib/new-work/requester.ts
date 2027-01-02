// Who may order or ask for new work: a signed-in Owner or Member of a client
// company, for that company only. Never while a superadmin views as a client.
import "server-only";
import { getAuth } from "@/lib/auth/session";
import { can } from "@/lib/auth/permissions";
import { getCurrentOrg } from "@/lib/client/queries";

export type Requester = { userId: string; orgId: string; orgName: string; email: string | null };

export async function requester(): Promise<Requester | null> {
  const { claims, state, email } = await getAuth();
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!userId || state.staffRole || state.viewingAs) return null;
  const org = await getCurrentOrg();
  if (!org || !(await can("newwork.request", org.id))) return null;
  return { userId, orgId: org.id, orgName: org.name, email };
}
