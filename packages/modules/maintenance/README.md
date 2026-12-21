# Módulo «Mantenimiento» (`maintenance`)

Inventario de la casa, garantías, tareas periódicas, trabajos hechos y tareas del hogar; incidencias y contratos, pendientes.

- **Especificación**: [`docs/spec/06-mantenimiento.md`](../../../docs/spec/06-mantenimiento.md)
- **Contrato de módulo y límites de importación**: [`docs/arquitectura/02-arquitectura-modular.md`](../../../docs/arquitectura/02-arquitectura-modular.md)

## Dónde vive cada parte

| Parte | Ruta | La usan |
|---|---|---|
| Descriptor, dominio, contrato, *hooks* y textos (este paquete, `@fogarr/module-maintenance`) | `packages/modules/maintenance/src/` | Servidor, web y aplicación |
| Manifiesto de servidor, servicios, API, MCP y datos iniciales | `apps/server/src/modules/maintenance/` | Solo el servidor |
| Interfaz web (páginas, componentes, widgets) | `apps/web/src/modules/maintenance/` | Solo la web |
| Aplicación (manifiesto, pantallas, componentes, widgets) | `apps/mobile/src/modules/maintenance/` | Solo la aplicación |
| Tablas (migraciones SQL) | `apps/server/migrations/maintenance/` | Solo el servidor |

## Estado actual

Existen, en el servidor y la web: viviendas y estancias, inventario y garantías, plantillas, tareas de mantenimiento (`src/domain/schedule.ts` calcula las fechas), intervenciones con coste, «Tareas del hogar» y las herramientas MCP.

- La fecha de una tarea la gobierna el módulo (`nextDueDate`, `seriesDate`, `occurrenceSeq`) y cada ocurrencia es un recordatorio del núcleo sin repetición. El turno, en cambio, es solo del núcleo.
- «Tareas del hogar» (`chore`) no tiene tabla: es una serie de recordatorios que se repite (RF-MAN-61).
- Contactos, documentos, costes, turnos y propuestas a listas son del núcleo: aquí solo hay enlaces.

## Pendiente

- Incidencias, contratos, recibos, informe de costes e historial de un contacto (`docs/cambios/2026-12-20-modulo-mantenimiento.md`).
- La aplicación: su pantalla sigue siendo «Abrir en la web». Los *hooks* de `src/client/` ya existen; `tasks.complete` es `offline` y admite la cola.
- «Deshacer» al completar, la búsqueda global y el tiempo real: dependen del núcleo.
