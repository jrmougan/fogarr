import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useDocument, useRemoveDocument, useResolvedEntities, useUpdateDocument } from "@fogarr/core/client";
import type { Document } from "@fogarr/core/contract";
import type { EntityRef, ModuleDescriptor } from "@fogarr/core/kernel";
import { formatPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import { errorStatus, errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, ConfirmDialog, Icon, cn } from "@/ui";
import { AttachmentGrid } from "./attachment-gallery";
import { DocumentForm } from "./document-form";
import { documentKindLabelKey, expiryState } from "./document-view";
import { InternalLink } from "./internal-link";
import { useToday } from "./use-today";

/** Nombre de un tipo de documento (del núcleo o de un módulo); uno desconocido, tal cual. */
export function useDocumentKindLabel(descriptors: readonly ModuleDescriptor[]): (kind: string) => string {
  const t = useTranslations();
  return (kind) => {
    const key = documentKindLabelKey(kind, descriptors);
    return key ? t(key) : kind;
  };
}

/** «Caducado el …» / «Caduca el …» (RF-NUC-75), con el día de hoy del hogar. */
export function ExpiryBadge({ expiresOn, today }: { expiresOn: PlainDate | null; today: PlainDate }) {
  const t = useTranslations();
  const locale = useLocale();
  const state = expiryState(expiresOn, today);
  if (!state || !expiresOn) return null;
  return (
    <span
      className={cn(
        "rounded-card border px-2 text-xs",
        state === "expired" ? "border-danger text-danger" : state === "soon" ? "border-primary text-primary" : "border-border text-muted",
      )}
      data-testid="document-expiry"
      data-state={state}
    >
      {t(state === "expired" ? "core.documents.expiry.expired" : "core.documents.expiry.expires", { date: formatPlainDate(expiresOn, locale) })}
    </span>
  );
}

export function ArchivedBadge() {
  const t = useTranslations();
  return (
    <span className="rounded-card border border-border px-2 text-xs text-muted" data-testid="document-archived">
      {t("core.documents.archivedBadge")}
    </span>
  );
}

const contactRef = (contactId: string): EntityRef => ({ moduleId: "core", entityType: "contact", entityId: contactId });

/**
 * Un documento abierto (RF-NUC-76): sus datos, el emisor y la entidad de origen resueltos por
 * su nombre, sus ficheros y, a quien puede, editar, archivar o desarchivar y borrar.
 */
export function DocumentDetail({
  household,
  documentId,
  descriptors,
  onClose,
}: {
  household: HouseholdView;
  documentId: string;
  descriptors: readonly ModuleDescriptor[];
  onClose(): void;
}) {
  const t = useTranslations();
  const query = useDocument(household.id, documentId);
  const [editing, setEditing] = useState(false);

  function content() {
    if (query.data) {
      return editing ? (
        <DocumentForm household={household} document={query.data} descriptors={descriptors} onSaved={() => setEditing(false)} onCancel={() => setEditing(false)} />
      ) : (
        <DocumentView household={household} document={query.data} descriptors={descriptors} onEdit={() => setEditing(true)} onRemoved={onClose} />
      );
    }
    if (query.isPending) return <p className="text-sm text-muted">{t("common.loading")}</p>;
    if (errorStatus(query.error) === 404) {
      return (
        <p className="text-sm" data-testid="document-not-found">
          {t("core.documents.notFound")}
        </p>
      );
    }
    return (
      <>
        <p role="alert" className="text-sm text-danger">
          {errorText(query.error) ?? t("core.server.unreachable")}
        </p>
        <Button variant="secondary" className="self-start" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </>
    );
  }

  return (
    <section className="flex flex-col gap-3 rounded-card border border-border p-4" aria-label={query.data?.title ?? t("core.documents.detailTitle")} data-testid="document-detail">
      <div className="flex justify-end">
        <Button variant="ghost" onClick={onClose} data-testid="document-close">
          <Icon name="X" />
          {t("core.documents.close")}
        </Button>
      </div>
      {content()}
    </section>
  );
}

function DocumentView({
  household,
  document,
  descriptors,
  onEdit,
  onRemoved,
}: {
  household: HouseholdView;
  document: Document;
  descriptors: readonly ModuleDescriptor[];
  onEdit(): void;
  onRemoved(): void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const today = useToday(household.timezone);
  const kindLabel = useDocumentKindLabel(descriptors);
  const update = useUpdateDocument();
  const remove = useRemoveDocument();
  const [confirming, setConfirming] = useState(false);
  const refs = [...(document.subject ? [document.subject] : []), ...(document.issuerContactId ? [contactRef(document.issuerContactId)] : [])];
  const resolved = useResolvedEntities(household.id, refs);
  const find = (ref: EntityRef) =>
    resolved.data?.items.find((item) => item.ref.moduleId === ref.moduleId && item.ref.entityType === ref.entityType && item.ref.entityId === ref.entityId);
  const subject = document.subject ? find(document.subject) : undefined;
  const issuer = document.issuerContactId ? find(contactRef(document.issuerContactId)) : undefined;
  const archived = document.archivedAt !== null;
  const writable = household.status !== "ARCHIVED";
  const date = (value: string | null) => (value ? formatPlainDate(value, locale) : null);
  const rows: Array<[string, ReactNode]> = [
    [t("core.documents.field.kind"), kindLabel(document.kind)],
    [t("core.documents.field.documentNumber"), document.documentNumber],
    [
      t("core.documents.field.issuer"),
      issuer ? (
        <InternalLink href={issuer.href} className="text-primary underline-offset-2 hover:underline">
          {issuer.title}
        </InternalLink>
      ) : (
        document.issuerName
      ),
    ],
    [t("core.documents.field.issuedOn"), date(document.issuedOn)],
    [t("core.documents.field.expiresOn"), date(document.expiresOn)],
    [
      t("core.documents.field.subject"),
      subject ? (
        <InternalLink href={subject.href} className="text-primary underline-offset-2 hover:underline">
          {subject.title}
        </InternalLink>
      ) : null,
    ],
    [t("core.documents.field.notes"), document.notes],
  ];

  return (
    <>
      <header className="flex flex-col gap-1">
        <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold break-words">
          {document.title}
          <ExpiryBadge expiresOn={document.expiresOn} today={today} />
          {archived ? <ArchivedBadge /> : null}
        </h2>
      </header>
      <dl className="flex flex-col gap-2">
        {rows.map(([label, value]) =>
          value === null || value === undefined || value === "" ? null : (
            <div key={label} className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
              <dt className="text-sm text-muted sm:w-44 sm:shrink-0">{label}</dt>
              <dd className="text-sm break-words whitespace-pre-line">{value}</dd>
            </div>
          ),
        )}
      </dl>
      <Card>
        <h3 className="text-sm font-medium">{t("core.documents.field.files")}</h3>
        {document.attachments.length === 0 ? <p className="text-sm text-muted">{t("core.documents.form.noFiles")}</p> : null}
        <AttachmentGrid household={household} attachments={document.attachments} removable={false} />
      </Card>
      {writable && (document.canUpdate || document.canDelete) ? (
        <div className="flex flex-wrap gap-2">
          {document.canUpdate ? (
            <>
              <Button variant="secondary" onClick={onEdit} data-testid="document-edit">
                <Icon name="Pencil" />
                {t("core.documents.action.edit")}
              </Button>
              <Button
                variant="secondary"
                disabled={update.isPending}
                onClick={() => update.mutate({ householdId: household.id, documentId: document.id, archived: !archived })}
                data-testid={archived ? "document-unarchive" : "document-archive"}
              >
                <Icon name={archived ? "RotateCcw" : "Archive"} />
                {t(archived ? "core.documents.action.unarchive" : "core.documents.action.archive")}
              </Button>
            </>
          ) : null}
          {document.canDelete ? (
            <Button variant="danger" onClick={() => setConfirming(true)} data-testid="document-remove">
              <Icon name="Trash2" />
              {t("core.documents.action.remove")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {update.error || remove.error ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(update.error ?? remove.error) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title={t("core.documents.remove.title", { title: document.title })}
        confirmLabel={t("core.documents.remove.confirm")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          remove.mutate(
            { householdId: household.id, documentId: document.id },
            {
              onSuccess: () => {
                setConfirming(false);
                onRemoved();
              },
            },
          )
        }
      >
        <p>{t("core.documents.remove.body")}</p>
      </ConfirmDialog>
    </>
  );
}
