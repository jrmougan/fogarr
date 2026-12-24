// API pública de `@/core/attachments` (docs/arquitectura/02-arquitectura-modular.md, 6.3).
// Los módulos NO guardan rutas de fichero ni URL: reciben `attachmentIds` y los enlazan a
// sus entidades con `link`.
export {
  copyToHousehold,
  discard,
  discardUnsavedCopy,
  getAttachment,
  goneAttachments,
  link,
  listFor,
  listForMany,
  openStream,
  openStreamForJob,
  remove,
  unlink,
  upload,
  type AttachmentVariant,
  type OpenedAttachment,
  type UploadOptions,
} from "./attachments.service";
export { attachmentsConfig, configureAttachments, type AttachmentsConfig } from "./config";
export { contentDisposition, contentHeaders } from "./disposition";
export { CORE_ATTACHABLE_ENTITIES } from "./entities";
export { attachmentsForExport, openAttachmentForExport, type AttachmentReference, type ExportedAttachment } from "./export";
export {
  importedImageIntact,
  ImportedImageRejectedError,
  recordImportedAttachment,
  storeImportedImage,
  type ImportedAttachmentRow,
  type StoredImportedImage,
} from "./import";
export { attachmentUsageOf, type AttachmentUsage } from "./quota";
export { MAX_INPUT_PIXELS } from "./normalize";
export {
  attachmentsPurgeJob,
  DELETED_RETENTION_MS,
  ORPHAN_RETENTION_MS,
  purgeAttachments,
  TEMPORARY_RETENTION_MS,
  type PurgeResult,
} from "./purge";
export { LocalStorage, StorageKeyError, type StorageDriver, thumbKeyOf } from "./storage";
