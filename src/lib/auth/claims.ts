// Reads the parts of a verified sign-in token the portal cares about.
// The "portal" claim is added by the database hook in
// supabase/migrations/20261208000300_auth_claims.sql (newest version:
// 20270102150000_terms_acceptances.sql).
import { termsDue } from "@/lib/terms/rules";
import type { AuthState, StaffRole } from "./route-for";

const ROLES: readonly StaffRole[] = ["superadmin", "admin", "manager"];

export function readPortalClaims(
  claims: Record<string, unknown> | null | undefined,
): Pick<AuthState, "staffRole" | "aal" | "hasTwoFactor" | "termsDue"> {
  const portal = claims?.portal as { staff_role?: unknown; has_2fa?: unknown; terms?: unknown } | undefined;
  const aal = claims?.aal;
  // Anything unexpected counts as "not on the team" / "no app".
  const staffRole = ROLES.includes(portal?.staff_role as StaffRole) ? (portal?.staff_role as StaffRole) : null;
  return {
    staffRole,
    hasTwoFactor: portal?.has_2fa === true,
    // The Terms are for clients: the MioDio team is never asked.
    termsDue: !!claims && !staffRole && termsDue(portal?.terms),
    aal: aal === "aal1" || aal === "aal2" ? aal : null,
  };
}
