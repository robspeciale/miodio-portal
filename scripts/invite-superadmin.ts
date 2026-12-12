// One-time setup: invite a superadmin by email and give them the role.
// Run once per person, from a machine that holds the server secret key:
//
//   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SECRET_KEY=... \
//     node --experimental-strip-types scripts/invite-superadmin.ts "Full Name" person@example.com
//
// The secret key is never committed and never typed into chat.
import { createClient } from "@supabase/supabase-js";

const [fullName, email] = process.argv.slice(2);
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secret = process.env.SUPABASE_SECRET_KEY;
if (!fullName || !email || !url || !secret) {
  console.error('Usage: invite-superadmin.ts "Full Name" email (needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY)');
  process.exit(1);
}

// The secret key skips row-level security, so only this script and server code use it.
const supabase = createClient(url, secret, { auth: { persistSession: false } });

// 1) Send the invite email (Supabase creates the account, the person sets up sign-in).
const { data, error } = await supabase.auth.admin.inviteUserByEmail(email);
if (error) throw error;

// 2) Give the new account the superadmin role. The database records this in the audit log.
const { error: roleError } = await supabase
  .from("staff_members")
  .insert({ user_id: data.user.id, role: "superadmin", email, full_name: fullName });
if (roleError) throw roleError;

console.log(`Invited ${fullName} as superadmin.`);
