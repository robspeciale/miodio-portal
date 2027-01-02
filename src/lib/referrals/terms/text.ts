// The program terms as the pages show them: the supplied text with its two
// blanks filled in, "[90]" (the days a link counts) and "[date posted]".
// Server side only in practice: the full text is long, so the pages render it
// on the server and send only the result.
import { CUSTOMER_TERMS } from "./customer";
import { PARTNER_TERMS } from "./partner";
import { PROGRAM_TERMS_EFFECTIVE } from "./versions";

export type ProgramType = "partner" | "client";

export function programTerms(type: ProgramType): string {
  const text = (type === "partner" ? PARTNER_TERMS : CUSTOMER_TERMS).replaceAll("[90]", "90");
  return PROGRAM_TERMS_EFFECTIVE ? text.replaceAll("[date posted]", PROGRAM_TERMS_EFFECTIVE) : text;
}
