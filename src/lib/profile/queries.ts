// Reading people's photos. Every query runs as the signed-in person, so the
// database decides whose photos they may see: a client gets their own
// company's people and the team members they deal with, and nobody else
// (policy "profile_photos: read", migration 20261228210000).
import "server-only";
import { cache } from "react";
import { getAuth } from "@/lib/auth/session";
import { photoUrl } from "./photo";

// Photo addresses by person id. Someone without a photo is simply not in it.
export type Photos = Record<string, string>;

// The photos of these people. A photo is only decoration, so a problem
// reading them never breaks the page: initials are shown instead.
export async function getPhotos(userIds: (string | null)[]): Promise<Photos> {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))];
  if (!ids.length) return {};
  const { supabase } = await getAuth();
  const { data } = await supabase.from("profile_photos").select("user_id, updated_at").in("user_id", ids);
  return Object.fromEntries(
    ((data ?? []) as { user_id: string; updated_at: string }[]).map((p) => [p.user_id, photoUrl(p.user_id, p.updated_at)]),
  );
}

// The signed-in person's own photo, or null when they have none.
export const getMyPhoto = cache(async (): Promise<string | null> => {
  const { claims } = await getAuth();
  const me = (claims?.sub as string | undefined) ?? null;
  return (me && (await getPhotos([me]))[me]) || null;
});

// The signed-in person's role at a company, for the client's Profile page.
export async function getMyClientRole(orgId: string): Promise<"owner" | "member" | null> {
  const { supabase, claims } = await getAuth();
  const { data } = await supabase.from("org_members").select("role")
    .eq("org_id", orgId).eq("user_id", (claims?.sub as string | undefined) ?? "").maybeSingle();
  return (data as { role: "owner" | "member" } | null)?.role ?? null;
}

// The signed-in person's own name, or null when they have not given one.
export const getMyName = cache(async (): Promise<string | null> => {
  const { supabase, claims } = await getAuth();
  const { data } = await supabase.from("profiles").select("display_name")
    .eq("user_id", (claims?.sub as string | undefined) ?? "").maybeSingle();
  return (data as { display_name: string | null } | null)?.display_name || null;
});
