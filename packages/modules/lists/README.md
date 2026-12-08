# Módulo «Listas» (`lists`)

Listas de la compra y de tareas compartidas, también sin cobertura.

- **Especificación**: [`docs/spec/03-listas.md`](../../../docs/spec/03-listas.md)
- **Contrato de módulo y límites de importación**: [`docs/arquitectura/02-arquitectura-modular.md`](../../../docs/arquitectura/02-arquitectura-modular.md)

## Dónde vive cada parte

| Parte | Ruta | La usan |
|---|---|---|
| Descriptor, dominio, contrato, *hooks* y textos (este paquete, `@fogarr/module-lists`) | `packages/modules/lists/src/` | Servidor, web y aplicación |
| Manifiesto de servidor, servicios, API, MCP y datos iniciales | `apps/server/src/modules/lists/` | Solo el servidor |
| Interfaz web (páginas, componentes, widgets) | `apps/web/src/modules/lists/` | Solo la web |
| Aplicación (manifiesto, pantallas, componentes, widgets) | `apps/mobile/src/modules/lists/` | Solo la aplicación |
| Modelos Prisma | `apps/server/prisma/schema/lists.prisma` | Solo el servidor |

## Estado actual (esqueleto)

- Descriptor real: identidad, navegación, permisos, entidades, eventos, widgets y nivel sin conexión.
- Una ruta de ejemplo en el contrato (`contract.lists.lists.list`), implementada en el servidor y consumida por el *hook* `useLists`.
- Una regla pura con sus tests en `src/domain/progress.ts`.
- Una pantalla provisional en la web y otra en la aplicación.
- Esquema Prisma inicial mínimo; el resto de tablas está marcado como `TODO` en el fichero `.prisma`.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Portar de killbill la lógica pura de listas y pasillos a `src/domain/` con sus tests.
2. Completar el contrato (elementos, reordenar, marcar con operaciones de intención `offline: true`) y los esquemas con `id` generado en el cliente.
3. Completar el esquema Prisma (`lists.prisma`): miembros de lista, secciones, pasillos, plantillas, recurrencia e historial.
4. Servicios con `recordChange` y `SyncProvider` (nivel `replica`), tiempo real y herramientas MCP.
5. Réplica local en la aplicación (`apps/mobile/src/modules/lists/replica/`) y pantallas web y de la aplicación (modo compra).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.
