// The notice people agree to before our AI answers them in the portal: the
// assistant in Messages and the interview under "New work".
//
// The words come from MioDio's approved launch answers (A6), in English and
// Spanish, and are the same as on the website (miodio-llc, lib/chat-notice.ts).
// They are a legal notice: don't reword them without a new approval. That is
// why they live here and not in messages/*.json, where the team's translation
// screen could change them. When they do change, give NOTICE_DATE a new date
// (here and on the website), so we can always tell what someone read.
import type { Locale } from "@/i18n/locales";

export const NOTICE_DATE = "2027-01-02";

// The version saved with the agreement, such as "2027-01-02-es".
export const noticeVersion = (language: Locale) => `${NOTICE_DATE}-${language}`;
export const isNoticeVersion = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}-(en|es)$/.test(v);

export const PRIVACY_URL = "https://miodiollc.com/privacy";

// body: everything before the link to the privacy page; privacy: the link;
// label: the short line that stays visible while the AI is on.
export const NOTICE: Record<Locale, { label: string; body: string; privacy: string; end: string; start: string; no: string; agree: string }> = {
  en: {
    label: "AI assistant. Chat is saved.",
    body: "You are chatting with MioDio's AI assistant, not a person. We save this chat, and MioDio's team can read it. Your messages are sent to an AI provider (Google, Anthropic or OpenAI) to write answers. We also use AI to write an internal note about your needs, such as pricing comfort and urgency. Please don't share passwords or other sensitive information. See our ",
    privacy: "Privacy Policy",
    end: ".",
    start: "Start chat",
    no: "Not now",
    agree: 'By clicking "Start chat", you agree that MioDio may record, save and share this chat as described above.',
  },
  es: {
    label: "Asistente de IA. El chat se guarda.",
    body: "Está conversando con el asistente de inteligencia artificial de MioDio, no con una persona. Guardamos este chat y el equipo de MioDio puede leerlo. Sus mensajes se envían a un proveedor de inteligencia artificial (Google, Anthropic u OpenAI) para redactar las respuestas. También usamos inteligencia artificial para escribir una nota interna sobre sus necesidades, como su comodidad con los precios y la urgencia. No comparta contraseñas ni otra información sensible. Consulte nuestra ",
    privacy: "Política de Privacidad",
    end: ".",
    start: "Iniciar chat",
    no: "Ahora no",
    agree: 'Al hacer clic en "Iniciar chat", acepta que MioDio grabe, guarde y comparta este chat como se describe arriba.',
  },
};
