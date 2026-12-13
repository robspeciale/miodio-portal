// Shared by the quick search (src/lib/search/team.ts) and its tests; kept
// apart from that file because it has no server-only code.
// Turns typed text into a safe "contains" pattern: % and _ are wildcards in
// SQL LIKE, so they are escaped, and so is the escape character itself.
// Commas and brackets would break the filter syntax, so they become spaces.
export function likePattern(text: string): string {
  const clean = text.trim().slice(0, 80).replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[,()]/g, " ");
  return `%${clean}%`;
}
