"use client";
// The form on the Profile page. Picking a photo shows it straight away; it is
// only kept once "Save changes" is pressed. The browser cuts the photo to a
// small square itself, so a big picture from a phone never has to be sent.
import { useActionState, useRef, useState, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";
import { ErrorNote } from "@/components/auth/form-bits";
import { Avatar } from "@/components/team/avatar";
import { buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { Toast } from "@/components/ui/toast";
import { NAME_MAX, PHOTO_SIZE, middleSquare } from "@/lib/team/profile";
import { saveProfile, type ProfileState } from "@/lib/team/profile-actions";

// Turns a picture file into a small square JPEG, written out as text.
async function toSmallSquare(file: File): Promise<string> {
  const picture = await createImageBitmap(file); // fails when the file is not a picture
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PHOTO_SIZE;
  const paint = canvas.getContext("2d")!;
  // A JPEG cannot be see-through, so a see-through picture gets white behind it.
  paint.fillStyle = "#fff";
  paint.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  paint.imageSmoothingQuality = "high";
  const { x, y, size } = middleSquare(picture.width, picture.height);
  paint.drawImage(picture, x, y, size, size, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  picture.close();
  return canvas.toDataURL("image/jpeg", 0.88);
}

type Props = { name: string; email: string; role: string; photo: string | null };

export function ProfileForm({ name: savedName, email, role, photo: savedPhoto }: Props) {
  const t = useTranslations("team.profile");
  const [state, action, saving] = useActionState(saveProfile, {} as ProfileState);
  const [name, setName] = useState(savedName);
  // The photo change waiting to be saved: undefined = none, null = take the
  // photo away, text = a new photo.
  const [change, setChange] = useState<string | null | undefined>(undefined);
  const [badFile, setBadFile] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const photo = change === undefined ? savedPhoto : change;

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const chosen = e.target.files?.[0];
    e.target.value = ""; // so picking the same file again also counts
    if (!chosen) return;
    try {
      setChange(await toSmallSquare(chosen));
      setBadFile(false);
    } catch {
      setBadFile(true);
    }
  }

  const problem = badFile ? "photo" : state.error;
  return (
    <form action={action} className="flex flex-col gap-6">
      {/* Taken away while saving, so the pop-up shows afresh after every save. */}
      {state.saved && !saving && <Toast>{t("saved")}</Toast>}
      {problem && <ErrorNote>{t(`errors.${problem}`)}</ErrorNote>}

      <div className="flex items-center gap-5">
        <Avatar name={name || email} photo={photo} className="size-20 text-2xl" />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => file.current?.click()} className={buttonSecondary}>
              {photo ? t("changePhoto") : t("choosePhoto")}
            </button>
            {photo && (
              <button type="button" onClick={() => { setChange(null); setBadFile(false); }} className={buttonSecondary}>
                {t("removePhoto")}
              </button>
            )}
          </div>
          <p className="text-xs text-ink-3">{t("photoHint")}</p>
        </div>
        {/* The browser's own file picker, opened by the button above. It has
            no name, so the original file is never sent. */}
        <input ref={file} type="file" accept="image/*" onChange={pick} aria-label={t("photo")} className="hidden" />
        <input type="hidden" name="photo" value={change ?? ""} />
        <input type="hidden" name="remove_photo" value={change === null ? "yes" : ""} />
      </div>

      <label className="flex flex-col gap-1.5 text-sm">
        <span className="text-ink-2">{t("name")}</span>
        <input name="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={NAME_MAX} autoComplete="name" className={input} />
      </label>

      {/* Shown, not editable. */}
      <dl className="flex flex-col gap-4 text-sm">
        <div>
          <dt className="text-ink-2">{t("email")}</dt>
          <dd className="mt-1 break-all">{email}</dd>
          <dd className="mt-1 text-xs text-ink-3">{t("emailHint")}</dd>
        </div>
        <div>
          <dt className="text-ink-2">{t("role")}</dt>
          <dd className="mt-1">{t("roleName", { role })}</dd>
        </div>
      </dl>

      <button type="submit" disabled={saving} className={`self-start ${buttonPrimary}`}>
        {saving ? t("saving") : t("save")}
      </button>
    </form>
  );
}
