"use client";
// The "Payment name" box on the payment request form, with quick-pick pills
// (Rob, 2026-12-15): click a pill to put that name in the box, or type
// your own. The name is the title at the top of the payment box in the
// email, such as "Second installment".
import { useState } from "react";

export function PaymentNameField({ label, hint, choices, defaultValue, inputClass }: {
  label: string; hint: string; choices: string[]; defaultValue: string; inputClass: string;
}) {
  // The box's text; a pill replaces it.
  const [value, setValue] = useState(defaultValue);
  return (
    <div className="grid gap-2">
      <label className="grid gap-1 text-sm">
        <span className="text-ink-2">{label}</span>
        <input name="label" required maxLength={80} value={value} onChange={(e) => setValue(e.target.value)} className={inputClass} />
      </label>
      {/* The pills: the one matching the box is shown as picked. */}
      <div className="flex flex-wrap gap-2" role="group" aria-label={hint}>
        {choices.map((c) => (
          <button key={c} type="button" onClick={() => setValue(c)} aria-pressed={value === c}
            className={`rounded-full border px-3 py-1 text-xs transition-colors ${
              value === c ? "border-blue bg-blue/15 text-ink" : "border-line text-ink-2 hover:border-blue hover:text-ink"}`}>
            {c}
          </button>
        ))}
      </div>
    </div>
  );
}
