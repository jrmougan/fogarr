import { useState } from "react";
import { useTranslations } from "use-intl";
import { useDocuments, useUpdateDocument } from "@fogarr/core/client";
import type { Document, DocumentSubject } from "@fogarr/core/contract";
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import { can, type HouseholdView } from "@/core/household";
import { Button, Icon } from "@/ui";
import { AttachmentGrid } from "./attachment-gallery";
import { DocumentForm } from "./document-form";
import { ArchivedBadge, ExpiryBadge, useDocumentKindLabel } from "./document-parts";
import { useToday } from "./use-today";

export interface DocumentListProps {
  household: HouseholdView;
  /** Entidad de un módulo cuyos documentos se enseñan (una mascota, un vehículo…). */
  subject: DocumentSubject;
  /** Descriptores de los módulos (los tipos propios del de la entidad); el registro de la web. */
  descriptors?: readonly ModuleDescriptor[];
}

/**
 * Documentos de una entidad de un módulo (RF-NUC-167 c, `<DocumentList subject={ref}>`): los
 * mismos que enseña el archivador. Lista, añade, edita y archiva; los permisos los decide el
 * servidor (`canUpdate`, y un 403 al crear si falta el acceso de escritura al módulo).
 */
export function DocumentList({ household, subject, descriptors = [] }: DocumentListProps) {
  const t = useTranslations();
  const today = useToday(household.timezone);
  const kindLabel = useDocumentKindLabel(descriptors);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editing, setEditing] = useState<Document | "new" | null>(null);
  const list = useDocuments(household.id, {
    subjectModule: subject.moduleId,
    subjectType: subject.entityType,
    subjectId: subject.entityId,
    ...(includeArchived ? { includeArchived: true } : {}),
  });
  const update = useUpdateDocument();
  const documents = (list.data?.pages ?? []).flatMap((page) => page.items).flatMap((entry) => (entry.type === "document" ? [entry.document] : []));
  const writable = household.status !== "ARCHIVED";

  if (editing) {
    return (
      <section className="flex flex-col gap-2" data-testid="document-list">
        <h3 className="text-base font-semibold">{t(editing === "new" ? "core.documents.form.newTitle" : "core.documents.form.editTitle")}</h3>
        <DocumentForm
          household={household}
          {...(editing === "new" ? { subject } : { document: editing })}
          descriptors={descriptors}
          onSaved={() => setEditing(null)}
          onCancel={() => setEditing(null)}
        />
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-3" data-testid="document-list">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{t("core.documents.listTitle")}</h3>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" aria-pressed={includeArchived} onClick={() => setIncludeArchived((value) => !value)}>
            {t(includeArchived ? "core.documents.hideArchived" : "core.documents.showArchived")}
          </Button>
          {writable && can(household, "core.document.create") ? (
            <Button variant="secondary" onClick={() => setEditing("new")} data-testid="document-list-new">
              <Icon name="Plus" />
              {t("core.documents.add")}
            </Button>
          ) : null}
        </div>
      </header>
      {list.isPending ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {list.isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-danger">
            {t("core.documents.loadError")}
          </p>
          <Button variant="secondary" onClick={() => void list.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {list.isSuccess && documents.length === 0 ? <p className="text-sm text-muted">{t("core.documents.empty.subject")}</p> : null}
      <ul className="flex flex-col gap-2">
        {documents.map((document) => {
          const archived = document.archivedAt !== null;
          return (
            <li key={document.id} className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3" data-testid="document-list-item" data-document={document.title}>
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {document.title}
                <ExpiryBadge expiresOn={document.expiresOn} today={today} />
                {archived ? <ArchivedBadge /> : null}
              </p>
              <p className="text-sm text-muted">{[kindLabel(document.kind), document.documentNumber].filter(Boolean).join(" · ")}</p>
              <AttachmentGrid household={household} attachments={document.attachments} removable={false} />
              {writable && document.canUpdate ? (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setEditing(document)} aria-label={t("core.documents.action.editOf", { title: document.title })}>
                    <Icon name="Pencil" />
                    {t("core.documents.action.edit")}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={update.isPending}
                    onClick={() => update.mutate({ householdId: household.id, documentId: document.id, archived: !archived })}
                    aria-label={t(archived ? "core.documents.action.unarchiveOf" : "core.documents.action.archiveOf", { title: document.title })}
                  >
                    <Icon name={archived ? "RotateCcw" : "Archive"} />
                    {t(archived ? "core.documents.action.unarchive" : "core.documents.action.archive")}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {update.isError ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(update.error) ?? t("core.server.unreachable")}
        </p>
      ) : null}
      {list.hasNextPage ? (
        <Button variant="secondary" className="self-center" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
          {t("core.documents.loadMore")}
        </Button>
      ) : null}
    </section>
  );
}
