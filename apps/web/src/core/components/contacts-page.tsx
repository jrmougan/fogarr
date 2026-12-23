import { Link } from "@tanstack/react-router";
import { useDeferredValue, useState } from "react";
import { useTranslations } from "use-intl";
import { useContacts } from "@fogarr/core/client";
import type { Contact } from "@fogarr/core/contract";
import { isContactKind, type ContactKind } from "@fogarr/core/kernel";
import { can, type HouseholdView } from "@/core/household";
import { Button, CheckboxField, Icon, TextField } from "@/ui";
import { CONTACT_KIND_GROUP_LIST, telHref } from "./contact-draft";
import { ContactForm } from "./contact-form";
import { GroupedSelectField } from "./textarea-field";
import { useUrlText } from "./use-url-text";

/** Nombre de un tipo de contacto; uno que esta web no conoce se pinta como «Otro» (enumerado abierto). */
export function useContactKindLabel(): (kind: string) => string {
  const t = useTranslations();
  return (kind) => t(`core.contacts.kind.${isContactKind(kind) ? kind : "other"}`);
}

/** Filtro por tipo, agrupado como el catálogo. */
export function ContactKindFilter({ value, onChange }: { value: string; onChange(value: string): void }) {
  const t = useTranslations();
  return (
    <GroupedSelectField
      label={t("core.contacts.filter.kind")}
      value={value}
      onChange={onChange}
      emptyLabel={t("core.contacts.filter.allKinds")}
      groups={CONTACT_KIND_GROUP_LIST.map(([group, kinds]) => ({
        label: t(`core.contacts.group.${group}`),
        options: kinds.map((kind) => ({ value: kind, label: t(`core.contacts.kind.${kind}`) })),
      }))}
    />
  );
}

function ContactRow({ household, contact }: { household: HouseholdView; contact: Contact }) {
  const t = useTranslations();
  const kindLabel = useContactKindLabel();
  return (
    <li className="flex flex-col gap-1 rounded-card border border-border bg-surface p-3" data-testid="contact-item" data-contact={contact.name}>
      <p className="flex flex-wrap items-center gap-2 font-medium">
        <Link
          to="/h/$householdId/contacts/$contactId"
          params={{ householdId: household.id, contactId: contact.id }}
          className="break-words text-primary underline-offset-2 hover:underline"
        >
          {contact.name}
        </Link>
        {contact.isFavorite ? (
          <span className="text-sm text-primary" data-testid="contact-favorite">
            <span aria-hidden="true">★</span>
            <span className="sr-only">{t("core.contacts.favorite")}</span>
          </span>
        ) : null}
        {contact.archivedAt ? (
          <span className="rounded-card border border-border px-2 text-xs text-muted" data-testid="contact-archived">
            {t("core.contacts.archivedBadge")}
          </span>
        ) : null}
      </p>
      <p className="text-sm text-muted">{contact.kinds.map(kindLabel).join(" · ")}</p>
      {contact.contactName || contact.phone ? (
        <p className="flex flex-wrap gap-x-3 text-sm">
          {contact.contactName ? <span>{contact.contactName}</span> : null}
          {contact.phone ? (
            <a href={telHref(contact.phone)} className="text-primary underline-offset-2 hover:underline">
              {contact.phone}
            </a>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Agenda de contactos del hogar (RF-NUC-165 b): por nombre, con los favoritos marcados,
 * búsqueda sin distinguir mayúsculas ni tildes (la hace el servidor), filtro por tipo y, si se
 * piden, los archivados. «Nuevo contacto» solo con `core.contact.create`.
 */
export function ContactsPage({
  household,
  query: initialQuery = "",
  onQuery,
  onOpen,
}: {
  household: HouseholdView;
  /** Texto buscado, de la URL (`?q=`). */
  query?: string | undefined;
  onQuery?: ((query: string) => void) | undefined;
  onOpen(contactId: string): void;
}) {
  const t = useTranslations();
  const [query, setQuery] = useUrlText(initialQuery, onQuery);
  const [kind, setKind] = useState<ContactKind | "">("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const q = useDeferredValue(query.trim());
  const list = useContacts(household.id, { ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(includeArchived ? { includeArchived: true } : {}) });
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  const writable = household.status !== "ARCHIVED";
  const filtered = q !== "" || kind !== "" || includeArchived;

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="contacts">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">{t("core.contacts.title")}</h1>
        {writable && can(household, "core.contact.create") && !creating ? (
          <Button onClick={() => setCreating(true)} data-testid="contact-new">
            <Icon name="Plus" />
            {t("core.contacts.new")}
          </Button>
        ) : null}
      </header>
      {creating ? (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{t("core.contacts.form.newTitle")}</h2>
          <ContactForm household={household} onSaved={(contact) => onOpen(contact.id)} onCancel={() => setCreating(false)} />
        </section>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t("core.contacts.filter.search")} type="search" value={query} onChange={(event) => setQuery(event.target.value)} data-testid="contacts-search" />
        <ContactKindFilter value={kind} onChange={(value) => setKind(isContactKind(value) ? value : "")} />
      </div>
      <CheckboxField label={t("core.contacts.filter.archived")} checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {t("core.contacts.loadError")}
          </p>
          <Button variant="secondary" className="self-start" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </>
      ) : null}
      {list.isSuccess && items.length === 0 ? (
        <p className="rounded-card border border-border bg-surface p-4 text-sm" data-testid="contacts-empty">
          {t(filtered ? "core.contacts.empty.filtered" : "core.contacts.empty.none")}
        </p>
      ) : null}
      {items.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="contacts-list">
          {items.map((contact) => (
            <ContactRow key={contact.id} household={household} contact={contact} />
          ))}
        </ul>
      ) : null}
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage} data-testid="contacts-load-more">
          {t("core.contacts.loadMore")}
        </Button>
      ) : null}
    </div>
  );
}
