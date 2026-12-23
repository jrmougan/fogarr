// API pública de `@/core/document-access`: la regla ÚNICA de lectura de los documentos del
// archivador y de lo que cuelga de una entidad de un módulo (RF-NUC-71, RF-NUC-75 d, RF-NUC-76 c,
// RF-NUC-167 d). La configura `configureDocuments` de `@/core/documents`.
export {
  activityReaderOf,
  canReadDocument,
  canReadModuleEntity,
  configureDocumentAccess,
  deletedReadableDocumentIds,
  documentDeletionChanges,
  documentKindPermission,
  documentReadersFrom,
  documentsOfActiveModules,
  entityReadersFrom,
  readableDocumentIds,
  readableDocumentsAmong,
  unreadableEntities,
  whereDocumentActivityVisible,
  whereDocumentReadable,
  whereEntityActivityVisible,
  type DocumentAccessConfig,
  type DocumentFacts,
  type DocumentReader,
} from "./access";
