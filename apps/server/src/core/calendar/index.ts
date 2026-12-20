// API pública de `@/core/calendar` (docs/spec/01-nucleo.md, apartado 3.11, RF-NUC-100 a
// RF-NUC-105; 02-arquitectura-modular.md, apartado 6.6). Vista agregada SIN tabla de eventos:
// recordatorios pendientes del núcleo más los `providers.calendar` de los módulos. Los feeds
// ICS (`core_calendar_feed`) guardan solo el sha256 de su token.
export { calendarConfig, configureCalendar, type CalendarConfig, type CalendarProviderEntry } from "./config";
export { listAgenda, listCalendar, type AgendaOptions, type AgendaQuery } from "./agenda";
export { createCalendarFeed, deleteMemberCalendarFeeds, downloadCalendarFeed, listCalendarFeeds, revokeCalendarFeed, type FeedDownload } from "./feeds";
