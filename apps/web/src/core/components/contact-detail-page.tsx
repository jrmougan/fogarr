import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { useContact, useContactUsages, useRemoveContact, useUpdateContact } from "@fogarr/core/client";
import type { Contact } from "@fogarr/core/contract";
import { errorStatus, errorText } from "@/core/api";
import type { HouseholdView, WebRegistry } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon } from "@/ui";
import { telHref } from "./contact-draft";
import { ContactForm } from "./contact-form";
import { useContactKindLabel } from "./contacts-page";
import { InternalLink } from "./internal-link";

const linkClass = "text-primary underline-offset-2 hover:underline break-all";

/** Una fila de la ficha; sin valor no se pinta. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="text-sm text-muted sm:w-44 sm:shrink-0">{label}</dt>
      <dd className="text-sm break-words whitespace-pre-line">{children}</dd>
    </div>
  );
}

/**
 * Ficha de un contacto (RF-NUC-165 y RF-NUC-166): todos sus datos, con el teléfono, el correo
 * y la web abiertos por la aplicación del sistema; editar (solo lo cambiado), archivar o
 * desarchivar, borrar confirmando con el número de usos y «Dónde se usa».
 */
export function ContactDetailPage({ household, registry, contactId, onDeleted }: { household: HouseholdView; registry: WebRegistry; contactId: string; onDeleted(): void }) {
  const t = useTranslations();
  const contact = useContact(household.id, contactId);

  function content() {
    if (contact.data) return <ContactDetail household={household} registry={registry} contact={contact.data} onDeleted={onDeleted} />;
    if (contact.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
    if (errorStatus(contact.error) === 404) {
      return (
        <p className="text-sm" data-testid="contact-not-found">
          {t("core.contacts.notFound")}
        </p>
      );
    }
    return (
      <>
        <p role="alert" className="text-sm text-danger">
          {errorText(contact.error) ?? t("core.server.unreachable")}
        </p>
        <Button variant="secondary" className="self-start" onClick={() => void contact.refetch()}>
          {t("common.retry")}
        </Button>
      </>
    );
  }

  return (
    <div className="flex max-w-2xl flex-col gap-4" data-testid="contact-detail">
      <Link to="/h/$householdId/contacts" params={{ householdId: household.id }} className="self-start text-sm text-primary underline-offset-2 hover:underline">
        {t("core.contacts.backToList")}
      </Link>
      {content()}
    </div>
  );
}

function ContactDetail({ household, registry, contact, onDeleted }: { household: HouseholdView; registry: WebRegistry; contact: Contact; onDeleted(): void }) {
  const t = useTranslations();
  const kindLabel = useContactKindLabel();
  const update = useUpdateContact();
  const remove = useRemoveContact();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const usages = useContactUsages(household.id, contact.id);
  const writable = household.status !== "ARCHIVED";
  const archived = contact.archivedAt !== null;
  const moduleName = (moduleId: string) => {
    if (moduleId === "core") return t("core.contacts.usages.documents");
    const descriptor = registry.descriptors.find((candidate) => candidate.id === moduleId);
    return descriptor ? t(descriptor.nameKey) : moduleId;
  };

  if (editing) {
    return (
      <section className="flex flex-col gap-2">
        <h1 className="text-xl font-bold">{t("core.contacts.form.editTitle")}</h1>
        <ContactForm household={household} contact={contact} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      </section>
    );
  }

  const actionError = update.error ?? remove.error;
  return (
    <>
      <header className="flex flex-col gap-1">
        <h1 className="flex flex-wrap items-center gap-2 text-xl font-bold break-words">
          {contact.name}
          {contact.isFavorite ? (
            <span className="text-base text-primary" data-testid="contact-favorite">
              <span aria-hidden="true">★</span>
              <span className="sr-only">{t("core.contacts.favorite")}</span>
            </span>
          ) : null}
          {archived ? (
            <span className="rounded-card border border-border px-2 text-xs font-normal text-muted" data-testid="contact-archived">
              {t("core.contacts.archivedBadge")}
            </span>
          ) : null}
        </h1>
        <p className="text-sm text-muted">{contact.kinds.map(kindLabel).join(" · ")}</p>
      </header>
      <Card>
        <dl className="flex flex-col gap-2" data-testid="contact-fields">
          <Row label={t("core.contacts.field.contactName")}>{contact.contactName}</Row>
          {(["phone", "phoneAlt", "emergencyPhone"] as const).map((field) => (
            <Row key={field} label={t(`core.contacts.field.${field}`)}>
              {contact[field] ? (
                <a href={telHref(contact[field])} className={linkClass} data-testid={`contact-${field}`}>
                  {contact[field]}
                </a>
              ) : null}
            </Row>
          ))}
          <Row label={t("core.contacts.field.email")}>
            {contact.email ? (
              <a href={`mailto:${contact.email}`} className={linkClass} data-testid="contact-email">
                {contact.email}
              </a>
            ) : null}
          </Row>
          <Row label={t("core.contacts.field.website")}>
            {contact.website ? (
              <a href={contact.website} target="_blank" rel="noopener noreferrer" className={linkClass} data-testid="contact-website">
                {contact.website}
              </a>
            ) : null}
          </Row>
          <Row label={t("core.contacts.field.address")}>{contact.address}</Row>
          <Row label={t("core.contacts.field.taxId")}>{contact.taxId}</Row>
          <Row label={t("core.contacts.field.openingHours")}>{contact.openingHours}</Row>
          <Row label={t("core.contacts.field.rating")}>
            {contact.rating === null ? null : (
              <span data-testid="contact-rating">
                <span aria-hidden="true">{"★".repeat(contact.rating) + "☆".repeat(5 - contact.rating)}</span>
                <span className="sr-only">{t("core.contacts.ratingValue", { stars: contact.rating })}</span>
              </span>
            )}
          </Row>
          <Row label={t("core.contacts.field.notes")}>{contact.notes}</Row>
        </dl>
      </Card>
      {writable && (contact.canUpdate || contact.canDelete) ? (
        <div className="flex flex-wrap gap-2">
          {contact.canUpdate ? (
            <>
              <Button variant="secondary" onClick={() => setEditing(true)} data-testid="contact-edit">
                <Icon name="Pencil" />
                {t("core.contacts.action.edit")}
              </Button>
              <Button
                variant="secondary"
                disabled={update.isPending}
                onClick={() => update.mutate({ householdId: household.id, contactId: contact.id, archived: !archived })}
                data-testid={archived ? "contact-unarchive" : "contact-archive"}
              >
                <Icon name={archived ? "RotateCcw" : "Archive"} />
                {t(archived ? "core.contacts.action.unarchive" : "core.contacts.action.archive")}
              </Button>
            </>
          ) : null}
          {contact.canDelete ? (
            <Button variant="danger" onClick={() => setConfirming(true)} data-testid="contact-remove">
              <Icon name="Trash2" />
              {t("core.contacts.action.remove")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {actionError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(actionError) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <section className="flex flex-col gap-2" data-testid="contact-usages">
        <h2 className="text-base font-semibold">{t("core.contacts.usages.title")}</h2>
        {usages.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
        {/* RF-NUC-166 (g): si no se pueden contar los usos, el contacto se sigue viendo. */}
        {usages.isError ? <p className="text-sm text-muted">{t("core.contacts.usages.loadError")}</p> : null}
        {usages.data && usages.data.groups.length === 0 ? <p className="text-sm text-muted">{t("core.contacts.usages.none")}</p> : null}
        {usages.data?.groups.map((group) => (
          <div key={group.moduleId} className="flex flex-col gap-1" data-usage-module={group.moduleId}>
            <h3 className="text-sm font-medium">{moduleName(group.moduleId)}</h3>
            <ul className="flex flex-col gap-1">
              {group.items.map((item) => (
                <li key={`${item.ref.moduleId}:${item.ref.entityType}:${item.ref.entityId}`} className="flex items-center gap-2 text-sm">
                  <Icon name={item.icon} size={16} />
                  <InternalLink href={item.href} className={linkClass}>
                    {item.title}
                  </InternalLink>
                  {item.subtitle ? <span className="text-muted">{item.subtitle}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {usages.data?.incomplete ? <p className="text-sm text-muted">{t("core.contacts.usages.incomplete")}</p> : null}
      </section>
      <ConfirmDialog
        open={confirming}
        title={t("core.contacts.remove.title", { name: contact.name })}
        confirmLabel={t("core.contacts.remove.confirm")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        // El número de usos se espera: sin él no se puede confirmar (RF-NUC-166 e).
        confirmDisabled={usages.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          remove.mutate(
            { householdId: household.id, contactId: contact.id },
            {
              onSuccess: () => {
                setConfirming(false);
                onDeleted();
              },
            },
          )
        }
      >
        <p data-testid="contact-remove-usages">
          {usages.data
            ? t("core.contacts.remove.usages", { count: usages.data.totalCount })
            : usages.isError
              ? t("core.contacts.remove.usagesUnknown")
              : t("common.loading")}
        </p>
        {usages.data?.incomplete ? <p data-testid="contact-remove-incomplete">{t("core.contacts.remove.incomplete")}</p> : null}
      </ConfirmDialog>
    </>
  );
}
