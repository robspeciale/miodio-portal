// A person's round picture: their photo, or their initials on blue when they
// have not added one. "size-9" and friends set how big it is. The name is
// always written next to it, so screen readers skip the picture.
import { initials } from "@/lib/client/format";

export function Avatar({ name, photo, className = "size-9 text-xs" }: { name: string; photo?: string | null; className?: string }) {
  if (photo) {
    // The photo is already small (192 pixels) and private to the people who
    // may see it, so next/image, which keeps shared copies, is not used.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photo} alt="" className={`shrink-0 rounded-full object-cover ${className}`} />;
  }
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-blue font-display font-semibold text-white ${className}`}>
      {initials(name)}
    </span>
  );
}

// The MioDio mark, for the AI Assistant and for "The team" when the team
// member who wrote has no photo (clients see "The team", never a name).
export function TeamMark({ className = "size-9" }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a plain <img> shows the kit SVG exactly as supplied
  return <img src="/brand/icon-dark-rounded.svg" alt="" className={`shrink-0 rounded-full ${className}`} />;
}
