// The password rule, the same as Supabase Auth's settings in supabase/config.jsonc
// (minimum_password_length 10, password_requirements lower_upper_letters_digits).
// Checked here first so people get a clear message before anything is sent.
export function isStrongPassword(password: string): boolean {
  return password.length >= 10 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);
}
