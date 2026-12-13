"use client";
// The form a superadmin uses to adopt MioDio's countersignature: draw or
// upload the signature, tick the adoption statement, Adopt.
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { adoptCountersignature, type AdoptState } from "@/lib/agreements/team-actions";
import { SignaturePad, type PadValue } from "@/components/agreements/signature-pad";
import { ErrorNote, primaryButton } from "@/components/auth/form-bits";

export function AdoptForm({ statement }: { statement: string }) {
  const t = useTranslations("agreements.countersign");
  const [state, action, pending] = useActionState<AdoptState, FormData>(adoptCountersignature, {});
  const [picture, setPicture] = useState<PadValue | null>(null);
  const [agree, setAgree] = useState(false);
  const image = picture && picture.method !== "typed" ? picture.image : "";

  return (
    <form action={action} className="flex flex-col gap-4">
      <SignaturePad name="Robert Speciale" modes={["drawn", "uploaded"]} disabled={pending} onChange={setPicture} />
      <input type="hidden" name="image" value={image} />
      <input type="hidden" name="statement" value={statement} />
      <label className="flex gap-2 text-sm">
        <input type="checkbox" name="agree" value="yes" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>{statement}</span>
      </label>
      {state.error && <ErrorNote>{t(`errors.${state.error}`)}</ErrorNote>}
      <button type="submit" className={`${primaryButton} self-start`} disabled={!agree || !image || pending}>
        {pending ? t("adopting") : t("adopt")}
      </button>
    </form>
  );
}
