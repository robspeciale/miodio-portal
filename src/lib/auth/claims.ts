// Reads the parts of a verified sign-in token the portal cares about.
// The "portal" claim is added by the database hook in
// supabase/migrations/20261208000300_auth_claims.sql.
import type { AuthState, StaffRole } from "./route-for";

const ROLES: readonly StaffRole[] = ["superadmin", "admin", "manager"];

export function readPortalClaims(
  claims: Record<string, unknown> | null | undefined,
): Pick<AuthState, "staffRole" | "aal" | "hasTwoFactor"> {
  const portal = claims?.portal as { staff_role?: unknown; has_2fa?: unknown } | undefined;
  const aal = claims?.aal;
  return {
    // Anything unexpected counts as "not on the team" / "no app".
    staffRole: ROLES.includes(portal?.staff_role as StaffRole) ? (portal?.staff_role as StaffRole) : null,
    hasTwoFactor: portal?.has_2fa === true,
    aal: aal === "aal1" || aal === "aal2" ? aal : null,
  };
}
