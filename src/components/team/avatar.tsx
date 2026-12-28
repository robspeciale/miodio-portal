// A person's round picture: their photo, or their initials on blue when they
// have not added one. "size-9" and friends set how big it is.
import { initials } from "@/lib/client/format";

export function Avatar({ name, photo, className = "size-9 text-xs" }: { name: string; photo: string | null; className?: string }) {
  if (photo) {
    // The photo is a small picture written out as text (a "data URL", see
    // src/lib/team/profile.ts), so there is no file for next/image to shrink.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photo} alt="" className={`shrink-0 rounded-full object-cover ${className}`} />;
  }
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-blue font-display font-semibold text-white ${className}`}>
      {initials(name)}
    </span>
  );
}
