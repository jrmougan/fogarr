// Canal `PUSH` de las notificaciones (docs/spec/01-nucleo.md, RF-NUC-91;
// 05-clientes-y-api.md, apartados 5.4 y 5.5): interfaz `PushProvider`, adaptador del servicio
// push de Expo, entrega por lotes, recibos y aviso de prueba.
export {
  checkPushReceipts,
  deliverPendingPush,
  PUSH_MAX_AGE_MS,
  PUSH_MAX_ATTEMPTS,
  pushDeliverJob,
  pushJobs,
  pushPathOf,
  pushReceiptsJob,
  pushRetryDelayMs,
  pushTestJob,
  RECEIPT_DELAY_MS,
  RECEIPT_MAX_AGE_MS,
  requestTestPush,
  sendTestPush,
  type DeliverOptions,
  type DeliverResult,
  type ReceiptsResult,
} from "./delivery";
export { createExpoPushProvider, EXPO_PUSH_BATCH_SIZE, EXPO_PUSH_RECEIPTS_URL, EXPO_PUSH_SEND_URL, EXPO_RECEIPTS_BATCH_SIZE, type ExpoPushProviderOptions } from "./expo";
export { PushHttpError, type FetchLike } from "./http";
export { DEVICE_NOT_REGISTERED, type PushMessage, type PushProvider, type PushReceipt, type PushTicket } from "./provider";
export { configurePush, isPushActive, PUSH_DELIVER_JOB, PUSH_RECEIPTS_JOB, PUSH_TEST_JOB, pushSettings, stopPushKicks, type PushSettings } from "./state";
