import { useState, type FormEvent, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useCreateContact, useUpdateContact } from "@fogarr/core/client";
import type { Contact } from "@fogarr/core/contract";
import { CONTACT_LIMITS, type ContactKind } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, CheckboxField, SelectField, TextField } from "@/ui";
import {
  CONTACT_KIND_GROUP_LIST,
  contactDraftError,
  contactToDraft,
  draftToCreateInput,
  draftToUpdateInput,
  newContactDraft,
  type ContactDraft,
  type ContactDraftError,
} from "./contact-draft";
import { TextAreaField } from "./textarea-field";

const TEXT_LIMITS = {
  contactName: CONTACT_LIMITS.contactName,
  phone: CONTACT_LIMITS.phone,
  phoneAlt: CONTACT_LIMITS.phone,
  emergencyPhone: CONTACT_LIMITS.phone,
  email: CONTACT_LIMITS.email,
  website: CONTACT_LIMITS.website,
  taxId: CONTACT_LIMITS.taxId,
} as const;

export interface ContactFormProps {
  household: HouseholdView;
  /** Sin contacto, alta; con él, edición (se envía SOLO lo cambiado, RF-NUC-165 e). */
  contact?: Contact;
  /** Alta: tipos y nombre ya puestos (el selector los pasa, RF-NUC-166 b). */
  initialKinds?: readonly ContactKind[];
  initialName?: string;
  /**
   * Dentro de otro formulario (el selector, en el de un documento) no puede ir un `<form>`
   * anidado: se pinta un grupo y «Guardar» no envía el formulario de fuera.
   */
  nested?: boolean;
  onSaved(contact: Contact): void;
  onCancel(): void;
}

/** Alta y edición de un contacto de la agenda (RF-NUC-165 a). */
export function ContactForm({ household, contact, initialKinds = [], initialName = "", nested = false, onSaved, onCancel }: ContactFormProps) {
  const t = useTranslations();
  const create = useCreateContact();
  const update = useUpdateContact();
  // El punto de partida no cambia aunque el contacto se vuelva a leer: se envía la diferencia
  // con lo que esta persona vio al abrir el formulario.
  const [original] = useState<ContactDraft>(() => (contact ? contactToDraft(contact) : newContactDraft(initialKinds, initialName)));
  const [draft, setDraft] = useState<ContactDraft>(original);
  const [problem, setProblem] = useState<ContactDraftError | null>(null);
  const mutation = contact ? update : create;
  const set = (patch: Partial<ContactDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const toggleKind = (kind: ContactKind, on: boolean) => set({ kinds: on ? [...draft.kinds, kind] : draft.kinds.filter((item) => item !== kind) });

  function submit(): void {
    if (mutation.isPending) return;
    const found = contactDraftError(draft);
    setProblem(found);
    if (found) return;
    if (!contact) {
      create.mutate({ householdId: household.id, ...draftToCreateInput(draft) }, { onSuccess: onSaved });
      return;
    }
    const changes = draftToUpdateInput(draft, original);
    if (Object.keys(changes).length === 0) onSaved(contact);
    else update.mutate({ householdId: household.id, contactId: contact.id, ...changes }, { onSuccess: onSaved });
  }

  const text = (field: keyof typeof TEXT_LIMITS, type = "text") => (
    <TextField
      label={t(`core.contacts.field.${field}`)}
      // Dentro de otro formulario, sin validación nativa: un correo a medias no debe impedir
      // guardar el de fuera (el servidor responde 422 al guardar el contacto).
      type={nested ? "text" : type}
      value={draft[field]}
      maxLength={TEXT_LIMITS[field]}
      onChange={(event) => set({ [field]: event.target.value })}
    />
  );

  const body: ReactNode = (
    <>
      <Card>
        <TextField label={t("core.contacts.field.name")} value={draft.name} maxLength={CONTACT_LIMITS.name} required={!nested} onChange={(event) => set({ name: event.target.value })} />
        <fieldset className="flex flex-col gap-2" data-testid="contact-kinds">
          <legend className="mb-2 text-sm font-medium">{t("core.contacts.field.kinds")}</legend>
          {CONTACT_KIND_GROUP_LIST.map(([group, kinds]) => (
            <details key={group} open={kinds.some((kind) => draft.kinds.includes(kind))} className="rounded-card border border-border p-2">
              <summary className="min-h-11 cursor-pointer content-center px-1 text-sm font-medium">{t(`core.contacts.group.${group}`)}</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {kinds.map((kind) => (
                  <CheckboxField
                    key={kind}
                    label={t(`core.contacts.kind.${kind}`)}
                    checked={draft.kinds.includes(kind)}
                    disabled={!draft.kinds.includes(kind) && draft.kinds.length >= CONTACT_LIMITS.kinds}
                    onChange={(event) => toggleKind(kind, event.target.checked)}
                  />
                ))}
              </div>
            </details>
          ))}
        </fieldset>
        <CheckboxField label={t("core.contacts.field.isFavorite")} checked={draft.isFavorite} onChange={(event) => set({ isFavorite: event.target.checked })} />
      </Card>
      <Card>
        {text("contactName")}
        {text("phone", "tel")}
        {text("phoneAlt", "tel")}
        {text("emergencyPhone", "tel")}
        {text("email", "email")}
        {text("website", "url")}
        <TextAreaField label={t("core.contacts.field.address")} value={draft.address} maxLength={CONTACT_LIMITS.address} onChange={(event) => set({ address: event.target.value })} />
        {text("taxId")}
        <TextAreaField label={t("core.contacts.field.openingHours")} value={draft.openingHours} maxLength={CONTACT_LIMITS.openingHours} onChange={(event) => set({ openingHours: event.target.value })} />
        <SelectField
          label={t("core.contacts.field.rating")}
          value={draft.rating}
          options={[{ value: "", label: t("core.contacts.ratingNone") }, ...[1, 2, 3, 4, 5].map((stars) => ({ value: String(stars), label: t("core.contacts.ratingValue", { stars }) }))]}
          onChange={(event) => set({ rating: event.target.value })}
        />
        <TextAreaField label={t("core.contacts.field.notes")} value={draft.notes} maxLength={CONTACT_LIMITS.notes} onChange={(event) => set({ notes: event.target.value })} />
      </Card>
      {problem || mutation.isError ? (
        <p role="alert" className="text-sm text-danger" data-testid="contact-form-error">
          {problem ? t(`core.contacts.form.error.${problem}`) : (errorText(mutation.error) ?? t("core.server.unreachable"))}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type={nested ? "button" : "submit"} onClick={nested ? submit : undefined} disabled={mutation.isPending}>
          {t(contact ? "core.contacts.form.save" : "core.contacts.form.create")}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={mutation.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
    </>
  );

  if (nested) {
    return (
      <fieldset className="flex min-w-0 flex-col gap-4 rounded-card border border-border p-3" data-testid="contact-form">
        <legend className="px-1 text-sm font-medium">{t("core.contacts.form.newTitle")}</legend>
        {body}
      </fieldset>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      aria-label={t(contact ? "core.contacts.form.editTitle" : "core.contacts.form.newTitle")}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        submit();
      }}
      data-testid="contact-form"
    >
      {body}
    </form>
  );
}
