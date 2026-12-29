# Acciones del día a día que faltan en MCP

- **Estado:** propuesto

## Por qué

Con Telegram como forma principal de usar fogarr, lo que no tiene herramienta obliga a abrir la
web. Hoy se puede abrir una incidencia pero no cerrarla, crear un recordatorio pero no
posponerlo, y apuntar un repostaje pero no corregirlo. Los servicios y las rutas de la API ya
existen: falta exponerlos.

## RF afectados

- `RF-NUC-145`: herramientas para posponer, omitir y editar recordatorios.
- `RF-MAN-52`: herramientas para seguir y resolver incidencias y omitir tareas.
- `RF-VEH-18`: una avería se edita y se cierra también por MCP (`05-vehiculos.md`, apartado 5.2).
- `RF-VEH-07` y `RF-VEH-08`: las lecturas y los repostajes se corrigen también por MCP.
- `RF-MAS-124`: herramienta para deshacer una toma.

## Alcance

| Herramienta | Para |
|---|---|
| `core_snooze_reminder` | «Recuérdamelo mañana» |
| `core_skip_reminder` | «Esta semana no toca» |
| `core_update_reminder` | Cambiar título, fecha o asignados |
| `maintenance_get_issue` | Ver una incidencia entera antes de cambiarla |
| `maintenance_update_issue` | Cambiar estado, gravedad, descripción o responsable |
| `maintenance_resolve_issue` | «Ya está arreglada la persiana» |
| `maintenance_skip_task` | Saltar una tarea periódica |
| `vehicles_update_issue` | Editar una avería o cerrarla sin registrar una reparación |
| `vehicles_update_refuel` | Corregir un repostaje |
| `vehicles_update_odometer_reading` | Corregir una lectura |
| `pets_undo_dose` | Deshacer una toma marcada por error |

- **Hecho (2026-12-29)**: todas menos las tres de Vehículos. Además, `pets_record_vet_visit` admite una cita ya
  programada (`visitId`) y `pets_list_upcoming_care` trae lo de hoy.
- Cada una llama al mismo servicio que su ruta, con los mismos permisos y errores.
- Las herramientas de lectura devuelven los `id` que necesitan las nuevas; lo que falte se añade.
- `pets_undo_dose` se marca como destructiva: la persona la confirma antes.
- Las descripciones de las herramientas de abrir y completar nombran a las nuevas.
- **Guía de Hermes**: lista recomendada de herramientas por perfil. El catálogo ya ocupa unos
  41 000 tokens (estimación) y crece con estas.

## Fuera de alcance

- Borrar gastos, recordatorios, repostajes o fichas desde el chat: se hace en la web. La
  herramienta de borrar gastos existe, y la guía recomienda excluirla.
- Editar un pago pendiente o anular uno confirmado: en la web.
- Compartir, archivar o borrar listas: en la web.
- Permisos por herramienta en la clave de API: de momento se filtran en Hermes.

## Tareas

- [ ] Requisitos y catálogos de herramientas al día en `docs/spec`.
- [x] Herramientas del núcleo.
- [x] Herramientas de Mantenimiento y Mascotas.
- [ ] Herramientas de Vehículos.
- [x] Recuento de herramientas en `AGENTS.md`.

## Verificación

- Cada herramienta se ejecuta de extremo a extremo en `mcp*.int.test.ts` (`RF-NUC-147`), con el
  caso normal, sin permiso y sobre algo ya cerrado.
- Desde Telegram, en la instancia de ensayo: abrir y cerrar una incidencia, posponer un
  recordatorio y corregir un repostaje.
- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.
