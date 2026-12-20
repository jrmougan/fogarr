# Recordatorios del núcleo

- **Estado:** aplicado (PR #72)

## Por qué

Tres módulos (Mascotas, Vehículos y Mantenimiento) dependen de avisar de algo en su fecha, y
hoy `@/core/reminders` no existe: hay dos tablas vacías. Hace falta el servicio, un puerto para
que los módulos declaren los suyos y una pantalla para los manuales.

## RF afectados

- `RF-NUC-80`, `RF-NUC-81`, `RF-NUC-82`, `RF-NUC-84`, `RF-NUC-86`, `RF-NUC-87`: se implementan.
- `RF-NUC-83`: se implementa en servidor y web (sin la cola de la aplicación).
- `RF-NUC-85`: se implementa en la web (sin resumen semanal ni calendario).
- `RF-NUC-39`, `RF-NUC-57`, `RF-NUC-58`: sus efectos sobre los recordatorios.
- `RF-NUC-64`: widget «Próximamente», parte (a).
- `RF-NUC-91`: un tipo de aviso más, por la bandeja y el push que ya existen.

## Alcance

- Migración `core/0009_reminders`: título por clave i18n, series (`seriesId` y ancla), día de
  realización, `noticedUntil` y restricciones.
- `@/core/reminders`: `upsert`, `syncFor`, `cancelFor`, `listFor`, `complete`, `skip`, `snooze` y
  sus variantes sin contexto de hogar para trabajos y suscriptores.
- Trabajo `core.reminders.scan`, cada 5 minutos.
- API revisión 27: `core.reminders.*`; `complete` es `offline` (idempotente). Permiso nuevo
  `core.reminder.delete`.
- Web: `/h/{id}/reminders` (pendientes e historial), alta y edición, entrada en la navegación y
  widget «Próximamente».

## Decisiones

El usuario confirmó el 2026-12-20 la 6 y, de la 1, que con más de 24 horas de retraso no se
avisa. Las demás se aceptan como valores conservadores.

1. Un recordatorio avisa en sus antelaciones, siempre al vencer y una vez más a los 3 días. Si se
   juntan varios avisos, solo el último; con más de 24 horas de retraso, ninguno.
2. `DUE`: la siguiente es la primera fecha de la serie posterior a la prevista **y** al día de
   realización; una tarea muy atrasada no deja
   ocurrencias ya vencidas. Si tiene hora, la de hoy vale mientras no haya pasado.
3. Por debajo de `ADMIN` se edita y borra lo propio o asignado. Completar, omitir y posponer
   puede cualquiera que lo vea.
4. Con el hogar «Saldando cuentas» se sigue avisando; archivado, no, y no se ve ninguno.
5. Declarar otra vez un recordatorio ya hecho, con la misma fecha, no lo resucita. Con la
   repetición del núcleo, la `dedupeKey` pasa a la ocurrencia siguiente.
6. Borrar uno manual es definitivo y, si se repite, termina la serie. Lo ya hecho queda en el
   historial.
7. Posponer hasta un día significa las 09:00 de ese día en la zona del hogar.
8. El título de un recordatorio se guarda en el aviso y en la actividad tal como era.

## Fuera de alcance

- Calendario, correo, preferencias y horas de silencio.
- Turnos: caben después con tablas propias y una columna `rotationId`, sin tocar las de aquí;
  el asignado de la siguiente se elige en un solo sitio (`closeReminder`).
- La pantalla y la cola de la aplicación.
- Declarar los recordatorios de cada módulo.

## Tareas

- [x] Reglas puras, migración, contrato y hooks.
- [x] Servicio, puerto y trabajo.
- [x] Web: lista, formulario, navegación y widget.
- [x] Pruebas de integración y de extremo a extremo.
- [x] Textos de `docs/spec`: los incorpora el PR 71.

## Verificación

- `reminder-policy.test.ts`: series, cambio de hora y avisos, en varias zonas del proceso.
- `reminders.int.test.ts`: aislamiento, permisos, zona del hogar, cambio de hora, trabajo repetido
  y simultáneo, idempotencia, puerto de módulos y pausas.
- `households.int.test.ts`: las rutas nuevas en la batería de aislamiento.
- `e2e/core/reminders.spec.ts`: el recorrido completo en la web.
- `pnpm check`, `pnpm build` y `pnpm test:int`.
