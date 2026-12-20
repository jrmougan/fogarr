# Agenda del hogar y suscripción ICS

- **Estado:** aplicado (PR #80)

## Por qué

Los recordatorios ya existen, pero no hay una vista común con fechas: los módulos de la fase 6
(Mascotas, Vehículos, Mantenimiento) necesitan un sitio donde poner sus citas sin crear tablas
de eventos, y el hogar quiere verlo en el calendario del móvil. Es la pieza de la fase 6a que
falta para que esos módulos nazcan finos (`0014`).

## RF afectados

- `RF-NUC-100` a `RF-NUC-105`: se implementan en servidor, contrato, *hooks* y web.
- `RF-NUC-64`: «Próximamente» suma los elementos de los módulos (la parte del calendario).
- `RF-NUC-85`: los vencidos se ven como «Vencido» en la agenda.
- `RF-NUC-39`: la baja borra los feeds ICS del miembro en ese hogar.
- `RF-NUC-145`: nace la herramienta MCP `core_list_calendar`.

## Alcance

- **Contrato** (revisión 31): `calendar.list`, `calendarFeeds.list|create|revoke` y
  `calendarFeeds.download` (pública, `GET /api/v1/calendar/feed/{token}.ics`).
- **Puerto**: `CalendarProvider.list(ctx, range, { signal })`; `CalendarItem` admite título o
  clave i18n e importe aparte del título. El núcleo valida y descarta lo mal formado.
- **Esquema**: migración `core/0018_calendar` (restricciones e índice de `core_calendar_feed`,
  que ya existía sin usarse). Sin tabla de eventos.
- **Servidor** (`@/core/calendar`): proveedores en paralelo con 2 s de plazo, deduplicación por
  `id`, límites de rango (366 días) y de tamaño (2000), feeds con token `fgc_` de 256 bits
  guardado como sha256, ICS propio (días completos con `VALUE=DATE`, horas en UTC,
  `X-WR-TIMEZONE` del hogar, idioma del hogar), límite de descargas y token oculto en el
  registro de peticiones.
- **Web**: `/h/{id}/calendar` (pestañas Agenda y Mes, filtros en la URL, acciones sobre los
  recordatorios, «Nuevo recordatorio», aviso por proveedor caído), «Calendario» en la
  navegación, `/h/{id}/settings/calendar` para los feeds y «Próximamente» con los elementos
  de los módulos.
- **Aplicación**: nada en este cambio; el PR deja su lista de lo pendiente.

## Fuera de alcance

- Ningún módulo aporta todavía elementos: llegan con Mascotas, Vehículos y Mantenimiento. Las
  pruebas usan un proveedor de mentira (`@/core/testing/calendar`).
- `showInCalendar` y `UNCONFIRMED` (RF-NUC-169) los trae el cambio de turnos y rutinas: la
  consulta de recordatorios de la agenda tiene un único punto donde filtrarlos.
- Pantalla de la agenda en la aplicación, tiempo real, búsqueda y el resumen semanal.

## Decisiones conservadoras (por confirmar)

1. «Solo lo mío» incluye lo que no tiene a nadie asignado (es de todos).
2. Crear un feed exige sesión web, como las claves de API; revocarlo, no.
3. Como mucho 10 feeds vivos por miembro y hogar.
4. El feed no lleva las notas de los recordatorios ni los nombres de los miembros: solo título,
   fecha y enlace.
5. Un hogar archivado sirve un feed vacío (sus recordatorios están en pausa), no un 404.
6. Cambiar o restablecer la contraseña no revoca los feeds.
7. La descarga admite 60 peticiones por hora y feed, y 20 fallos por IP en 10 minutos.
8. En el feed, el importe va al final del título y una cita con hora sin fin dura 30 minutos.
9. Revocar un feed ya revocado responde 404.
10. La semana del mes empieza en lunes también en `en`.

## Tareas

- [x] Contrato, revisión 31, `openapi.json` y `CHANGES.md`.
- [x] Puerto `CalendarProvider` y proveedor de prueba.
- [x] Migración `core/0018_calendar`.
- [x] Agenda agregada y herramienta MCP `core_list_calendar`.
- [x] Feeds ICS, efectos de la baja y token fuera del registro.
- [x] Web: agenda, vista mensual, filtros, acciones, feeds y «Próximamente».
- [x] `docs/spec` y `AGENTS.md` al día.

## Verificación

- Integración: hogar ajeno 404, `LIMITED` sin acceso a un módulo no ve sus elementos, proveedor
  lento o roto, límites, feed revocado o de alguien que salió 404, feed sin importes.
- Unitarias del ICS (escape, plegado, días completos, zona) y de la agrupación por días.
- e2e de la agenda y de la creación de un feed.
