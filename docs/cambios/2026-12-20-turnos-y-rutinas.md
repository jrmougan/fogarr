# Turnos y recordatorios de rutina

- **Estado:** aplicado (PR #81)

## Por qué

Mascotas, Mantenimiento y Vehículos (fases 6b a 6d) necesitan repartir tareas por turnos y
programar rutinas y tomas de medicación sin motor propio (`0014`, MS-5). Amplían los
recordatorios del núcleo (`2026-12-20-recordatorios.md`), que dejó previsto `rotationId`.

## RF afectados

- `RF-NUC-168` (turnos) y `RF-NUC-169` (rutinas y tomas sin confirmar): servidor, contrato y
  web. Sin agenda ni feeds ICS (no existen) ni interfaz del acceso `WRITE` por módulo (RF-NUC-36, v1).
- `RF-NUC-39`: la baja de un miembro lo saca de los turnos.

## Alcance

- Migración `core/0017_rotations_routines`: `core_rotation`, `core_rotation_member`, columnas
  `rotationId`, `missedPolicy`, `showInCalendar` y `overdueNotifyMinutes` y estado `UNCONFIRMED`.
  Va sin transacción solo para añadir el valor del enumerado; el resto es una sentencia.
- `@fogarr/core/lib/rotation` y reglas puras: días de la semana, salto, «sin confirmar», aviso
  de «sin marcar».
- `@/core/rotations` y puerto de recordatorios: opciones nuevas, `cancelByKey`, `reopen`,
  `completeFrom`, `skipFrom`, `origin` en los eventos y `core.reminder.unconfirmed`.
- `core.reminders.scan`: salto de rutinas, tomas sin confirmar (un aviso por toma) y reactivación.
- API revisión 33, sin rutas nuevas. Web: formulario, filas, lista y «Próximamente».
- Proveedor de mentira en las pruebas: `vehicles.vehicle` (`remindable`); ningún módulo nuevo.

## Diseño

- El asignado de una ocurrencia con turno lo pone `insertReminder` al crearla. El turno
  `OCCURRENCE` solo lo mueve el cierre de una ocurrencia PENDIENTE (hecha, omitida o al quedar
  sin confirmar): una segunda petición la encuentra cerrada y no lo mueve.
- Orden de bloqueo único: hogar → turno de la serie (`lockSeries`) → filas. Lo siguen completar,
  el trabajo, la baja y la reactivación.
- La hora es la de pared del hogar; los días de la semana, del calendario civil.

## Decisiones

Confirmadas por el usuario el 2026-12-21 (la 1, cambiada):

1. Rutinas y tomas no mandan «sigue pendiente» a los 3 días, pero **siempre** avisan a su hora,
   también con `leadTimes: []`. Los demás recordatorios avisan como antes.
2. Con un turno `OCCURRENCE` compartido por varias horas, cada ocurrencia nace asignada a quien
   tiene el turno al crearla; cerrar una no reasigna las demás.
3. Quien no ve el módulo (`NONE`) se salta al calcular el turno, pero sigue en la lista.
4. Completar, omitir o posponer desde el núcleo una rutina o toma de un módulo con acceso `READ`
   responde 403; los demás recordatorios, igual que antes.
5. `/reminders` enseña todos los pendientes y, arriba, «Sin confirmar (N)»; «Próximamente», solo
   los de calendario, con las sin confirmar primero.
6. El turno de un recordatorio manual exige que se repita. Quitarlo deja a quien le tocaba como
   asignado fijo.
7. Si una baja deja un turno sin nadie, `OWNER` y `ADMIN` reciben un aviso por recordatorio,
   solo dentro de fogarr.
8. Al reactivar tras una pausa, las tomas que vencieron durante ella no se crean: la serie salta
   a la primera que aún no ha quedado sin confirmar.
9. `complete` y `skip` del puerto, con contexto, emiten `origin: "MODULE"`, igual que
   `completeFrom` y `skipFrom`.
10. El margen de «sin marcar» y de «sin confirmar» va de 5 minutos a una semana: con menos, el
    trabajo (cada 5 minutos) juntaría ese aviso con el de su hora y solo enviaría uno.
11. Una rutina marcada tarde, cuando ya empezó la siguiente, deja como siguiente esa (la vigente),
    igual que si la hubiera omitido el trabajo.

## Fuera de alcance

- La aplicación (lo que le falta va en el PR).
- Agenda y feeds ICS; intercambiar turnos y ausencias; herramientas MCP con turnos.

## Tareas

- [x] Reglas puras, migración, contrato y almacén.
- [x] `@/core/rotations`, puerto, servicio, baja y exportación.
- [x] Trabajo y reactivación.
- [x] Web.
- [x] Pruebas, `docs/spec` y `AGENTS.md`.

## Verificación

- `rotation.test.ts` y `reminder-policy.test.ts`.
- `rotations.int.test.ts` y `routines.int.test.ts`: concurrencia, bajas, aislamiento, permisos,
  avisos (uno por toma), cambio de hora e idempotencia de `reminders.complete`.
- `reminders.int.test.ts`: regresión.
- `e2e/core/routines.spec.ts`.
