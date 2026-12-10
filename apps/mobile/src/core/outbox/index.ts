// API pública de `@/core/outbox`: la ÚNICA cola de escrituras de la aplicación (RF-NUC-162).
// Los módulos no crean la suya: encolan aquí (`useOutbox`) y, para una subida, declaran qué
// hacer con el adjunto confirmado (`PurposeHandler`, por la propiedad `purposes` del proveedor).
export { classifyFailure, retryDelayMs, BASE_RETRY_DELAY_MS, MAX_RETRY_DELAY_MS, type FailureVerdict } from "./classify";
export { CORE_PURPOSES, createOutboxDispatcher, OutboxEntryError, type PurposeContext, type PurposeHandler } from "./dispatch";
export { newIdempotencyKey } from "./keys";
export { entryLabel, failureReason, type MessageRef } from "./labels";
export {
  OutboxProvider,
  useOutbox,
  type EnqueueInput,
  type EnqueueUploadInput,
  type OutboxControls,
  type SentContext,
  type SentHandler,
} from "./outbox-provider";
export { createOutbox, OutboxWaitError, UPLOAD_PROCEDURE, type Outbox, type OutboxDispatch, type OutboxSnapshot } from "./queue";
