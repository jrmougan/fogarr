# Turnos y recordatorios de rutina

- **Estado:** propuesto

## Por qué

Mascotas, Mantenimiento y Vehículos (fases 6b a 6d) necesitan repartir tareas por turnos y
programar rutinas diarias y tomas de medicación sin motor propio (`0014`, MS-5). Amplían los
recordatorios del núcleo (`2026-12-20-recordatorios.md`), que dejó previsto `rotationId` y un solo
sitio donde se elige al asignado siguiente (`closeReminder`).

## RF afectados

- `RF-NUC-168` (turnos): se implementa en servidor, contrato y web.
- `RF-NUC-169` (rutinas y tomas sin confirmar): se implementa en servidor, contrato y web, salvo
  la agenda y los feeds ICS (no existen) y el acceso `WRITE` por módulo en la interfaz (RF-NUC-36
  es v1).
- `RF-NUC-39`: la baja de un miembro lo saca de los turnos.
- `RF-NUC-83`: completar y omitir cierran también una toma sin confirmar.

## Alcance

- Migración `core/0017_rotations_routines`: `core_rotation`, `core_rotation_member`, columnas
  `rotationId`, `missedPolicy`, `showInCalendar` y `overdueNotifyMinutes` de `core_reminder` y el
  estado `UNCONFIRMED`. Sin transacción solo para añadir el valor del enumerado.
- `@fogarr/core/lib/rotation`: `assigneeFor`, `nextAssignee`, `followingAssignee`, `withoutMember`.
- Reglas puras (`reminder-policy.ts`): `recurrence.weekdays`, `scheduledNextOccurrence`,
  `reminderMissedAt`, aviso `OVERDUE` y clave del aviso de «sin confirmar».
- `@/core/rotations`: `upsertRotation`, `getRotationFor`, `getRotationsFor`,
  `listRotationsByCurrentMember`, `removeRotation` (y sus variantes sin contexto).
- Puerto de recordatorios: `ReminderInput` con `rotationId`, `missedPolicy`, `showInCalendar`,
  `overdueNotifyMinutes` y `noticeSince`; `cancelByKey`, `reopen`, `completeFrom`, `skipFrom`;
  `origin` en los eventos; evento `core.reminder.unconfirmed`.
- Trabajo `core.reminders.scan`: salto automático de las rutinas, tomas sin confirmar con un
  aviso por toma y aviso de «sin marcar».
- API revisión 31 (sin rutas nuevas; campos opcionales y `status=UNCONFIRMED`).
- Web: «Por turnos», días de la semana y opciones de rutina en el formulario; «Sin confirmar»
  arriba en la lista y en «Próximamente»; turno actual y siguiente en cada fila.
- Proveedor de mentira en las pruebas: la entidad `vehicles.vehicle` (`remindable`) hace de rutina
  de un módulo; no se construye ningún módulo.

## Diseño

- **Un turno, un sitio.** El asignado de una ocurrencia con turno lo pone `insertReminder` al
  crearla (`DAY` y `WEEK`: por su fecha; `OCCURRENCE`: quien tiene el turno). El turno
  `OCCURRENCE` lo mueve solo el cierre de una ocurrencia PENDIENTE (hecha, omitida o al quedar sin
  confirmar), con `lockSeries` y la fila bloqueada: completar dos veces a la vez, o repetir la
  petición, encuentra la segunda vez la ocurrencia cerrada y no lo mueve.
- **Concurrencia.** Todo lo que cierra, crea o reasigna toma `lockSeries` (bloqueo del hogar)
  y bloquea la fila. El trabajo repite el mismo camino: una rutina que alguien completa mientras
  el trabajo la omite queda hecha u omitida, con una sola siguiente (índice único de la serie).
- **Sin confirmar.** `markUnconfirmed`: `PENDING` → `UNCONFIRMED` (sin `completedAt`), la clave
  pasa a la siguiente, el turno avanza, `core.reminder.unconfirmed` y UN aviso con la clave
  `reminder:<id>:<vencimiento>:unconfirmed` en la misma transacción. Completar u omitir una sin
  confirmar la cierra sin crear otra ni mover el turno; posponerla, 409.
- **Cambio de hora.** La hora de una serie es la de pared del hogar (`anchorTime`), como ya hacían
  los recordatorios; los días de la semana se cuentan en el calendario civil.

## Decisiones

Conservadoras, **por confirmar**:

1. Rutinas y tomas (`SKIP` y `CONFIRM`) no mandan «sigue pendiente» a los 3 días; con
   `leadTimes: []` tampoco avisan a su hora. Los `KEEP` avisan exactamente como antes.
2. Con turno `OCCURRENCE` compartido por varias horas, cada ocurrencia nace asignada a quien
   tiene el turno al crearla; cerrar una no reasigna las demás pendientes.
3. Quien no ve el módulo (acceso `NONE`) se salta al calcular el turno, pero sigue en la lista.
4. Completar, omitir o posponer desde el núcleo un recordatorio de módulo con `missedPolicy`
   `SKIP` o `CONFIRM` exige que el acceso del miembro al módulo no sea `READ` (RF-NUC-169 i); los
   `KEEP` no cambian.
5. La lista de `/reminders` enseña todos los pendientes (también `showInCalendar: false`) y,
   arriba, las sin confirmar; «Próximamente» solo los de calendario, con las sin confirmar arriba.
6. El turno de un recordatorio manual solo se ofrece si se repite (422 si no). Quitar el turno
   deja a quien le tocaba como asignado fijo.
7. Si una baja deja un turno sin nadie, se avisa a `OWNER` y `ADMIN` una vez por recordatorio
   (`core.rotation.empty`), solo dentro de fogarr.

## Fuera de alcance

- La aplicación: pantalla de recordatorios con turnos, rutinas y tomas, y la cola sin conexión de
  `reminders.complete` sobre una toma sin confirmar (el contrato ya lo admite; véase el PR).
- Agenda y feeds ICS (no existen): `showInCalendar` solo afecta hoy a «Próximamente».
- Intercambiar turnos y ausencias; acceso por módulo `WRITE`/`READ` editable (RF-NUC-36, v1).
- Herramientas MCP con turnos u opciones de rutina.

## Tareas

- [ ] Reglas puras, migración, contrato y almacén.
- [ ] `@/core/rotations`, puerto y servicio; baja de un miembro; exportación.
- [ ] Trabajo: salto, sin confirmar y avisos; reactivación tras una pausa.
- [ ] Web: formulario, filas, lista y widget.
- [ ] Pruebas de integración y de extremo a extremo; `docs/spec` y `AGENTS.md`.

## Verificación

- `rotation.test.ts` y `reminder-policy.test.ts`: turnos, días de la semana, cambio de hora.
- `rotations.int.test.ts` y `routines.int.test.ts`: concurrencia al completar, bajas, aislamiento,
  permisos, avisos de tomas sin confirmar (uno por toma), idempotencia de `reminders.complete`.
- `reminders.int.test.ts` sin cambios de comportamiento (regresión).
- `e2e/core/reminders.spec.ts`: turnos y rutinas en la web.
