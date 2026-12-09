import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useUpdateMe } from "@fogarr/core/client";
import { isLocale, LOCALES, type Locale } from "@fogarr/core/i18n";
import { isSingleEmoji } from "@fogarr/core/lib/text";
import { errorStatus, errorText } from "@/core/api";
import type { Session } from "@/core/auth";
import { chooseLocale, getLocale } from "@/core/i18n";
import { Button, Card, CheckboxField, ConfirmDialog, SelectField, TextField } from "@/ui";
import { AttachmentImage } from "./attachment-image";
import { AttachmentUploader } from "./attachment-uploader";
import { localeName } from "./intl-options";
import { ThemeSelect } from "./theme-select";

/**
 * Perfil de la cuenta (RF-NUC-12): nombre, avatar (un emoji o una imagen) e idioma. Al
 * cambiar el idioma la interfaz cambia sin recargar la página. El correo se muestra, pero no
 * se edita aquí. La imagen es un adjunto del hogar personal y se guarda en cuanto se sube.
 */
export function AccountProfilePage({ session }: { session: Session }) {
  const t = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const update = useUpdateMe();
  const avatarImage = useUpdateMe();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const personalHouseholdId = session.households.find((household) => household.type === "PERSONAL" && household.status === "ACTIVE")?.id ?? null;
  const image = session.imageAttachment ?? null;
  const [name, setName] = useState(session.name);
  const [avatar, setAvatar] = useState(session.image ?? "");
  const [locale, setLocale] = useState<Locale>(session.locale && isLocale(session.locale) ? session.locale : getLocale());
  const [applyName, setApplyName] = useState(false);
  const [saved, setSaved] = useState(false);
  const emoji = avatar.trim();
  const avatarInvalid = emoji.length > 0 && !isSingleEmoji(emoji);

  /** Fija (o quita, con `null`) la imagen de perfil: se guarda al momento, sin esperar al botón del formulario. */
  async function setImage(attachmentId: string | null): Promise<void> {
    try {
      await avatarImage.mutateAsync({ imageAttachmentId: attachmentId });
    } catch {
      return; // el error queda en `avatarImage.error`
    }
    if (attachmentId !== null) setAvatar("");
    await router.invalidate();
  }

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (update.isPending || avatarInvalid) return;
    setSaved(false);
    try {
      // Con una imagen puesta y sin emoji escrito, el avatar no se toca: mandar `image: null` la borraría.
      const avatarChange = emoji || !image ? { image: emoji || null } : {};
      await update.mutateAsync({ name: name.trim(), ...avatarChange, locale, ...(applyName ? { applyNameToHouseholds: true } : {}) });
    } catch {
      return; // el error queda en `update.error`
    }
    const localeChanged = locale !== getLocale();
    await chooseLocale(locale);
    // Lo que el servidor entrega ya traducido (nombres de módulos, errores) se vuelve a pedir en el idioma nuevo.
    if (localeChanged) await queryClient.invalidateQueries();
    // La sesión vive en el contexto de la ruta: se vuelve a leer con el nombre nuevo.
    await router.invalidate();
    setApplyName(false);
    setSaved(true);
  }

  return (
    <>
    <Card>
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)} data-testid="account-profile">
        <TextField label={t("core.account.name")} name="name" autoComplete="name" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
        <TextField label={t("core.account.email")} hint={t("core.account.emailHint")} type="email" value={session.email ?? ""} readOnly disabled />
        <TextField
          label={t("core.account.avatar")}
          hint={t("core.account.avatarHint")}
          name="avatar"
          autoComplete="off"
          maxLength={32}
          value={avatar}
          onChange={(event) => setAvatar(event.target.value)}
        />
        {avatarInvalid ? (
          <p role="alert" className="text-sm text-danger" data-testid="account-avatar-error">
            {t("core.account.avatarInvalid")}
          </p>
        ) : null}
        {personalHouseholdId ? (
          <div className="flex flex-col gap-2" data-testid="account-avatar-image">
            <span className="text-sm font-medium">{t("core.account.avatarImage")}</span>
            <span className="text-sm text-muted">{t("core.account.avatarImageHint")}</span>
            {image ? <AttachmentImage householdId={image.householdId} attachmentId={image.attachmentId} alt={t("core.account.avatarImageAlt")} className="size-24" /> : null}
            <div className="flex flex-wrap items-start gap-2">
              <AttachmentUploader householdId={personalHouseholdId} accept="image" disabled={avatarImage.isPending} onUploaded={(attachment) => setImage(attachment.id)} />
              {image ? (
                <Button variant="ghost" disabled={avatarImage.isPending} onClick={() => setConfirmRemove(true)} data-testid="account-avatar-image-remove">
                  {t("core.account.avatarImageRemove")}
                </Button>
              ) : null}
            </div>
            {avatarImage.isError ? (
              <p role="alert" className="text-sm text-danger" data-testid="account-avatar-image-error">
                {errorText(avatarImage.error) ?? t("core.server.unreachable")}
              </p>
            ) : null}
          </div>
        ) : null}
        <SelectField
          label={t("core.account.locale")}
          hint={t("core.account.localeHint")}
          name="locale"
          value={locale}
          onChange={(event) => {
            if (isLocale(event.target.value)) setLocale(event.target.value);
          }}
          options={LOCALES.map((value) => ({ value, label: localeName(value) }))}
        />
        <CheckboxField
          label={t("core.account.applyName")}
          description={t("core.account.applyNameHint")}
          checked={applyName}
          onChange={(event) => setApplyName(event.target.checked)}
        />
        {update.isError ? (
          <p role="alert" className="text-sm text-danger" data-testid="account-profile-error">
            {errorStatus(update.error) === 400 ? t("errors.VALIDATION_ERROR") : (errorText(update.error) ?? t("core.server.unreachable"))}
          </p>
        ) : null}
        {saved ? (
          <output className="text-sm text-muted" data-testid="account-saved">
            {t("core.account.saved")}
          </output>
        ) : null}
        <Button type="submit" className="self-start" disabled={update.isPending || avatarInvalid || name.trim().length === 0}>
          {update.isPending ? t("core.account.saving") : t("common.save")}
        </Button>
      </form>
      <ConfirmDialog
        open={confirmRemove}
        title={t("core.account.avatarImageRemoveTitle")}
        confirmLabel={t("core.account.avatarImageRemove")}
        cancelLabel={t("common.cancel")}
        danger
        pending={avatarImage.isPending}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false);
          void setImage(null);
        }}
      >
        {t("core.account.avatarImageRemoveBody")}
      </ConfirmDialog>
    </Card>
    <Card title={t("core.theme.title")}>
      <ThemeSelect />
    </Card>
    </>
  );
}
