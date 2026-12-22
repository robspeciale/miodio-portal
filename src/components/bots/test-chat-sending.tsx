"use client";
// While the website chat test form is sending, show what a text message
// thread shows: the client's message right away, then a "typing" bubble
// with three bouncing dots until the AI's reply comes back.
// Must sit inside the <form>, because useFormStatus reads its parent form.
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useFormStatus } from "react-dom";
import { isSendKey } from "@/lib/bots/send-key";

type Props = {
  clientLabel: string; // "Client"
  chatLabel: string; // "Website chat"
  typingLabel: string; // screen-reader text, e.g. "Website chat is typing"
};

export function TestChatSending({ clientLabel, chatLabel, typingLabel }: Props) {
  // pending is true from the click on Send until the page reloads with the reply.
  const { pending, data } = useFormStatus();
  if (!pending) return null;
  const message = String(data?.get("message") ?? "").trim();
  return (
    <ol className="flex flex-col gap-2" aria-live="polite">
      {message && (
        <li className="self-end rounded-lg bg-blue/10 px-3 py-2 text-sm">
          <span className="block text-xs text-ink-3">{clientLabel}</span>
          {message}
        </li>
      )}
      <li className="self-start rounded-lg bg-ink/5 px-3 py-2 text-sm">
        <span className="block text-xs text-ink-3">{chatLabel}</span>
        <span className="sr-only">{typingLabel}</span>
        {/* Three dots that bounce one after another (delays via Tailwind classes, no inline styles). */}
        <span aria-hidden="true" className="flex h-5 items-center gap-1">
          <span className="size-2 animate-bounce rounded-full bg-ink-3" />
          <span className="size-2 animate-bounce rounded-full bg-ink-3 [animation-delay:150ms]" />
          <span className="size-2 animate-bounce rounded-full bg-ink-3 [animation-delay:300ms]" />
        </span>
      </li>
    </ol>
  );
}

// The message box. It empties as soon as the message is sent (the form has
// already taken its own copy by then), so the text does not sit there as if
// it was never sent.
export function TestChatMessageBox({ className }: { className: string }) {
  const { pending } = useFormStatus();
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (pending && box.current) box.current.value = "";
  }, [pending]);
  // Enter sends the message, like pressing the Send button. Shift + Enter
  // still starts a new line (the browser does that by itself).
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing })) return;
    e.preventDefault(); // no new line
    // Nothing typed yet, or the last message is still on its way: do nothing.
    if (pending || !e.currentTarget.value.trim()) return;
    e.currentTarget.form?.requestSubmit();
  }
  // Read-only until the reply comes: React clears the form at that moment,
  // which would throw away anything typed while waiting.
  return <textarea ref={box} name="message" rows={3} maxLength={2000} required readOnly={pending} onKeyDown={onKeyDown} className={className} />;
}

// The Send button, greyed out while sending so the message is not sent twice.
export function TestChatSendButton({ label, className }: { label: string; className: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-disabled={pending} className={`${className} disabled:opacity-60`}>
      {label}
    </button>
  );
}
