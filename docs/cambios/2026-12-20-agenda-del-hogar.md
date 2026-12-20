# Agenda del hogar

- **Estado:** aplicado (PR #80)

## Por qué

Los recordatorios ya existen, pero no hay una vista común con fechas: los módulos de la fase 6
(Mascotas, Vehículos, Mantenimiento) necesitan un sitio donde poner sus citas sin crear tablas
de eventos. Es la pieza de la fase 6a que falta para que esos módulos nazcan finos (`0014`).

La propuesta incluía también una suscripción ICS (RF-NUC-105) para ver la agenda en el
calendario del móvil. El usuario la descartó al revisar el PR (2026-12-21): «El calendario
debería vivir dentro de la app y utilizar las notificaciones push para los recordatorios en las
apps nativas. No compensa la sobreingeniería de conectarlo con servicios de calendario de
terceros». Se retiró del PR antes de fusionarlo.

## RF afectados

- `RF-NUC-100` a `RF-NUC-104`: se implementan en servidor, contrato, *hooks* y web.
- `RF-NUC-102`: «solo lo mío» deja SOLO lo asignado al miembro (decisión del 2026-12-21).
- `RF-NUC-105`: **descartado** (retirado en `docs/spec/01-nucleo.md`, sin renumerar).
- `RF-NUC-64`: «Próximamente» suma los elementos de los módulos (la parte del calendario).
- `RF-NUC-85`: los vencidos se ven como «Vencido» en la agenda.
- `RF-NUC-39`: deja de mencionar los feeds ICS.
- `RF-NUC-145`: nace la herramienta MCP `core_list_calendar`.

## Alcance

- **Contrato** (revisión 34): `calendar.list`.
- **Puerto**: `CalendarProvider.list(ctx, range, { signal })`; `CalendarItem` admite título o
  clave i18n e importe aparte del título. El núcleo valida y descarta lo mal formado.
- **Esquema**: migración `core/0018_drop_calendar_feed`, que borra `core_calendar_feed` (y su
  política RLS): existía desde `0001_init` para los feeds y nadie la usaba. Sin tabla de eventos.
- **Servidor** (`@/core/calendar`): proveedores en paralelo con 2 s de plazo, deduplicación por
  `id`, límites de rango (366 días) y de tamaño (2000). De los recordatorios, solo los pendientes
  con `showInCalendar` (RF-NUC-169 d): las tomas sin confirmar no salen; uno por turnos
  (RF-NUC-168) es uno más, con el asignado de su turno.
- **Web**: `/h/{id}/calendar` (pestañas Agenda y Mes, filtros en la URL, acciones sobre los
  recordatorios, «Nuevo recordatorio», aviso por proveedor caído), «Calendario» en la
  navegación y «Próximamente» con los elementos de los módulos.
- **Aplicación**: nada en este cambio; el PR deja su lista de lo pendiente.

## Fuera de alcance

- Ningún módulo aporta todavía elementos: llegan con Mascotas, Vehículos y Mantenimiento. Las
  pruebas usan un proveedor de mentira (`@/core/testing/calendar`).
- Pantalla de la agenda en la aplicación, tiempo real, búsqueda y el resumen semanal.
- Cualquier integración con calendarios de terceros (feeds ICS, importación).

## Decisiones (confirmadas el 2026-12-21)

1. **Sin suscripción ICS**: RF-NUC-105 se descarta; la agenda vive dentro de fogarr y los
   recordatorios llegan por push.
2. «Solo lo mío» deja solo lo asignado al miembro; lo que no tiene a nadie asignado sale solo
   sin el filtro.
3. La semana del mes empieza en lunes también en `en`.
4. La agenda tiene una sección «Antes» para lo que empezó antes de hoy y sigue en curso.

## Tareas

- [x] Contrato, revisión 34, `openapi.json` y `CHANGES.md`.
- [x] Puerto `CalendarProvider` y proveedor de prueba.
- [x] Migración `core/0018_drop_calendar_feed`.
- [x] Agenda agregada y herramienta MCP `core_list_calendar`.
- [x] Web: agenda, vista mensual, filtros, acciones y «Próximamente».
- [x] Retirar los feeds ICS tras la revisión del usuario.
- [x] `docs/spec` y `AGENTS.md` al día.

## Verificación

- Integración: hogar ajeno 404, `LIMITED` sin acceso a un módulo no ve sus elementos, proveedor
  lento o roto, límites, «solo lo mío».
- Unitarias de la validación de lo que mandan los proveedores y de la agrupación por días.
- e2e de la agenda.
