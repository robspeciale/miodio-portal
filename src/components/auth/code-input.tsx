// The 6-digit code box used everywhere a two-factor code is typed.
// "one-time-code" lets phones offer the code from the keyboard.
import { inputClass } from "./form-bits";

export function CodeInput({ label, placeholder }: { label: string; placeholder: string }) {
  return (
    <>
      <label htmlFor="code" className="text-sm text-ink-2">{label}</label>
      <input id="code" name="code" required inputMode="numeric" autoComplete="one-time-code"
        pattern="[0-9]{6}" maxLength={6} placeholder={placeholder}
        className={`${inputClass} font-mono text-lg tracking-[0.4em]`} />
    </>
  );
}
