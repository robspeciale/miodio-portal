import { canMove, isSession } from "./rules";
import type { Call } from "./store";

// What the visitor's page needs to know about their call.
// session: a paid Strategy Session, which can't be cancelled here and may be
// moved once (canMove). A Clarity Call can always be moved or cancelled.
export type MyCall = {
  uid: string; starts: string; ends: string; name: string; email: string; meetUrl: string | null;
  session: boolean; canMove: boolean; address: string | null;
};

export const mine = (c: Call): MyCall => ({
  uid: c.uid, starts: c.starts, ends: c.ends, name: c.name, email: c.email, meetUrl: c.meetUrl,
  session: isSession(c.kind), canMove: canMove(c), address: c.address,
});
