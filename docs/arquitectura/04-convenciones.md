# 04 · Convenciones

> Prescriptivo (revisión 3: servidor Hono + web Vite + aplicación Expo). Aplica a todo el código del monorepo (servidor `apps/server`, web `apps/web`, aplicación móvil `apps/mobile` y paquetes compartidos), a las especificaciones y al esqueleto de fogarr.

## 1. Idioma

| Qué | Idioma |
|---|---|
| Documentación (`docs/`, `README.md`, `CHANGELOG.md`), comentarios de código, mensajes de commit | Español, con tildes correctas |
| Identificadores (variables, funciones, tipos, ficheros, carpetas), tablas, columnas, rutas de URL y de API, claves de permiso, nombres de evento, claves i18n, códigos de error | Inglés |
| Textos visibles para el usuario | Nunca en el código: siempre claves i18n. Español como idioma base |

Glosario fijo (no usar sinónimos):

| Español | Identificador |
|---|---|
| hogar | `household` |
| miembro | `member` |
| invitado | `guest` |
| gasto | `expense` |
| reparto / parte | `split` |
| liquidación | `settlement` |
| ticket | `receipt` |
| línea de ticket | `receiptLineItem` |
| presupuesto | `budget` |
| categoría / etiqueta | `category` / `tag` |
| lista / elemento | `list` / `listItem` |
| mascota | `pet` |
| vehículo | `vehicle` |
| mantenimiento / tarea | `maintenance` / `task` |
| dispositivo (instalación emparejada de la aplicación) | `device` |
| emparejamiento | `pairing` |
| adjunto | `attachment` |
| recordatorio | `reminder` |
| coste (enlace «gasto asociado») | `cost` |
| actividad | `activity` |
| contacto | `contact` |
| documento | `document` |
| turno | `rotation` |
| propuesta (a una lista) | `listProposal` |

## 2. Nombres

| Elemento | Convención | Ejemplo |
|---|---|---|
| Ficheros y carpetas | kebab-case (salvo los ficheros de ruta, que siguen la convención de su enrutador: `$vehicleId.tsx`, `route.tsx`, `[vehicleId]/index.tsx`) | `vehicle-detail-page.tsx`, `service-intervals.ts` |
| Sufijos de fichero en `server/` | `.service.ts`, `.repo.ts` | `vehicles.service.ts` |
| Componentes React | PascalCase; un componente exportado por fichero. **Mismo nombre en web y aplicación** para el componente equivalente | `VehicleCard` en `vehicle-card.tsx` |
| Páginas web / pantallas de la aplicación | sufijo `-page.tsx` / `-screen.tsx` | `vehicle-detail-page.tsx`, `vehicle-detail-screen.tsx` |
| *Hooks* compartidos | `use-<nombre>.ts`, camelCase con prefijo `use` | `useSplitEditor` en `use-split-editor.ts` |
| Paquetes | `@fogarr/core`, `@fogarr/api`, `@fogarr/module-<id>`, `@fogarr/server`, `@fogarr/web`, `@fogarr/mobile` | `@fogarr/module-expenses` |
| Funciones y variables | camelCase; funciones con verbo | `createExpense`, `listReminders` |
| Tipos e interfaces | PascalCase, sin prefijo `I` | `HouseholdContext` |
| Constantes de módulo | SCREAMING_SNAKE_CASE | `MAX_SPLIT_MEMBERS` |
| Esquemas zod | camelCase + `Schema`; tipo inferido en PascalCase | `createVehicleSchema` → `CreateVehicleInput` |
| Entidades (documentación y tipos de `domain/`) | PascalCase singular | `MaintenanceTask` |
| Tablas | `<ownerId>_<snake_case_singular>`; el código las nombra tal cual | `maintenance_task` |
| Columnas | camelCase | `paidByMemberId` |
| Enumerados | Tipo `ENUM` de PostgreSQL `<ownerId>_<snake_case>`; en la documentación y en `domain/`, PascalCase con prefijo del módulo; valores SCREAMING_SNAKE_CASE | `expenses_split_strategy` / `ExpenseSplitStrategy`, valor `ITEMIZED` |
| Claves ajenas | `<rol>Id`; a miembros siempre `...MemberId` | `assignedToMemberId` |
| Booleanos | `is`/`has`/`can` | `isSystem` |
| Marcas de tiempo | sufijo `At` (instante) u `On`/`Date` (fecha civil) | `completedAt`, `dueDate` |
| Importes | sufijo `Cents` | `amountCents` |
| Rutas de página y de pantalla | kebab-case, plural para colecciones. **Idénticas en web y aplicación** | `/h/{householdId}/vehicles/{vehicleId}/service-records` |
| Rutas de API | `/api/v1/households/{householdId}/<moduleId>/<recurso-plural>[/{id}[/<acción>]]` | `POST .../expenses/settlements/{id}/confirm` |
| Procedimientos del contrato | `contract.<ownerId>.<recurso>.<acción>`; acciones estándar `list`, `get`, `create`, `update`, `remove` | `contract.expenses.settlements.confirm` |
| Permisos | `<ownerId>.<recurso>.<acción>` | `expenses.settlement.confirm` |
| Eventos | `<ownerId>.<entidad>.<verboEnPasado>` | `pets.vaccination.recorded` |
| Trabajos | `<ownerId>.<nombre>` | `expenses.recurring.materialize` |
| Herramientas MCP | `<moduleId>_<verbo>_<objeto>` en snake_case | `lists_add_item` |
| Variables de entorno | `FOGARR_` + SCREAMING_SNAKE_CASE | `FOGARR_MAX_UPLOAD_MB` |
| Claves i18n | `<ownerId>.<zona>.<clave>` en camelCase | `vehicles.form.plateLabel` |
| Códigos de error | SCREAMING_SNAKE_CASE | `HOUSEHOLD_NOT_WRITABLE` |
| Tablas locales de la aplicación (SQLite) | `r_<moduleId>_<entidad>` para réplicas; `kv`, `outbox`, `sync_state` | `r_lists_item` |
| Etiquetas de git | `v<semver>` (servidor), `mobile-v<semver>` (aplicación) | `v1.4.2`, `mobile-v1.6.0` |
| Requisitos | `RF-<MOD>-nn` (funcional) y `RNF-<MOD>-nn` (no funcional): prefijo de tres mayúsculas propio de cada documento de `docs/spec`, dos o tres cifras y, si es un requisito intercalado, una letra minúscula. No se renumeran ni se reutilizan (apartado 10) | `RF-GAS-16`, `RF-VEH-07b`, `RNF-NUC-01` |
| Propuestas de cambio | `docs/cambios/<AAAA-MM-DD>-<slug>.md`: fecha en que se propone y slug en kebab-case, sin tildes | `docs/cambios/2026-12-08-autenticacion-web.md` |
| Registros de decisión | `docs/decisiones/<NNNN>-<slug>.md`, numeración correlativa | `docs/decisiones/0007-convencion-de-trabajo.md` |
| Skills | Carpeta en inglés y kebab-case en `.agents/skills/<name>/SKILL.md`, con `name` igual a la carpeta; contenido en español. Cada una se enlaza desde `.claude/skills/<name>` con un enlace simbólico relativo | `.agents/skills/implement-requirement/` |

Identificadores: cadenas `cuid` (`@default(cuid())`), igual que killbill, para conservar los identificadores al migrar. Las creaciones que la aplicación puede hacer sin conexión aceptan un identificador generado en el cliente con `createId()` de `@fogarr/core/lib/ids` (cuid2); el servidor valida su formato. Nunca se exponen identificadores secuenciales.

## 3. Código

Dónde va cada cosa (resumen de `02-arquitectura-modular.md`):

| Código | Sitio |
|---|---|
| Regla de negocio, cálculo, validación, esquema zod | `packages/modules/<id>/src/domain` (o `packages/core/src/kernel`, `lib`) |
| Ruta de la API (definición) | `packages/modules/<id>/src/contract` |
| Consulta, mutación, lógica de formulario | `packages/modules/<id>/src/client` |
| Texto visible | `packages/modules/<id>/src/i18n` |
| Acceso a datos, transacciones, eventos, trabajos, OCR, MCP | `apps/server/src/modules/<id>/{server,api,mcp}` |
| Montaje HTTP (rutas de Hono, *middlewares*, estáticos) | `apps/server/src/app.ts` y `apps/server/src/core/http` |
| Componente, página o widget web | `apps/web/src/modules/<id>` |
| Fichero de ruta web (fino) | `apps/web/src/routes` |
| Componente o pantalla de la aplicación | `apps/mobile/src/modules/<id>` |

Reglas comunes a todo el monorepo:

- **TypeScript** con `strict`, `noUncheckedIndexedAccess` y `exactOptionalPropertyTypes` (`tsconfig.base.json`). Prohibido `any` (usar `unknown` y estrechar) y `// @ts-ignore` (solo `// @ts-expect-error` con motivo).
- **Exportaciones con nombre** en todo, incluidas las páginas web (`*-page.tsx`) y los ficheros de ruta de TanStack Router (que exportan `Route`). Solo usan `default` las rutas de expo-router, los ficheros `*-screen.tsx` que estas reexportan, los manifiestos de servidor y de la aplicación, y los ficheros de configuración que lo exigen (`vite.config.ts`).
- **Sin ficheros barril** dentro de los módulos. Solo actúan como API pública: `index.ts` de cada servicio del núcleo (en servidor, web y aplicación), `contract/index.ts` de cada paquete y las subrutas declaradas en `exports`.
- **Importaciones**: `@/` solo dentro de `apps/*`; relativas dentro de `packages/*`; entre workspaces, por nombre de paquete y subruta pública.
- **Dependencias**: versiones exactas en el catálogo de `pnpm-workspace.yaml`, referenciadas con `catalog:`. Las de Expo y nativas se añaden con `npx expo install`. Añadir una dependencia nueva exige justificarla en el PR y actualizar `01-stack.md`.
- **Validación**: toda entrada externa (entrada de la API, respuesta del OCR, argumentos MCP, variables de entorno, parámetros de enlaces `fogarr://`, contenido de códigos QR) pasa por zod. Los esquemas viven en `domain/types.ts` del paquete del módulo y se comparten entre contrato, formularios (web y aplicación) y MCP. Los clientes **no** validan las respuestas de la API (se fían del contrato y toleran campos de más).
- **Errores**: clases de `@fogarr/core/kernel` — `ValidationError` (422), `NotFoundError` (404), `ForbiddenError` (403), `ConflictError` (409), `PolicyError` (409, con `code`) —. Los servicios las lanzan y `@/core/http` las traduce al formato de error de la API. Nunca se devuelve un mensaje de excepción interno al cliente. Nunca se silencia un `catch`.
- **Enumerados que vienen del servidor**: en los clientes, todo `switch` sobre un enumerado de salida tiene rama por defecto (una aplicación antigua puede recibir valores nuevos).
- **Paginación**: por cursor (`?cursor=&limit=`, máximo 100), orden estable `(fecha DESC, id DESC)`; respuesta `{ items, nextCursor }`. Nunca `offset`.
- **Formato y lint**: `oxlint` (`pnpm lint`) y límites con dependency-cruiser (`pnpm lint:boundaries`). Sangría de 2 espacios, comillas dobles, punto y coma, ancho 100.
- **Comentarios**: explican el porqué, en español. Se conservan y traducen los comentarios de decisión de killbill al portar código.
- **Iconos**: guardados por nombre lucide y resueltos con el registro `@/ui/icon` de cada aplicación (`lucide-react` en web, `lucide-react-native` en la aplicación; mismos nombres).
- **Colores y medidas**: salen de `@fogarr/core/tokens`. Colores dinámicos (categorías, miembros) por valor hexadecimal en `style`.

Paquetes compartidos (`packages/**`):

- Sin dependencias de plataforma (lista en `02-arquitectura-modular.md`, apartado 4.1). Sin `process.env`, sin `window`, sin `fetch` directo.
- `domain/` es puro y determinista: la fecha actual y la aleatoriedad entran por parámetro.
- `client/` exporta *hooks* y funciones, nunca JSX ni estilos. Un *hook* de formulario devuelve estado, valores derivados y acciones (p. ej. `useSplitEditor` → `{ parts, remainderCents, setStrategy, setPart, isValid, toInput }`); la pantalla solo los pinta.
- Las mutaciones invalidan o actualizan la caché **dentro del *hook***, no en la pantalla, para que web y aplicación se comporten igual.

Servidor (`apps/server`):

- **Sin interfaz**: ni React, ni JSX, ni ficheros `.tsx`. No existen `"use client"`, `"use server"` ni `import "server-only"`: la frontera entre servidor y clientes es el límite entre workspaces, verificado con dependency-cruiser.
- **Hono solo en el borde**: `hono` se importa únicamente desde `src/main.ts`, `src/app.ts` y `src/core/http`. Toda ruta nueva de negocio es un procedimiento del contrato; `app.ts` solo cambia para montar piezas de infraestructura.
- **Firma de servicios**: `async function verboObjeto(ctx: HouseholdContext, input: Input): Promise<Resultado>`, donde `Input` y `Resultado` son tipos de `domain/types.ts` (los mismos del contrato; nunca filas de la base de datos). Primera línea de toda escritura: `requirePermission(ctx, "...")`. Los servicios no conocen `Request`, `Response`, cookies ni cabeceras.
- **API**: toda ruta está en el contrato y se implementa en `api/router.ts` con un manejador de una línea que llama a un servicio. **No hay rutas de Hono sueltas para datos de negocio** ni ninguna vía de lectura o escritura exclusiva de la web: la web lee y escribe por la misma API que la aplicación.
- **Compatibilidad**: dentro de `/api/v1` solo cambios aditivos (`05-clientes-y-api.md`, apartado 3.2). Cambiar el contrato exige subir `API_REVISION`, anotar el cambio en `packages/api/CHANGES.md` y regenerar `openapi.json`.
- **Transacciones**: `ctx.db.$transaction(async (tx) => ...)` en el servicio; los repositorios aceptan `tx`. Los eventos y las publicaciones en tiempo real se emiten **después** de confirmar. Las operaciones de conmutación (marcar un elemento, confirmar una liquidación, canjear una invitación o un código de emparejamiento) usan `updateMany` condicional, nunca leer-modificar-escribir.
- **Idempotencia**: los procedimientos marcados `offline: true` (la subida de adjuntos lo es) aceptan la cabecera `Idempotency-Key`, que atiende la cadena de guardas de `@/core/http` sin código en el servicio (`05-clientes-y-api.md`, apartado 6.4), y un `id` generado por el cliente en las creaciones; su respuesta se guarda 30 días, así que no puede llevar secretos; los manejadores de eventos y trabajos son idempotentes por construcción (claves `dedupeKey`).
- **Arranque y parada**: el proceso arranca en `src/main.ts` (entorno → `bootstrap` → HTTP → trabajador) y atiende `SIGTERM`/`SIGINT` cerrando el servidor HTTP, parando pg-boss con gracia y desconectando la base de datos. Nada se ejecuta al importar un módulo.
- **Registro**: `pino` mediante `@/core/kernel/logger`; prohibido `console.log` fuera de `scripts/`. Nunca se registran importes con nombres, contenido de tickets, *tokens* ni secretos. Única excepción: el código de instalación que genera el servidor (`03-tenancy-y-seguridad.md`, apartado 5.1).

Web (`apps/web`):

- **SPA pura**: React DOM, Vite, TanStack Router y TanStack Query. Sin renderizado en servidor, sin *service worker*. Todo dato llega por los *hooks* compartidos; **las páginas no llaman a `fetch` ni al cliente de la API directamente** (únicas excepciones: `@/core/api.ts`, `@/core/auth` y la subida de ficheros de `@/core/attachments`).
- **Ficheros de ruta finos** (`src/routes`): declaran `component`, `beforeLoad`, `validateSearch` y, como mucho, un `loader` que precarga con `ensureQueryData`. Los parámetros de búsqueda de la URL (filtros, pestañas, cursores) se validan con esquemas zod del paquete del módulo y se leen con `Route.useSearch()`, no con estado local.
- **Navegación tipada**: `Link` y `useNavigate` de TanStack Router; nunca cadenas concatenadas ni `window.location` (salvo la redirección a `fogarr://pair` del emparejamiento). Los `href` que vienen de la API o de un descriptor (relativos a `/h/{householdId}`) se resuelven con la utilidad `householdHref()` de `@/core/household`.
- **Estado**: el del servidor, en TanStack Query (lo gestionan los *hooks* compartidos); el de la URL, en el enrutador; el local, en `useState`. No se añade gestor de estado global.
- **Interfaz**: primero móvil (360 px) y también escritorio, objetivos táctiles ≥ 44 px, modo oscuro, componentes de `@/ui` (sobre Radix). Nunca clases Tailwind construidas en tiempo de ejecución. Los listados y formularios de fichas usan las piezas genéricas de `@/ui` (`DataTable`, `FormFields`, `DetailList`) configuradas con los esquemas zod del módulo.
- **Sin conexión**: la web requiere conexión; un aviso global lo indica cuando el navegador la pierde o la API no responde. No lleva manifiesto de instalación ni *service worker* (RF-NUC-06), y no almacena datos ni encola escrituras.
- **Navegación del hogar** (RF-NUC-62): sale de `navigation` de los descriptores (`moduleNavigation` → `visibleNavigation` → `navigationLayout`, en `@/core/household`). Por debajo de 1024 px (`lg`), barra inferior fija con «Inicio», hasta 3 módulos y «Más» (un `<dialog>` nativo anclado abajo con el resto de módulos, los apartados de todos bajo el nombre del suyo, y «Ajustes»); desde 1024 px, barra lateral con los módulos y las entradas del núcleo. En la barra lateral, los apartados (`secondary`) solo salen con su módulo abierto; en «Más», siempre; la entrada actual la decide `currentNavItem` y es una sola. Las dos están en el DOM y la hoja de estilos elige cuál se ve: no hay consultas de medios en JavaScript. Una entrada `secondary` solo se pinta si su pantalla existe (`SECONDARY_ROUTES`, tipado contra el árbol de rutas).
- **Panel** (RF-NUC-64): `dashboardWidgets()` decide qué se pinta (módulo activo, `clients`, permiso, `order`); cada widget va en su propio límite de error y `Suspense` (`WidgetBoundary`), y el que consulta datos pinta sus estados con `WidgetLoading` y `WidgetError` de `@/core/components`. Los widgets del núcleo se declaran en `core/components/core-widgets.ts` con la misma forma que los de un módulo.
- **Tema** (RF-NUC-69): la hoja de estilos sigue a `prefers-color-scheme`; la elección manual es `<html data-theme="light|dark">` y se guarda en `localStorage` (`fogarr_theme`, `@/core/theme`), no en la cuenta. Para que no parpadee al recargar la aplica `public/theme.js`, un script **externo, clásico y bloqueante** en el `<head>` (un script en línea lo prohíbe la CSP). Compromiso aceptado: una petición más, de unos 0,3 kB y revalidada (`no-cache`), antes del primer pintado; si ese fichero no llega, la web sigue al sistema hasta que arranca la aplicación. `theme.js` y `@/core/theme` comparten clave y valores, y una prueba lo comprueba. Los colores no se escriben en los componentes: salen de las variables `--fg-*` (los mismos valores que `@fogarr/core/tokens`).
- **Contexto no seguro**: la web debe funcionar por `http://` en red local; no usa API del navegador que exijan HTTPS (`03-tenancy-y-seguridad.md`, apartado 5.1).
- **Variables de entorno**: ninguna en tiempo de compilación salvo la versión (`import.meta.env.VITE_FOGARR_VERSION`). Lo que dependa de la instancia se lee de `GET /api/v1/meta`: la misma compilación sirve para cualquier servidor.

Aplicación (`apps/mobile`):

- Componentes de función con `StyleSheet.create` y los *tokens* compartidos. Sin NativeWind ni estilos en línea salvo valores dinámicos.
- **Las pantallas no llaman a `fetch` ni al cliente de la API directamente**: usan los *hooks* de `@fogarr/module-<id>/client` y `@fogarr/core/client`. Única excepción: la subida de ficheros (`@/core/attachments`).
- Acceso a capacidades nativas (cámara, almacén seguro, SQLite, notificaciones, red) **solo desde `src/core/`**; los módulos usan lo que el núcleo de la aplicación expone.
- Credenciales solo en `expo-secure-store`. Prohibido `console.log` de respuestas de la API o de *tokens*; el registro pasa por `@/core/logger`, que redacta.
- Toda escritura que deba funcionar sin conexión pasa por la cola (`@/core/outbox`) y corresponde a un procedimiento `offline: true`; no se inventan colas por módulo.
- Antes de usar algo añadido al contrato después de `MIN_SERVER_REVISION`, se comprueba con `useServerSupports(...)`.
- Listas largas con `@shopify/flash-list`. Objetivos táctiles ≥ 44 pt, modo oscuro, tamaño de letra del sistema respetado, etiquetas de accesibilidad en controles sin texto, zonas seguras con `react-native-safe-area-context`.
- Sin Expo Go: se desarrolla con *development builds*.

**Ficheros generados.** Hay tres, y los tres se versionan:

| Fichero | Se edita | Se versiona | Por qué |
|---|---|---|---|
| `apps/server/src/core/db/schema.ts` (tipos de las tablas para Kysely) | no | **sí** | Lo regenera `pnpm db:types` (kysely-codegen) leyendo una base de datos ya migrada. Se versiona para que `pnpm build` y `pnpm typecheck` no necesiten base de datos. Quien añade una migración incluye el fichero regenerado en el mismo cambio; el CI lo comprueba con `pnpm db:types:check`. Está excluido de `oxlint` |
| `apps/web/src/routeTree.gen.ts` (árbol de rutas de TanStack Router) | no | **sí** | Lo regenera el plugin de Vite (`pnpm dev:web` o `pnpm build`). Se versiona para que `pnpm typecheck` y `pnpm lint:boundaries` funcionen en un clon limpio sin compilar antes, y para que el cambio de rutas se vea en la revisión. Quien añade, mueve o borra una ruta incluye el fichero regenerado en el mismo cambio. Está excluido de `oxlint` |
| `packages/api/openapi.json` | no | **sí** | Lo regenera `pnpm api:generate`; es la instantánea contra la que compara `pnpm api:check` |

Scripts del `package.json` raíz (nombres exactos; se ejecutan con `pnpm <script>`):

| Script | Hace |
|---|---|
| `dev` | Servidor y web en paralelo: `@fogarr/server dev` (`tsx watch src/main.ts`, puerto 3000) y `@fogarr/web dev` (`vite`, puerto 5173, con *proxy* de `/api` hacia el 3000). Se trabaja en `http://localhost:5173` |
| `dev:server` / `dev:web` | Cada uno por separado |
| `dev:mobile` | Empaquetador de la aplicación (`pnpm --filter @fogarr/mobile dev` → `expo start --dev-client`) |
| `build` | `@fogarr/web build` (`vite build` → `apps/web/dist`) y `@fogarr/server build` (esbuild → `apps/server/dist`). Ninguno necesita base de datos |
| `start` | `node apps/server/dist/main.js` con `FOGARR_WEB_DIR=apps/web/dist`: lo mismo que ejecuta la imagen |
| `lint` / `lint:boundaries` / `typecheck` | `oxlint` más `scripts/check-raw-sql.ts` (fuera de `core/**` y `scripts/**` del servidor, un fragmento `sql` de Kysely no nombra tablas ni contiene subconsultas, y no se usan `sql.raw`, `sql.table` ni `sql.id`) y `scripts/check-logged-errors.ts` (en el servidor, un error se registra entero en `err`, nunca su mensaje: RNF-NUC-11) / `depcruise` sobre todo el monorepo / `tsc --noEmit` en cada workspace, salvo la aplicación. `oxlint` vigila también dos reglas de pureza: `Date.now()` y `fetch` en `packages/**/domain/**`, y `fetch` en `apps/web/src` fuera de `core/api.ts` y `core/attachments` |
| `deps:check` | Falla si las excepciones a la antigüedad mínima de publicación siguen en `pnpm-workspace.yaml` pasada su fecha de retirada (`01-stack.md`, apartado 7.1). Forma parte de `check` |
| `test` | Unitarias: Vitest en paquetes, servidor y web |
| `check:mobile` | Fronteras, tipos y pruebas (Jest) de la aplicación. Fuera de `check`: está congelada ([`0015`](../decisiones/0015-telegram-con-hermes.md)) |
| `test:int` | `vitest run --project integration` (`@fogarr/server`) |
| `test:e2e` | `playwright test` (`@fogarr/web`), contra `pnpm build && pnpm start` |
| `db:migrate` / `db:status` | Aplica las migraciones SQL pendientes (`fogarr migrate`) / lista las aplicadas y las pendientes sin cambiar nada (`fogarr migrate status`). Necesitan `DATABASE_URL` |
| `db:seed` | Datos de sistema idempotentes de cada módulo (`fogarr seed`, `apps/server/scripts/seed.ts`) |
| `db:types` / `db:types:check` | Regenera `apps/server/src/core/db/schema.ts` con kysely-codegen a partir de la base de datos migrada / falla si el fichero versionado no coincide con ella (lo ejecuta el CI tras migrar) |
| `api:generate` / `api:check` | Regenera `packages/api/openapi.json` / verifica que el contrato solo cambió de forma aditiva |
| `i18n:check` | Comprueba claves entre idiomas en todos los paquetes |
| `spec:check` | `scripts/check-spec.ts`: identificadores de requisito de `docs/spec` únicos y bien formados, ninguna cita a un requisito inexistente (código, pruebas, propuestas y documentación), forma de las propuestas de `docs/cambios` e informe de avance por módulo y prioridad (apartado 10). Con `--detalle` lista las pruebas de cada requisito. Forma parte de `check` |
| `image:check` | Construye la imagen y falla si supera el presupuesto de tamaño (`01-stack.md`, apartado 6) |
| `mobile:android` / `mobile:ios` | Compila e instala un *development build* local (`expo run:android` / `expo run:ios`) |
| `check` | `lint` + `lint:boundaries` + `typecheck` + `test` + `i18n:check` + `api:check` + `spec:check` + `deps:check` |

Cada workspace declara sus propios `typecheck` y `test`; `@fogarr/server`, `@fogarr/web` y `@fogarr/mobile` declaran además los scripts que la raíz delega.

### 3.1 Desarrollo local

- Requisitos: Node 24, pnpm 12 y Docker solo para la base de datos (`docker compose -f docker-compose.dev.yml up -d`).
- `pnpm dev` levanta dos procesos. El **servidor** (`tsx watch`, puerto 3000) no sirve la web (`FOGARR_WEB_DIR` vacío). La **web** la sirve Vite (puerto 5173) con recarga en caliente y reenvía `/api` al servidor, de modo que navegador y API comparten origen igual que en producción: misma cookie, sin CORS.
- En desarrollo, **la URL pública es la de Vite**: `FOGARR_URL=http://localhost:5173` (o `http://<IP de la máquina>:5173` para probar con la aplicación móvil, que abre `/pair` en el navegador). Así la comprobación de `Origin` y Better Auth ven el mismo origen que el navegador. Con `localhost` la cookie de sesión funciona aunque lleve `Secure` (Chrome y Firefox tratan `localhost` como contexto seguro); con la IP de la máquina, o con Safari, hace falta `FOGARR_INSECURE_COOKIES=true`.
- El *proxy* de Vite deja pasar las respuestas en *streaming* (SSE) y las subidas `multipart`.

```ts
// apps/web/vite.config.ts
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),   // debe ir antes de react()
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: true,                                                     // accesible desde el móvil en la red local
    port: 5173,
    proxy: { "/api": { target: "http://localhost:3000" } },         // sin changeOrigin: el servidor ve el origen real
  },
  build: { outDir: "dist", sourcemap: true },
});
```

- `pnpm build && pnpm start` reproduce la producción en local (un solo proceso en el puerto 3000 que sirve API y web); es lo que usan las pruebas e2e.

## 4. Pruebas

| Nivel | Herramienta | Ubicación y nombre | Qué cubre |
|---|---|---|---|
| Unitarias de dominio | Vitest | `packages/**/src/{domain,kernel,lib}`, junto al código, `*.test.ts` | Lógica pura. Sin BD, sin red, sin reloj real. Se ejecutan una vez y valen para servidor, web y aplicación |
| Contrato | Vitest | `packages/api/src/*.test.ts` | Metadatos obligatorios, coherencia con descriptores, compatibilidad con la instantánea anterior |
| *Hooks* compartidos | Vitest + Testing Library (jsdom) | `packages/**/src/client/*.test.ts` | Lógica de formularios y de caché (reparto, revisión de ticket) con un cliente de API simulado |
| Componentes web | Vitest + Testing Library (jsdom) | `apps/web/src/**/*.test.tsx` | Componentes con interacción no trivial, con el cliente de API simulado |
| Integración | Vitest, proyecto `integration` | `*.int.test.ts` junto al código en `apps/server/src/**`: en `core/<servicio>/` (hoy `core/db/tenant.int.test.ts`), en `modules/<id>/server` y `api`, y en `apps/server/scripts/migrate/runner.int.test.ts` (el migrador: base vacía, ya migrada, migración fallida sin rastro, suma de comprobación alterada, marcador sin transacción y concurrencia) | Servicios y rutas contra PostgreSQL real, la de `DATABASE_URL` (no hay una variable aparte para pruebas: en local se apunta a una base de desarrollo y el CI levanta un servicio `postgres:18-alpine`). La preparación global aplica antes las migraciones pendientes, y solo las migraciones (lo mismo que `fogarr migrate`). Las rutas se prueban **a través del cliente tipado del contrato**, cuyo `fetch` es `app.request` de la aplicación Hono creada con `createApp()`: recorre los mismos *middlewares* que en producción sin abrir un puerto. Cada fichero usa un hogar nuevo creado con las factorías de `@/core/testing` |
| HTTP del servidor | Vitest, proyecto `integration` | `apps/server/src/app.int.test.ts` y `core/http/*.int.test.ts` | Lo que no es contrato: cabeceras de seguridad, CSRF (origen ajeno → 403), `bodyLimit` (413), 404 de `/api/*`, estáticos con caché correcta y respaldo de SPA (una ruta de la web devuelve `index.html`; una de `/api` nunca; **un `/assets/*` inexistente devuelve 404**, no la carcasa). Lo que no necesita base de datos se prueba además en `apps/server/src/app.test.ts` (unitaria) |
| Extremo a extremo web | Playwright | `apps/web/e2e/<moduleId>/*.spec.ts` | Flujos críticos en viewport móvil y de escritorio, contra **el servidor compilado sirviendo la web compilada** (`pnpm build && pnpm start`) y una base PostgreSQL real: se prueba lo mismo que se distribuye |
| Aplicación | Jest (`jest-expo`) + Testing Library para React Native | `apps/mobile/src/**/*.test.tsx` | Pantallas con el cliente de API simulado; núcleo de la aplicación: cola de escrituras, sincronización, renovación de *tokens*, negociación de versiones |

En dispositivo o simulador, la única prueba automatizada de v1 será la de **Maestro** sobre las pantallas de Listas y Gastos de la aplicación, y es condición del corte con killbill (`05-clientes-y-api.md`, apartado 8.1; herramienta en `01-stack.md`). **Todavía no existe.** Lo demás se comprueba a mano: cada versión de la aplicación pasa una lista de comprobación manual en un Android y un iPhone reales (`docs/instalacion/` la recoge), centrada en cámara, push, sin conexión y emparejamiento.

Obligatorio:

1. **Lógica financiera** (`expenses/domain`): se portan todos los tests de killbill (`finance`, `splits`, `ledger`, `recurring`, `receipt`, `ocr_parser`, `bank-csv`, `currency`) y se añaden casos con 3, 4 y 5 miembros. Los casos se guardan como **vectores JSON de referencia** (`packages/modules/expenses/src/domain/__vectors__/*.json`: entrada y salida esperada) que ejecutan las pruebas de dominio y que sirven de oráculo a la migración desde killbill, en especial el paso `toCents` de las líneas de ticket. Invariantes que deben probarse con datos generados: la suma de partes es exactamente el importe; la suma de saldos de un hogar es cero; el ledger reproduce los saldos calculados.
2. **Aislamiento entre hogares**: un test de integración por módulo con `expectTenantIsolation()` (`03-tenancy-y-seguridad.md`, apartado 4).
3. **Permisos**: por cada ruta de escritura, un caso con rol insuficiente (403) y otro con módulo desactivado (404).
4. **Contrato de módulo**: `apps/server/src/modules/registry.test.ts` valida todos los manifiestos y su coherencia con descriptores y contrato de API; `apps/web/src/modules/registry.test.ts` valida que la web tiene los mismos módulos, un componente por widget declarado y la guarda de módulo en cada carpeta de rutas; `apps/mobile/src/modules/registry.test.ts` valida el registro de la aplicación.
5. **Regresión**: todo error corregido llega con un test que lo reproduce.
   Una prueba de propiedad que pase de ~1 s en el CI lleva su propio plazo (`it(…, 30_000)`) con el motivo al lado; no se sube el plazo global ni se recortan casos.
6. **Sin conexión**: todo procedimiento `offline: true` tiene un test de integración que lo ejecuta dos veces con la misma `Idempotency-Key` y verifica un único efecto, y otro que lo aplica sobre un objetivo ya borrado (404). Los módulos de nivel `replica` prueban que la réplica reconstruida por `/sync` coincide con la lectura directa.
7. **Dispositivos**: emparejamiento (código de un solo uso, caducidad, PKCE), rotación y reutilización del *token* de refresco, y revocación inmediata.
8. **Lógica compartida probada una sola vez**: una regla con test en `domain/` o en `client/` no se vuelve a probar en cada cliente; las pruebas de pantalla comprueban solo que la pantalla usa el *hook* y pinta sus estados.
9. **Trazabilidad con los requisitos**: la prueba que comprueba un criterio de aceptación cita su requisito en el título (`it("RF-GAS-16: …")`; formato exacto en el apartado 10.3). Es la única fuente del estado «implementado» de un requisito.

Reglas: sin dependencia del orden; un recorrido pseudoaleatorio usa una semilla fija, que se cambia con `FOGARR_TEST_SEED` y se escribe al fallar, y no afirma nada que dependa de quién gane una carrera; las filas que la prueba compara en orden no comparten marca de tiempo (dos altas seguidas caben en el mismo milisegundo y el desempate por `id` es aleatorio); el reloj se inyecta (`ctx.now` o `vi.setSystemTime`), nunca `new Date()` en `domain/`; el OCR, el correo y el push se sustituyen por dobles de `@/core/testing` (en la aplicación, los módulos nativos se sustituyen por los dobles de `apps/mobile/src/testing`); no se hacen llamadas de red reales. Para probar un repositorio sin base de datos, `createRecordingDb()` de `@/core/testing` registra el SQL que genera. Datos de prueba con factorías (`makeHousehold`, `makeMember`, `makeContext` en el servidor; factorías puras de `@fogarr/core/testing` para dominio y clientes), no con ficheros de datos compartidos. Las rutas solo para pruebas (`/api/test/*`) existen únicamente con `FOGARR_TEST_ROUTES=true` y fuera de producción.

Puertas de CI (todas bloqueantes): `check`, `test:int`, `test:e2e`, `image:check` (compilación de la imagen, presupuesto de tamaño y prueba de humo del contenedor). Se quitó la de la aplicación al congelarla: `mobile-check.yml` (`check:mobile`, pruebas contra el servidor real y `expo export`) solo corre si un cambio toca `apps/mobile` o a mano, así que un cambio del contrato puede dejarla sin compilar sin que el CI avise. La compilación nativa con EAS solo se lanza al publicar.

## 5. Migraciones de base de datos

1. **SQL plano y migrador propio.** Las migraciones son ficheros `.sql` en `apps/server/migrations/<ownerId>/NNNN_<descripcion_snake>.sql` (`<ownerId>` es `core` o el identificador de un módulo registrado; `NNNN` son cuatro dígitos, sin repetir dentro del propietario; la descripción, en minúsculas, dígitos y guiones bajos), p. ej. `vehicles/0002_add_odometer_reading.sql`. **Crear** una migración es escribir el fichero a mano con el número siguiente: no hay generador ni fichero de esquema del que derivarla. **Aplicar**: `pnpm db:migrate` en desarrollo (`pnpm db:status` lista aplicadas y pendientes) y, en producción, automático en el arranque con `fogarr migrate` (`03-tenancy-y-seguridad.md`, apartado 8.4). El migrador (`apps/server/scripts/migrate/`) usa `pg` directamente y:
   - toma un **bloqueo consultivo de sesión**, de modo que dos réplicas que arrancan a la vez migran de una en una;
   - aplica primero las del núcleo y después las de los módulos por identificador; dentro de cada propietario, por número;
   - ejecuta **cada migración en su propia transacción**, junto con su fila en la tabla de registro `core_schema_migration` (propietario, nombre, suma sha256, `appliedAt`, `executionMs`, `serverVersion`; la crea el propio migrador): si la migración falla, no queda rastro de ella;
   - **aborta sin tocar nada** si el fichero de una migración ya aplicada ha cambiado (su suma no coincide), si la base de datos tiene aplicada una migración que no está en disco, o si aparece una migración pendiente anterior a la última aplicada de su propietario.

   Las migraciones **no llevan `BEGIN`, `COMMIT` ni `ROLLBACK`** (el migrador las rechaza). Las sentencias que no pueden ir dentro de una transacción (`CREATE INDEX CONCURRENTLY`, `ALTER TYPE … ADD VALUE` usado en la misma migración…) van en un fichero cuya **primera línea** es `-- fogarr:no-transaction`, con las sentencias separadas por líneas `-- fogarr:statement`; se ejecutan una a una y deben ser **idempotentes** (`IF NOT EXISTS`), porque un fallo a medias no se puede deshacer.
   **Tras añadir una migración**: `pnpm db:migrate` y después `pnpm db:types`, que regenera `apps/server/src/core/db/schema.ts`; el fichero regenerado va en el mismo cambio (el CI lo comprueba con `pnpm db:types:check`). Si la migración crea una tabla, se clasifica en `apps/server/src/core/db/tables.ts` (deja de compilar hasta que se haga) y, si es de un módulo, se añade a `tables` en su manifiesto de servidor.
2. **Una migración, un propietario**: toca tablas de un solo módulo (o del núcleo). Si un cambio afecta a dos, son dos migraciones.
3. **Nunca se edita ni se borra** una migración ya aplicada, y en ningún caso una publicada en una versión: el migrador compara la suma sha256 de cada fichero con la registrada y se niega a continuar si ha cambiado o si falta. Los errores se corrigen con una migración nueva.
4. **Solo hacia delante**. No se escriben migraciones de bajada; la marcha atrás es restaurar la copia previa.
5. **Expandir/contraer** para cambios incompatibles, repartidos en dos versiones como mínimo: (a) añadir lo nuevo como anulable o con valor por defecto y escribir en ambos sitios; (b) rellenar; (c) leer de lo nuevo; (d) eliminar lo antiguo en una versión posterior. Renombrar una columna en una sola migración está prohibido.
6. **Rellenos de datos**: si son pequeños y deterministas, SQL dentro de la migración; si pueden tardar más de unos segundos, un trabajo idempotente (`<ownerId>.backfill.<nombre>`) que se lanza tras el arranque.
7. **Cada tabla lleva junto a ella todo lo suyo**: tras su `CREATE TABLE` van sus restricciones `CHECK` (importes de reparto, exclusividad `dueDate`/`dueAt`), sus índices (también los únicos parciales y los `GIN`) y sus claves foráneas, con un comentario en español que explique la tabla y cada restricción no evidente. No hay un bloque de «SQL manual» al final: todo el fichero es SQL escrito a mano. **Política de seguridad a nivel de fila**: toda migración que crea una tabla de hogar (clases `tenant` y `catalog`) incluye también su política RLS, escrita pero sin exigir (`03-tenancy-y-seguridad.md`, apartado 4; decisión `docs/decisiones/0008-decisiones-de-alcance.md`, punto 1). Forma: en una tabla `tenant`, `CREATE POLICY "<tabla>_household_isolation" ON "<tabla>" USING ("householdId" = current_setting('fogarr.household_id', true)) WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));`; en una `catalog`, las cuatro políticas `_household_select`, `_household_insert`, `_household_update` y `_household_delete` descritas allí. **Nunca** se escribe `ENABLE ROW LEVEL SECURITY`: es lo que las mantiene inactivas. `core/db/tenant.test.ts` falla si una tabla de hogar no tiene su política con esa forma exacta. Las tablas anteriores a esta regla la recibieron en las migraciones `0002_household_rls`.
8. **Enumerados**: los valores nuevos se añaden al final; no se renombran ni se reordenan.
9. **Claves foráneas compuestas y borrados referenciales explícitos.** Una referencia entre dos tablas de hogar es `("householdId", "<x>Id")` → `("householdId", "id")`, y la tabla referenciada declara `UNIQUE ("householdId", "id")` (`03-tenancy-y-seguridad.md`, apartado 4); la única clave simple admitida es la que apunta a un catálogo con filas de sistema (`expenses_expense.categoryId`). Cada clave declara su `ON DELETE` (`CASCADE` desde `core_household`; `RESTRICT` para referencias contables a miembros; `SET NULL` para autoría, que en una clave compuesta se escribe `ON DELETE SET NULL ("<x>Id")` para no anular `householdId`). Nada de dejar el valor por defecto.
10. **Índices**: toda clave ajena tiene índice; toda tabla tiene un índice que empieza por `householdId`.
11. **Datos de sistema** (categorías predeterminadas, catálogos de especies o de tipos de mantenimiento): en `apps/server/src/modules/<id>/seed.ts`, idempotentes (`upsert` por clave estable), ejecutados en cada arranque (`fogarr seed`; `pnpm db:seed` en desarrollo).
12. **Compatibilidad con aplicaciones antiguas**: una migración no puede obligar a cambiar de forma incompatible una ruta de `/api/v1`. Si el modelo cambia, el servicio sigue produciendo la salida anterior (expandir/contraer también en la API).
13. **Base de datos local de la aplicación**: no usa `expo-sqlite` «a pelo». Todo acceso pasa por la capa tipada de `apps/mobile/src/core/db` (consultas con tipos de fila declarados, sin SQL suelto en módulos) y por **migraciones locales numeradas** (`core/db/migrations/NNN-<nombre>.ts`), aplicadas en orden y registradas con `PRAGMA user_version`. Las tablas de réplica son desechables: ante un cambio incompatible, su migración las borra y se vuelven a descargar. Las tablas `outbox` y `kv` solo admiten migraciones aditivas y nunca se borran con datos pendientes. No se añade un ORM local; se revisará cuando Drizzle 1.0 sea estable.
14. Cada PR con migración describe el impacto en datos existentes y se prueba contra una copia con datos reales.
15. **Identificadores y `updatedAt` los pone el servidor, no la base de datos.** El `id` se genera con `createId()` de `@fogarr/core/lib/ids` al insertar (no hay valor por defecto en la columna). `createdAt` y `updatedAt` tienen `DEFAULT CURRENT_TIMESTAMP`, pero **`updatedAt` no se actualiza solo**: todo `updateTable(...)` lo fija de forma explícita (p. ej. `.set({ …, updatedAt: ctx.now })`).
16. **Tipos de las columnas en TypeScript** (`apps/server/src/core/db/schema.ts`, generado, y los analizadores del `Pool` en `core/db/pg-types.ts`, que son por *pool* y no globales): `DATE` es una cadena `"YYYY-MM-DD"` y `TIMESTAMPTZ` un `Date` (apartado 8); `INT8` (`count(*)`, sumas de columnas `INTEGER`) llega como `number` y lanza un error si no es un entero seguro; `NUMERIC` llega como cadena exacta, nunca como `float` (apartado 7). Las columnas `jsonb` se escriben con `jsonb(valor)` de `@/core/db`. La paginación por cursor se hace con `keysetPage(qb, { table, orderBy, query })` y `toPage(...)` de `@/core/db`.

## 6. Internacionalización

- Motor **`use-intl`** (ICU), el mismo en los tres sitios: la web y la aplicación usan su proveedor y sus *hooks* de React (`IntlProvider`, `useTranslations`, `useFormatter`); el servidor usa `createTranslator` de `use-intl/core`, sin React. Idiomas: `es` (por defecto y fuente de verdad), `gl`, `en`. Lista en `packages/core/src/i18n/locales.ts`.
- **Los mensajes son compartidos**: `packages/core/src/i18n/messages/{es,gl,en}.json` (espacios `core`, `common`, `errors`) y `packages/modules/<id>/src/i18n/{es,gl,en}.json`, cuyo objeto raíz es el identificador del módulo. Una clave se escribe una vez y la usan web y aplicación. Los textos exclusivos de un cliente van bajo `<ownerId>.web.*` o `<ownerId>.app.*`.
- **Web**: los mensajes se cargan bajo demanda con importaciones dinámicas (un fragmento por idioma para el núcleo y uno por módulo e idioma, declarados en el manifiesto web de cada módulo). Al arrancar se descarga solo el idioma activo del núcleo; al abrir un hogar, los de sus módulos activos. Cambiar de idioma descarga los fragmentos nuevos sin recargar la página. **Aplicación**: todos los mensajes van dentro del paquete de la aplicación. **Servidor**: carga todos los mensajes de todos los idiomas al arrancar (`apps/server/src/core/i18n`).
- **Sin prefijo de idioma en la URL**. Resolución en la web (en el cliente): preferencia del usuario (`User.locale`, que llega con `/api/v1/me`) → `localStorage` `fogarr_locale` (lo elegido antes de iniciar sesión) → `navigator.languages` → idioma por defecto de la instancia (`/api/v1/meta`). En la aplicación: `User.locale` → idioma del dispositivo (`expo-localization`) → `es`. **Los dos clientes envían `Accept-Language` con el idioma resuelto en cada petición** (lo fija el cliente de la API). Resolución en el servidor para los textos que compone: `User.locale` del destinatario o del actor → `Accept-Language` de la petición → `FOGARR_DEFAULT_LOCALE`. `Household.locale` se usa para lo que no tiene destinatario concreto (exportaciones).
- **Ningún texto visible en el código**: ni en JSX, ni en componentes nativos, ni en *hooks* compartidos.
- **Qué traduce cada lado**:
  - El **cliente** traduce todo lo que pinta con claves que lleva consigo: etiquetas, formularios, estados, datos de sistema por clave estable y errores por código (`errors.<CODE>`).
  - El **servidor** traduce, al idioma del destinatario, todo texto que **él compone**: título y cuerpo de notificaciones (también push), resúmenes de actividad, títulos de entidades resueltas, correos, y el campo `message` de los errores. Motivo: una aplicación de la tienda puede ser más antigua que el servidor y no tener las claves nuevas. Internamente se siguen guardando `titleKey` + `params` y se resuelven al entregar o al servir.
  - Regla para el cliente ante un código de error que no conoce: mostrar el `message` del servidor.
- Formato ICU para plurales y género: `"{count, plural, one {# gasto} other {# gastos}}"`.
- `es.json` debe estar siempre completo. `pnpm i18n:check` falla si `gl` o `en` tienen claves que no existen en `es`; las claves que falten en `gl` o `en` recurren a `es` y se listan como aviso. En esta primera pasada `gl.json` y `en.json` se crean con la misma estructura y pueden entregarse traducidos parcialmente.
- Datos de sistema traducibles (nombres de categorías predeterminadas, tipos de tarea): se guardan con una **clave estable** y se traducen con i18n (`expenses.systemCategory.<key>`); solo los datos creados por el usuario se guardan como texto. No se repite el patrón `label`/`labelEn` de killbill. La API devuelve además el nombre ya traducido (`name`) junto a la clave, para clientes antiguos que no la conozcan.
- Fechas, números e importes se formatean siempre con `Intl` a través de `@fogarr/core/lib/dates` y `@fogarr/core/lib/money`, con el idioma del usuario (la aplicación usa el motor Hermes, que incluye `Intl`).
- Textos en español: tuteo, frases cortas, sin punto final en botones y etiquetas, comillas latinas «». Las fichas de las tiendas y los textos de permisos del sistema (cámara, notificaciones, red local) se mantienen en los tres idiomas en `apps/mobile`.

## 7. Importes

- Todo importe se guarda y se calcula como **entero en la unidad menor** de la moneda (céntimos). Tipo de columna `INTEGER`; nombre con sufijo `Cents`. **Prohibido** `REAL`/`DOUBLE PRECISION`/`NUMERIC` para dinero y prohibido operar con euros en coma flotante.
- Moneda: `Household.currency` (ISO 4217). Un hogar opera en **una sola moneda** en v1. Las tablas contables de Gastos conservan además su columna `currency` (paridad con killbill y preparación multimoneda). v1 admite solo monedas de dos decimales.
- Conversión únicamente en los bordes, con `@fogarr/core/lib/money` (el mismo código en servidor, web y aplicación; las previsualizaciones de reparto de los clientes dan exactamente el resultado que calculará el servidor):

```ts
toCents("12,34")            // 1234  — acepta coma o punto; lanza si hay más de 2 decimales
fromCents(1234)             // 12.34 — solo para formularios
formatMoney(1234, "EUR", "es")  // "12,34 €"
allocate(1000, [1, 1, 1])   // [334, 333, 333] — reparto por pesos sin perder céntimos
```

- **Repartos**: siempre con `allocate` (método del mayor resto). El céntimo sobrante se asigna de forma **determinista**: por orden ascendente de `memberId` salvo que la especificación de Gastos fije otra regla para conservar la paridad con killbill. Invariante con `CHECK` y test: la suma de partes es igual al importe.
- **Sumas en SQL**: siempre con `sumInt(eb, columna)` de `@/core/db`, que devuelve `coalesce(sum(col), 0)::int8` como `number` (0 si no hay filas; error si el resultado no es un entero seguro). No se usa `eb.fn.sum<number>()` directamente: en PostgreSQL `sum(integer)` es `bigint` y `sum(bigint)` es `numeric`, y el tipo que se le ponga en TypeScript es solo una afirmación.
- **API REST**: los importes viajan como enteros en céntimos (`"amountCents": 1234`). **MCP**: también enteros en céntimos (`…Cents`); el núcleo añade a cada importe de la respuesta su texto (`…Formatted`), en la moneda del hogar.
- Los importes negativos solo se permiten donde la especificación lo diga (líneas de descuento en tickets, entradas de ledger); el resto llevan `CHECK (… >= 0)`.
- Cantidades que no son dinero (litros, kilómetros, peso) no usan estas reglas: se guardan como `INTEGER` en una unidad menor explícita en el nombre (`odometerKm`, `volumeMl`, `weightGrams`) o como `NUMERIC` si la especificación del módulo lo justifica (llega a TypeScript como cadena exacta); nunca `REAL` ni `DOUBLE PRECISION`.

## 8. Fechas y zonas horarias

Hay dos tipos de dato distintos y no se mezclan:

| Tipo | Cuándo | Columna | En TypeScript y JSON |
|---|---|---|---|
| **Instante** | Algo ocurrió o debe ocurrir en un momento exacto: `createdAt`, `completedAt`, `expiresAt`, cita con hora | `TIMESTAMPTZ(3)`, sufijo `At` | `Date` en servidor; ISO 8601 UTC en JSON (`"2026-12-07T18:30:00.000Z"`) |
| **Fecha civil** | Un día del calendario sin hora: fecha del gasto, vencimiento de la ITV, fecha de vacunación, nacimiento de la mascota | `DATE`, sufijo `Date` u `On` | Cadena `"YYYY-MM-DD"` (tipo `PlainDate` de `@fogarr/core/lib/dates`) en toda la aplicación, **también al leer y escribir en la base de datos**: el `Pool` entrega las columnas `DATE` como cadena y se escriben igual, sin funciones de conversión |

Reglas:

1. El servidor y la base de datos trabajan en **UTC** (`TZ=UTC` en el contenedor). Ninguna lógica depende de la zona del servidor.
2. La zona horaria de negocio es la **del hogar** (`Household.timezone`, IANA). «Hoy», «este mes» y los límites de periodos (presupuestos, informes, recurrencias) se calculan en esa zona con `@fogarr/core/lib/dates`:

```ts
todayIn(tz, now)                 // "2026-12-07"
monthRange("2026-12", tz)        // { start: Date, end: Date } semiabierto [start, end) en UTC
toPlainDate(date, tz)            // instante → fecha civil en la zona
startOfDayUtc(plainDate, tz)     // fecha civil → instante de inicio del día en la zona
addToPlainDate("2026-01-31", { months: 1 })   // "2026-02-28" (se recorta al último día)
```

3. Una fecha civil **nunca** se convierte a `Date` para compararla, mostrarla ni guardarla (es la causa clásica de «me sale el día anterior»; por eso el analizador de `DATE` del `Pool` no crea un `Date`). Se compara como cadena y se formatea con `formatPlainDate`.
4. Los rangos son siempre **semiabiertos** `[inicio, fin)`.
5. La **fecha del gasto** es una fecha civil. Al migrar desde killbill (`Expense.date` es un instante), se convierte a la fecha civil en `Europe/Madrid`.
6. Recurrencias mensuales en días 29–31: se recorta al último día del mes y se conserva el día de anclaje original para los meses siguientes.
7. Recordatorios de fecha civil: se notifican a las 09:00 de la zona del hogar. Los de instante, a su hora.
8. En la interfaz, los instantes se muestran en la zona del **dispositivo** (navegador o móvil) y las fechas civiles tal cual; el formato lo da `Intl` con el idioma del usuario. La semana empieza en lunes para `es` y `gl`.
9. En `domain/` la hora actual entra siempre por parámetro (`now: Date`); en servicios se usa `ctx.now`. Las escrituras encoladas sin conexión llevan la fecha civil elegida por el usuario en el momento de crearlas, no la del envío; los instantes de auditoría (`createdAt`) son siempre los del servidor.
10. Bibliotecas: `date-fns` y `@date-fns/tz`, solo a través de `@fogarr/core/lib/dates`. No se añade ninguna otra biblioteca de fechas.

## 9. Git y versiones

- Rama principal `main`; trabajo en ramas cortas `feat/<moduleId>-<tema>`, `fix/...`, `docs/...`.
- Commits convencionales con el módulo como ámbito y descripción en español: `feat(vehicles): añade lecturas de cuentakilómetros`, `fix(expenses): corrige el céntimo sobrante en repartos de tres`.
- `CHANGELOG.md` en español, formato Keep a Changelog, con sección «Migración» cuando una versión requiere atención del administrador.
- SemVer del servidor (etiquetas `v*`): mayor = cambio que exige intervención al actualizar o rompe la API `/api/v1`; menor = funcionalidad; parche = correcciones.
- SemVer de la aplicación (etiquetas `mobile-v*`), independiente del servidor. Cada entrada del `CHANGELOG.md` de la aplicación indica el servidor mínimo. Lo que relaciona ambas versiones es la revisión de la API (`05-clientes-y-api.md`, apartado 3).
- Ámbitos de commit adicionales: `core`, `api` (contrato), `mobile` (carcasa de la aplicación), `web` (carcasa web), `repo`. Un cambio de módulo usa el identificador del módulo aunque toque servidor, web y aplicación.
- Un PR que añade una pantalla `web + app` incluye las dos; si solo incluye una, lo dice y deja abierta la tarea de la otra.
- Los cambios grandes llevan una propuesta en `docs/cambios/` revisada antes de implementar, y todo PR rellena la plantilla `.github/pull_request_template.md` (requisitos afectados, propuesta, `docs/spec` actualizada, verificación). Véase el apartado 10.4.

## 10. Requisitos, trazabilidad y propuestas de cambio

Convención adoptada en [`docs/decisiones/0007-convencion-de-trabajo.md`](../decisiones/0007-convencion-de-trabajo.md). Todo lo de este apartado lo comprueba `pnpm spec:check` (`scripts/check-spec.ts`), que forma parte de `pnpm check`; el script se prueba a sí mismo con `scripts/spec-fixtures`.

### 10.1 Identificadores

- `RF-<MOD>-nn` (funcional) o `RNF-<MOD>-nn` (no funcional): `<MOD>` son tres mayúsculas, las mismas en todo un documento de `docs/spec` y distintas de las de los demás (`NUC`, `GAS`, `LIS`, `MAS`, `VEH`, `MAN`); `nn` son dos o tres cifras.
- Una letra minúscula pegada al número identifica **otro requisito**, intercalado después de numerar (`RF-VEH-07b`). No es un criterio de aceptación.
- Un **criterio** se cita con el requisito y, aparte, su letra o su número: `RF-VEH-08 (d)`, `RF-GAS-21 CA2`. Nunca con la letra del criterio pegada al número.
- Los identificadores no se renumeran ni se reutilizan. Un requisito que desaparece se **retira** tachando su identificador donde se define (`| ~~RF-<MOD>-nn~~ | Retirado: lo sustituye … |`): sigue pudiendo citarse en la documentación, deja de contar en el informe y una prueba que lo cite falla.
- El patrón genérico (`RF-<MOD>-nn`, `RF-GAS-nn`) y el prefijo solo (`RF-LIS`) no son citas. Cualquier otra cosa que empiece por `RF` o `RNF` y un guion y no tenga la forma anterior se rechaza como identificador mal formado.

### 10.2 Formatos de definición admitidos en `docs/spec`

Un requisito se define **una sola vez**, en uno de estos tres formatos. No se añaden formatos nuevos sin ampliar antes `scripts/check-spec.ts` y sus casos de prueba.

| Formato | Forma | Prioridad | Lo usan |
|---|---|---|---|
| **Tabla** | Fila de una tabla cuya cabecera empieza por `\| ID \| Requisito \|`. La primera celda empieza por el identificador (puede seguirle un título en negrita) | La celda de la columna `Prioridad` o `Prio.`. Si la tabla no tiene esa columna, el título del apartado debe decir «Futuro» o «más adelante». Los `RNF` no llevan prioridad | Núcleo, Mascotas, Vehículos, Mantenimiento; los apartados «Futuro» de Listas |
| **Negrita** | Línea que empieza por `**RF-<MOD>-nn · Título`, seguida de `· prioridad**` o de `** — prioridad — …`; los criterios van debajo, en viñetas `- CA1: …` | El primer `MVP`, `v1` o `futuro` tras el título | Gastos, Listas |
| **Viñeta** | `- RF-<MOD>-nn Texto`, solo bajo un epígrafe que diga «Futuro» | Siempre `futuro` | El apartado «Futuro» de Gastos |

- Las tablas con otra cabecera (casos de uso, rutas de la API, trabajos) no definen requisitos, aunque los citen.
- Una viñeta que **cita** un requisito no empieza por su identificador.
- Prioridades: `MVP`, `v1` y `futuro`. Si la celda nombra varias («MVP en el servidor; v1 en la aplicación»), cuenta la primera.

### 10.3 Citas y trazabilidad con las pruebas

- **Toda cita debe existir**: en el código, en las pruebas, en `docs/` (incluidas las propuestas), en los `README.md`, en `.agents/skills` y en `.github`. En Markdown se entienden además las listas y los rangos abreviados (`RF-VEH-08, 09 y 39`; `RF-NUC-152 a RF-NUC-158`); en el código y en las pruebas, solo identificadores completos.
- **Las pruebas citan en su título el requisito que cubren.** El título del `it`/`test`, o el de un `describe` que lo contiene, lleva el identificador completo seguido de dos puntos; varios, separados por comas:

  ```ts
  describe("RF-GAS-16: céntimo sobrante determinista", () => {
    it("lo asigna por orden ascendente de memberId", () => {});
  });
  it("RF-GAS-11, RF-GAS-16: reparte 10,00 € entre tres", () => {});
  it("RF-VEH-08 (a): tolera 2 céntimos entre cantidad × precio y total", () => {});
  ```

  Vale igual para Vitest, Jest y Playwright (`test`, `test.describe`).
- Una prueba cita un requisito **solo si comprueba un criterio de aceptación suyo**. La prueba de una utilidad que el requisito usa de pasada no lo cita.
- No cuentan: un comentario, `it.skip`, `it.todo`, `test.fixme`, ni lo que cuelga de un `describe.skip`.
- **El estado «implementado» se deriva únicamente de estas pruebas.** No hay lista de estado, ni columna en las tablas, ni se anota en las propuestas. `pnpm spec:check` imprime, por módulo y por prioridad, cuántos requisitos tienen al menos una prueba que los cita.
- Límites que hay que conocer: el informe dice «tiene al menos una prueba», no «están cubiertos todos sus criterios»; el script no mira el contenido de la prueba; y no detecta que el código cambie de comportamiento sin que se edite el requisito. Eso último lo cubren la regla «`docs/spec` en el mismo cambio» y la revisión del PR.

### 10.4 Propuestas de cambio y pull requests

- Un cambio lleva propuesta en `docs/cambios/<AAAA-MM-DD>-<slug>.md` si toca el contrato de la API o el esquema de la base de datos, afecta a más de un cliente (web y aplicación) o modifica requisitos. Forma, estados (`propuesto`, `aplicado`) y flujo: [`docs/cambios/README.md`](../cambios/README.md).
- Lo normativo es siempre `docs/spec`: la propuesta cita requisitos, no los define, y una vez aplicada es historia.
- No se lanzan a la vez dos worktrees que editen el mismo documento de `docs/spec`.
- Todo PR rellena `.github/pull_request_template.md`.
- Los procedimientos paso a paso (implementar un requisito, añadir o ampliar un módulo, cambiar el contrato) son skills en `.agents/skills/`.
