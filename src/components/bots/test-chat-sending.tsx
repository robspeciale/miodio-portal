"use client";
// While the website chat test form is sending, show what a text message
// thread shows: the client's message right away, then a "typing" bubble
// with three bouncing dots until the AI's reply comes back.
// Must sit inside the <form>, because useFormStatus reads its parent form.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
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
        <li className="max-w-[80%] self-end whitespace-pre-wrap break-words rounded-lg bg-blue/10 px-3 py-2 text-sm">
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

// The part of the chat window that holds the messages. It scrolls inside the
// window, so the page itself never grows, and it jumps to the newest message
// when the chat opens, when a message is sent and when the reply arrives.
// "count" is how many messages there are; a new number means a new message.
//
// The reply arrives as a fresh page address, and Next.js then scrolls the
// page to the top. So we remember where the page was when the message was
// sent, go back there, and put the cursor back in the message box.
let pageWasAt: number | null = null;
export function TestChatScroll({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const { pending } = useFormStatus();
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = area.current;
    if (box) {
      // The newest message starts at the top when it (with a plan and the open
      // times under it) is taller than the window; else scroll to the end.
      const latest = pending ? null : box.querySelector<HTMLElement>("[data-latest]");
      const end = box.scrollHeight - box.clientHeight;
      box.scrollTop = latest ? Math.min(end, latest.offsetTop - 16) : end;
    }
    if (pending) {
      pageWasAt = window.scrollY;
      return;
    }
    if (pageWasAt === null) return; // the page just opened: nothing was sent yet
    const top = pageWasAt;
    // One frame later: after Next.js has done its own scrolling.
    const frame = requestAnimationFrame(() => {
      pageWasAt = null;
      window.scrollTo(0, top);
      area.current?.closest("form")?.querySelector("textarea")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [pending, count]);
  // "relative" keeps the hidden screen-reader text inside this box; without it
  // that text would still stretch the page. tabIndex lets keyboard users focus the messages and scroll with the arrow keys.
  return (
    <div ref={area} role="log" aria-label={label} tabIndex={0} className="relative flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-4">
      {children}
    </div>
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
  return <textarea ref={box} name="message" rows={2} maxLength={2000} required readOnly={pending} onKeyDown={onKeyDown} className={className} />;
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
