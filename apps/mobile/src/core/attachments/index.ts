// API pública de `@/core/attachments`: elegir y preparar una foto y subirla al punto de
// entrada único de adjuntos. La subida sin conexión pasa SIEMPRE por la cola
// (`@/core/outbox`, `useOutbox().enqueueUpload`): nadie llama a `uploadAttachment` a mano.
export { fitWithin, JPEG_QUALITY, MAX_IMAGE_SIDE } from "./image-size";
export {
  attachmentContentUrl,
  attachmentImageName,
  loadAttachmentImage,
  type AttachmentImageFiles,
  type AttachmentVariant,
  type LoadAttachmentImageOptions,
} from "./image-cache";
export { attachmentImageStore, deleteAttachmentImages, deleteQuietly, nativeUploadTransport, pickPhoto, type PhotoSource, type PickResult } from "./native";
export {
  ApiCallError,
  extensionFor,
  LocalFileMissingError,
  UploadNetworkError,
  uploadAttachment,
  type AuthorizedSend,
  type UploadAttachmentOptions,
  type UploadFile,
  type UploadOutcome,
  type UploadRequest,
  type UploadTransport,
} from "./upload";
