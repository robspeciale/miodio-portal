"use client";
// The form on the Profile page, for the team and for clients. After picking a
// picture you place it in a circle (photo-cropper.tsx). The new photo then
// shows here, and is kept once "Save changes" is pressed. The browser makes
// the small square itself, so a big picture from a phone is never sent.
import { useActionState, useRef, useState, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";
import { ErrorNote } from "@/components/auth/form-bits";
import { Avatar } from "@/components/people/avatar";
import { buttonPrimary, buttonSecondary, input } from "@/components/team/parts";
import { Toast } from "@/components/ui/toast";
import { NAME_MAX } from "@/lib/profile/photo";
import { saveProfile, type ProfileState } from "@/lib/profile/actions";
import { PhotoCropper } from "./photo-cropper";

type Props = {
  name: string;
  email: string;
  photo: string | null;
  hint: string;                                // who gets to see the photo
  facts: { label: string; value: string }[];   // shown under the email, not editable
};

export function ProfileForm({ name: savedName, email, photo: savedPhoto, hint, facts }: Props) {
  const t = useTranslations("profile");
  const [state, action, saving] = useActionState(saveProfile, {} as ProfileState);
  const [name, setName] = useState(savedName);
  // The photo change waiting to be saved: undefined = none, null = take the
  // photo away, text = a new photo.
  const [change, setChange] = useState<string | null | undefined>(undefined);
  const [badFile, setBadFile] = useState(false);
  // The picture being placed in the circle right now, if any.
  const [placing, setPlacing] = useState<ImageBitmap | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const photo = change === undefined ? savedPhoto : change;

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const chosen = e.target.files?.[0];
    e.target.value = ""; // so picking the same file again also counts
    if (!chosen) return;
    try {
      setPlacing(await createImageBitmap(chosen)); // fails when the file is not a picture
      setBadFile(false);
    } catch {
      setBadFile(true);
    }
  }

  // Closes the crop box and lets go of the big picture's memory.
  function donePlacing() {
    placing?.close();
    setPlacing(null);
  }

  const problem = badFile ? "photo" : state.error;
  return (
    <form action={action} className="flex flex-col gap-6">
      {/* Taken away while saving, so the pop-up shows afresh after every save. */}
      {state.saved && !saving && <Toast>{t("saved")}</Toast>}
      {problem && <ErrorNote>{t(`errors.${problem}`)}</ErrorNote>}

      {placing && <PhotoCropper picture={placing} onUse={(made) => { setChange(made); donePlacing(); }} onCancel={donePlacing} />}
      <div className={placing ? "hidden" : "flex items-center gap-5"}>
        <Avatar name={name || email.split("@")[0]} photo={photo} className="size-20 text-2xl" />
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
          {/* A photo that is not saved yet says so. */}
          <p className="text-xs text-ink-3">{change !== undefined && !state.saved ? t("photoUnsaved") : hint}</p>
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
        {facts.map((f) => (
          <div key={f.label}>
            <dt className="text-ink-2">{f.label}</dt>
            <dd className="mt-1 break-words">{f.value}</dd>
          </div>
        ))}
      </dl>

      <button type="submit" disabled={saving || !!placing} className={`self-start ${buttonPrimary}`}>
        {saving ? t("saving") : t("save")}
      </button>
    </form>
  );
}
