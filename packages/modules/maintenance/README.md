# Módulo «Mantenimiento» (`maintenance`)

Inventario de la casa, tareas periódicas, incidencias, garantías y contratos.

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

## Estado actual (esqueleto)

- Descriptor real: identidad, navegación, permisos, entidades, eventos, widgets y nivel sin conexión.
- Una ruta de ejemplo en el contrato (`contract.maintenance.properties.list`), implementada en el servidor y consumida por el *hook* `useProperties`.
- Una regla pura con sus tests en `src/domain/recurrence.ts`.
- Una pantalla provisional en la web y otra en la aplicación.
- Esquema inicial mínimo (`apps/server/migrations/maintenance/0001_init.sql`), con su repositorio Kysely en `apps/server/src/modules/maintenance/server/*.repo.ts`; el resto de tablas está marcado como `TODO` en esa migración.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Reglas puras de tareas periódicas, rotación de asignados y garantías en `src/domain/` con sus tests.
2. Completar el descriptor (entidades, eventos, ajustes) y el contrato del apartado 5.1.
3. Completar el esquema: estancias, elementos, garantías, tareas, plantillas, incidencias, intervenciones, proveedores, contratos y recibos, con el SQL manual del apartado 4.8. Cada bloque de tablas es una migración nueva: crear `apps/server/migrations/maintenance/NNNN_<descripcion>.sql` (SQL plano, con sus `CHECK`, índices y claves ajenas compuestas `(householdId, <id>)`), aplicarla con `pnpm db:migrate`, regenerar los tipos con `pnpm db:types`, clasificar cada tabla en `apps/server/src/core/db/tables.ts` y declararla en `tables` del manifiesto de servidor.
4. Servicios con recordatorios, adjuntos y costes del núcleo; catálogo de plantillas en `seed.ts`.
5. Pantallas web y de la aplicación, y los widgets `maintenance.pending` y `maintenance.openIssues`.

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.
