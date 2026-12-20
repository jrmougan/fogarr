import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { useCreateDocument, useUpdateDocument } from "@fogarr/core/client";
import type { Attachment, Document, DocumentSubject } from "@fogarr/core/contract";
import { DOCUMENT_LIMITS, type ModuleDescriptor } from "@fogarr/core/kernel";
import { errorText } from "@/core/api";
import type { HouseholdView } from "@/core/household";
import { Button, Card, Icon, SelectField, TextField } from "@/ui";
import { AttachmentUploader } from "./attachment-uploader";
import { ContactPicker } from "./contact-picker";
import {
  documentDraftError,
  documentKindOptions,
  documentToDraft,
  draftToCreateInput,
  draftToUpdateInput,
  issuerKinds,
  newDocumentDraft,
  type DocumentDraft,
  type DocumentDraftError,
} from "./document-view";
import { TextAreaField } from "./textarea-field";

export interface DocumentFormProps {
  household: HouseholdView;
  /** Sin documento, alta; con él, edición (solo lo cambiado). */
  document?: Document;
  /** Alta de un documento de una entidad (RF-NUC-167); la entidad no cambia al editar. */
  subject?: DocumentSubject;
  /** Descriptores de los módulos: de ellos salen los tipos propios del módulo de la entidad. */
  descriptors?: readonly ModuleDescriptor[];
  onSaved(document: Document): void;
  onCancel(): void;
}

/**
 * Alta y edición de un documento del archivador (RF-NUC-75 y RF-NUC-76 a): título, tipo,
 * número, emisor (un contacto de la agenda o un nombre), fechas de emisión y caducidad, notas
 * y ficheros (foto o PDF ya subidos, que se enlazan al guardar).
 */
export function DocumentForm({ household, document, subject, descriptors = [], onSaved, onCancel }: DocumentFormProps) {
  const t = useTranslations();
  const create = useCreateDocument();
  const update = useUpdateDocument();
  const [original] = useState<DocumentDraft>(() => (document ? documentToDraft(document) : newDocumentDraft()));
  const [draft, setDraft] = useState<DocumentDraft>(original);
  // Los ficheros que se ven: los del documento y los recién subidos (aún sin enlazar).
  const [files, setFiles] = useState<Attachment[]>(() => document?.attachments ?? []);
  const [problem, setProblem] = useState<DocumentDraftError | null>(null);
  const mutation = document ? update : create;
  const subjectModule = document?.subject?.moduleId ?? subject?.moduleId ?? null;
  const kinds = documentKindOptions(subjectModule, descriptors, original.kind);
  const set = (patch: Partial<DocumentDraft>) => {
    setProblem(null);
    setDraft((current) => ({ ...current, ...patch }));
  };
  const shownFiles = draft.attachmentIds.map((id) => files.find((file) => file.id === id)).filter((file): file is Attachment => file !== undefined);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (mutation.isPending) return;
    const found = documentDraftError(draft);
    setProblem(found);
    if (found) return;
    if (!document) {
      create.mutate({ householdId: household.id, ...draftToCreateInput(draft), ...(subject ? { subject } : {}) }, { onSuccess: onSaved });
      return;
    }
    const changes = draftToUpdateInput(draft, original);
    if (Object.keys(changes).length === 0) onSaved(document);
    else update.mutate({ householdId: household.id, documentId: document.id, ...changes }, { onSuccess: onSaved });
  }

  return (
    <form className="flex flex-col gap-4" aria-label={t(document ? "core.documents.form.editTitle" : "core.documents.form.newTitle")} onSubmit={submit} data-testid="document-form">
      <Card>
        <TextField label={t("core.documents.field.title")} value={draft.title} maxLength={DOCUMENT_LIMITS.title} required onChange={(event) => set({ title: event.target.value })} />
        <SelectField
          label={t("core.documents.field.kind")}
          value={draft.kind}
          options={kinds.map((option) => ({ value: option.value, label: option.labelKey ? t(option.labelKey) : option.value }))}
          onChange={(event) => set({ kind: event.target.value })}
        />
        <TextField
          label={t("core.documents.field.documentNumber")}
          value={draft.documentNumber}
          maxLength={DOCUMENT_LIMITS.documentNumber}
          onChange={(event) => set({ documentNumber: event.target.value })}
        />
      </Card>
      <Card>
        <ContactPicker
          household={household}
          label={t("core.documents.field.issuer")}
          value={draft.issuerContactId}
          kinds={issuerKinds(draft.kind)}
          onChange={(issuerContactId) => set({ issuerContactId })}
        />
        {draft.issuerContactId ? null : (
          <TextField
            label={t("core.documents.field.issuerName")}
            hint={t("core.documents.field.issuerNameHint")}
            value={draft.issuerName}
            maxLength={DOCUMENT_LIMITS.issuerName}
            onChange={(event) => set({ issuerName: event.target.value })}
          />
        )}
      </Card>
      <Card>
        <TextField label={t("core.documents.field.issuedOn")} type="date" value={draft.issuedOn} onChange={(event) => set({ issuedOn: event.target.value })} />
        <TextField
          label={t("core.documents.field.expiresOn")}
          hint={t("core.documents.field.expiresOnHint")}
          type="date"
          value={draft.expiresOn}
          onChange={(event) => set({ expiresOn: event.target.value })}
        />
        <TextAreaField label={t("core.documents.field.notes")} value={draft.notes} maxLength={DOCUMENT_LIMITS.notes} onChange={(event) => set({ notes: event.target.value })} />
      </Card>
      <Card>
        <h3 className="text-sm font-medium">{t("core.documents.field.files")}</h3>
        {shownFiles.length === 0 ? <p className="text-sm text-muted">{t("core.documents.form.noFiles")}</p> : null}
        <ul className="flex flex-col gap-1" data-testid="document-form-files">
          {shownFiles.map((file) => (
            <li key={file.id} className="flex items-center gap-2 text-sm">
              <Icon name="FileText" size={16} />
              <span className="min-w-0 flex-1 truncate">{file.title ?? file.originalName}</span>
              <Button
                variant="ghost"
                onClick={() => set({ attachmentIds: draft.attachmentIds.filter((id) => id !== file.id) })}
                aria-label={t("core.documents.form.removeFile", { name: file.title ?? file.originalName })}
              >
                <Icon name="X" size={16} />
              </Button>
            </li>
          ))}
        </ul>
        {draft.attachmentIds.length < DOCUMENT_LIMITS.attachments ? (
          <AttachmentUploader
            householdId={household.id}
            accept="document"
            onUploaded={(attachment) => {
              setFiles((current) => [...current, attachment]);
              setDraft((current) => ({ ...current, attachmentIds: [...current.attachmentIds, attachment.id] }));
            }}
          />
        ) : null}
      </Card>
      {problem || mutation.isError ? (
        <p role="alert" className="text-sm text-danger" data-testid="document-form-error">
          {problem ? t(`core.documents.form.error.${problem}`) : (errorText(mutation.error) ?? t("core.server.unreachable"))}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={mutation.isPending}>
          {t(document ? "core.documents.form.save" : "core.documents.form.create")}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={mutation.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}
