"use server";
// Saves the signed-in team member's own name and photo (/account/profile).
// The database function save_my_profile decides who may (team members after
// two-factor, not while viewing as a client) and only ever changes the
// person's own row. A changed name goes in the audit log.
import { revalidatePath } from "next/cache";
import { getAuth } from "@/lib/auth/session";
import { NAME_MAX, isPhoto } from "./profile";

// What the form shows afterwards: saved, or which problem to explain.
export type ProfileState = { saved?: boolean; error?: "name" | "photo" | "saveFailed" };

export async function saveProfile(_previous: ProfileState, form: FormData): Promise<ProfileState> {
  const name = String(form.get("name") ?? "").trim();
  if (!name || name.length > NAME_MAX) return { error: "name" };
  // Empty when the photo was not touched.
  const photo = String(form.get("photo") ?? "");
  if (photo && !isPhoto(photo)) return { error: "photo" };

  const { supabase } = await getAuth();
  const { error } = await supabase.rpc("save_my_profile", {
    p_name: name,
    p_photo: photo || null,
    p_remove_photo: form.get("remove_photo") === "yes",
  });
  if (error) return { error: "saveFailed" };

  // The name and photo show at the top of every page, so draw them all afresh.
  revalidatePath("/", "layout");
  return { saved: true };
}
