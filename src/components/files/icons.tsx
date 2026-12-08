// Line icons for the Files and vault screen, in the same style as
// src/components/client/icons.tsx (SVG, no image files; they take the text
// color around them).
import type { ReactNode } from "react";

function Icon({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

export const UploadIcon = () => (
  <Icon><path d="M12 15V4" /><path d="m7 9 5-5 5 5" /><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></Icon>
);
export const DownloadIcon = () => (
  <Icon><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M4 19h16" /></Icon>
);
export const TrashIcon = () => (
  <Icon size={16}><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></Icon>
);
export const LockIcon = () => (
  <Icon size={14}><rect x="5" y="11" width="14" height="9" rx="1.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></Icon>
);
export const KeyIcon = () => (
  <Icon><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8" /><path d="m16 7 3 3" /></Icon>
);
export const EyeIcon = () => (
  <Icon size={15}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.5" /></Icon>
);
export const FolderIcon = () => (
  <Icon size={16}><path d="M3.5 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" /></Icon>
);
