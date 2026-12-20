# Bus de eventos del servidor y registro de actividad

- **Estado:** aplicado (PR #22)

## Por qué

Octavo cambio de la fase 1. Las escrituras del núcleo no emitían nada «porque no hay bus» y
`core_activity` existía sin que nadie la escribiera ni la leyera. Sin bus no hay
notificaciones, tiempo real ni sincronización, y sin actividad no se sabe quién cambió qué.

## RF afectados

- RF-NUC-110: se implementa.
- RF-NUC-113: se implementa salvo «exportaciones solicitadas» (no hay exportaciones).
- RF-NUC-55: se completa la parte de eventos (nombre, repetidos, suscripción duplicada).
- RF-NUC-21, RF-NUC-34, RF-NUC-37, RF-NUC-57: ya emiten su evento.
- RF-NUC-36 y RF-NUC-58: solo su criterio sobre la actividad.
- RF-NUC-64 (a), RF-NUC-111, RF-NUC-112, RF-NUC-114: no entran (web y v1).
- RF-NUC-39 y RF-NUC-48: siguen sin sus reacciones (recordatorios, claves, avisos).

## Decisiones conservadoras, confirmadas el 2026-12-20

Se continuó sin revisión previa; detalle en `docs/decisiones/0010-bus-de-eventos.md`:

- [x] **`emit` dentro de la transacción, no después**: arquitectura decía «tras confirmar,
  en proceso». Así un proceso que cae tras confirmar no pierde ni la auditoría ni la
  entrega. Se corrigen `02-arquitectura-modular.md` §6.11 y `01-nucleo.md` §9.
- [x] **Tabla nueva `core_event_outbox`** para las entregas pendientes.
- [x] **Los suscriptores reciben `EventDelivery`, no `HouseholdContext`**: el actor de
  sistema sigue sin decidir (`0009`, 3.6).
- [x] **Un suscriptor no se ejecuta en un hogar donde su módulo no está activo.**
- [x] **Los nombres no se guardan en la actividad**: un miembro va por identificador y se
  resuelve al leer; un miembro anonimizado deja de verse con su nombre en el historial.
- [x] **«Solo inserción» se exige en el cliente acotado**, no con un disparador de
  PostgreSQL (rompería el borrado en cascada del hogar y la retención futura).
- [x] **Crear un hogar por la API no emite `core.member.joined`**: su `via` no tiene valor
  para «creador»; el asistente sí (`setup`).
- [x] **Una entrega agotada (3 reintentos) queda `failed` en la cola**, sin aviso.

## Alcance

- **Contrato** (aditivo, `API_REVISION` 8): `core.activity.list`, `GET H/activity`
  (`core.activity.read`), con `cursor`, `limit`, `module`, `member`, `refModule`,
  `refType` y `refId`. No hay rutas de escritura.
- **Esquema**: `core/0005_event_outbox.sql` (tabla de hogar, índices, claves foráneas
  compuestas y política RLS sin exigir). `core_activity` ya existía.
- **Paquete compartido**: los 23 eventos del núcleo (`01-nucleo.md` §9.1) con esquema
  estricto en `@fogarr/core/kernel`; *hook* `useActivity`; textos `core.activity.*`.
- **Servidor**: `@/core/events` (`emit`, `emitFrom`, entrega, trabajos
  `event.<evento>.<módulo>` y `core.events.dispatch`) y `@/core/activity` (`listActivity`).
  Emiten: crear hogar (API, asistente, registro), ajustes, estado, alta de miembro sin
  cuenta, unión por invitación, rol, nombre, baja, invitaciones, módulos y borrado de
  adjunto. El cliente acotado rechaza `update` y `delete` sobre `core_activity`.
- **Garantías**: atómico con la escritura; entrega «al menos una vez» y sin orden; el
  fallo de un suscriptor no afecta a quien emitió; con la cola parada las entregas esperan
  en la tabla; la auditoría se escribe una vez, al emitir.

## Fuera de alcance

- Web: página `/h/{id}/activity`, widget «Actividad reciente» y `<ActivityTimeline>`.
- Notificaciones, tiempo real, sincronización, recordatorios, MCP y `apps/mobile`.
- Retención (`core.activity.prune`), `actorKind = "api"` (no hay claves de API).
- Reacciones del núcleo de `01-nucleo.md` §9.2 distintas de la auditoría.
- `core.household.typeChanged`, `core.member.accessChanged`, recordatorios, costes y
  exportaciones: declarados, sin escritura que los emita.

## Tareas

- [x] Eventos del núcleo con esquema y validación de nombres en los descriptores.
- [x] Contrato `activity.list`, revisión 8, `openapi.json` y `CHANGES.md`.
- [x] Migración `0005_event_outbox`, tipos y clasificación de la tabla.
- [x] `@/core/events`, trabajos de entrega y arranque.
- [x] Emisión en los servicios del núcleo que ya escriben.
- [x] `@/core/activity` y manejador de la ruta.
- [x] Pruebas unitarias y de integración.
- [x] `docs/spec`, `docs/arquitectura`, `0010`, `AGENTS.md` y `CHANGELOG.md`.

## Verificación

- `apps/server/src/core/events/events.int.test.ts` (PostgreSQL y pg-boss reales):
  transacción deshecha, reintento sin duplicar la auditoría, cola parada, `inline`,
  aislamiento de la entrega, payload no válido y solo inserción.
- `apps/server/src/activity.int.test.ts` (arranque real y API): eventos de cada escritura,
  resumen traducido, sin secretos, hogar ajeno 404, sin rutas de escritura, paginación.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:types:check` y `pnpm test:int`.
