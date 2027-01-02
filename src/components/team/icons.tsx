// Line icons for the team menu and panels. Drawn in SVG (no image files, no
// outside requests); they take the text color around them.
import type { ReactNode } from "react";

function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const DashboardIcon = () => (
  <Icon><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="4" rx="1.5" /><rect x="13" y="10" width="7" height="10" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /></Icon>
);
export const LeadsIcon = () => (
  <Icon><path d="M4 5h16l-6 7.5V19l-4-2v-4.5z" /></Icon>
);
export const ClientsIcon = () => (
  <Icon><path d="M4 20V8l6-3v15" /><path d="M10 9h9a1 1 0 0 1 1 1v10" /><path d="M3 20h18" /><path d="M13 13h4M13 16h4M6.5 10v.01M6.5 13v.01M6.5 16v.01" /></Icon>
);
export const AuditIcon = () => (
  <Icon><path d="M6 3h9l3 3v15H6z" /><path d="M9 9h6M9 13h6M9 17h4" /></Icon>
);
// A shopping bag: orders.
export const OrdersIcon = () => (
  <Icon><path d="M5 8h14l1 12H4z" /><path d="M8.5 11V7a3.5 3.5 0 0 1 7 0v4" /></Icon>
);
export const ViewAsIcon = () => (
  <Icon><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></Icon>
);
// A small spark: the AI pages (keys, models, spending).
export const AiIcon = () => (
  <Icon><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M18 15l.8 2.2L21 18l-2.2.8L18 21l-.8-2.2L15 18l2.2-.8z" /></Icon>
);
export const SettingsIcon = () => (
  <Icon><circle cx="12" cy="12" r="3" /><path d="M12 2.5v2.5M12 19v2.5M4.6 4.6l1.8 1.8M17.6 17.6l1.8 1.8M2.5 12H5M19 12h2.5M4.6 19.4l1.8-1.8M17.6 6.4l1.8-1.8" /></Icon>
);
export const PlusIcon = () => (
  <Icon size={16}><path d="M12 5v14M5 12h14" /></Icon>
);
export const ClockIcon = () => (
  <Icon size={18}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Icon>
);
export const ChatIcon = () => (
  <Icon size={18}><path d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-9l-5 3.5V17H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" /></Icon>
);
export const CalendarIcon = () => (
  <Icon size={18}><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></Icon>
);
export const CheckIcon = () => (
  <Icon size={18}><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12.2 2.4 2.4 4.6-5" /></Icon>
);
// Quotes (a page with a dollar line) and contract templates (a page with lines).
export const QuotesIcon = () => (
  <Icon><path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M12 9v8" /><path d="M14 10.5c-.5-.6-1.2-.9-2-.9-1.1 0-2 .6-2 1.5s.9 1.3 2 1.5 2 .6 2 1.5-.9 1.5-2 1.5c-.8 0-1.6-.3-2-.9" /></Icon>
);
export const TemplatesIcon = () => (
  <Icon><path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M9 11h6M9 14h6M9 17h4" /></Icon>
);
// The avatar menu: Profile, Team settings, Alert settings, Language, Theme and Log out.
export const PersonIcon = () => (
  <Icon><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.6 3-6 7-6s7 2.4 7 6" /></Icon>
);
export const PeopleIcon = () => (
  <Icon><circle cx="9" cy="8.5" r="3" /><path d="M3 19c0-3 2.6-5 6-5s6 2 6 5" /><path d="M15.5 5.8a3 3 0 0 1 0 5.4M17.5 14.4c2.1.7 3.5 2.4 3.5 4.6" /></Icon>
);
export const BellIcon = () => (
  <Icon><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z" /><path d="M10 20.5h4" /></Icon>
);
export const GlobeIcon = () => (
  <Icon><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5z" /></Icon>
);
export const MoonIcon = () => (
  <Icon><path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7z" /></Icon>
);
export const LogOutIcon = () => (
  <Icon><path d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14M10.5 12H20M16.5 8.5 20 12l-3.5 3.5" /></Icon>
);
// The pin that keeps the side menu open. Its head is filled in while it is pinned.
export const PinIcon = ({ filled }: { filled: boolean }) => (
  <Icon size={18}><path d="M9 4h6l-.8 6 3.3 3.2v1.3h-11v-1.3L9.8 10z" fill={filled ? "currentColor" : "none"} /><path d="M12 14.5V20" /></Icon>
);
