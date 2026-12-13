"use client";
// A proposal link in a read-only box, with a button that copies it.
// The words come from the page (already translated), so this stays tiny.
import { useState } from "react";
import { buttonSecondary, input } from "@/components/team/parts";

export function CopyLink({ url, copyLabel, copiedLabel }: { url: string; copyLabel: string; copiedLabel: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex gap-2">
      <input readOnly value={url} aria-label={copyLabel} className={`${input} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
      <button
        type="button"
        className={buttonSecondary}
        onClick={async () => {
          // Copying can fail (no permission, old browser): the box still lets people select the link.
          try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? copiedLabel : copyLabel}
      </button>
    </div>
  );
}
