// API pública de `@/core/events`: bus de eventos del servidor
// (02-arquitectura-modular.md, apartado 6.11; docs/cambios/2026-12-09-eventos-y-actividad.md).
export {
  configureEvents,
  dispatchPendingEvents,
  drainPendingEvents,
  emit,
  emitFrom,
  eventJobName,
  eventJobs,
  eventsDispatchJob,
  EventError,
  stopEventDispatch,
  type DispatchResult,
  type EmitOptions,
  type EventsConfig,
  type EventSource,
  type EventSubscriber,
} from "./bus";
export type { ActivityChanges, SummaryParam } from "./activity-record";
export { moduleEvents, subscribersOf } from "./subscriptions";
