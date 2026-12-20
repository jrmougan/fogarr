import { useDeferredValue, useState } from "react";
import { useTranslations } from "use-intl";
import { useContacts, useResolvedEntities } from "@fogarr/core/client";
import type { Contact } from "@fogarr/core/contract";
import type { ContactKind } from "@fogarr/core/kernel";
import type { HouseholdView } from "@/core/household";
import { can } from "@/core/household";
import { Button, TextField } from "@/ui";
import { pickerOrder } from "./contact-draft";
import { ContactForm } from "./contact-form";
import { useContactKindLabel } from "./contacts-page";

export interface ContactPickerProps {
  household: HouseholdView;
  /** Identificador del contacto elegido (el módulo guarda SOLO esto, RF-NUC-166 c). */
  value: string | null;
  onChange(contactId: string | null): void;
  /** Tipos que el módulo propone primero (los talleres, en una reparación). */
  kinds?: readonly ContactKind[];
  /** Etiqueta del campo; por defecto, «Contacto». */
  label?: string;
}

/** Cuántos contactos se piden de una vez para elegir. */
const PICKER_PAGE = 100;

/**
 * Selector de un contacto de la agenda (RF-NUC-166 a y b): propone primero los de `kinds`,
 * busca entre todos y no ofrece los archivados. Con `core.contact.create`, «Nuevo contacto» lo
 * crea sin salir del formulario, con el tipo ya puesto; sin él, solo se elige. El nombre del
 * elegido se resuelve en cada lectura (`entities.resolve`): nunca se copia.
 */
export function ContactPicker({ household, value, onChange, kinds = [], label }: ContactPickerProps) {
  const t = useTranslations();
  const kindLabel = useContactKindLabel();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim());
  const selected = useResolvedEntities(household.id, value ? [{ moduleId: "core", entityType: "contact", entityId: value }] : []);
  const list = useContacts(household.id, { limit: PICKER_PAGE, ...(q ? { q } : {}) }, { enabled: open });
  const { suggested, others } = pickerOrder(list.data?.pages.flatMap((page) => page.items) ?? [], kinds);
  const canCreate = household.status !== "ARCHIVED" && can(household, "core.contact.create");
  const selectedName = value ? (selected.data?.items[0]?.title ?? (selected.isPending ? t("common.loading") : t("core.contacts.picker.unavailable"))) : null;

  function choose(contactId: string): void {
    onChange(contactId);
    setOpen(false);
    setCreating(false);
    setQuery("");
  }

  const option = (contact: Contact) => (
    <li key={contact.id}>
      <button
        type="button"
        className="flex min-h-11 w-full flex-col items-start rounded-card px-3 py-2 text-left hover:bg-background focus-visible:outline-2 focus-visible:outline-primary"
        aria-pressed={contact.id === value}
        onClick={() => choose(contact.id)}
        data-testid="contact-picker-option"
      >
        <span className="text-sm font-medium">
          {contact.name}
          {contact.isFavorite ? <span aria-hidden="true"> ★</span> : null}
        </span>
        <span className="text-xs text-muted">{contact.kinds.map(kindLabel).join(" · ")}</span>
      </button>
    </li>
  );

  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="contact-picker">
      <legend className="mb-2 text-sm font-medium">{label ?? t("core.contacts.picker.label")}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {selectedName ? (
          <span className="text-sm" data-testid="contact-picker-value">
            {selectedName}
          </span>
        ) : (
          <span className="text-sm text-muted">{t("core.contacts.picker.none")}</span>
        )}
        {!open ? (
          <Button variant="secondary" onClick={() => setOpen(true)} data-testid="contact-picker-open">
            {t(value ? "core.contacts.picker.change" : "core.contacts.picker.choose")}
          </Button>
        ) : null}
        {value && !open ? (
          <Button variant="ghost" onClick={() => onChange(null)} data-testid="contact-picker-clear">
            {t("core.contacts.picker.clear")}
          </Button>
        ) : null}
      </div>
      {open && creating ? (
        <ContactForm household={household} nested initialKinds={kinds} initialName={query.trim()} onSaved={(contact) => choose(contact.id)} onCancel={() => setCreating(false)} />
      ) : null}
      {open && !creating ? (
        <div className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3">
          <TextField label={t("core.contacts.picker.search")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
          {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
          {list.isError ? (
            <p role="alert" className="text-sm text-danger">
              {t("core.contacts.loadError")}
            </p>
          ) : null}
          {suggested.length > 0 ? (
            <section className="flex flex-col gap-1" data-testid="contact-picker-suggested">
              <h3 className="text-xs font-medium text-muted uppercase">{t("core.contacts.picker.suggested")}</h3>
              <ul className="flex flex-col">{suggested.map(option)}</ul>
            </section>
          ) : null}
          {others.length > 0 ? (
            <section className="flex flex-col gap-1" data-testid="contact-picker-others">
              {suggested.length > 0 ? <h3 className="text-xs font-medium text-muted uppercase">{t("core.contacts.picker.others")}</h3> : null}
              <ul className="flex flex-col">{others.map(option)}</ul>
            </section>
          ) : null}
          {list.isSuccess && suggested.length === 0 && others.length === 0 ? <p className="text-sm text-muted">{t("core.contacts.picker.empty")}</p> : null}
          {list.hasNextPage ? (
            <Button variant="ghost" className="self-start" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {t("core.contacts.loadMore")}
            </Button>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {canCreate ? (
              <Button variant="secondary" onClick={() => setCreating(true)} data-testid="contact-picker-new">
                {t("core.contacts.new")}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : null}
    </fieldset>
  );
}
