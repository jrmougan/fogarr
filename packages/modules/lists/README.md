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
| Tablas (migraciones SQL) | `apps/server/migrations/lists/` | Solo el servidor |

## Estado actual (MVP de servidor y web)

Propuesta: [`docs/cambios/2026-12-10-listas.md`](../../../docs/cambios/2026-12-10-listas.md).

- **Dominio** (`src/domain/`, puro y con pruebas): capacidades por tipo (`list-types.ts`), pasillos y autoasignación (`aisles.ts`, `aisle-keywords.es.ts`), captura rápida (`quick-add.ts`), cantidad decimal (`quantity.ts`), orden, agrupación y «Lo mío» (`ordering.ts`), visibilidad (`visibility.ts`) y duplicados (`normalize.ts`).
- **Contrato** (revisión 17): listas (`lists.lists.*`), elementos (`lists.items.*`) y pasillos (`lists.aisles.list`). Los de elementos y reordenar listas son `offline: true`.
- **Servidor** (`apps/server/src/modules/lists/server/`): `access.ts` es el ÚNICO sitio que aplica visibilidad y archivado (una privada ajena responde el mismo 404 que una inexistente, sea cual sea el rol) y bloquea la lista en cada escritura; `lists.service.ts` e `items.service.ts`; resolutores con visibilidad; `onEnable` (lista «Compra»); consumidor de `core.member.left` (`on-member-left.ts`). De una lista privada no se anota actividad (`emit` con `audit: false`).
- **Réplica** (`docs/cambios/2026-12-20-sincronizacion-y-replica.md`): `sync.ts` sirve listas y elementos a `GET …/sync`; toda escritura anota sus cambios con `changes.ts`. `src/domain/replica.ts` (puro) proyecta la copia local con la cola de escrituras encima. La aplicación todavía no lo usa.
- **MCP** (`apps/server/src/modules/lists/mcp/tools.ts`): nueve herramientas `lists_*` sobre los mismos servicios (RF-LIS-31); el alta en bloque es una transacción (`createItems`).
- **Web**: índice, detalle, archivadas y widget `lists.overview`. Sin tiempo real: sondeo de la instantánea cada 10 s con la pestaña visible y al recuperar el foco.
- **Hooks** (`src/client/use-lists.ts`): lecturas y escrituras, con marcado, alta y reordenación optimistas.
- Esquema: el de `apps/server/migrations/lists/0001_init.sql` (listas y elementos) y sus políticas RLS (`0002`); el resto de tablas es v1.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Réplica sin conexión en la aplicación (`apps/mobile/src/modules/lists/replica/`) sobre `/sync`, con la lógica pura de `src/domain/replica.ts`.
2. Tiempo real (tema `lists.list.<listId>`) cuando el núcleo lo ofrezca; hasta entonces, sondeo.
3. v1: miembros de lista (`RESTRICTED`), secciones, pasillos por hogar, plantillas, recurrencia, historial y sugerencias, modo compra, búsqueda y notificaciones. Cada bloque de tablas es una migración nueva (`apps/server/migrations/lists/NNNN_<descripcion>.sql`, con sus `CHECK`, índices, claves ajenas compuestas y política RLS), seguida de `pnpm db:migrate` y `pnpm db:types`.
4. Contrastar `aisle-keywords.es.ts` con la lista de killbill (pendiente de confirmar).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.
