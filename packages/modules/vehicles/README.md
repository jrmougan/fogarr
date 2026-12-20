# Módulo «Vehículos» (`vehicles`)

Garaje, repostajes, mantenimiento, ITV, seguro e impuestos.

- **Especificación**: [`docs/spec/05-vehiculos.md`](../../../docs/spec/05-vehiculos.md)
- **Contrato de módulo y límites de importación**: [`docs/arquitectura/02-arquitectura-modular.md`](../../../docs/arquitectura/02-arquitectura-modular.md)

## Dónde vive cada parte

| Parte | Ruta | La usan |
|---|---|---|
| Descriptor, dominio, contrato, *hooks* y textos (este paquete, `@fogarr/module-vehicles`) | `packages/modules/vehicles/src/` | Servidor, web y aplicación |
| Manifiesto de servidor, servicios, API, MCP y datos iniciales | `apps/server/src/modules/vehicles/` | Solo el servidor |
| Interfaz web (páginas, componentes, widgets) | `apps/web/src/modules/vehicles/` | Solo la web |
| Aplicación (manifiesto, pantallas, componentes, widgets) | `apps/mobile/src/modules/vehicles/` | Solo la aplicación |
| Tablas (migraciones SQL) | `apps/server/migrations/vehicles/` | Solo el servidor |

## Estado actual (esqueleto)

- Descriptor real: identidad, navegación, permisos, entidades, eventos, widgets y nivel sin conexión.
- Una ruta de ejemplo en el contrato (`contract.vehicles.vehicles.list`), implementada en el servidor y consumida por el *hook* `useVehicles`.
- Una regla pura con sus tests en `src/domain/plate.ts`.
- Una pantalla provisional en la web y otra en la aplicación.
- Esquema inicial mínimo (`apps/server/migrations/vehicles/0001_init.sql`), con su repositorio Kysely en `apps/server/src/modules/vehicles/server/*.repo.ts`; el resto de tablas está marcado como `TODO` en esa migración.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Reglas puras de la especificación en `src/domain/` con sus tests: consumo, vencimiento de planes, sugerencia de ITV (perfil `ES`) y coste total de propiedad.
2. Completar el descriptor (11 entidades, eventos, ajustes) y el contrato del apartado 5, incluida `entities.locate`.
3. Completar el esquema: conductores, lecturas, repostajes, planes, intervenciones, averías, ITV, pólizas, impuestos, multas, otros costes y documentos. Cada bloque de tablas es una migración nueva: crear `apps/server/migrations/vehicles/NNNN_<descripcion>.sql` (SQL plano, con sus `CHECK`, índices y claves ajenas compuestas `(householdId, <id>)`), aplicarla con `pnpm db:migrate`, regenerar los tipos con `pnpm db:types`, clasificar cada tabla en `apps/server/src/core/db/tables.ts` y declararla en `tables` del manifiesto de servidor.
4. Servicios con recordatorios, adjuntos y costes del núcleo; proveedores de calendario y búsqueda. Cada tabla nueva se añade a `server/export.ts` (`providers.export`), que ya existe.
5. Pantallas web y de la aplicación (repostaje en menos de 20 segundos) y el widget `vehicles.upcoming`.

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.
