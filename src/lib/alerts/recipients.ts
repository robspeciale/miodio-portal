// Who hears about each event. One small function per event, each asking the
// database (with the server's secret key) through the functions in
// migration 20261208002000_alert_recipients.sql, which apply the same
// permission rules as the rest of the portal. The rule: never alert someone
// who could not open the thing the alert points to, and never the person
// who did it.
//
// Tests: tests/alerts-recipients.test.ts (these functions, with a pretend
// database) and tests/db/alerts.test.ts (the database answers, for every
// sample account).

// The one Supabase method used here: calling a database function.
type RpcError = { message: string; code?: string };
export type RecipientDb = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError | null }>;
};

// A database error stops the alert (the caller logs its code), so a failure
// is never mistaken for "nobody to tell".
export class RecipientError extends Error {
  constructor(public readonly code: string) {
    super(`alert recipients: ${code}`);
  }
}

async function call(db: RecipientDb, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new RecipientError(error.code ?? "db_error");
  return data;
}

// Everyone except the person who acted, each once.
const without = (ids: (string | null | undefined)[], actorId: string | null) =>
  [...new Set(ids.filter((id): id is string => !!id && id !== actorId))];

type Audience = "client" | "owners" | "managers";

// The people of one company who hold at least one of the keys there.
async function audience(db: RecipientDb, orgId: string, who: Audience, keys: string[], actorId: string | null) {
  const rows = (await call(db, "alert_audience", { p_org: orgId, p_audience: who, p_perms: keys })) as
    { user_id: string }[] | null;
  return without((rows ?? []).map((r) => r.user_id), actorId);
}

type OrgEvent = { orgId: string; actorId: string | null };

// A new approval item, or a new version of one, sent to the client: the
// company's people who can read approvals (approvals.view) or decide them.
export const approvalSentRecipients = (db: RecipientDb, e: OrgEvent) =>
  audience(db, e.orgId, "client", ["approvals.view", "approvals.decide"], e.actorId);

// The client approved or asked for changes: the company's assigned managers.
export const approvalDecidedRecipients = (db: RecipientDb, e: OrgEvent) =>
  audience(db, e.orgId, "managers", ["approvals.view"], e.actorId);

// A message in a client thread. From the team: the company's people who use
// messages. From the client: its assigned managers. (Internal notes never
// reach here: the reply box cannot write one, and clients never see them.)
export const messageRecipients = (db: RecipientDb, e: OrgEvent & { fromTeam: boolean }) =>
  audience(db, e.orgId, e.fromTeam ? "client" : "managers", ["messages.use"], e.actorId);

// A file uploaded by the team: the company's people who can see files.
// A file a client uploads themselves alerts nobody.
export const teamFileRecipients = (db: RecipientDb, e: OrgEvent & { actorIsStaff: boolean }) =>
  e.actorIsStaff ? audience(db, e.orgId, "client", ["files.use"], e.actorId) : Promise.resolve([]);

// The team opened a saved login: the company's Owners (they hold
// vault.view_log, the right to see who opened what and why).
export const loginRevealedRecipients = (db: RecipientDb, e: OrgEvent) =>
  audience(db, e.orgId, "owners", ["vault.view_log"], e.actorId);

// A held Strategy Session: the deal's owner, or else the session's host.
export async function bookingHeldRecipients(db: RecipientDb, e: { bookingId: string }): Promise<string[]> {
  const id = await call(db, "alert_booking_recipient", { p_booking: e.bookingId });
  return without([typeof id === "string" ? id : null], null);
}

// An accepted invitation: whoever sent it, if they may still invite there.
// Also says whether they are on the team, so the alert links the right page.
export type InviteRecipient = { userId: string; orgId: string | null; isStaff: boolean };
export async function inviteAcceptedRecipients(
  db: RecipientDb, e: { invitationId: string; actorId: string | null },
): Promise<InviteRecipient[]> {
  const rows = (await call(db, "alert_invite_recipient", { p_invitation: e.invitationId })) as
    { user_id: string; org_id: string | null; is_staff: boolean }[] | null;
  return (rows ?? [])
    .filter((r) => r.user_id && r.user_id !== e.actorId)
    .map((r) => ({ userId: r.user_id, orgId: r.org_id, isStaff: r.is_staff }));
}
