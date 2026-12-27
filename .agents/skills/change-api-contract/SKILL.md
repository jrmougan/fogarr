---
name: change-api-contract
description: Cambia el contrato de la API de fogarr (/api/v1). Úsala al añadir una ruta o procedimiento, añadir campos a una entrada o salida, tocar cualquier fichero de packages/**/contract o packages/api, o cuando falle pnpm api:check. Recoge qué cambios son aditivos, cómo subir API_REVISION y qué regenerar.
---

# Cambiar el contrato de la API

El contrato va primero: toda ruta se define en `packages/**/contract` y de ahí salen el
servidor, los clientes tipados y `openapi.json`. Dentro de `/api/v1` **solo hay cambios
aditivos**, porque hay aplicaciones móviles antiguas hablando con servidores nuevos.
Normativa: `docs/arquitectura/05-clientes-y-api.md`, apartados 2 y 3.

Todo cambio del contrato lleva propuesta en `docs/cambios/` (`docs/cambios/README.md`).

## Qué se puede hacer

| Permitido | Prohibido |
|---|---|
| Rutas nuevas | Eliminar o renombrar rutas o campos |
| Campos **opcionales** nuevos en entradas | Convertir en obligatorio un campo de entrada |
| Campos nuevos en salidas | Cambiar tipos o significados |
| Valores nuevos en enumerados de salida | Endurecer una validación de entrada ya publicada |
| Códigos de error nuevos | Cambiar el código HTTP de un caso existente |

Un cambio incompatible se hace añadiendo la ruta o el campo nuevo **junto** al antiguo; lo
antiguo solo se retira con `/api/v2`.

## Procedimiento

1. **Define el procedimiento** en `packages/modules/<id>/src/contract/` (o en
   `packages/core/src/contract/` si es del núcleo), con la forma que la especificación da
   en su apartado de API:
   - `meta({ module, permission, since })`: `permission` es la clave del descriptor
     (`<modulo>.<recurso>.<accion>`) o `public`; `since` es la revisión que lo introduce.
     Los encolables sin conexión llevan `offline: true`.
   - Ruta `/api/v1/households/{householdId}/<moduleId>/<recurso-plural>[/{id}[/<acción>]]`
     con `householdRoute(...)`; nombre `contract.<ownerId>.<recurso>.<acción>` con las
     acciones estándar `list`, `get`, `create`, `update`, `remove`.
   - Esquemas zod en `domain/`. Los enumerados de **salida** se declaran con `openEnum` de
     `@fogarr/core/contract`; las salidas no son estrictas.
   - Dinero en céntimos enteros; fechas civiles como `"YYYY-MM-DD"`.
2. Un campo opcional añadido a un procedimiento que ya existía lleva `/** @since N */`.
3. **Sube `API_REVISION`** en `packages/api/src/revision.ts` (una vez por cambio, no por
   ruta) y anótalo en `packages/api/CHANGES.md`.
4. **Regenera** el documento: `pnpm api:generate` (reescribe `packages/api/openapi.json`,
   que se versiona).
5. **Implementa en el servidor** con `api` de `@/core/http`, en
   `apps/server/src/modules/<id>/api/`: nunca una ruta de Hono suelta. El servicio recibe
   `HouseholdContext`, empieza cada escritura por `requirePermission(ctx, "<permiso>")` y
   consulta solo con `ctx.db`. Un recurso de otro hogar responde 404, nunca 403.
6. **Expón el *hook*** en `packages/modules/<id>/src/client/`: web y aplicación consumen el
   contrato por ahí, nunca con `fetch`. En la aplicación, lo añadido después de
   `MIN_SERVER_REVISION` se comprueba con `useServerSupports(...)` antes de usarlo.
7. **Pruebas**: integración de la ruta (permiso insuficiente → 403, módulo desactivado →
   404, hogar ajeno → 404) citando en el título el RF que cubre (skill
   `implement-requirement`).

## Comprobación

- `pnpm api:check`: falla si `openapi.json` no está regenerado, ante un cambio de la lista
  «prohibido» respecto a la última instantánea publicada (`packages/api/snapshots/`; se
  añade una con cada versión del servidor), o si el contrato cambió y `API_REVISION` no subió.
- `pnpm check` completo: `packages/api/src/contract.test.ts` exige los metadatos de cada
  procedimiento y su coherencia con los descriptores.
- `git status`: `openapi.json`, `revision.ts` y `CHANGES.md` van en el mismo commit que el
  contrato.

Si `pnpm api:check` falla y el cambio es de verdad incompatible, no toques la instantánea:
rehaz el cambio como aditivo o plantéalo en la propuesta como pregunta bloqueante.
