// Line icons for the client portal's menu and cards. Drawn in SVG (no image
// files, no outside requests); they take the text color around them.
import type { ReactNode } from "react";

function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const HomeIcon = () => (
  <Icon><path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" /></Icon>
);
export const ProjectsIcon = () => (
  <Icon><path d="m12 4 8 4-8 4-8-4z" /><path d="m4 12 8 4 8-4" /><path d="m4 16 8 4 8-4" /></Icon>
);
export const ApprovalsIcon = () => (
  <Icon><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12.2 2.4 2.4 4.6-5" /></Icon>
);
export const MessagesIcon = () => (
  <Icon><path d="M4 5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" /><path d="M20 9v8h-1v3l-3-3h-5" /></Icon>
);
export const FilesIcon = () => (
  <Icon><path d="M3.5 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" /></Icon>
);
export const FileIcon = () => (
  <Icon size={18}><path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M14 3v4h4" /></Icon>
);
export const ArrowIcon = () => (
  <Icon size={16}><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></Icon>
);
export const BackIcon = () => (
  <Icon size={16}><path d="M19 12H5" /><path d="m11 6-6 6 6 6" /></Icon>
);
// Quotes and agreements: a page with a signature line.
export const AgreementsIcon = () => (
  <Icon><path d="M7 3h7l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M9 11h6M9 14h4" /><path d="m9 18 1.5-1.5L12 18l1.5-1.5L15 18" /></Icon>
);
// A question mark in a circle: the Help pages (client menu, and the team's
// Content > Help entry).
export const HelpIcon = () => (
  <Icon><circle cx="12" cy="12" r="8.5" /><path d="M9.6 9.5a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6" /><path d="M12 17v.01" /></Icon>
);
