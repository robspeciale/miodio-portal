// The MioDio Terms of Service (/terms): the page the proposal link's Terms
// box points to. Public, like the proposal link itself. The words are the
// same text that is signed with each proposal (src/lib/agreements/proposal-docs.ts).
import { Logo } from "@/components/logo";
import { LegalLinks } from "@/components/legal/legal-links";
import { LegalText } from "@/components/agreements/legal-text";
import { termsText } from "@/lib/agreements/proposal-docs";

export default function TermsPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-6 px-6 py-10">
      <header><Logo /></header>
      <LegalText source={termsText()} />
      <footer><LegalLinks /></footer>
    </main>
  );
}
