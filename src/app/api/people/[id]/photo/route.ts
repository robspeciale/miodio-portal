// GET /api/people/<user id>/photo: one person's photo, as a picture file.
// It is read as the signed-in person, so the database decides who may see
// it. Not signed in, not allowed and "has no photo" all get the same 404, so
// the address tells nothing.
import { getAuth } from "@/lib/auth/session";
import { isUuid } from "@/lib/approvals/queries";

export async function GET(_request: Request, { params }: RouteContext<"/api/people/[id]/photo">) {
  const { id } = await params;
  const { supabase, state } = await getAuth();
  const { data } = state.signedIn && isUuid(id)
    ? await supabase.from("profile_photos").select("photo").eq("user_id", id).maybeSingle()
    : { data: null };
  if (!data) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

  // The photo is kept as "data:image/jpeg;base64,<letters>": turn the
  // letters back into the picture's bytes.
  const bytes = Buffer.from((data.photo as string).split(",")[1], "base64");
  return new Response(bytes, {
    headers: {
      "content-type": "image/jpeg",
      "x-content-type-options": "nosniff",
      // Only this person's browser may keep it, for an hour. A new photo has
      // a new address (see photoUrl), so it shows straight away.
      "cache-control": "private, max-age=3600",
      vary: "Cookie",
    },
  });
}
