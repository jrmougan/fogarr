// API pública de `@/core/notifications`: canal `IN_APP` (02-arquitectura-modular.md, apartado
// 6.5; docs/cambios/2026-12-09-notificaciones-en-la-web.md) y canal `PUSH` (`./push`;
// docs/cambios/2026-12-10-app-notificaciones-y-push.md). Los módulos solo usan `notify`.
export {
  cancelPendingDelivery,
  configureNotifications,
  countUnreadNotifications,
  EMAIL_WAIT_MS,
  getNotification,
  householdsWithUnread,
  listNotifications,
  markNotificationsRead,
  NOTIFICATION_RETENTION_MS,
  NotificationError,
  notify,
  notifyFrom,
  pathOf,
  pruneNotifications,
  textParamsOf,
  type NotificationParam,
  type NotificationsConfig,
  type NotifyInput,
  type NotifySource,
  type ReadNotificationsOptions,
} from "./notifications.service";
export {
  checkPushReceipts,
  configurePush,
  createExpoPushProvider,
  deliverPendingPush,
  DEVICE_NOT_REGISTERED,
  EXPO_PUSH_RECEIPTS_URL,
  EXPO_PUSH_SEND_URL,
  isPushActive,
  PUSH_DELIVER_JOB,
  PUSH_MAX_ATTEMPTS,
  PUSH_RECEIPTS_JOB,
  PUSH_TEST_JOB,
  pushJobs,
  pushPathOf,
  pushRetryDelayMs,
  PushHttpError,
  requestTestPush,
  sendTestPush,
  type FetchLike,
  type PushMessage,
  type PushProvider,
  type PushReceipt,
  type PushSettings,
  type PushTicket,
} from "./push";
export { deliverPendingEmail, EMAIL_DELIVER_JOB, EMAIL_MAX_ATTEMPTS, emailJobs, emailRetryDelayMs, type DeliverEmailResult } from "./email";
export { CHAT_DELIVER_JOB, CHAT_MAX_AGE_MS, ChatError, chatJobs, chatLine, chatRetryDelayMs, chatTranslator, configureChat, deliverPendingChat, hermesUrl, isChatActive, sendChat, type ChatSettings, type DeliverChatResult } from "./chat";
// La parada del proceso cancela los de todos los canales.
export { stopKicks as stopPushKicks } from "./kick";
export { reminderNoticePrefix } from "./email/reminders";
export { getNotificationPreferences, setNotificationPreferences } from "./preferences.service";
