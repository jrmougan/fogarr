import type { ArchiveEntry, Document, DocumentCreateInput, DocumentUpdateInput } from "@fogarr/core/contract";
import { CORE_DOCUMENT_KINDS, DOCUMENT_EXPIRING_SOON_DAYS, type ContactKind, type DocumentKindDef, type ModuleDescriptor } from "@fogarr/core/kernel";
import { addToPlainDate, comparePlainDate, type PlainDate } from "@fogarr/core/lib/dates";

// Archivador (RF-NUC-75, RF-NUC-76 y RF-NUC-167) sin interfaz: estado de caducidad, tipos que
// admite un documento, borrador del formulario y cambios que se envían al editar.

export type ExpiryState = "expired" | "soon" | "later";

/**
 * Estado de la caducidad respecto a «hoy» del hogar: caducado si ya pasó la fecha (el mismo día
 * todavía vale), «pronto» si cae dentro de los próximos 30 días, como el filtro del servidor.
 */
export function expiryState(expiresOn: PlainDate | null, today: PlainDate): ExpiryState | null {
  if (!expiresOn) return null;
  if (comparePlainDate(expiresOn, today) < 0) return "expired";
  if (comparePlainDate(expiresOn, addToPlainDate(today, { days: DOCUMENT_EXPIRING_SOON_DAYS })) <= 0) return "soon";
  return "later";
}

/** Un tipo para un desplegable: del núcleo (clave i18n propia) o del módulo (su `labelKey`). */
export interface DocumentKindOption {
  value: string;
  labelKey: string;
}

const coreKindOption = (kind: string): DocumentKindOption => ({ value: kind, labelKey: `core.documents.kind.${kind}` });

/**
 * Tipos que admite un documento (RF-NUC-167 b): los del núcleo y, si tiene entidad, los que
 * declara SU módulo. Uno guardado que ya no se ofrece se conserva para no cambiarlo sin querer.
 */
export function documentKindOptions(subjectModule: string | null, descriptors: readonly ModuleDescriptor[], current?: string): DocumentKindOption[] {
  const own = subjectModule ? (descriptors.find((descriptor) => descriptor.id === subjectModule)?.documentKinds ?? []) : [];
  const options = [...CORE_DOCUMENT_KINDS.map(coreKindOption), ...own.map((def: DocumentKindDef) => ({ value: def.key, labelKey: def.labelKey }))];
  if (current && !options.some((option) => option.value === current)) options.push({ value: current, labelKey: "" });
  return options;
}

/** Clave i18n del nombre de un tipo; `null` si ningún descriptor lo conoce (se pinta tal cual). */
export function documentKindLabelKey(kind: string, descriptors: readonly ModuleDescriptor[]): string | null {
  if ((CORE_DOCUMENT_KINDS as readonly string[]).includes(kind)) return `core.documents.kind.${kind}`;
  for (const descriptor of descriptors) {
    const def = descriptor.documentKinds?.find((candidate) => candidate.key === kind);
    if (def) return def.labelKey;
  }
  return null;
}

/** Tipos de contacto que el selector del emisor propone primero según el tipo del documento. */
export function issuerKinds(kind: string): ContactKind[] {
  switch (kind) {
    case "policy":
      return ["insurer"];
    case "invoice":
      return ["utility", "shop"];
    case "tax":
    case "identity":
    case "certificate":
      return ["administrative"];
    case "deed":
    case "contract":
      return ["administrative", "propertyManager"];
    default:
      return [];
  }
}

export interface DocumentDraft {
  title: string;
  kind: string;
  documentNumber: string;
  issuerContactId: string | null;
  issuerName: string;
  issuedOn: string;
  expiresOn: string;
  notes: string;
  attachmentIds: string[];
}

export function newDocumentDraft(): DocumentDraft {
  return { title: "", kind: "other", documentNumber: "", issuerContactId: null, issuerName: "", issuedOn: "", expiresOn: "", notes: "", attachmentIds: [] };
}

export function documentToDraft(document: Document): DocumentDraft {
  return {
    title: document.title,
    kind: document.kind,
    documentNumber: document.documentNumber ?? "",
    issuerContactId: document.issuerContactId,
    issuerName: document.issuerName ?? "",
    issuedOn: document.issuedOn ?? "",
    expiresOn: document.expiresOn ?? "",
    notes: document.notes ?? "",
    attachmentIds: document.attachments.map((attachment) => attachment.id),
  };
}

export type DocumentDraftError = "title" | "dates";

export function documentDraftError(draft: DocumentDraft): DocumentDraftError | null {
  if (draft.title.trim() === "") return "title";
  if (draft.issuedOn && draft.expiresOn && comparePlainDate(draft.expiresOn, draft.issuedOn) < 0) return "dates";
  return null;
}

/** Con un contacto elegido, el nombre escrito no se envía: el emisor es uno u otro. */
const issuerNameOf = (draft: DocumentDraft) => (draft.issuerContactId ? "" : draft.issuerName.trim());

export function draftToCreateInput(draft: DocumentDraft): Omit<DocumentCreateInput, "subject"> {
  const input: Omit<DocumentCreateInput, "subject"> = { title: draft.title.trim(), kind: draft.kind };
  const documentNumber = draft.documentNumber.trim();
  const issuerName = issuerNameOf(draft);
  const notes = draft.notes.trim();
  if (documentNumber) input.documentNumber = documentNumber;
  if (draft.issuerContactId) input.issuerContactId = draft.issuerContactId;
  if (issuerName) input.issuerName = issuerName;
  if (draft.issuedOn) input.issuedOn = draft.issuedOn;
  if (draft.expiresOn) input.expiresOn = draft.expiresOn;
  if (notes) input.notes = notes;
  if (draft.attachmentIds.length > 0) input.attachmentIds = draft.attachmentIds;
  return input;
}

/** Solo lo cambiado respecto a `original`; vaciar envía `null`; los ficheros, el conjunto entero si cambia. */
export function draftToUpdateInput(draft: DocumentDraft, original: DocumentDraft): DocumentUpdateInput {
  const changes: DocumentUpdateInput = {};
  const text = (value: string) => (value.trim() === "" ? null : value.trim());
  if (draft.title.trim() !== original.title.trim()) changes.title = draft.title.trim();
  if (draft.kind !== original.kind) changes.kind = draft.kind;
  if (draft.documentNumber.trim() !== original.documentNumber.trim()) changes.documentNumber = text(draft.documentNumber);
  if (draft.issuerContactId !== original.issuerContactId) changes.issuerContactId = draft.issuerContactId;
  if (issuerNameOf(draft) !== issuerNameOf(original)) changes.issuerName = text(issuerNameOf(draft));
  if (draft.issuedOn !== original.issuedOn) changes.issuedOn = draft.issuedOn || null;
  if (draft.expiresOn !== original.expiresOn) changes.expiresOn = draft.expiresOn || null;
  if (draft.notes.trim() !== original.notes.trim()) changes.notes = text(draft.notes);
  const sameFiles = draft.attachmentIds.length === original.attachmentIds.length && draft.attachmentIds.every((id, index) => original.attachmentIds[index] === id);
  if (!sameFiles) changes.attachmentIds = draft.attachmentIds;
  return changes;
}

/** Clave estable de una entrada del archivador (un documento o un adjunto). */
export function archiveEntryKey(entry: ArchiveEntry): string {
  return entry.type === "document" ? `document:${entry.document.id}` : `attachment:${entry.attachment.id}`;
}
