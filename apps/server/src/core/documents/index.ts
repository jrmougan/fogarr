// API pública de `@/core/documents` (docs/arquitectura/02-arquitectura-modular.md, 6.13;
// docs/spec/01-nucleo.md, RF-NUC-75, RF-NUC-76 y RF-NUC-167).
export { configureDocuments, documentsConfig, type DocumentsConfig } from "./config";
export {
  archiveDocumentsFor,
  countDocumentsOf,
  createDocument,
  getDocument,
  listDocuments,
  listDocumentsFor,
  listExpiringDocuments,
  removeDocument,
  removeDocumentsFor,
  resolveDocuments,
  restoreDocumentsFor,
  searchDocuments,
  updateDocument,
} from "./documents.service";
