---
name: add-module
description: Añade un módulo nuevo a fogarr o amplía uno existente (expenses, lists, pets, vehicles, maintenance) con entidades, tablas, pantallas o servicios. Úsala cuando haya que crear un módulo, registrarlo en las listas del monorepo, añadir una tabla o una pantalla a un módulo, o cuando no esté claro en qué carpeta va cada parte de un módulo.
---

# Añadir o ampliar un módulo

Un módulo vive en cuatro sitios y no importa a ningún otro módulo. La referencia normativa
es `docs/arquitectura/02-arquitectura-modular.md` (apartados 3, 4, 5 y 7); las reglas que no
se negocian están en `AGENTS.md`. Para cada requisito concreto sigue además la skill
`implement-requirement`.

| Parte | Ruta |
|---|---|
| Descriptor, `domain/`, `contract/`, `client/`, `i18n/` (paquete `@fogarr/module-<id>`) | `packages/modules/<id>/src/` |
| Manifiesto de servidor, `server/`, `api/`, `mcp/`, `seed.ts` | `apps/server/src/modules/<id>/` |
| Migraciones SQL | `apps/server/migrations/<id>/NNNN_<descripcion_snake>.sql` |
| Web: `manifest.ts`, `pages/`, `widgets/`, `components/` | `apps/web/src/modules/<id>/` |
| Aplicación: `manifest.ts`, `screens/`, `components/`, `widgets/` | `apps/mobile/src/modules/<id>/` |

## Ampliar un módulo existente

1. Lee su especificación (`docs/spec/`) y su `packages/modules/<id>/README.md` («Estado
   actual» y «Siguientes pasos»).
2. Casi cualquier ampliación toca contrato o esquema: lleva propuesta en `docs/cambios/`
   (`docs/cambios/README.md`).
3. Orden de trabajo, siempre el mismo:
   1. `domain/` con sus pruebas (puro: sin acceso a datos, sin `fetch`, sin React, sin
      `Date.now()`).
   2. Esquemas y contrato (skill `change-api-contract`).
   3. Migración nueva (nunca se edita una aplicada), `pnpm db:migrate`, `pnpm db:types`;
      si crea una tabla, clasifícala en `apps/server/src/core/db/tables.ts` y decláralo en
      `tables` del manifiesto de servidor. Después, repositorios (`*.repo.ts`), servicios
      (`*.service.ts`) e implementación de la API con pruebas de integración
      (`*.int.test.ts`), incluida la de aislamiento con `expectTenantIsolation()`.
   4. *Hooks* compartidos en `client/`.
   5. Páginas web (`pages/`) y su fichero fino en `apps/web/src/routes/`.
   6. Pantallas de la aplicación marcadas `web + app` en la especificación.
   7. Herramientas MCP: `mcp/tools.ts` con `defineMcpTool` de `@/core/mcp`, enlazadas en
      `providers.mcp` del manifiesto. Cada una llama al mismo servicio que la API y tiene su
      prueba de extremo a extremo (`createMcpHarness`; ejemplo: `src/mcp-lists.int.test.ts`).
4. Toda tabla lleva `householdId NOT NULL` (salvo catálogos), un índice que empieza por él
   y claves foráneas compuestas `("householdId", <id>)`. Nombre `<id>_<snake_case>`.
5. Textos en `packages/modules/<id>/src/i18n/es.json` (`es` es la fuente); `pnpm i18n:check`.
6. Actualiza el `README.md` del módulo («Estado actual»).

## Crear un módulo nuevo

Un módulo nuevo modifica requisitos (necesita su documento en `docs/spec`, con la lista de
comprobación de `02-arquitectura-modular.md`, apartado 8, y un prefijo `RF-<MOD>-nn` de
tres letras que no use otro documento) y lleva propuesta. Después:

1. Copia la estructura de un módulo pequeño (por ejemplo `lists`) en las cuatro rutas de
   la tabla y cambia identificadores, permisos, tablas y textos. Añade el paquete a los
   `package.json` que lo consumen y ejecuta `pnpm install`.
2. Regístralo en las **cinco listas**:
   - `packages/api/src/descriptors.ts`
   - `packages/api/src/contract.ts`
   - `apps/server/src/modules/registry.ts`
   - `apps/web/src/modules/registry.ts`
   - `apps/mobile/src/modules/registry.ts`
3. Y en las **dos listas auxiliares**:
   - sus textos en `apps/server/src/modules/messages.ts`;
   - su entrada en `MODULE_ROUTES` (`apps/web/src/core/household/module.ts`) y su carpeta
     de rutas `apps/web/src/routes/_app/h/$householdId/<id>/`.
4. `apps/web/src/routeTree.gen.ts` lo regenera el plugin de TanStack Router (`pnpm dev:web`
   o `pnpm build`) y se versiona: inclúyelo en el cambio.
5. Primera migración en `apps/server/migrations/<id>/0001_init.sql`, `pnpm db:migrate`,
   `pnpm db:types`.
6. Añade un caso a las reglas de fronteras si el módulo necesita una propia
   (`.dependency-cruiser.cjs` y `scripts/boundary-fixtures`), y el módulo al `README.md`
   raíz y al mapa de `AGENTS.md`.

## Comprobación

- `pnpm check`: las pruebas de los registros (`apps/server/src/modules/registry.test.ts`,
  `apps/web/src/modules/registry.test.ts`, `apps/mobile/src/modules/registry.test.ts`)
  fallan si falta una lista; `pnpm lint:boundaries`, si un módulo importa a otro.
- `pnpm build` y que `git status` no deje `routeTree.gen.ts` sin incluir.
- `pnpm test:int` (necesita `DATABASE_URL`) si hay migraciones o servicios.

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de
la aplicación marcadas `web + app` + textos en `es`.
