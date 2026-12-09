// API pública de `@/core/notifications`: canal `IN_APP` (02-arquitectura-modular.md, apartado
// 6.5; docs/cambios/2026-12-09-notificaciones-en-la-web.md). Los módulos solo usan `notify`.
export {
  configureNotifications,
  countUnreadNotifications,
  getNotification,
  householdsWithUnread,
  listNotifications,
  markNotificationsRead,
  NOTIFICATION_RETENTION_MS,
  NotificationError,
  notify,
  notifyFrom,
  pruneNotifications,
  type NotificationParam,
  type NotificationsConfig,
  type NotifyInput,
  type NotifySource,
  type ReadNotificationsOptions,
} from "./notifications.service";
