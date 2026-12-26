# 02 · Arquitectura modular

> Prescriptivo (revisión 3: servidor Hono + web Vite + aplicación Expo). fogarr es un **monolito modular en el servidor** (un proceso, una base de datos) con **dos interfaces** (una web SPA y una aplicación para Android e iOS), dividido en un **núcleo** (`core`) y **módulos** de negocio con límites verificados automáticamente. Un módulo no es una carpeta: es una **rebanada vertical repartida en cuatro sitios** (paquete compartido, servidor, web y aplicación móvil). Las decisiones sobre clientes, API, sincronización y push están en `05-clientes-y-api.md`; la pila y las versiones, en `01-stack.md`.

## 1. Vocabulario

| Término | Significado |
|---|---|
| **Núcleo** (`core`) | Código transversal: hogares, miembros, permisos, dispositivos, adjuntos, contactos, documentos, recordatorios, turnos, propuestas a listas, notificaciones, calendario, actividad, costes, eventos, trabajos, tiempo real, sincronización. Siempre activo |
| **Módulo** | Unidad de negocio activable por hogar. Identificadores fijados: `expenses`, `lists`, `pets`, `vehicles`, `maintenance` |
| **Hogar** (`household`) | Inquilino. Toda fila de datos de negocio pertenece a exactamente un hogar |
| **Miembro** (`member`) | Pertenencia de una persona a un hogar. Los módulos referencian **siempre `memberId`**, nunca `userId` |
| **Referencia de entidad** (`EntityRef`) | Trío `{ moduleId, entityType, entityId }` con el que el núcleo apunta a datos de un módulo sin clave ajena ni importación |
| **Servidor** | `apps/server`: proceso Node con Hono (API + trabajador + MCP + CLI). No contiene interfaz; sirve los estáticos de la web |
| **Web** | `apps/web`: SPA React + Vite. Se compila a ficheros estáticos que el servidor sirve desde la misma imagen |
| **Aplicación** | `apps/mobile`: Android e iOS, un solo código (Expo / React Native) |
| **Paquete compartido** | Código TypeScript sin dependencia de plataforma que importan el servidor, la web y la aplicación |
| **Contrato** | Definición tipada de la API (`@fogarr/api`), compuesta por la parte del núcleo y la de cada módulo |
| **Descriptor** | La parte **compartida** del contrato de un módulo: solo datos (identidad, navegación, permisos, entidades, eventos, nivel sin conexión) |

```ts
// packages/core/src/kernel/entity-ref.ts
export type ModuleId = "expenses" | "lists" | "pets" | "vehicles" | "maintenance";
export type OwnerId = "core" | ModuleId;
export interface EntityRef {
  moduleId: OwnerId;      // p. ej. "vehicles"
  entityType: string;     // camelCase singular declarado en el descriptor, p. ej. "vehicle"
  entityId: string;
}
```

En base de datos una `EntityRef` son siempre tres columnas: `refModule`, `refType`, `refId` (o con prefijo: `sourceModule`, `sourceType`, `sourceId`), con índice compuesto `(householdId, refModule, refType, refId)`.

## 2. Estructura del monorepo (exacta)

Gestor: **pnpm 12** con workspaces y catálogo de versiones. Sin Turborepo ni Nx. Los paquetes compartidos se consumen como **código fuente TypeScript** (sin paso de compilación).

```yaml
# pnpm-workspace.yaml
packages:
  - "apps/*"
  - "packages/*"
  - "packages/modules/*"
nodeLinker: hoisted
catalog:
  # versiones exactas de 01-stack.md; los package.json usan "catalog:"
```

| Workspace | Nombre de paquete | Qué es |
|---|---|---|
| `apps/server` | `@fogarr/server` | Hono sobre Node: API, autenticación, trabajador, MCP, CLI, acceso a datos (Kysely) y migraciones SQL. **Sin React ni JSX** |
| `apps/web` | `@fogarr/web` | SPA React + Vite + Tailwind: la interfaz de navegador |
| `apps/mobile` | `@fogarr/mobile` | Expo / React Native: aplicación de Android e iOS |
| `packages/core` | `@fogarr/core` | Núcleo compartido: tipos, utilidades puras, contrato del núcleo, *hooks* del núcleo, textos, *tokens* de diseño |
| `packages/api` | `@fogarr/api` | Composición: contrato completo, lista de descriptores, cliente tipado, revisión de la API, OpenAPI |
| `packages/modules/<id>` | `@fogarr/module-<id>` | Parte compartida de cada módulo: descriptor, dominio, contrato, *hooks*, textos |

```
fogarr/
├── package.json                    # scripts raíz, packageManager, engines
├── pnpm-workspace.yaml
├── tsconfig.base.json              # strict; lo extienden todos los workspaces
├── .dependency-cruiser.cjs         # límites de este documento (apartado 4)
├── .oxlintrc.json
├── .env.example
├── docker/
│   ├── Dockerfile                  # contexto = raíz; compila @fogarr/server y @fogarr/web (01-stack.md, apartado 6)
│   ├── entrypoint.sh               # espera a la BD → copia previa → fogarr migrate → seed → servidor
│   └── healthcheck.js
├── docker-compose.yml              # app + db, para quien instala
├── docker-compose.dev.yml          # solo db (+ mailpit) para desarrollo
├── docs/
│   ├── arquitectura/               # estos documentos
│   ├── spec/                       # especificaciones: 00 visión, 01 núcleo, 02–06 módulos, 07 migración
│   ├── decisiones/
│   ├── killbill/                   # comportamiento de la aplicación de origen
│   └── instalacion/
├── scripts/                        # verificaciones del repositorio: check-api-compat.ts, check-i18n.ts, generate-openapi.ts
│
├── packages/
│   ├── core/
│   │   ├── package.json
│   │   └── src/
│   │       ├── kernel/             # EntityRef, ModuleDescriptor, roles, permisos, errores, política de hogares, tipos de contacto (puro)
│   │       ├── lib/                # utilidades puras: money.ts, dates.ts, ids.ts, text.ts y, por construir, rotation.ts (+ tests)
│   │       ├── contract/           # base.ts, errors.ts, pagination.ts y las rutas del núcleo (reexporta `openEnum` de lib/open-enum.ts)
│   │       ├── client/             # ApiProvider, useApiSlice, useServerSupports y hooks del núcleo (sin interfaz)
│   │       ├── i18n/               # locales.ts + messages/{es,gl,en}.json (espacios `core`, `common`, `errors`)
│   │       ├── tokens/             # tokens de diseño: colores, espaciado, tipografía, radios
│   │       └── testing/            # factorías puras para tests de dominio
│   ├── api/
│   │   ├── package.json
│   │   ├── openapi.json            # generado y versionado
│   │   ├── CHANGES.md              # cambios del contrato por revisión
│   │   ├── snapshots/              # v1-r<N>.json, una instantánea por versión publicada
│   │   └── src/
│   │       ├── contract.ts         # ÚNICO sitio que compone los contratos de núcleo y módulos
│   │       ├── descriptors.ts      # ÚNICO sitio que lista los descriptores
│   │       ├── client.ts           # createApiClient(), createApiQueryUtils()
│   │       └── revision.ts         # API_REVISION, MIN_SERVER_REVISION, MIN_CLIENT_REVISION
│   └── modules/
│       └── <moduleId>/             # expenses, lists, pets, vehicles, maintenance
│           ├── package.json
│           └── src/
│               ├── descriptor.ts   # ModuleDescriptor (solo datos)
│               ├── domain/         # lógica pura + esquemas zod (types.ts) + tests
│               ├── contract/       # index.ts: rutas REST del módulo (oRPC contract)
│               ├── client/         # consultas, mutaciones y lógica de formularios (hooks sin interfaz)
│               └── i18n/           # es.json, gl.json, en.json
│
└── apps/
    ├── server/
    │   ├── package.json
    │   ├── build.mjs               # esbuild: src/main.ts y scripts/cli.ts → dist/main.js y dist/cli.js
    │   ├── migrations/             # SQL plano, una carpeta por propietario: core/, expenses/, lists/, ...
    │   │   └── <ownerId>/          # NNNN_<descripcion_snake>.sql (04-convenciones.md, apartado 5)
    │   ├── scripts/
    │   │   ├── cli.ts              # CLI `fogarr` (segunda entrada del empaquetado)
    │   │   ├── migrate/            # migrador propio (`fogarr migrate`): lectura de ficheros y ejecutor sobre `pg`
    │   │   ├── seed.ts             # llama al `seed` de cada manifiesto de servidor (orden `fogarr seed`)
    │   │   ├── db-types.ts         # `pnpm db:types`: regenera src/core/db/schema.ts con kysely-codegen
    │   │   ├── startup/            # db-wait, pre-migrate y post-migrate del arranque
    │   │   └── import-killbill/
    │   └── src/
    │       ├── main.ts             # entrada del proceso: entorno → bootstrap → HTTP → trabajador → señales
    │       ├── app.ts              # createApp(): ÚNICO sitio que monta rutas y middlewares de Hono (apartado 2.1)
    │       ├── bootstrap.ts        # bootstrap(registry): routers, eventos, trabajos, proveedores, MCP. No importa `hono`
    │       ├── core/
    │       │   ├── kernel/         # contexto, contrato de módulo de servidor, registro, logger
    │       │   ├── config/         # env.ts (zod), flags
    │       │   ├── db/             # Kysely: schema.ts (tipos generados), root.ts (sin acotar), tenantDb() y su plugin,
    │       │   │                   # tables.ts (clasificación de tablas), paginación por cursor, agregados
    │       │   ├── auth/           # Better Auth, sesiones, invitados, resolveActor() (claves de API: api-keys/)
    │       │   ├── devices/        # emparejamiento y credenciales de dispositivo
    │       │   ├── households/     # hogar, miembros, invitaciones, activación de módulos
    │       │   ├── permissions/
    │       │   ├── http/           # implementación del contrato (oRPC): guardas, CSRF, límite de peticiones, idempotencia,
    │       │   │                   # errores; cabeceras de seguridad; estáticos de la web
    │       │   ├── events/         # bus de eventos
    │       │   ├── jobs/           # pg-boss
    │       │   ├── realtime/       # SSE + LISTEN/NOTIFY
    │       │   ├── sync/           # revisión por hogar y registro de cambios
    │       │   ├── attachments/
    │       │   ├── contacts/       # agenda de contactos (RF-NUC-165)
    │       │   ├── documents/      # archivador (RF-NUC-76)
    │       │   ├── reminders/
    │       │   ├── rotations/      # turnos (RF-NUC-168; por construir)
    │       │   ├── list-proposals/ # propuestas a listas y puerto listTarget (RF-NUC-170)
    │       │   ├── notifications/  # incluye push/ (PushProvider)
    │       │   ├── calendar/
    │       │   ├── activity/
    │       │   ├── costs/          # enlace «gasto asociado»
    │       │   ├── search/         # búsqueda global (agregación por proveedores)
    │       │   ├── mcp/            # servidor MCP y registro de herramientas
    │       │   ├── i18n/           # traductor del servidor (use-intl/core) sobre los mensajes de los paquetes
    │       │   └── testing/        # factorías con BD, expectTenantIsolation(), cliente de pruebas en memoria, createRecordingDb()
    │       └── modules/
    │           ├── registry.ts     # ÚNICO sitio que importa los manifiestos de servidor
    │           └── <moduleId>/
    │               ├── manifest.ts # ServerModuleManifest
    │               ├── server/     # servicios, repositorios, manejadores de eventos, trabajos, proveedores
    │               ├── api/        # router.ts: implementación del contrato del módulo
    │               ├── mcp/        # herramientas MCP del módulo
    │               └── seed.ts     # datos iniciales (opcional)
    │
    ├── web/
    │   ├── package.json
    │   ├── index.html              # única página HTML; sin scripts en línea
    │   ├── vite.config.ts          # plugins (router, React, Tailwind) y proxy de desarrollo /api → servidor
    │   ├── playwright.config.ts
    │   ├── e2e/                    # Playwright, una carpeta por módulo
    │   ├── public/                 # iconos y theme.js (tema antes del primer pintado). Nunca subidas
    │   └── src/
    │       ├── main.tsx            # crea QueryClient, cliente de API y enrutador; monta los proveedores
    │       ├── router.ts           # createRouter() y tipo del contexto de rutas
    │       ├── routeTree.gen.ts    # generado por @tanstack/router-plugin: no se edita, SÍ se versiona (04-convenciones.md, apartado 3)
    │       ├── styles.css          # Tailwind + tokens compartidos como variables CSS
    │       ├── routes/             # TanStack Router por ficheros. SOLO enrutado: ficheros finos
    │       │   ├── __root.tsx      # carcasa mínima, errores y «no encontrado»
    │       │   ├── _public/        # login, register, setup, i/$token
    │       │   └── _app/
    │       │       ├── route.tsx   # exige sesión (beforeLoad); si no la hay, redirige a /login
    │       │       ├── pair.tsx    # consentimiento de emparejamiento de la aplicación
    │       │       ├── households/ # selector y alta de hogares
    │       │       ├── account/    # perfil, sesiones, dispositivos, notificaciones del usuario
    │       │       ├── admin/      # administración de la instancia
    │       │       └── h/$householdId/
    │       │           ├── route.tsx       # carga el hogar (módulos y permisos) y pinta la navegación
    │       │           ├── index.tsx       # panel del hogar (widgets de los módulos activos)
    │       │           ├── calendar/  activity/  notifications/  contacts/  documents/  settings/
    │       │           ├── expenses/       # route.tsx = guarda de módulo; páginas en ficheros finos
    │       │           └── lists/  pets/  vehicles/  maintenance/
    │       ├── core/
    │       │   ├── api.ts          # cliente tipado: baseUrl "/api/v1", cookie de sesión del mismo origen
    │       │   ├── auth/           # cliente de Better Auth (better-auth/react) y guardas de ruta
    │       │   ├── i18n/           # use-intl + carga bajo demanda de los mensajes de los paquetes
    │       │   ├── household/      # contexto de hogar, navegación, panel, requireModule()
    │       │   ├── realtime/       # transporte EventSource para useLiveTopic
    │       │   ├── attachments/    # captura, reescalado en canvas y subida
    │       │   └── components/     # componentes web del núcleo (CostField, AttachmentGallery, ContactPicker, DocumentList, ...)
    │       ├── modules/
    │       │   ├── registry.ts     # ÚNICO sitio que importa los manifiestos de la web
    │       │   └── <moduleId>/
    │       │       ├── manifest.ts # WebModuleManifest
    │       │       ├── pages/      # una página por fichero (`*-page.tsx`)
    │       │       ├── components/
    │       │       └── widgets/    # widgets del panel
    │       ├── ui/                 # sistema de diseño web (Button, Dialog, MoneyInput, DataTable, ...) sobre Radix y Tailwind
    │       └── testing/
    │
    └── mobile/
        ├── package.json
        ├── app.config.ts           # identificador, esquema fogarr://, permisos, plugins
        ├── eas.json                # perfiles development, preview, production
        ├── metro.config.js         # resolución del monorepo
        ├── babel.config.js
        ├── assets/                 # icono, pantalla de arranque
        ├── plugins/                # config plugins propios (seguridad de red)
        └── src/
            ├── app/                # expo-router. SOLO enrutado: ficheros finos que reexportan
            │   ├── _layout.tsx     # proveedores: API, consultas, i18n, tema
            │   ├── index.tsx       # redirige según el estado (sin servidor / emparejado)
            │   ├── +not-found.tsx  # pantalla «Abrir en la web»
            │   ├── +native-intent.tsx # enlaces fogarr://pair: al emparejamiento, sin pasar por la navegación
            │   ├── (connect)/      # server, scan, pair (destino de fogarr://pair), incompatible
            │   └── (app)/
            │       ├── _layout.tsx # exige dispositivo emparejado
            │       ├── households/ # selector de hogares
            │       ├── account/    # dispositivo, idioma, desvincular
            │       ├── pending.tsx # cola de escrituras («Pendientes»)
            │       └── h/[householdId]/
            │           ├── _layout.tsx     # pila: las pestañas y, encima, lo que no es pestaña
            │           ├── notifications.tsx  calendar/  activity/  contacts/  documents/   # pantallas de pila (sin pestaña)
            │           └── (tabs)/
            │               ├── _layout.tsx # pestañas generadas desde descriptores + registro
            │               ├── index.tsx   # panel del hogar
            │               └── expenses/  lists/  pets/  vehicles/  maintenance/
            ├── core/
            │   ├── api/            # cliente tipado con credencial de dispositivo y X-Fogarr-Client
            │   ├── auth/           # conexión, emparejamiento (PKCE, QR), almacén seguro, credencial y renovación
            │   ├── compat/         # negociación de versiones con /api/v1/meta
            │   ├── db/             # expo-sqlite: apertura, capa SQL tipada, migraciones locales versionadas, kv
            │   ├── outbox/         # cola de escrituras
            │   ├── sync/           # sincronización incremental y réplicas
            │   ├── push/           # permiso, token y recepción de notificaciones
            │   ├── attachments/    # cámara, selección, preparación y subida de imágenes
            │   ├── i18n/           # use-intl + mensajes de los paquetes
            │   ├── household/      # contexto de hogar, navegación, panel
            │   └── components/     # componentes nativos del núcleo (CostField, AttachmentGallery, ContactPicker, DocumentList, ...)
            ├── modules/
            │   ├── registry.ts     # ÚNICO sitio que importa los manifiestos de la aplicación
            │   └── <moduleId>/
            │       ├── manifest.ts # MobileModuleManifest
            │       ├── screens/    # una pantalla por fichero (export default)
            │       ├── components/
            │       ├── widgets/    # widgets del panel
            │       └── replica/    # solo módulos de nivel `replica`: tablas locales y aplicación de cambios
            ├── ui/                 # sistema de diseño nativo (Button, Sheet, MoneyInput, ...) sobre los tokens
            └── testing/
```

**Qué se mueve respecto al esqueleto anterior (servidor Next.js)**:

| Antes (`apps/server`, Next.js) | Ahora |
|---|---|
| `src/app/(public)`, `src/app/(app)` (páginas y *layouts*) | `apps/web/src/routes/_public`, `apps/web/src/routes/_app` (ficheros de ruta de TanStack Router) |
| `src/app/api/v1/[[...rest]]/route.ts`, `api/auth/[...all]/route.ts`, `api/health/route.ts`, `api/mcp/route.ts` | Rutas montadas en `apps/server/src/app.ts` (apartado 2.1) |
| `src/modules/<id>/ui/` (`pages/`, `components/`, `widgets.ts`) | `apps/web/src/modules/<id>/` (`pages/`, `components/`, `widgets/`, `manifest.ts`) |
| `src/modules/ui-registry.ts` | `apps/web/src/modules/registry.ts` |
| `src/core/ui/` (carcasa y componentes del núcleo) | `apps/web/src/core/` (`household/`, `components/`, …) |
| `src/ui/` (sistema de diseño) | `apps/web/src/ui/` |
| `src/core/api-client.ts` | `apps/web/src/core/api.ts` |
| `src/core/i18n/` (configuración de next-intl) | Web: `apps/web/src/core/i18n/` (`use-intl`). Servidor: `apps/server/src/core/i18n/` pasa a ser el traductor del servidor (`use-intl/core`) |
| `src/instrumentation.ts` | `apps/server/src/main.ts` |
| `src/proxy.ts` (redirección a `/login`) | Guarda `beforeLoad` de `apps/web/src/routes/_app/route.tsx` |
| `next.config.ts` (cabeceras de seguridad, `transpilePackages`, `standalone`) | Cabeceras en `apps/server/src/core/http/` (`hono/secure-headers`); el resto desaparece |
| `e2e/`, `playwright.config.ts`, `public/`, `src/app/globals.css`, `postcss.config.mjs` | `apps/web/e2e/`, `apps/web/playwright.config.ts`, `apps/web/public/`, `apps/web/src/styles.css`; PostCSS desaparece (`@tailwindcss/vite`) |
| `scripts/start-standalone.mjs`, `next-env.d.ts`, `import "server-only"` | Desaparecen |
| `scripts/cli.ts`, `scripts/import-killbill/`, `src/core/*` (servicios), `src/modules/<id>/{manifest.ts,server,api,mcp,seed.ts}`, `src/modules/registry.ts` | **No se mueven** |

`packages/*` y `apps/mobile` no cambian de sitio.

Alias e importaciones:

- Dentro de cada **aplicación**: `@/*` → `./src/*` (cada una el suyo).
- Dentro de los **paquetes**: solo importaciones relativas. **Prohibido `@/` en `packages/**`** (lo compilan tres herramientas distintas —Vite, esbuild y Metro— y cada una resolvería el alias a su manera).
- Entre workspaces: siempre por nombre de paquete y subruta declarada en `exports`, nunca por ruta relativa que salga del workspace.

Subrutas públicas (campo `exports` de cada `package.json`, apuntando a ficheros `.ts`):

| Paquete | Subrutas |
|---|---|
| `@fogarr/core` | `/kernel`, `/lib/money`, `/lib/dates`, `/lib/ids`, `/lib/text`, `/lib/rotation` (por construir), `/contract`, `/client`, `/i18n`, `/i18n/messages/*.json`, `/tokens`, `/testing` |
| `@fogarr/api` | `/contract`, `/descriptors`, `/client`, `/revision` |
| `@fogarr/module-<id>` | `/descriptor`, `/domain/*`, `/contract`, `/client/*`, `/i18n/*.json` |

Las carpetas de rutas (`apps/web/src/routes` y `apps/mobile/src/app`) no contienen lógica. Ejemplos de fichero fino:

```tsx
// apps/web/src/routes/_app/h/$householdId/vehicles/$vehicleId.tsx
import { createFileRoute } from "@tanstack/react-router";
import { VehicleDetailPage } from "@/modules/vehicles/pages/vehicle-detail-page";

export const Route = createFileRoute("/_app/h/$householdId/vehicles/$vehicleId")({
  component: VehicleDetailPage,
});

// apps/web/src/routes/_app/h/$householdId/vehicles/route.tsx — guarda de módulo
import { createFileRoute } from "@tanstack/react-router";
import { requireModule } from "@/core/household";

export const Route = createFileRoute("/_app/h/$householdId/vehicles")({
  beforeLoad: ({ context }) => requireModule(context.household, "vehicles"),   // lanza notFound() si está inactivo
});

// apps/mobile/src/app/(app)/h/[householdId]/(tabs)/vehicles/[vehicleId]/index.tsx
export { default } from "@/modules/vehicles/screens/vehicle-detail-screen";
```

Reglas de los ficheros de ruta de la web:

- Solo declaran `component`, `beforeLoad` (guardas), `validateSearch` (con un esquema zod del paquete del módulo) y, si procede, un `loader` que **solo precarga** con `context.queryClient.ensureQueryData(...)` las opciones de consulta que ya usa el *hook* compartido. Ninguna regla ni transformación de datos.
- `@tanstack/router-plugin` se configura con `autoCodeSplitting: true`: el componente de cada ruta sale en su propio fragmento, de modo que el código de un módulo solo se descarga al entrar en él.
- Los nombres de fichero siguen la convención del enrutador (`$householdId`, `route.tsx`, `index.tsx`, carpetas `_public` y `_app` sin segmento de URL); es la única excepción al kebab-case.

**Misma jerarquía de rutas en web y aplicación**: `/h/{householdId}/<moduleId>/...`. Un `href` de navegación, de entidad o de notificación vale para los dos clientes. Si la aplicación no tiene la ruta, `+not-found.tsx` ofrece abrirla en la web del servidor.

### 2.1 Composición del servidor HTTP

`apps/server/src/app.ts` exporta `createApp(deps)`, que construye la aplicación Hono. Es el **único** fichero que registra rutas; las pruebas la usan en memoria con `app.request(...)` y `main.ts` la sirve con `serve()` de `@hono/node-server`. El orden de registro es el orden de evaluación:

```ts
// apps/server/src/app.ts
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";

export function createApp({ env, auth, apiHandler, mcp, health, http }: AppDeps) {
  const app = new Hono();

  // 1. Transversales: identificador de petición, registro y cabeceras de seguridad (03, apartado 5.1).
  app.use(requestId());
  app.use(http.logger);
  app.use(secureHeaders(http.securityHeaders));

  // 2. Salud: sin autenticación, sin tocar el contrato.
  app.get("/api/health", health);

  // 3. Better Auth: recibe la Request estándar tal cual.
  app.all("/api/auth/*", (c) => auth.handler(c.req.raw));

  // 4. API REST: el contrato oRPC completo, servido por OpenAPIHandler (adaptador fetch).
  //    Incluye la subida de adjuntos (multipart) y GET /api/v1/openapi.json.
  app.use("/api/v1/*", bodyLimit({ maxSize: env.maxRequestBytes, onError: http.payloadTooLarge }));
  app.use("/api/v1/*", async (c, next) => {
    const { matched, response } = await apiHandler.handle(c.req.raw, {
      prefix: "/api/v1",
      context: { request: c.req.raw, clientIp: http.clientIp(c) },
    });
    if (matched) return c.newResponse(response.body, response);
    await next();
  });

  // 5. MCP: transporte web estándar del SDK.
  app.all("/api/mcp", (c) => mcp.handle(c.req.raw, { clientIp: http.clientIp(c) }));

  // 6. Nada bajo /api cae nunca en la web: 404 con el formato de error de la API.
  app.all("/api/*", http.apiNotFound);

  // 7. Web: estáticos compilados por Vite y respaldo de SPA. La caché se fija con un
  //    middleware DELANTE de `serveStatic`, no con su `onFound`: en @hono/node-server 2.x
  //    `onFound` recibe la respuesta ya creada y sus cabeceras no llegan al cliente.
  if (env.webDir) {
    app.use("/assets/*", http.cacheImmutable, serveStatic({ root: env.webDir, precompressed: true }));
    app.all("/assets/*", (c) => c.notFound());   // un fragmento que ya no existe es 404, nunca la carcasa
    app.use("*", http.cacheNever, serveStatic({ root: env.webDir }));
    app.get("*", serveStatic({ root: env.webDir, path: "index.html" }));
  }
  return app;
}
```

```ts
// apps/server/src/main.ts (esquema)
import { serve } from "@hono/node-server";

const env = loadEnv();                         // zod; si falta algo, el proceso no arranca
const deps = await bootstrap(registry, env);   // routers, eventos, trabajos, proveedores, MCP
const server = serve({ fetch: createApp(deps).fetch, port: env.port, hostname: "0.0.0.0" });
if (env.worker === "inline") await deps.jobs.start();

// Parada ordenada: `createShutdown` de `@/core/kernel` (idempotente: una sola ejecución
// aunque lleguen varias señales).
const shutdown = createShutdown({ server, jobs: deps.jobs, db: deps.db, logger, exit: process.exit });
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void shutdown(signal));
```

**Parada ordenada** (`apps/server/src/core/kernel/shutdown.ts`, con prueba unitaria; `pnpm image:check` comprueba además que el contenedor registra la parada una sola vez y sale con código 0). `serve()` devuelve un `http.Server` de Node, y su `close()` **solo deja de aceptar conexiones nuevas**: no corta las peticiones en curso ni los flujos SSE, que son conexiones abiertas indefinidamente. Por eso el orden es:

1. `server.close()` y `closeIdleConnections()`: no entran peticiones nuevas y se cierran las conexiones ociosas.
2. `@/core/realtime` aborta sus flujos SSE al recibir la señal de parada (los clientes reconectan solos contra la instancia nueva). Como red de seguridad, pasado un plazo (`graceMs`, 10 s) se llama a `server.closeAllConnections()`.
3. Se **espera** a que `close()` termine y solo entonces `jobs.stop()` (pg-boss espera hasta 15 s a los trabajos en curso; pasado el plazo aborta su `signal` y vuelven a la cola) y `db.$disconnect()`.
4. `exit(0)`, o `exit(1)` si algún paso falló. Señales repetidas reciben la misma promesa: los pasos no se ejecutan dos veces.

| Pieza | Cómo se monta |
|---|---|
| **Contrato oRPC** | `implement(contract)` de `@orpc/server` en `@/core/http`; se sirve con `new OpenAPIHandler(router, …)` de `@orpc/openapi/fetch` y `handler.handle(request, { prefix: "/api/v1", context })`. Ningún *middleware* anterior puede leer el cuerpo de la petición (`bodyLimit` no lo consume) |
| **OpenAPI** | `OpenAPIGenerator` de `@orpc/openapi` a partir del contrato: `GET /api/v1/openapi.json` (ruta del contrato) y `packages/api/openapi.json` (versionado, `pnpm api:generate`) |
| **Salud** | `GET /api/health` → `{ status, version, db }`; la usa `docker/healthcheck.js` |
| **Subida de ficheros** | Ruta del contrato (`POST /api/v1/households/{householdId}/attachments`, `multipart/form-data`). `bodyLimit` corta por tamaño antes de procesar (`FOGARR_MAX_UPLOAD_MB` más un margen para el resto de campos); el servicio de adjuntos valida y normaliza (`03-tenancy-y-seguridad.md`, apartado 7) |
| **Autenticación** | `auth.handler(c.req.raw)` bajo `/api/auth/*`; el resto de rutas resuelven el actor en `@/core/http` (`resolveActor`) |
| **Tiempo real** | Flujo SSE del núcleo bajo `/api/v1`: es una **ruta del contrato** (`realtime.stream`) cuyo manejador devuelve un iterador de eventos de oRPC (`eventIterator`), que `OpenAPIHandler` emite como `text/event-stream`. No hay ruta de Hono propia ni `hono/streaming` (apartado 6.11). Cada flujo termina con la señal de cancelación de su petición o al parar el proceso: `server.close()` por sí solo **no** los cierra (véase «Parada ordenada») |
| **MCP** | `WebStandardStreamableHTTPServerTransport` del SDK, sin estado de sesión, en `@/core/mcp` |
| **Estáticos de la web** | `serveStatic` de `@hono/node-server/serve-static` sobre `env.webDir` (`/app/public` en la imagen; vacío en desarrollo, donde la web la sirve Vite). `/assets/*` (nombres con *hash*) → `Cache-Control: public, max-age=31536000, immutable` y variantes precomprimidas `.br`/`.gz`; el resto de ficheros → `Cache-Control: no-cache`. La cabecera la pone un *middleware* colocado delante de `serveStatic` (su opción `onFound` no sirve para esto en `@hono/node-server` 2.x). Los mapas de fuente no se generan ni se sirven (`01-stack.md`, apartado 6) |
| **Respaldo de SPA** | Cualquier `GET` que no sea `/api/*`, ni `/assets/*`, ni un fichero existente devuelve `index.html` con `Cache-Control: no-cache`. **`/assets/*` que no existe devuelve 404**, nunca la carcasa: tras actualizar la imagen, una pestaña abierta con la versión anterior pide un fragmento con *hash* antiguo y debe recibir un error claro (la web recarga la página al fallar la carga de un fragmento), no HTML con 200. El servidor **no** comprueba sesión para servirlo: la carcasa no contiene datos; la protección está en la API |
| **Cabeceras de seguridad** | `secureHeaders` de `hono/secure-headers` con la política de `03-tenancy-y-seguridad.md`, apartado 5.1, aplicada a **todas** las respuestas (API y estáticos) |
| **Compresión de la API** | No se hace en el proceso: es tarea del proxy inverso. Solo los estáticos van precomprimidos |

`apps/server/src/core/http` es el único código, junto con `app.ts` y `main.ts`, que importa `hono`. Los servicios, los routers de módulo y MCP no conocen el marco HTTP.

## 3. Contrato de un módulo

Un módulo se define en **cuatro sitios**: el **paquete compartido** (`packages/modules/<id>`, con tres entradas: descriptor, contrato de API y dominio/*hooks*/textos), el **servidor**, la **web** y la **aplicación**. Las especificaciones usan siempre esta misma enumeración. Ninguno ejecuta nada al importarse: son datos y referencias perezosas.

| Sitio y parte | Fichero | Contiene | Lo importan |
|---|---|---|---|
| **1. Paquete compartido** · descriptor | `packages/modules/<id>/src/descriptor.ts` | Identidad, navegación, permisos, entidades, eventos emitidos, widgets declarados, ajustes, nivel sin conexión | Servidor, web y aplicación |
| **1. Paquete compartido** · contrato de API | `packages/modules/<id>/src/contract/index.ts` | Rutas REST con esquemas de entrada y salida | Servidor (lo implementa), web y aplicación (lo consumen) |
| **1. Paquete compartido** · dominio, *hooks* y textos | `packages/modules/<id>/src/{domain,client,i18n}` | Reglas puras y esquemas zod; consultas, mutaciones y lógica de formularios sin interfaz; mensajes | `domain`: los tres. `client` e `i18n`: web y aplicación (el servidor usa `i18n` para los textos que compone) |
| **2. Servidor** · manifiesto | `apps/server/src/modules/<id>/manifest.ts` | Tablas propias, implementación de la API, resolutores, suscripciones a eventos, trabajos, proveedores, datos iniciales | Solo el servidor |
| **3. Web** · manifiesto | `apps/web/src/modules/<id>/manifest.ts` (+ `pages/`, `components/`, `widgets/` y los ficheros de ruta) | Widgets del panel y cargadores de mensajes; las páginas se montan por ficheros de ruta | Solo la web |
| **4. Aplicación** · manifiesto | `apps/mobile/src/modules/<id>/manifest.ts` (+ `screens/`, `components/`, `widgets/`) | Widgets nativos y, si procede, la réplica local | Solo la aplicación |

### 3.1 Descriptor (compartido)

```ts
// packages/core/src/kernel/module.ts
export interface ModuleDescriptor {
  id: ModuleId;                         // = nombre de carpeta = prefijo de tabla = segmento de URL
  nameKey: string;                      // clave i18n, p. ej. "vehicles.module.name"
  descriptionKey: string;
  icon: string;                         // nombre de icono lucide, p. ej. "Car"
  version: number;                      // entero; sube al cambiar el contrato público del módulo
  defaultEnabled: Partial<Record<HouseholdType, boolean>>;  // activación por defecto al crear un hogar
  allowedHouseholdTypes: HouseholdType[];                   // tipos de hogar en los que puede activarse (aunque nazca desactivado)

  routes: {
    basePath: `/${ModuleId}`;           // páginas y pantallas en /h/[householdId]<basePath>
    apiBasePath: `/${ModuleId}`;        // API en /api/v1/households/{householdId}<apiBasePath>
  };
  navigation: NavEntry[];
  permissions: PermissionDef[];
  entities: EntityDef[];
  events: EventDef[];                   // eventos que emite: nombre + esquema zod del payload + audit
  documentKinds?: DocumentKindDef[];    // tipos de documento propios, además de los del núcleo (apartado 6.13)
  dashboard?: DashboardWidgetDef[];     // widgets que aporta al panel (solo la declaración)
  quickActions?: QuickActionDef[];      // acciones del botón «+» del hogar: pocas, y solo datos (RF-NUC-66)
  settings?: {                          // ajustes del módulo por hogar (RF-NUC-59)
    schema: ZodType; defaults: unknown;
    href: string;                       // su página, dentro del módulo: "/vehicles/settings"
    permission: string;                 // permiso del módulo para cambiarlos
  };
  offline: {
    level: "cache" | "queue" | "replica";                   // 05-clientes-y-api.md, apartado 6
    scope?: string;                     // ámbito de sincronización si level = "replica" (= id del módulo)
  };
}

export interface NavEntry {
  id: string;                           // "vehicles.list"
  labelKey: string;
  icon: string;
  href: string;                         // relativo a /h/[householdId], p. ej. "/vehicles"
  placement: "primary" | "secondary";   // primary = barra inferior en móvil y pestaña en la aplicación (máx. 1 por módulo)
  order: number;                        // expenses 10, lists 20, pets 30, vehicles 40, maintenance 50
  permission?: string;                  // se oculta si el miembro no lo tiene
  clients?: Array<"web" | "app">;       // por defecto, los dos
}

export interface PermissionDef {
  key: string;                          // "<moduleId>.<recurso>.<acción>", p. ej. "vehicles.vehicle.update"
  labelKey: string;
  minRole: "OWNER" | "ADMIN" | "MEMBER" | "LIMITED" | "GUEST";  // rol mínimo por defecto
  ownOnly?: boolean;                    // si true, por debajo de ADMIN solo aplica a recursos creados por el propio miembro
}

export interface EntityDef {
  type: string;                         // "vehicle"
  labelKey: string;
  icon: string;
  attachable: boolean;                  // admite adjuntos
  memberScoped?: true;                  // no la ve todo el hogar: sus adjuntos, entidad a entidad; sin documentos
  remindable: boolean;                  // admite recordatorios
  costable: boolean;                    // puede originar costes («gasto asociado»)
  readPermission?: string;              // permiso del módulo para ver la entidad, sus adjuntos (archivador y descarga) y sus recordatorios (6.13);
                                        // sin él, basta el acceso de lectura al módulo
  reminderForms?: readonly { kind: string; permission: string; href: (entityId: string) => string }[]; // recordatorios que solo cierra un registro (6.4)
  href: (entityId: string) => string;   // ruta relativa a /h/[householdId], p. ej. `/vehicles/${id}`.
                                        // Entidad hija sin ruta componible solo con su id: `/<moduleId>/go/<type>/${id}`
                                        // (convención única de redirección; véase «Entidades» en 6.11)
}

export interface DocumentKindDef {
  key: string;                          // "<moduleId>.<clave>", p. ej. "vehicles.registration"
  labelKey: string;
  permission?: string;                  // permiso del módulo que hace falta, además del acceso, para ver estos documentos
}

export interface QuickActionDef {
  id: string;                           // "vehicles.newRefuel"
  labelKey: string;
  icon: string;
  href: string;                         // relativo a /h/[householdId]; admite parámetros ("/expenses/new?scan=1")
  order: number;
  permission: string;                   // el de lo que se va a hacer
  clients?: Array<"web" | "app">;
  statuses?: readonly HouseholdStatus[]; // por defecto, ACTIVE y SETTLING; nunca ARCHIVED
  feature?: "ocr";                      // solo si la instancia lo ofrece (meta.features)
}

export interface DashboardWidgetDef {
  id: string;                           // "vehicles.upcoming"
  order: number;
  size: "small" | "wide";
  permission?: string;
  clients?: Array<"web" | "app">;
}
```

Ejemplo mínimo:

```ts
// packages/modules/vehicles/src/descriptor.ts
import { z } from "zod";
import type { ModuleDescriptor } from "@fogarr/core/kernel";

export const vehiclesDescriptor: ModuleDescriptor = {
  id: "vehicles",
  nameKey: "vehicles.module.name",
  descriptionKey: "vehicles.module.description",
  icon: "Car",
  version: 1,
  defaultEnabled: { HOME: true },
  allowedHouseholdTypes: ["HOME"],
  routes: { basePath: "/vehicles", apiBasePath: "/vehicles" },
  navigation: [
    { id: "vehicles.list", labelKey: "vehicles.nav.list", icon: "Car", href: "/vehicles", placement: "primary", order: 40 },
  ],
  permissions: [
    { key: "vehicles.vehicle.read", labelKey: "vehicles.perm.read", minRole: "LIMITED" },
    { key: "vehicles.vehicle.create", labelKey: "vehicles.perm.create", minRole: "MEMBER" },
    { key: "vehicles.vehicle.update", labelKey: "vehicles.perm.update", minRole: "MEMBER" },
    { key: "vehicles.vehicle.delete", labelKey: "vehicles.perm.delete", minRole: "ADMIN" },
  ],
  entities: [
    { type: "vehicle", labelKey: "vehicles.entity.vehicle", icon: "Car", attachable: true, remindable: true, costable: true,
      href: (id) => `/vehicles/${id}` },
  ],
  events: [{ name: "vehicles.vehicle.created", schema: z.object({ vehicleId: z.string() }), audit: true }],
  dashboard: [{ id: "vehicles.upcoming", order: 40, size: "small" }],
  offline: { level: "cache" },
};
```

### 3.2 Contrato de API (compartido)

`packages/modules/<id>/src/contract/index.ts` exporta `<id>Contract`: un objeto de procedimientos oRPC con ruta REST, esquemas zod de entrada y salida y metadatos (`module`, `permission`, `since`, `offline`). Forma, reglas y ejemplo en `05-clientes-y-api.md`, apartado 2.2. Los esquemas zod viven en `domain/types.ts` del mismo paquete y el contrato los importa.

### 3.3 Manifiesto de servidor

```ts
// apps/server/src/core/kernel/module.ts
export interface ServerModuleManifest {
  descriptor: ModuleDescriptor;
  tables: WritableTable[];              // tablas propiedad del módulo (`<id>_*`), todas de hogar o catálogos
  router: () => Promise<ModuleRouter>;  // implementación del contrato del módulo (api/router.ts)
  resolvers: Record<string, () => Promise<EntityResolver>>;   // uno por cada entities[].type:
                                        // (ctx, ids[]) → { id, title, subtitle?, icon, href? }[]
                                        // href opcional: ruta canónica cuando depende del padre (p. ej. un repostaje
                                        // dentro de su vehículo); si falta, se usa EntityDef.href del descriptor
  consumes?: EventSubscription[];       // nombre de evento + manejador perezoso `(delivery: EventDelivery) => Promise<void>` + mode?
  jobs?: JobDef[];                      // trabajos pg-boss (con cron opcional)
  providers?: {                         // extensiones que el núcleo agrega
    calendar?: () => Promise<CalendarProvider>;
    search?: () => Promise<SearchProvider>;
    costs?: () => Promise<CostProvider>;          // solo `expenses`
    costTargets?: () => Promise<CostTargetProvider>;      // si alguna entidad declara costAllocationPermission (apartado 6.8)
    costCopies?: () => Promise<CostCopies>;       // si guarda el importe de sus costes: una por entidad costable (apartado 6.8, regla 10)
    mcp?: () => Promise<readonly McpTool[]>;      // herramientas MCP, declaradas con defineMcpTool
    mcpResources?: () => Promise<readonly McpResource[]>;   // recursos de solo lectura, con defineMcpResource
    mcpPrompts?: () => Promise<readonly McpPrompt[]>;       // plantillas, con defineMcpPrompt
    export?: () => Promise<HouseholdExporter>;    // exportación del hogar (obligatorio; `tableExporter` de `@/core/export`)
    sync?: () => Promise<SyncProvider>;           // solo módulos con offline.level = "replica"
    visibility?: () => Promise<VisibilityProvider>;       // solo módulos con entidades que no ve todo el hogar (apartado 6.7)
    contactUsage?: () => Promise<ContactUsageProvider>;   // si el módulo enlaza contactos (apartado 6.12)
    listTarget?: () => Promise<ListTargetProvider>;       // solo `lists` (apartado 6.15)
  };
  seed?: () => Promise<SeedFn>;                   // datos de sistema (categorías, catálogos)
  lifecycle?: {
    onEnable?: () => Promise<(ctx: HouseholdContext) => Promise<void>>;
    onDisable?: () => Promise<(ctx: HouseholdContext) => Promise<void>>;
  };
}
```

```ts
// apps/server/src/modules/vehicles/manifest.ts
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: vehiclesDescriptor,
  tables: ["vehicles_vehicle", "vehicles_odometer_reading", "vehicles_service_record"],
  router: () => import("./api/router").then((m) => m.vehiclesRouter),
  resolvers: { vehicle: () => import("./server/resolvers").then((m) => m.resolveVehicles) },
  consumes: [{ event: "core.cost.updated", handler: () => import("@/core/costs").then((m) => m.followCostUpdated("vehicles")) }],
  providers: { costCopies: () => import("./server/cost-copies").then((m) => m.vehiclesCostCopies), calendar: () => import("./server/calendar").then((m) => m.calendarProvider) },
};
export default manifest;
```

### 3.4 Manifiestos de la web y de la aplicación

Las **páginas y pantallas** no se registran: las monta el enrutador por ficheros de cada cliente (`apps/web/src/routes/...` y `apps/mobile/src/app/...`) con ficheros finos (apartado 2). Lo que se registra son los **widgets del panel**, que deben corresponder a los declarados en `descriptor.dashboard`, y, en la web, los cargadores de mensajes:

```ts
// apps/web/src/core/household/module.ts
export interface WebModuleManifest {
  descriptor: ModuleDescriptor;
  widgets: Record<string, () => Promise<ComponentType<WidgetProps>>>;   // clave = DashboardWidgetDef.id
  messages: Record<Locale, () => Promise<{ default: Messages }>>;       // un fragmento por idioma, bajo demanda
}

// apps/web/src/modules/vehicles/manifest.ts
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { WebModuleManifest } from "@/core/household";

export const vehiclesWebManifest: WebModuleManifest = {
  descriptor: vehiclesDescriptor,
  widgets: { "vehicles.upcoming": () => import("./widgets/upcoming-widget").then((m) => m.UpcomingWidget) },
  messages: {
    es: () => import("@fogarr/module-vehicles/i18n/es.json"),
    gl: () => import("@fogarr/module-vehicles/i18n/gl.json"),
    en: () => import("@fogarr/module-vehicles/i18n/en.json"),
  },
};

// apps/mobile/src/modules/vehicles/manifest.ts
const manifest: MobileModuleManifest = {
  descriptor: vehiclesDescriptor,
  widgets: { "vehicles.upcoming": () => import("./widgets/upcoming-widget").then((m) => m.UpcomingWidget) },
  // replica?: () => import("./replica").then((m) => m.vehiclesReplica)   // solo nivel `replica`
};
export default manifest;
```

Qué aporta un módulo en cada cliente:

| | Web (`apps/web`) | Aplicación (`apps/mobile`) |
|---|---|---|
| Rutas | Ficheros finos en `src/routes/_app/h/$householdId/<id>/` y un `route.tsx` con la guarda de módulo | Ficheros finos en `src/app/(app)/h/[householdId]/(tabs)/<id>/` |
| Pantallas | `src/modules/<id>/pages/*-page.tsx` (exportación con nombre) | `src/modules/<id>/screens/*-screen.tsx` (`export default`) |
| Componentes | `src/modules/<id>/components/` sobre `@/ui` (Radix + Tailwind) | `src/modules/<id>/components/` sobre `@/ui` (`StyleSheet` + *tokens*) |
| Widgets del panel | `src/modules/<id>/widgets/`, registrados en `manifest.ts` | `src/modules/<id>/widgets/`, registrados en `manifest.ts` |
| Datos | *Hooks* de `@fogarr/module-<id>/client` contra la API | Los mismos *hooks*; en nivel `replica`, sobre la réplica local |
| Navegación | Generada desde `descriptor.navigation` | Generada desde `descriptor.navigation` |

- Un widget obtiene sus datos con un *hook* compartido del módulo (una ruta normal del contrato); no hay «datos de widget» fuera del contrato.
- **Una página web no lee datos «por dentro»**: no existe ninguna vía de lectura distinta de la API. Lo que antes hacía un Server Component lo hace ahora el *hook* compartido, con precarga opcional en el `loader` de la ruta.
- **CRUD sencillo sin escribirlo a mano**: el sistema de diseño web ofrece piezas genéricas (`DataTable` con filtros y paginación por cursor, `FormFields`, `DetailList`) que se configuran con los esquemas zod y las claves i18n del módulo. Los módulos de fichas (Mascotas, Vehículos, Mantenimiento) las usan salvo que su especificación pida otra cosa.
- Un módulo puede existir en la aplicación **sin pantallas todavía**: si no está en `apps/mobile/src/modules/registry.ts`, la aplicación lo lista en «Más» con el nombre que devuelve el servidor y lo abre en la web. Esto permite entregar módulos por fases y que una aplicación antigua conviva con un servidor que tiene un módulo nuevo. La web, en cambio, **siempre** tiene todos los módulos del servidor con el que se distribuye.

### 3.5 Registros

Hay **cinco listas estáticas** (los registros), una por ámbito, y **dos listas auxiliares** que existen por una limitación técnica concreta. Son los únicos ficheros que enumeran módulos:

```ts
// packages/api/src/descriptors.ts — compartido
export const descriptors = [expensesDescriptor, listsDescriptor, petsDescriptor, vehiclesDescriptor, maintenanceDescriptor];

// packages/api/src/contract.ts — compartido
export const contract = { core: coreContract, expenses: expensesContract, lists: listsContract,
  pets: petsContract, vehicles: vehiclesContract, maintenance: maintenanceContract };

// apps/server/src/modules/registry.ts — servidor
export const registry = defineRegistry([expenses, lists, pets, vehicles, maintenance]);

// apps/web/src/modules/registry.ts — web
export const webRegistry = defineWebRegistry([expenses, lists, pets, vehicles, maintenance]);

// apps/mobile/src/modules/registry.ts — aplicación
export const mobileRegistry = defineMobileRegistry([expenses, lists /* , ... los que ya tengan pantallas */]);
```

Listas auxiliares (también se tocan al añadir un módulo; `AGENTS.md` las nombra):

| Fichero | Qué enumera | Por qué no se deriva del registro | Qué lo vigila |
|---|---|---|---|
| `apps/server/src/modules/messages.ts` | Los textos `es`/`gl`/`en` de cada módulo, para los mensajes que compone el servidor | El núcleo no importa módulos y los JSON deben importarse de forma estática para que esbuild los empaquete; es el único sitio del servidor que importa `@fogarr/module-<id>/i18n` | `apps/server/src/modules/registry.test.ts`: sus claves son exactamente `MODULE_IDS` |
| `MODULE_ROUTES` en `apps/web/src/core/household/module.ts` | La ruta de la web de cada módulo (`/h/$householdId/<id>`) | Las rutas de TanStack Router son literales tipados contra el árbol generado: no se pueden construir a partir del identificador | El compilador (`satisfies Record<ModuleId, string>` y el tipo del árbol de rutas: sin la carpeta de rutas no compila) y `apps/web/src/modules/registry.test.ts` |

- Los registros son **estáticos en compilación**. No hay carga dinámica de plugins de terceros en v1; añadir un módulo es crear su paquete, sus carpetas en cada aplicación y una línea en cada lista (las cinco y las dos auxiliares).
- `defineRegistry` valida al arrancar (y en un test): identificadores únicos; claves de permiso y nombres de evento con el prefijo del módulo (y con la forma `<módulo>.<entidad>.<verbo>`, sin repetidos); que todo evento consumido lo emite alguien y que un módulo no consume dos veces el mismo; que no hay órdenes de navegación repetidos; que hay un resolutor por cada tipo de entidad; que el `router` implementa todas las rutas del contrato del módulo; que los módulos con `offline.level = "replica"` aportan `providers.sync`. Cuando existan, validará además el prefijo de `documentKinds` (y que su `permission` es del módulo) y que solo un módulo aporta `providers.listTarget`.
- Tests de coherencia (bloquean el CI): cada manifiesto de servidor declara en `tables` **exactamente** las tablas con su prefijo `<id>_` que existen en los tipos generados de la base de datos, todas de hogar o catálogos (el propio tipo `WritableTable` impide listar una tabla que no exista); los descriptores, el contrato, el registro de servidor y el **registro de la web** listan **los mismos módulos**; toda ruta del contrato declara `module`, `permission` (o `public`) y `since`, y su permiso existe en el descriptor; cada widget declarado tiene componente en la web y, si el módulo está en el registro de la aplicación, también allí; cada módulo tiene en la web su `route.tsx` con la guarda de módulo.
- `apps/server/src/main.ts` llama a `bootstrap(registry, env)`: monta los routers en la API, entrega al bus los eventos y las suscripciones (`configureEvents`; cada suscripción es además un trabajo `event.<evento>.<módulo>`) y registra trabajos, proveedores y herramientas MCP.
- La variable `FOGARR_DISABLED_MODULES` (lista separada por comas) permite al administrador de la instancia retirar módulos para todos los hogares.

### 3.6 Activación por hogar

Tabla `core_household_module (householdId, moduleId, enabled, settings jsonb, enabledAt, disabledAt)`, clave primaria `(householdId, moduleId)`.

- Al crear un hogar se insertan las filas según `defaultEnabled[household.type]` y, en la misma transacción, se ejecuta `lifecycle.onEnable` de cada módulo activado, también en el hogar `PERSONAL`. Debe ser idempotente. Aún no está construido: hoy `onEnable` solo corre al activar un módulo a mano. El importador de killbill no lo ejecuta (RF-NUC-57).
- Activar/desactivar: `PUT /api/v1/households/{householdId}/modules/{moduleId}` (permiso `core.household.manageModules`, rol ADMIN).
- **Desactivar nunca borra datos**: oculta navegación, la API devuelve 404 en todas sus rutas, la web y la aplicación muestran «no encontrado», se pausan sus recordatorios y sus trabajos saltan ese hogar. Reactivar lo restaura todo.
- Comprobación única en el servidor: `isModuleEnabled(householdId, moduleId)` (con caché por petición). `@/core/http` la aplica; ningún módulo la reimplementa. La web no decide nada: su guarda de ruta (`requireModule`) solo evita pintar un módulo que el hogar no tiene activo, a partir de la lista que devuelve la API.
- Los clientes saben qué módulos pintar por `contract.core.households.get`, que devuelve la lista de módulos del hogar (`id`, `enabled`, `name` e `icon` ya resueltos) y los permisos efectivos del miembro. La aplicación cruza esa lista con sus descriptores; los módulos que no conoce se abren en la web.

## 4. Límites de importación

Reglas de oro:

1. **Un módulo no importa nunca de otro módulo**, en ninguna de sus partes. Se comunican solo a través del núcleo (eventos, `EntityRef`, puertos de proveedores).
2. **Los paquetes compartidos no dependen de ninguna plataforma**: ni Hono, ni Vite, ni React DOM, ni React Native, ni Expo, ni Kysely, ni `pg`, ni módulos `node:`.
3. **Las aplicaciones no se importan entre sí**: `apps/server`, `apps/web` y `apps/mobile` solo comparten código a través de `packages/`. En particular, **la web no importa nada del servidor**: lo único que las une es el contrato.
4. **Las reglas de negocio viven en `domain/`**; la lógica de interacción (qué consulta lanzar, cómo se valida un formulario, cómo se recalcula un reparto al editar) vive en `client/`. Las pantallas solo pintan.
5. **El servidor no contiene interfaz**: ni React, ni JSX, ni ficheros `.tsx`.

### 4.1 Paquetes compartidos

| Desde ↓ / puede importar → | Bibliotecas externas permitidas | `@fogarr/core` | Su propio paquete | Otro `@fogarr/module-*` | `@fogarr/api` |
|---|---|---|---|---|---|
| `core/src/kernel`, `core/src/lib` | `zod`, `date-fns`, `@date-fns/tz`, `@paralleldrive/cuid2` | solo `kernel` y `lib` | — | no | no |
| `core/src/contract` | + `@orpc/contract` | `kernel`, `lib`, `contract` | — | no | no |
| `core/src/client` | + `react`, `@tanstack/react-query`, `@orpc/client`, `@orpc/tanstack-query`, `react-hook-form`, `@hookform/resolvers`, `use-intl` | todo | — | no | no |
| `core/src/tokens`, `core/src/i18n` | ninguna | no | — | no | no |
| `modules/X/src/domain` | `zod` | `kernel`, `lib` | solo `domain` | **no** | no |
| `modules/X/src/descriptor.ts` | `zod` | `kernel` | `domain` | **no** | no |
| `modules/X/src/contract` | `zod`, `@orpc/contract` | `kernel`, `lib`, `contract` | `domain` | **no** | no |
| `modules/X/src/client` | las de `core/src/client` | todo | `domain`, `contract`, `client` | **no** | no |
| `api/src` | `@orpc/contract`, `@orpc/client`, `@orpc/openapi-client`, `@orpc/tanstack-query` | `kernel`, `contract` | — | solo `descriptor` y `contract` de cada uno | — |

Estas tablas son la **única** regla sobre quién importa `@orpc/*` (`01-stack.md`, apartado 7, remite aquí). En la práctica los contratos de módulo se escriben con `base` de `@fogarr/core/contract` (como el ejemplo de `05-clientes-y-api.md`, apartado 2.2) y solo importan `@orpc/contract` para lo que `base` no cubre (tipos y `eventIterator`). Los scripts de la raíz que generan y comparan `openapi.json` (`scripts/openapi.ts`) usan `@orpc/openapi` y `@orpc/zod`.

Prohibido en **todo** `packages/**`: `hono`, `@hono/*`, `@orpc/server`, `@orpc/openapi`, `vite`, `@tanstack/react-router`, `react-dom`, `react-native`, `expo*`, `kysely`, `pg`, `better-auth`, módulos `node:`, `fetch` directo (las llamadas van por el cliente del contrato), acceso a `window`, `document` o `process.env`.

### 4.2 Servidor (`apps/server/src`)

| Desde ↓ / puede importar → | `@fogarr/core` | `@fogarr/api` | `@fogarr/module-X` | `@fogarr/module-Y` | `@/core/*` (solo `index.ts` de cada servicio) | `@/modules/X` | `@/modules/Y` | `@/modules/registry` | `@/core/db/root` (Kysely sin acotar) | `hono`, `@hono/*` |
|---|---|---|---|---|---|---|---|---|---|---|
| `main.ts`, `app.ts` | sí | sí | no | no | sí | no | no | sí | **no** | sí |
| `bootstrap.ts` | sí | sí | no | no | sí | no | no | sí | sí | **no** |
| `core/http/**` | sí | sí | **no** | **no** | sí | **no** | **no** | **no** | sí | sí |
| resto de `core/**` | sí | sí | **no** | **no** | sí | **no** | **no** | **no** (recibe el registro por `bootstrap`) | sí | **no** |
| `modules/X/server`, `api`, `mcp`, `manifest.ts`, `seed.ts` | sí | no | sí (`domain`, `contract`, `descriptor`, `i18n`) | **no** | sí | sí | **no** | no | **no** (solo `ctx.db`; `seed.ts` recibe el Kysely sin acotar por parámetro) | **no** |
| `scripts/**` | sí | sí | sí | sí | sí | sí | sí | sí | sí | no |

El controlador `pg` solo se importa desde `core/db` y `scripts/**` (regla `server-pg-only-in-db`): nadie más abre conexiones propias. En `modules/**`, oxlint prohíbe además importar `Kysely`, `PostgresDialect`, `CompiledQuery` y `Transaction` de `kysely`, y `pnpm lint` (`scripts/check-raw-sql.ts`) prohíbe fuera de `core/**` y `scripts/**` los fragmentos `sql` que nombren tablas o contengan subconsultas, y `sql.raw`, `sql.table` y `sql.id` (`03-tenancy-y-seguridad.md`, apartado 4).

Prohibido en `apps/server/**`: `react`, `react-dom`, `@tanstack/*`, `vite`, `react-native`, `expo*` (salvo `expo-server-sdk`), las subrutas `/client` y `/tokens` de los paquetes compartidos, ficheros `.tsx`, y cualquier ruta de `apps/web` o `apps/mobile`. Esta regla sustituye a `import "server-only"`, que desaparece.

### 4.3 Web (`apps/web/src`)

| Desde ↓ / puede importar → | `@fogarr/core` | `@fogarr/api` | `@fogarr/module-X` | `@fogarr/module-Y` | `@/core/*` (solo `index.ts`) | `@/ui` | `@/modules/X` | `@/modules/Y` | `@/modules/registry` | `@tanstack/react-router` |
|---|---|---|---|---|---|---|---|---|---|---|
| `main.tsx`, `router.ts` | sí | sí | no | no | sí | sí | no | no | sí | sí |
| `core/**` | sí | sí | **no** | **no** | sí | sí | **no** | **no** | **no** (lo recibe de `main.tsx`) | sí |
| `ui/**` (sistema de diseño) | `kernel`, `lib`, `tokens` | no | no | no | solo `core/i18n` | sí | no | no | no | solo `Link` |
| `modules/X/**` | sí | no | sí (todo) | **no** | sí | sí | sí | **no** | no | sí |
| `routes/**` | sí | no | solo esquemas de `domain` para `validateSearch` | — | sí | sí | solo `pages` | — | no | sí |

Prohibido en `apps/web/**`: `hono`, `@hono/*`, `@orpc/server`, `@orpc/openapi`, `kysely`, `pg`, `pg-boss`, módulos `node:` (salvo en `vite.config.ts` y `playwright.config.ts`), `react-native`, `expo*`, `better-auth` salvo `better-auth/react` y `better-auth/client/plugins` desde `core/auth`, y cualquier ruta de `apps/server` o `apps/mobile`. `fetch` directo solo en `core/api.ts` y `core/attachments`.

### 4.4 Aplicación (`apps/mobile/src`)

| Desde ↓ / puede importar → | `@fogarr/core` | `@fogarr/api` | `@fogarr/module-X` | `@fogarr/module-Y` | `@/core/*` | `@/ui` | `@/modules/X` | `@/modules/Y` | `@/modules/registry` |
|---|---|---|---|---|---|---|---|---|---|
| `core/**` | sí | sí | **no** | **no** | sí | sí | **no** | **no** | **no** (lo recibe del `_layout` raíz) |
| `ui/**` | `kernel`, `lib`, `tokens` | no | no | no | solo `core/i18n` | sí | no | no | no |
| `modules/X/**` | sí | no | sí (todo) | **no** | sí | sí | sí | **no** | no |
| `app/**` | sí | sí | no | no | sí | sí | solo `screens` | — | sí |

Prohibido en `apps/mobile/**`: `hono`, `react-dom`, `vite`, `@tanstack/react-router`, `kysely`, `pg`, `better-auth`, cualquier ruta de `apps/server` o `apps/web`.

### 4.5 Reglas adicionales

1. Cada servicio del núcleo de servidor expone su API pública en `apps/server/src/core/<servicio>/index.ts`. Importar rutas internas (`@/core/reminders/internal/...`) está prohibido fuera de ese servicio. Lo mismo en `apps/web/src/core/<servicio>/index.ts` y `apps/mobile/src/core/<servicio>/index.ts`.
2. **Base de datos**: un módulo solo consulta sus propias tablas (las de su `tables`) y, en lectura, `core_household` y `core_member` (para pintar nombres y avatares). Nunca consulta la tabla de otro módulo. Las claves ajenas entre módulos están prohibidas; hacia el núcleo solo se permiten a `core_household`, `core_member` y, para enlazar un contacto, `core_contact` (compuesta, apartado 6.12); los datos del contacto se leen con `getContacts`, no consultando su tabla.
3. `domain/` es puro: sin acceso a datos (ni Kysely ni `pg`), sin `fetch`, sin React, sin `Date.now()` implícito (la fecha actual entra por parámetro). Tampoco importa los tipos generados de la base de datos (`schema.ts`): define los suyos. Es lo que se prueba exhaustivamente y lo que ejecutan igual el servidor, la web y la aplicación.
4. `client/` no contiene JSX ni estilos: exporta *hooks* y funciones. No crea clientes HTTP: obtiene el del contexto (`useApiSlice`). No conoce el enrutador de ningún cliente.
5. Un paquete solo puede importar dependencias declaradas en su propio `package.json` (con `nodeLinker: hoisted` Node las resolvería igualmente; la regla lo impide). En `apps/server`, los paquetes `@fogarr/*` se declaran en `devDependencies` porque esbuild los incluye en el paquete compilado (`01-stack.md`, apartado 6); la regla admite ambas secciones.
6. `hono` solo se importa desde `apps/server/src/{main.ts,app.ts}` y `apps/server/src/core/http/`; `@orpc/*` de servidor, solo desde `core/http` y los `api/router.ts` (a través del objeto `api`).
7. Todo esto se verifica con `pnpm lint:boundaries` (dependency-cruiser sobre `apps/*/src`, `apps/server/scripts` y `packages/**/src`, configuración en `.dependency-cruiser.cjs`) y bloquea el CI.

### 4.6 Cómo se relacionan dos módulos sin importarse

| Necesidad | Mecanismo |
|---|---|
| Reaccionar a algo que pasa en otro módulo | Evento del bus (`consumes` del manifiesto de servidor) |
| Enlazar un registro con uno de otro módulo | `EntityRef` + `resolveEntities()` del núcleo (servidor) o `contract.core.entities.resolve` (clientes) para pintar título y enlace |
| Registrar un coste desde Mascotas/Vehículos/Mantenimiento | Servicio `costs` del núcleo (apartado 6.8) |
| Enlazar un veterinario, un taller o un fontanero | Contacto del núcleo (`core_contact`), el mismo para todos los módulos (apartado 6.12) |
| Guardar un documento de una entidad | Archivador del núcleo con la entidad como origen (apartado 6.13) |
| Repartir una tarea por turnos | Servicio `rotations` del núcleo (apartado 6.14) |
| Proponer algo para la lista de la compra | Servicio `list-proposals`, que Listas atiende con `providers.listTarget` (apartado 6.15) |
| Mostrar fechas en una vista común | Proveedor de calendario |
| Añadir algo al panel del hogar | `dashboard` del descriptor + un widget por cliente |

## 5. Convención de base de datos por módulo

- **Un único esquema PostgreSQL (`public`).** La separación es por **prefijo de tabla** y por carpeta de migraciones: cada propietario (el núcleo o un módulo) tiene su propio historial numerado en `apps/server/migrations/<ownerId>/`. Las migraciones son SQL plano; no hay un fichero de esquema aparte: el esquema vigente es la suma de las migraciones, y sus tipos de TypeScript se generan en `apps/server/src/core/db/schema.ts` (`pnpm db:types`).
- Nombre de tabla: `<ownerId>_<entidad_en_snake_case_singular>`. Ejemplos: `core_household`, `expenses_expense`, `expenses_split`, `pets_pet`, `vehicles_service_record`. El código nombra las tablas así, tal cual (`ctx.db.selectFrom("vehicles_vehicle")`).
- Nombre de entidad en la documentación y en los tipos de `domain/`: PascalCase. Las del núcleo sin prefijo (`Household`, `Member`, `Attachment`); las de módulo con el nombre natural y, si chocan, con el prefijo del módulo (`ExpenseCategory`, `ListItem`, `Pet`, `Vehicle`, `MaintenanceTask`).
- Enumerados: tipo `ENUM` de PostgreSQL llamado `<ownerId>_<nombre_en_snake_case>` con valores en SCREAMING_SNAKE_CASE, p. ej. `CREATE TYPE "expenses_split_strategy" AS ENUM ('EQUAL', ...)`. En la documentación se nombran en PascalCase (`ExpenseSplitStrategy`).
- Columnas: camelCase entre comillas dobles (`"householdId"`, `"createdAt"`), igual que killbill.
- **Toda tabla de módulo, incluidas las tablas hijas, lleva `"householdId" TEXT NOT NULL`** con clave foránea a `core_household` (`ON DELETE CASCADE`) y al menos un índice que empiece por `householdId`. Sin excepciones salvo los catálogos: es lo que hace posible el aislamiento, la exportación y el borrado por hogar. Lo comprueba una prueba que lee las migraciones (`apps/server/src/core/db/tenant.test.ts`).
- **Claves foráneas compuestas entre tablas de hogar.** Una tabla de hogar que referencia a otra lo hace con `("householdId", "<x>Id")` → `("householdId", "id")`, y la tabla referenciada declara `UNIQUE ("householdId", "id")`. Así la propia base de datos rechaza una fila que apunte a un miembro, una lista o un gasto de otro hogar. Única excepción: la referencia a un catálogo (`expenses_expense.categoryId`) es simple, porque sus filas de sistema no tienen hogar.
- Columnas estándar: `"id" TEXT` como clave primaria, generado por el servidor con `createId()` de `@fogarr/core/lib/ids` (cuid2; no hay valor por defecto en la base de datos; las creaciones marcadas `offline: true` en el contrato aceptan además un `id` generado por el cliente; véase `05-clientes-y-api.md`, apartado 6.4), `"createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP` y `"updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP`. **`updatedAt` no se actualiza solo**: toda actualización lo fija de forma explícita. En entidades principales además `"createdByMemberId" TEXT` anulable (referencia a `core_member`, `ON DELETE SET NULL`) y, donde la especificación pida archivado, `"archivedAt" TIMESTAMPTZ(3)`.
- Referencias a personas: columnas `...MemberId` con clave foránea a `core_member`. Si la fila es contable (pagador, parte de un reparto, liquidación) → `ON DELETE RESTRICT`; si es autoría o asignación → `ON DELETE SET NULL`.
- Tablas de catálogo global (p. ej. categorías de sistema) son la única excepción a `householdId NOT NULL`: llevan `householdId` anulable y `isSystem = true`, con índices únicos parciales separados para filas de sistema y de hogar.
- Migraciones: un fichero nuevo `apps/server/migrations/<ownerId>/NNNN_<descripcion_snake>.sql`, escrito a mano; una migración toca tablas de **un solo propietario** y lleva junto a cada tabla sus `CHECK`, índices y claves foráneas (detalles en `04-convenciones.md`, apartado 5).

## 6. Servicios transversales del núcleo

Estos servicios viven **en el servidor**: en este apartado, `@/core/<servicio>` es `apps/server/src/core/<servicio>`. Los clientes los usan solo a través de las rutas del núcleo en el contrato (`packages/core/src/contract`) y de los *hooks* de `@fogarr/core/client`; los componentes de interfaz del núcleo existen por duplicado, en `apps/web/src/core/components` (web) y en `apps/mobile/src/core/components` (aplicación), con el mismo nombre y las mismas propiedades.

Todos reciben un **contexto** y nunca leen cookies ni cabeceras por su cuenta:

```ts
// apps/server/src/core/kernel/context.ts
export interface HouseholdContext {
  householdId: string;
  household: { id: string; type: HouseholdType; status: HouseholdStatus; timezone: string; currency: string; locale: Locale };
  member: { id: string; role: MemberRole; userId: string | null };
  actor: { kind: "user" | "guest" | "api" | "system"; userId: string | null; deviceId: string | null };  // deviceId: llamada desde la aplicación
  can(permission: string): boolean;
  denial(permission: string): PermissionDenial | null;   // motivo de la denegación; null si se concede
  db: TenantDb;            // cliente Kysely acotado al hogar (véase 03-tenancy-y-seguridad.md, apartado 4)
  now: Date;
}
```

Tablas del núcleo (todas con prefijo `core_`):

| Servicio | Tablas |
|---|---|
| Hogares y miembros | `core_user`, `core_household`, `core_member`, `core_household_invite`, `core_household_module` (+ tablas de Better Auth: `core_session`, `core_account`, `core_verification`; y `core_api_key`, propia) |
| Permisos | `core_member_module_access` |
| Adjuntos | `core_attachment`, `core_attachment_link` |
| Contactos | `core_contact` |
| Documentos | `core_document` |
| Recordatorios | `core_reminder`, `core_reminder_assignee` |
| Turnos (por construir) | `core_rotation`, `core_rotation_member` (+ columna `core_reminder.rotationId`) |
| Propuestas a listas | `core_list_proposal` |
| Notificaciones | `core_notification`, `core_notification_preference` |
| Dispositivos | `core_device`, `core_device_pairing` |
| Sincronización | `core_sync_change` (+ columna `core_household.syncRevision`) |
| API | `core_idempotency_key`, `core_rate_limit` |
| Actividad | `core_activity` |
| Eventos | `core_event_outbox` (entregas pendientes a los suscriptores) |
| Costes | `core_cost` |
| Ajustes de instancia | `core_instance_setting` |

### 6.1 Hogar y miembros — `@/core/households`

Modelo y reglas en `03-tenancy-y-seguridad.md`. API para módulos:

```ts
getMembers(ctx, opts?: { includeInactive?: boolean }): Promise<MemberSummary[]>   // id, displayName, avatar, role, status, hasAccount
getMember(ctx, memberId): Promise<MemberSummary | null>
assertMembersBelong(ctx, memberIds: string[]): Promise<void>   // lanza ValidationError si alguno no es del hogar
isModuleEnabled(householdId, moduleId): Promise<boolean>
getModuleSettings(ctx, moduleId, db?): Promise<Record<string, unknown>>   // lo guardado, tal cual ({} si no hay nada); el módulo lo completa con sus valores por defecto
setModuleSettings(ctx, moduleId, settings, db?): Promise<void>            // sin permisos ni validación: lo llama el servicio del propio módulo tras su requirePermission
```

Eventos: `core.household.created`, `core.household.statusChanged`, `core.member.joined`, `core.member.left`, `core.member.roleChanged`, `core.module.enabled`, `core.module.disabled` (lista completa y payloads: `docs/spec/01-nucleo.md`, apartado 9.1).

### 6.2 Permisos — `@/core/permissions`

- Clave de permiso: `<ownerId>.<recurso>.<acción>` en camelCase; acciones estándar `read`, `create`, `update`, `delete`, más las específicas (`settle`, `manageCategories`).
- Evaluación de `ctx.can(key)`, en este orden: (1) el módulo propietario está activo en el hogar; (2) el estado del hogar permite la acción (`ARCHIVED` = solo `read`; `SETTLING` lo decide el módulo de gastos); (3) `core_member_module_access` no lo deniega (`NONE` → nada, `READ` → solo `*.read`, `WRITE` → según rol); (4) `rol del miembro >= minRole`. `ctx.denial(key)` devuelve además el motivo (`null` si se concede): la cadena de guardas y `requirePermission` responden 409 `HOUSEHOLD_NOT_WRITABLE` solo cuando lo único que lo impide es el estado del hogar (el miembro tendría el permiso con el hogar activo) y 403 en los demás casos. En `ARCHIVED` siguen valiendo, además de las lecturas, `core.household.archive` (cambiar el estado), `.delete` y `.export`; salir del hogar solo exige ser miembro.
- Orden de roles: `OWNER > ADMIN > MEMBER > LIMITED > GUEST`.
- `ownOnly`: el servicio comprueba además con `canOnResource(ctx, key, { createdByMemberId })`.
- La evaluación ocurre **siempre en el servidor**. Los clientes reciben los permisos efectivos del miembro con el hogar y los usan solo para ocultar o desactivar controles (`useCan("vehicles.vehicle.update")` de `@fogarr/core/client`).
- En v1 **no hay matriz editable por hogar**: los roles mínimos salen del descriptor y el único ajuste es el acceso por miembro y módulo.
- Uso obligatorio: en la API mediante el metadato `permission` del contrato (lo aplica `@/core/http`); en servicios mediante `requirePermission(ctx, key)` como primera línea de toda función pública de escritura.

### 6.3 Adjuntos y documentos — `@/core/attachments`

`core_attachment (id, householdId, uploadedByMemberId, storageKey, originalName, mimeType, sizeBytes, sha256, width, height, title, createdAt, deletedAt)` y `core_attachment_link (id, householdId, attachmentId, refModule, refType, refId, role, position)`.

```ts
upload(ctx, file: File, opts?: { title?: string }): Promise<Attachment>      // valida, normaliza y guarda
link(ctx, attachmentId, ref: EntityRef, role?: string): Promise<void>         // role: "receipt" | "photo" | "document" | "invoice" | "avatar"
unlink(ctx, attachmentId, ref: EntityRef): Promise<void>
listFor(ctx, ref: EntityRef, role?: string): Promise<Attachment[]>
listForMany(ctx, refs: EntityRef[]): Promise<Map<string, Attachment[]>>
openStream(ctx, attachmentId, variant?: "original" | "thumb"): Promise<{ stream; mimeType; size }>
remove(ctx, attachmentId): Promise<void>                                      // borrado lógico; un trabajo purga a los 30 días
copyToHousehold(source: HouseholdContext, target: HouseholdContext, attachmentId): Promise<Attachment>
                                                                              // única operación entre hogares; véase abajo
```

- **Copia entre hogares**: `copyToHousehold` crea en el hogar de destino un adjunto **nuevo** (identificador nuevo, copia del fichero y de la miniatura, sin enlaces) a partir de uno del hogar de origen. Exige que los dos contextos sean del **mismo actor**, con `core.attachment.upload` en el destino y acceso de lectura al adjunto en el origen; nunca mueve ni comparte el fichero, así que el aislamiento por `householdId` se mantiene. La usa Gastos al pasar un gasto personal a un hogar compartido. No tiene ruta HTTP propia.

- Rutas del núcleo: `POST /api/v1/households/{householdId}/attachments` (multipart), `GET .../attachments/{attachmentId}/content?variant=thumb`, `DELETE .../attachments/{attachmentId}`.
- Los módulos **no guardan rutas de fichero ni URL**: guardan enlaces. Un **documento** con título, tipo o caducidad (contrato, cartilla, manual) es una fila del archivador (apartado 6.13) y sus ficheros son adjuntos con `role = "document"` enlazados a ella; el recordatorio de su caducidad lo crea el núcleo, no el módulo. Una factura o un ticket se enlazan directamente a su entidad, con `role` `invoice` o `receipt`.
- Un adjunto sin ningún enlace pasadas 24 h se purga (cubre subidas abandonadas, como un ticket escaneado y no guardado).
- Componentes del núcleo, en web y en aplicación: `<AttachmentUploader ref role capture accept />` y `<AttachmentGallery entity attachmentRole? />` (en la web, `ref` y `role` están reservadas por React y ARIA: la galería usa `entity` y `attachmentRole`, y la aplicación, lo mismo). En la web la captura usa `<input capture>`; en la aplicación, la cámara que esta use y la cola de subida sin conexión (`05-clientes-y-api.md`, apartados 1.5 y 2.5).
- **PDF y ficheros que no son imágenes**: con `accept="document"` (o `"any"`), `<AttachmentUploader />` ofrece además «Elegir un fichero» (web: `<input type="file" accept="application/pdf">`; aplicación: `expo-document-picker`), limitado a los tipos de la lista blanca del servidor. `<AttachmentGallery />` muestra los PDF con icono y título y los abre: en la web, en una pestaña; en la aplicación, descargándolos a la caché y abriéndolos con el visor del sistema (`01-stack.md`, apartado 3). Los PDF no se suben desde la cola sin conexión en v1.
- Almacenamiento, validación y límites: `03-tenancy-y-seguridad.md`.

### 6.4 Recordatorios — `@/core/reminders`

Un recordatorio es «algo con fecha que alguien tiene que hacer o saber». Lo crean los módulos (ITV, vacuna, cambio de filtro, renovación del seguro) y también el usuario a mano.

`core_reminder`: `id, householdId, refModule, refType, refId (anulables para recordatorios manuales), kind (clave libre del módulo, p. ej. "vehicles.itv"), title | titleKey + titleParams (jsonb) — exactamente uno, notes, dueDate (date) | dueAt (timestamptz) — exactamente uno, recurrence (jsonb, anulable), leadTimes (int[] de minutos antes; por defecto [10080, 1440] = 7 días y 1 día), status (PENDING | DONE | SKIPPED | CANCELLED), snoozedUntil, completedAt, completedByMemberId, createdByMemberId, dedupeKey (único por hogar, anulable)`. Además, para repetir y avisar: `seriesId` (común a las ocurrencias de una serie; solo una puede estar pendiente), `anchorDate` y `anchorTime` (fecha y hora de pared de las que se calculan todas), `completedOn` (día en que se hizo) y `noticedUntil` (hasta cuándo está ya avisado o descartado). Asignados en `core_reminder_assignee (reminderId, memberId)`; sin asignados = todos los miembros con acceso al módulo.

```ts
type Recurrence = { unit: "DAY" | "WEEK" | "MONTH" | "YEAR"; every: number; anchor: "DUE" | "COMPLETION"; until?: string };

// Título: exactamente uno de `title` (texto del usuario, se muestra tal cual) o `titleKey` (+ `titleParams`), clave i18n
// del módulo que el servidor traduce al idioma de cada destinatario, igual que las notificaciones (6.5).
type ReminderInput = { ref: EntityRef; kind: string; dedupeKey: string; notes?: string; dueDate?: string; dueAt?: Date;
  recurrence?: Recurrence; leadTimes?: number[]; assigneeMemberIds?: string[] }
  & ({ title: string } | { titleKey: string; titleParams?: Record<string, string | number> });

// Todos admiten `{ tx }` como último parámetro: se llaman DENTRO de la transacción de la escritura del módulo.
upsert(ctx, input: ReminderInput): Promise<ReminderRecord>                     // idempotente: los módulos llaman siempre a upsert
syncFor(ctx, ref: EntityRef, inputs): Promise<ReminderRecord[]>                // el conjunto completo: cancela los que sobran
cancelFor(ctx, ref: EntityRef, kind?: string): Promise<void>                    // al borrar o archivar la entidad
listFor(ctx, ref: EntityRef): Promise<ReminderRecord[]>                         // los pendientes
complete(ctx, reminderId, opts?: { completedOn?: string }): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }>
skip(ctx, reminderId): Promise<{ reminder: ReminderRecord; next: ReminderRecord | null }>
snooze(ctx, reminderId, until: Date): Promise<ReminderRecord>
// Sin contexto de hogar, para trabajos (`HouseholdJobScope`) y suscriptores de eventos:
upsertFrom(source, input)   syncFrom(source, ref, inputs)   cancelForFrom(source, ref, kind?)
```

- Al completar un recordatorio recurrente se crea el siguiente (`anchor: "DUE"` es un calendario fijo: la primera fecha de la serie posterior a la prevista y al día en que se hizo; `"COMPLETION"` suma a la fecha real: lo adecuado para «cada 6 meses desde la última vez»). El siguiente se queda con la `dedupeKey`.
- Volver a declarar con `upsert` uno ya hecho u omitido, con la misma fecha, no lo resucita; con otra fecha crea el siguiente. Uno cancelado vuelve a estar pendiente.
- Los disparadores **no temporales** (por kilómetros, por horas de uso) los calcula el módulo, que traduce a una fecha estimada y llama a `upsert` con el mismo `dedupeKey`.
- Eventos: `core.reminder.due` (al alcanzar cada antelación y en la fecha), `core.reminder.completed`, `core.reminder.skipped`. Un módulo que necesite reaccionar (p. ej. Mantenimiento registra la intervención al completar) los consume filtrando por `ref.moduleId`. Payload de `completed` y `skipped`: `{ reminderId, ref?, kind, dedupeKey?, completedOn?, completedByMemberId?, nextReminderId? }`; `completedByMemberId` es quien completó u omitió (nulo si lo hizo un trabajo) y `dedupeKey` es la clave con la que el módulo lo creó, para que no tenga que releer el recordatorio.
- **Título traducible**: los recordatorios que crea un módulo pasan `titleKey` + `titleParams`; el núcleo guarda clave y parámetros y resuelve el texto al idioma de cada destinatario al servir la API, la agenda y los avisos. Los recordatorios manuales guardan `title` tal cual.
- Trabajo `core.reminders.scan` cada 5 minutos: busca vencimientos según la zona horaria del hogar (los de tipo `dueDate` avisan a las 09:00 locales) y genera notificaciones. Avanza `noticedUntil` en la misma transacción que el aviso, así que repetirlo o ejecutarlo en varias réplicas no duplica.

**Ampliación RF-NUC-168 y RF-NUC-169: turnos y rutinas (fase 6a; `docs/cambios/2026-12-20-turnos-y-rutinas.md`).** Es aditiva: todo lo anterior vale igual para un recordatorio que no use estos campos.

```ts
type Recurrence = { /* lo anterior */ weekdays?: Array<1 | 2 | 3 | 4 | 5 | 6 | 7> };   // 1 = lunes; solo con unit "WEEK"

type ReminderInput = { /* lo anterior */
  rotationId?: string;                  // turno (apartado 6.14); incompatible con assigneeMemberIds
  missedPolicy?: "KEEP" | "SKIP" | "CONFIRM";   // por defecto "KEEP": queda vencido. "SKIP": se omite solo al llegar la siguiente.
                                        // "CONFIRM": queda "sin confirmar" hasta que alguien lo marque; nunca se omite solo
  showInCalendar?: boolean;             // por defecto true; con false no sale en agenda ni «Próximamente»
  overdueNotifyMinutes?: number;        // solo con dueAt: un aviso si pasado ese margen sigue sin marcar. Obligatorio con "CONFIRM"
  noticeSince?: Date;                   // al crear: cuentan los avisos posteriores a ese instante, aunque ya hayan pasado (por defecto, ahora)
};

// Con `{ tx }`, como las demás. `complete` y `skip` no cambian de firma.
cancelByKey(ctx, dedupeKey: string): Promise<void>      // una sola serie; cancelFor, todas las de la entidad
reopen(ctx, reminderId): Promise<void>                  // deshacer una marca: vuelve a "sin confirmar"; solo con CONFIRM
completeFrom(source, reminderId, opts?)   skipFrom(source, reminderId)      // sin contexto de hogar
```

- Columnas nuevas de `core_reminder`: `rotationId`, `missedPolicy`, `showInCalendar` y `overdueNotifyMinutes` (`docs/spec/01-nucleo.md`, apartado 4.3); `weekdays` va dentro de `recurrence`.
- Una **rutina** (dar de comer, un paseo) es un recordatorio recurrente con `missedPolicy: "SKIP"`. Con varias horas al día son varios recordatorios, uno por `dueAt`, cada uno con su `dedupeKey`. La hora es local del hogar: la ocurrencia siguiente se calcula en su zona y no se mueve con el cambio de hora.
- `core.reminders.scan` omite la rutina que no se marcó al llegar la ocurrencia siguiente y crea la nueva, con la misma actualización condicional que `complete` y `skip`: una carrera deja una sola siguiente. Emite `core.reminder.skipped` sin `completedByMemberId`.
- Una **toma** de medicación lleva `missedPolicy: "CONFIRM"`. Pasado su margen, `core.reminders.scan` la deja en `UNCONFIRMED`, crea la siguiente si se repite, avisa **una vez** y emite `core.reminder.unconfirmed`, todo en una transacción. Varias sin confirmar conviven, cada una con su fila; `listFor` las devuelve además de la pendiente. `complete` y `skip` las cierran sin crear otra. Con `syncFor` y `cancelByKey`, una toma cuya hora ya pasó queda sin confirmar en vez de cancelarse; `cancelFor` cancela también las sin confirmar (RF-NUC-169 j a ñ).
- La ocurrencia que crea el trabajo conserva el aviso de su hora aunque se cree unos minutos después: nace con `noticedUntil` en el vencimiento de la anterior. Un módulo que crea él mismo la siguiente consigue lo mismo con `noticeSince`.
- Una rutina o una toma avisa siempre a su hora, también con `leadTimes: []`, y nunca «sigue pendiente».
- **Sin `HouseholdContext`** (un trabajo de hogar o la entrega de un evento, que no tienen miembro ni permisos): `completeFrom` y `skipFrom` se añaden a `upsertFrom`, `syncFrom` y `cancelForFrom`, que ya existen, con el mismo origen `{ householdId, db, now }`. Lo que cierran `completeFrom` y `skipFrom` lleva `origin: "MODULE"`.
- `rotationId` vale también en un recordatorio **sin** `recurrence`: el módulo crea cada ocurrencia y el turno avanza igual al completar u omitir.
- `core.reminder.completed` y `.skipped` ganan el campo opcional `origin: "MODULE" | "USER" | "SYSTEM"`: `MODULE` si lo cerró un servicio de módulo con estas funciones, `USER` si fue por las rutas del núcleo y `SYSTEM` en el salto automático. El módulo que cerró el recordatorio ignora `MODULE`, que es su propio eco.
- Los módulos no programan rutinas con trabajos propios.

**Recordatorios que se cierran con un registro** (RF-NUC-175). Si el `kind` está en `reminderForms` de su entidad, completarlo desde el núcleo (web, aplicación, MCP) responde 409 `REMINDER_NEEDS_RECORD` y no cambia nada. La web navega a `Reminder.completionForm.path`; el módulo guarda el registro y cierra el recordatorio en la misma transacción, con `complete` o `completeFrom`, que no pasan por esa comprobación.

### 6.5 Notificaciones — `@/core/notifications`

```ts
notify(ctx, input: {
  type: string;                       // "<ownerId>.<suceso>", p. ej. "expenses.settlement.requested"
  recipients: string[] | "all";       // memberIds
  titleKey: string; bodyKey: string;  // claves i18n con texto en `es`; se traducen al servir
  params?: Record<string, string | number | { member: string } | { i18n: string }>;
  ref?: EntityRef;                    // para el enlace de destino
  dedupeKey?: string;
}, options?: { tx?: TenantDb }): Promise<void>
```

- **Dentro de la transacción de la escritura**, como `emit` (6.11): se pasa su cliente en `tx` y, si la escritura se deshace, el aviso no existe. Los servicios del núcleo sin contexto de hogar usan `notifyFrom(origen, input)`.
- Destinatarios: solo miembros **activos con cuenta** del hogar; un identificador de otro hogar o de un miembro sin cuenta se ignora. Con `"all"`, todos menos el autor. Quien no tiene acceso al módulo del aviso (el propietario de `type` o el de `ref`) no lo recibe, y un módulo desactivado no avisa a nadie; la bandeja aplica la misma regla al leer.
- Se guardan **claves y parámetros**, nunca texto: `notify` rechaza una clave que no exista en `es`. Un nombre de persona no se guarda: el parámetro `{ member: memberId }` se resuelve al leer con el nombre que tenga entonces (igual que la actividad, `0010`, punto 5), y `{ i18n: clave }`, con el idioma del lector. Los parámetros nunca llevan tokens, correos ni secretos.
- `dedupeKey`: índice único parcial `(householdId, recipientMemberId, dedupeKey)` e inserción con `ON CONFLICT DO NOTHING`; dos llamadas simultáneas dejan una fila.
- Estado: existe el canal `IN_APP` (bandeja, contador, marcar como leída; retención de 90 días en `core.maintenance.cleanup`). También existen `PUSH` y su trabajo `core.notifications.deliver` (RF-NUC-91). También `EMAIL` (`@/core/mail`, trabajo `core.notifications.email`, solo con SMTP; RF-NUC-92), `CHAT` (Telegram a través de Hermes, `core/notifications/chat`, trabajo `core.notifications.chat`, solo con `FOGARR_HERMES_URL`; RF-NUC-178) y las preferencias (RF-NUC-94), que se miran al crear el aviso y al enviarlo. Un aviso puede renunciar al correo con `email: false`; con `push: false` tampoco sale por correo. Quien resuelve algo avisado llama a `cancelPendingDelivery` en su transacción.

- Canales: `IN_APP` (siempre; tabla `core_notification`, con `readAt`; se ve en la web y en la aplicación), `PUSH` (notificación nativa de Android/iOS a cada dispositivo emparejado del destinatario con *token* push en `core_device`), `EMAIL` (si hay SMTP configurado). La web no tiene push de navegador.
- El destino de una notificación es una **ruta** (`/h/{householdId}/...`, derivada de `ref` con el `href` del descriptor) válida en web y en aplicación.
- El texto se traduce **en el servidor** al idioma de cada destinatario, tanto para la API como para push. El contenido que viaja en el aviso push depende de `FOGARR_PUSH_CONTENT` (`05-clientes-y-api.md`, apartado 5.4).
- Preferencias por usuario, hogar, módulo y canal en `core_notification_preference`; por defecto `IN_APP` y `PUSH` activos, `EMAIL` solo para recordatorios vencidos. Los de seguridad de la cuenta no se pueden silenciar.
- Los miembros sin cuenta no reciben nada. El envío a canales externos se hace en un trabajo (`core.notifications.deliver` el push, `core.notifications.email` el correo, `core.notifications.chat` Telegram) con reintentos; nunca dentro de la petición.
- Los módulos **nunca** llaman a `expo-server-sdk` ni a `nodemailer` directamente.

### 6.6 Calendario — `@/core/calendar`

El calendario es una **vista agregada, sin tabla de eventos propia**. Fuentes: los recordatorios (automático) y los proveedores declarados en `providers.calendar`.

```ts
export interface CalendarProvider {
  list(ctx: HouseholdContext, range: { from: string; to: string }, options: { signal: AbortSignal }): Promise<CalendarItem[]>;
}
export type CalendarItem = {
  id: string;                         // estable: "<moduleId>:<entityType>:<entityId>[:sufijo]"
  date: string;                       // "YYYY-MM-DD" en la zona del hogar (día completo) …
  startsAt?: string; endsAt?: string; // … o instantes ISO
  ref: EntityRef;                     // de este mismo módulo
  kind: string;                       // "vehicles.service", "expenses.recurring", ...
  icon?: string; memberIds?: string[];
  amount?: { cents: number; currency: string };   // nunca dentro del título
  done?: boolean;                                 // ya ocurrió: en la agenda sí, en «Próximamente» no
} & ({ title: string } | { titleKey: string; titleParams?: Record<string, string | number> });
```

- Un módulo aporta por proveedor solo lo que **no** sea ya un recordatorio (p. ej. próximos cargos recurrentes, citas veterinarias pasadas), para no duplicar.
- El núcleo solo llama al proveedor de un módulo activo y accesible para el miembro; el proveedor aplica los permisos de sus entidades con `ctx` (y omite `amount` si el miembro no puede verlo). Se consultan en paralelo con un plazo de 2 s cada uno: al vencer se aborta `signal`, la agenda sale sin ese módulo y lo indica en `errors` (RF-NUC-104).
- El núcleo valida lo que recibe y descarta sin error lo que no cumpla el contrato (`id` sin el prefijo del módulo, `ref` de otro módulo, fecha fuera del rango), deduplica por `id`, traduce `titleKey` al idioma de la petición y corta a 1000 elementos por proveedor y 2000 en total.
- Página `/h/{householdId}/calendar` y `GET /api/v1/households/{householdId}/calendar?from&to&modules&member&includeOverdue` (rango de 366 días como mucho).
- Sin suscripción ICS ni calendarios de terceros (RF-NUC-105, descartado el 2026-12-21): la agenda se ve dentro de fogarr y los avisos llegan por push.
- Pruebas: `@/core/testing/calendar` sustituye `providers.calendar` de un manifiesto por un proveedor de mentira (elementos, lento o roto).

### 6.7 Actividad y auditoría — `@/core/activity`

`core_activity (id, householdId, actorMemberId, actorKind, event, refModule, refType, refId, summaryKey, summaryParams jsonb, changes jsonb, createdAt)`. Solo inserciones; nunca se edita.

- **No se llama a mano**: todo evento declarado con `audit: true` se registra automáticamente al emitirse, en la misma transacción que la escritura. El emisor aporta `summaryParams` (y `summaryKey` si no le vale la de por defecto, `<propietario>.activity.<entidad>.<verbo>`) y, opcionalmente, `changes` (`{ campo: { from, to } }`) y `ref`.
- Cada campo de `changes` se declara en `core/activity/fields.ts` (cómo se formatea) y se etiqueta en `<propietario>.activity.field.<campo>`: una prueba falla si un servicio anota uno sin declarar. Una entidad nueva se añade a `LOWEST_ROLE` de `activity-privacy.int.test.ts`.
- `summaryParams` no guarda nombres de personas: un miembro va como `{ member: <id> }` y un texto traducible como `{ i18n: <clave> }`; los dos se resuelven al leer.
- El cliente acotado rechaza `update`, `delete` y `on conflict do update` sobre `core_activity`; `@/core/activity` solo exporta la lectura.
- Lectura: `listActivity(ctx, { module?, member?, refModule?, refType?, refId?, cursor?, limit? })` (ruta `activity.list`), de la más reciente a la más antigua; el resumen se devuelve ya traducido. Web: página `/h/{householdId}/activity` y `<ActivityTimeline />` en las fichas de detalle; faltan en la aplicación.
- **Visibilidad**: un módulo con entidades que no ve todo el hogar (las listas privadas) aporta `providers.visibility`, con una regla por tipo de entidad: `visibleIds(eb, memberId)`, una subconsulta con lo que el miembro SÍ ve, `householdIds(eb)`, lo que ve ahora todo el hogar, y, si se audita, `deletedEvent`, el evento que consta cuando se borró a la vista de todos. El núcleo la pone en el `WHERE` (`loadVisibilityRules` de `@/core/entity-visibility` y `whereActivityVisible`), así que no cambian ni el cursor ni el tamaño de página. Todo lo que enseñe actividad a alguien pasa por ahí, exportación incluida. Falla en cerrado: lo anotado de una entidad borrada solo se ve si consta su `deletedEvent`.
- **Lo demás que cuelga de una entidad**: con la misma regla, `@/core/entity-visibility` decide quién ve sus recordatorios (lista, agenda, búsqueda, MCP y acciones), quién recibe y ve sus avisos (bandeja, push y correo, mirado otra vez al entregar) y a quién le puede tocar un turno. Una entidad `memberScoped` sin regla no la ve nadie. Cerrar un recordatorio de algo que no ve todo el hogar no deja actividad, y su correo no lleva título.
- Retención configurable (`FOGARR_ACTIVITY_RETENTION_DAYS`, por defecto 730; la aplica `core.activity.prune`, cada día). La actividad de un módulo desactivado se conserva y se sigue viendo.
- No sustituye al ledger contable de Gastos, que es propio de ese módulo.

### 6.8 Costes: el enlace «gasto asociado» — `@/core/costs`

Problema: Mascotas (veterinario, pienso), Vehículos (repostaje, taller, seguro) y Mantenimiento (fontanero, recambios) registran costes que deben poder acabar como gastos repartibles, **sin importar nada de `expenses`** y **funcionando aunque Gastos esté desactivado**.

Solución: el núcleo es dueño del concepto «coste» y Gastos se enchufa como **proveedor**.

```
pets / vehicles / maintenance ──recordCost()──▶ core/costs ──CostProvider──▶ expenses (si está activo)
            ▲                                      │  ▲                            │
            └──────── core.cost.* (eventos) ───────┘  └──── syncFromProvider() ────┘
```

Tabla `core_cost`:

| Columna | Descripción |
|---|---|
| `id`, `householdId` | |
| `sourceModule`, `sourceType`, `sourceId` | Entidad concreta que origina el coste (p. ej. `vehicles` / `serviceRecord` / id). Único junto con `householdId` |
| `subjectModule`, `subjectType`, `subjectId` | Entidad a la que se imputa para totalizar (p. ej. `vehicles` / `vehicle` / id) |
| `amountCents`, `currency`, `date` (date), `description` | Copia de trabajo; si hay gasto enlazado, manda el gasto |
| `categoryHint` | Clave de categoría sugerida (`pets`, `vehicle`, `home`…); el proveedor la mapea o la ignora |
| `paidByMemberId` | Anulable |
| `providerModule`, `providerRefId` | `"expenses"` + id del gasto cuando está enlazado; `NULL` si no |
| `status` | `UNLINKED` (sin gasto), `LINKED`, `DETACHED` (el gasto enlazado se borró) |
| `createdByMemberId`, `createdAt`, `updatedAt` | |

API para módulos de origen:

```ts
recordCost(ctx, input: {
  source: EntityRef; subject: EntityRef;
  amountCents: number; date: string; description: string;
  paidByMemberId?: string; categoryHint?: string;
  createExpense?: boolean;            // coste nuevo: por defecto true si hay proveedor activo; ya registrado: solo true explícito
}, t): Promise<Cost>                   // idempotente por `source`: si existe, actualiza
updateCost(ctx, source: EntityRef, patch, t): Promise<Cost>       // lanza COST_LOCKED_* si el gasto enlazado no lo admite
removeCost(ctx, source: EntityRef, opts?: { deleteExpense?: boolean }): Promise<{ expense: "none" | "deleted" | "kept" }>
getCostFor(ctx, source: EntityRef, t): Promise<Cost | null>
listCostsBySubject(ctx, subject: EntityRef, range, t): Promise<Cost[]>
sumCostsBySubject(ctx, subject: EntityRef, range?): Promise<{ totalCents: number; count: number }>
```

Se llaman con `{ ...ctx, db: tx }` DENTRO de la transacción del módulo y después de su `requirePermission`. Un módulo con entidades `costable` declara en su descriptor `costs.readPermission` (quién ve sus costes) y, en cada entidad, `costReceiptRoles`: los papeles de adjunto que son su factura o su ticket.

Puerto que implementa **solo** `expenses` (`providers.costs`):

```ts
export interface CostProvider {
  create(ctx, cost: CostRecord, attachmentIds: string[]): Promise<{ providerRefId: string; existed: boolean }>;
  update(ctx, providerRefId: string, changes): Promise<void>;                        // solo lo que cambia
  remove(ctx, providerRefId: string, opts?: { keep?: boolean }): Promise<{ deleted: boolean }>;
  release(ctx, source: EntityRef): Promise<{ released: boolean }>;                   // vacía la procedencia; también con Gastos desactivado
  claim(ctx, providerRefId: string): Promise<CostSharedFields & { currency; origin }>; // bloquea el gasto con las reglas de editarlo
  describe(ctx, providerRefIds: string[], t): Promise<Array<{ providerRefId: string; href: string; editHref: string | null; settled: boolean; splitSummary: string }>>;
}
```

Orden de bloqueo, en los dos sentidos: `lockCostSource` (clave del origen) → gasto → hogar y miembros → `core_cost`.

Reglas:

1. **Con Gastos activo**: `recordCost` llama a `CostProvider.create`, que crea un gasto normal (pagador = `paidByMemberId` o el miembro actual; reparto = el predeterminado del hogar; categoría según `categoryHint`; la factura o el ticket, y ningún otro adjunto, enlazados también al gasto: los que tienen un papel de `costReceiptRoles`; los demás los vería quien solo tiene acceso a Gastos) y guarda `providerRefId`. El formulario del módulo de origen muestra el componente del núcleo `<CostField />` (existe en web y en aplicación; su lógica está en `useCostField` de `@fogarr/core/client`) (importe, fecha, pagador, casilla «Añadir a Gastos») y, tras guardar, `<CostBadge />` con el enlace «Ajustar reparto» (`editHref`). El reparto fino se hace siempre en la pantalla de Gastos, no se duplica.
2. **Con Gastos inactivo** (o con `createExpense: false`): el coste queda `UNLINKED`. Los totales por mascota, vehículo o elemento del hogar siguen funcionando con `sumCostsBySubject`. Si más tarde se activa Gastos, no se generan gastos retroactivos automáticamente; el núcleo ofrece la acción «Pasar a Gastos» por coste o en bloque.
3. **Sincronización inversa**: cuando un gasto enlazado se edita o se borra en Gastos, `expenses` llama a `costs.syncFromProvider(ctx, providerRefId, source, { amountCents, date, paidByMemberId } | { deleted: true })` en la misma transacción. El núcleo actualiza `core_cost` (o lo pasa a `DETACHED`; el de un gasto imputado, regla 9, lo borra) y emite `core.cost.updated` / `core.cost.detached`, que el módulo de origen puede consumir. Así el importe **nunca diverge**: con gasto enlazado, la fuente de verdad es el gasto.
4. El gasto guarda la procedencia como `EntityRef` genérica (`originModule`, `originType`, `originId` en `expenses_expense`), que pinta con `resolveEntities()` («Viene de: Revisión anual · Seat León»). Gastos no sabe qué es un vehículo.
5. Borrar la entidad de origen llama a `removeCost`; por defecto **no** borra el gasto si ya está liquidado, si el hogar o el permiso del miembro no lo admiten o si Gastos está desactivado (queda con la procedencia vacía).
6. Eventos del núcleo: `core.cost.recorded`, `core.cost.updated`, `core.cost.removed`, `core.cost.detached`.
7. **El proveedor rechaza la creación**: si `CostProvider.create` lanza `PolicyError` (p. ej. `HOUSEHOLD_NOT_WRITABLE` en un hogar `SETTLING` o `ARCHIVED`) o `ForbiddenError` (el miembro no puede crear gastos), `recordCost` **no falla**: guarda el coste como `UNLINKED`, devuelve `Cost` con `warning: { code: "COST_NOT_LINKED", reason: "POLICY" | "FORBIDDEN" }`, y el módulo de origen sigue adelante (la intervención o el repostaje se guardan). La interfaz muestra el aviso junto al `<CostBadge />` y el coste puede enlazarse después con «Pasar a Gastos». Cualquier otro error del proveedor (validación, fallo inesperado) **sí** se propaga y revierte la operación del módulo de origen.
8. **El gasto enlazado no admite el cambio**: un coste enlazado y su gasto nunca dicen importes distintos. Si Gastos rechaza el nuevo importe, fecha o pagador, `updateCost` (y `recordCost` sobre un coste enlazado) lanza `COST_LOCKED_SETTLING`, `_ARCHIVED`, `_FORBIDDEN`, `_SPLIT` o `_ZERO` (409, `COST_LOCKED_ERRORS`) y no se guarda nada, tampoco la operación del módulo, que **no debe capturar el error**. Lo que no toca esos tres datos se guarda siempre. Excepción: con Gastos desactivado, el coste se guarda, pasa a `UNLINKED` y lleva `warning` con `reason: "INACTIVE"`.
9. **Imputar un gasto ya creado** (RF-NUC-174): el coste nace con `source` = el propio gasto (`expenses`, `expense`, id) y `subject` = la entidad elegida, ya `LINKED`; `isAllocatedCost(cost)` lo distingue. Lo escriben solo `allocateCost` y `deallocateCost`, y le valen las reglas 3 y 8. Vive lo que su gasto: `syncFromProvider` con `deleted` lo borra, aunque el módulo de la entidad esté desactivado, así que nunca queda `DETACHED`. Bloqueos: clave del origen → gasto → hogar → clave del destino → coste. Emite, además de `recorded` y `removed`, `core.cost.allocated` y `core.cost.deallocated`, que sí se auditan.
10. **La copia del importe del módulo**: un registro que guarda su importe lo declara en `providers.costCopies` (leerlo, con bloqueo o sin él, y escribirlo). El núcleo lo iguala con `core_cost` en tres momentos: al recibir `core.cost.updated` (`followCostUpdated(moduleId)`), al reactivar el módulo en un hogar (dentro de esa transacción, antes de `onEnable`) y cada día (`core.costs.sync`), por un módulo retirado que vuelve o una entrega fallida. Bloquea el registro y después lee el coste, así que no pisa un cambio posterior del módulo; no toca `updatedAt` ni la fecha.

Para que una entidad admita gastos imputados, su módulo:

- declara `costAllocationPermission` en su `EntityDef` (el permiso para registrar costes en ella) y `costs.readPermission` en el descriptor;
- aporta `providers.costTargets`: `search(ctx, { entityType, query, limit })` devuelve ids, sin lo retirado o archivado; el título y la visibilidad los pone su resolutor;
- llama a `removeAllocationsFor(ctx, ref, { tx })` en la transacción que borra la entidad;
- suma lo imputado en sus totales: `sumCostsBySubject` ya lo incluye y `sumAllocatedCosts` lo da aparte.

### 6.9 Dispositivos — `@/core/devices`

Cada instalación emparejada de la aplicación es una fila de `core_device` (usuario, nombre, plataforma, versión de la aplicación, revisión de API, hashes de los *tokens*, *token* push, último uso, revocación). `core_device_pairing` guarda los códigos de emparejamiento de un solo uso. Los dispositivos son **del usuario, no del hogar**: un dispositivo ve todos los hogares de su usuario. Flujos y reglas en `05-clientes-y-api.md` (apartado 4) y `03-tenancy-y-seguridad.md` (apartado 5.2). Los módulos no usan este servicio.

### 6.10 Sincronización — `@/core/sync`

Da a la aplicación lectura y escritura sin conexión para los módulos de nivel `replica` (`05-clientes-y-api.md`, apartado 6).

```ts
// Dentro de la transacción de la escritura, UNA vez, después de todas sus escrituras y antes de `emit`.
recordChanges(tx, ctx, records: { ref: EntityRef; op: "UPSERT" | "DELETE"; audience?: string[] | null }[]): Promise<void>
recordChange(tx, ctx, ref, op, audience?): Promise<void>                        // lo mismo, con un solo cambio

export interface SyncProvider {
  scope: string;                                   // = id del módulo
  permission: string;                              // lectura que exige el ámbito
  entities: Record<string, WritableTable>;         // tipo de entidad → su tabla
  load(ctx, entityType, ids): Promise<SyncEntity[]>;                            // sin las que no existen o el miembro NO ve
  snapshot(ctx, { cursor, limit }): Promise<{ entities: SyncEntity[]; nextCursor: string | null }>;   // orden estable por clave
}
```

- `recordChanges` reserva las revisiones en `core_household.syncRevision` (el bloqueo de esa fila, hasta confirmar, hace que las revisiones se confirmen en orden) y anota los cambios en `core_sync_change`. Va al final porque ese bloqueo pone en fila las escrituras del hogar.
- `audience` son los miembros a los que se entrega el cambio (`null`, todo el hogar). Al cambiar quién ve una entidad, se pasan los de antes y los de después: quien deja de verla recibe un `DELETE` sin datos, y a los demás no les llega ni el identificador.
- El registro dice QUÉ cambió; los datos se cargan con `load` al servir, con la visibilidad de ese momento.
- Un módulo de nivel `replica` lo llama en **toda** escritura de sus tablas replicadas. En las pruebas de integración unos disparadores (`core/testing/sync-guard.ts`) rechazan al confirmar la fila que cambie sin anotarse; `modules/sync-coverage.test.ts` recorre el código.
- Ruta del núcleo: `GET /api/v1/households/{householdId}/sync?scope=&since=&cursor=&limit=`.
- El registro se conserva 90 días (trabajo `core.sync.prune`). `core_household.syncFloorRevision` es la revisión hasta la que ya no está completo: un cursor anterior recibe la instantánea. Restaurar una copia y el importador de killbill lo reinician (`resetSyncLog` o su SQL).

### 6.11 Infraestructura compartida

**Eventos — `@/core/events`** ([`0010`](../decisiones/0010-bus-de-eventos.md))

```ts
emit(ctx, "vehicles.vehicle.created", payload, { tx, summaryKey?, summaryParams?, changes?, ref? }): Promise<void>
```

- Nombre: `<ownerId>.<entidad>.<verboEnPasado>` (`expenses.expense.created`, `core.member.joined`). Los de un módulo se declaran en su descriptor; los del núcleo, en `@fogarr/core/kernel` (`CORE_EVENT_DEFS`).
- Solo en el servidor. `emit` se llama **dentro de la transacción de la escritura**, pasando su cliente en `tx`: valida el payload con el esquema zod del evento, inserta la entrada de actividad si `audit: true` y **una fila de `core_event_outbox` por suscriptor**. Si la transacción se deshace no queda nada; si se confirma, queda todo. Un evento sin declarar o un payload no válido lanzan y deshacen la escritura.
- Entrega: tras confirmar, cada fila pendiente se convierte en un **trabajo pg-boss** (`event.<nombre>.<móduloConsumidor>`) y se borra; el trabajo ejecuta al suscriptor con los reintentos de la cola. Lo hacen el proceso que emitió, enseguida, y el trabajo `core.events.dispatch` cada minuto. Con la cola parada las filas esperan en la tabla. Un suscriptor puede declararse `mode: "inline"` solo si es rápido y su fallo no debe afectar a nadie (se captura, se registra y no se reintenta).
- El suscriptor recibe un `EventDelivery` (`id`, `event`, `householdId`, `payload`, `actor`, `occurredAt`, `db` acotado al hogar, `now`), **no un `HouseholdContext`** (el actor de sistema está sin decidir). No se ejecuta en un hogar donde su módulo no está activo: esa entrega se descarta y, si importa, el módulo se pone al día en su `lifecycle.onEnable` o en un trabajo. Las de un módulo retirado de la instancia (`FOGARR_DISABLED_MODULES`) esperan en la tabla y se entregan cuando vuelve.
- Garantía: **al menos una vez y sin orden**. Un manejador debe ser idempotente; `EventDelivery.id` es el mismo en cada repetición. El fallo de un suscriptor no afecta a quien emitió ni a los demás, y nunca duplica la auditoría (se escribe al emitir).
- Los payloads llevan identificadores, enumerados y cambios de ajustes: nunca secretos, tokens ni importes con nombres. Los esquemas del núcleo son estrictos.

**Trabajos — `@/core/jobs`** (pg-boss; [`0009`](../decisiones/0009-trabajos-y-copias.md)): `defineJob({ name: "<ownerId>.<nombre>", cron?, handler, retryLimit?, retryDelaySeconds?, expireInSeconds?, exclusive?, catchUp? })` en el manifiesto de servidor (`jobs`); los del núcleo, en `coreJobs()` de `src/bootstrap.ts`. `handler` es perezoso (`() => Promise<(payload, run) => Promise<void>>`) y `run` trae `id`, `attempt`, `signal` (se aborta en la parada) y `now` (reloj inyectado). Por defecto: 3 reintentos con espera creciente desde 30 s y 15 minutos de plazo; un trabajo con `cron` es exclusivo (no se solapa consigo mismo, tampoco entre procesos) y su programación se interpreta en la zona horaria del proceso (`TZ`). Los manejadores deben ser idempotentes. Los datos de un trabajo no llevan secretos y **no se registran**. `jobs.enqueue(name, payload)` devuelve `null` si la cola no está en marcha o el trabajo exclusivo ya está en cola. `forEachHousehold(moduleId, { now, signal?, statuses? }, fn)` recorre los hogares con el módulo activado (por defecto, solo los `ACTIVE`) y entrega a `fn` un `HouseholdJobScope`: el hogar, su `db` acotada, `actor: { kind: "system", memberId: null }` y `now`. **No** es un `HouseholdContext`: no lleva miembro ni permisos, así que un trabajo no puede llamar a los servicios pensados para una persona ([`0012`](../decisiones/0012-trabajos-de-hogar.md)). Un hogar que falla no detiene a los demás; al acabar, el trabajo lanza para reintentarse.

**API HTTP — `@/core/http`**: la API se sirve desde un único manejador oRPC (`OpenAPIHandler`) que implementa el contrato completo (`@fogarr/api`) y que `app.ts` monta bajo `/api/v1` (apartado 2.1). Cada módulo implementa su parte en `apps/server/src/modules/<id>/api/router.ts` con el objeto `api` del núcleo:

```ts
// apps/server/src/modules/vehicles/api/router.ts
import { api } from "@/core/http";
import { createVehicle, listVehicles } from "../server/vehicles.service";

export const vehiclesRouter = api.vehicles.router({
  vehicles: {
    list: api.vehicles.vehicles.list.handler(({ input, context }) => listVehicles(context.ctx, input)),
    create: api.vehicles.vehicles.create.handler(({ input, context }) => createVehicle(context.ctx, input)),
  },
});
```

`api` aplica a toda ruta, a partir de los metadatos del contrato (`module`, `permission`, `public`, `since`): actor autenticado (sesión, dispositivo o clave de API), versión mínima de cliente, hogar y pertenencia, módulo activo, permiso, límite de peticiones, idempotencia (`Idempotency-Key`, solo en los procedimientos `offline: true`; `05-clientes-y-api.md`, apartado 6.4) y traducción de errores. La validación de entrada y salida la hacen los esquemas del contrato. **Un manejador no contiene lógica: llama a un servicio.** Formato de respuestas y errores: `05-clientes-y-api.md`, apartado 2.2.

**Tiempo real — `@/core/realtime`**: `publish(ctx, topic, payload)` (usa `NOTIFY`) y `GET /api/v1/households/{householdId}/stream?topics=...` (SSE). **Es una ruta del contrato** (`realtime.stream`, con sus metadatos y sus guardas como cualquier otra, y presente en `openapi.json`): la salida se declara con `eventIterator(...)` de `@orpc/contract`, el manejador es un generador asíncrono y `OpenAPIHandler` lo emite como `text/event-stream`. No se usa `streamSSE` de `hono/streaming` ni ninguna ruta de Hono suelta, así que no hay excepción a «todo es contrato». El generador termina con la señal de cancelación de la petición y con la parada del proceso (apartado 2.1). Tema: `<moduleId>.<entityType>.<entityId>`. *Hook* compartido `useLiveTopic(topic, onMessage)` en `@fogarr/core/client`; cada cliente aporta el transporte (la web, `EventSource` con la cookie de sesión; la aplicación, `fetch` en modo *streaming*, solo en primer plano).

**MCP — `@/core/mcp`** (`docs/cambios/2026-12-20-servidor-mcp.md`): un único punto `POST /api/mcp`, sin estado, servido con el transporte web estándar del SDK (`WebStandardStreamableHTTPServerTransport`) y autenticado solo con claves de API. Cada módulo **declara** sus herramientas en `providers.mcp` (`defineMcpTool`, nombre `<moduleId>_<verbo>_<objeto>`): título, descripción, acceso (`read`, `write` o `destructive`), permiso, entrada zod y un manejador que llama a los **servicios** del módulo con un `HouseholdContext` (`actor.kind = "api"`), no a la API por HTTP. El núcleo aplica a todas la misma cadena que la API: entrada (con `householdId` e `idempotencyKey`, que añade él) → contexto de hogar → módulo activo → permiso → idempotencia → servicio → traducción de errores → importes legibles. Un módulo inactivo responde `MODULE_DISABLED`; un hogar ajeno, `NOT_FOUND`. Un módulo nuevo solo escribe `mcp/tools.ts`, lo enlaza en su manifiesto y prueba cada herramienta con `createMcpHarness` (`core/testing/mcp.ts`). Los **recursos** (`providers.mcpResources`) y las **plantillas** (`providers.mcpPrompts`) se declaran igual y pasan por la misma cadena, sin idempotencia porque no escriben (RF-NUC-146).

**Búsqueda — `@/core/search`**: `providers.search` (`SearchProvider`: qué entidades busca, `search` y, si hay pantalla, `moreHref`), expuesta en `GET /api/v1/households/{householdId}/search`. Sin índice ni extensiones de PostgreSQL: el módulo compara con `matchesSearch(eb, { raw, stored }, query)`, que quita tildes y mayúsculas, y filtra en la consulta lo que el miembro no ve. El núcleo llama a cada fuente en una transacción de solo lectura con 800 ms de plazo, cuatro a la vez en todo el proceso, y pasa cada resultado por el `readPermission` de su entidad y por su resolutor. Un módulo sin `providers.search`, o que no decide sobre una de sus entidades, hace fallar `registry.test.ts`.

**Panel**: cada módulo declara sus widgets en `descriptor.dashboard` y aporta un componente por cliente (apartado 3.4). El panel de la web y el de la aplicación pintan los widgets de los módulos activos para los que el miembro tiene permiso, en el orden que él haya elegido (`arrangeWidgets` de `@fogarr/core/kernel`, RF-NUC-65). Las acciones del botón «+» salen igual de `descriptor.quickActions` (`quickActionsFor`).

**Entidades**: `resolveEntities(ctx, input)` (`apps/server/src/core/entities/`) en el servidor y `POST /api/v1/households/{householdId}/entities/resolve` para los clientes; devuelven `{ items: [{ ref, title, subtitle?, icon, href }], nextCursor: null }` con el título listo para pintar y el `href` completo (`/h/{householdId}/…`); lo que no existe, es de un módulo inactivo o el miembro no puede ver se omite sin error (RF-NUC-164). Del núcleo solo se resuelve `member`. El `href` es el que devuelve el `EntityResolver` del módulo si lo aporta (ruta canónica de una entidad hija, que depende de su padre) y, si no, `EntityDef.href(id)` del descriptor. Todo lo que el servidor compone con una entidad (notificaciones, agenda, búsqueda, procedencia de un gasto) usa `resolveEntities`, así que lleva la ruta canónica. **Convención única de respaldo**: cuando un cliente solo tiene el `EntityRef` (un enlace guardado, un aviso antiguo) usa `EntityDef.href`, que para entidades hijas es siempre `/<moduleId>/go/{entityType}/{entityId}`: una ruta sin interfaz propia, presente en web y aplicación, que resuelve la entidad y sustituye la ruta por la canónica. Ningún módulo inventa otro esquema de redirección.

### 6.12 Contactos — `@/core/contacts`

**Fase 6a; RF-NUC-165 y RF-NUC-166** (`docs/cambios/2026-12-20-contactos-y-archivador.md`; servidor y web; la aplicación, pendiente). Una sola agenda por hogar; ningún módulo tiene su tabla de contactos o proveedores ([`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md)). Tabla `core_contact` y catálogo de tipos: `docs/spec/01-nucleo.md`, apartado 4.5.

```ts
getContacts(ctx, ids: string[]): Promise<Map<string, ContactSummary>>   // id, name, kinds, phone, phoneAlt, emergencyPhone, archivedAt; omite los que no existen
assertContact(ctx, id: string): Promise<void>                           // lanza NotFoundError si no es del hogar

export interface ContactUsageProvider {                                 // providers.contactUsage
  count(ctx: HouseholdContext, contactId: string): Promise<number>;
  list(ctx: HouseholdContext, contactId: string, page: { cursor?: string; limit: number }): Promise<EntityRef[]>;
}
```

- El módulo guarda `<papel>ContactId` (`contactId` si solo hay un papel) con clave compuesta `("householdId", "contactId")` → `core_contact ("householdId", "id")` `ON DELETE SET NULL ("contactId")`. No copia el nombre ni el teléfono, y toda escritura que reciba uno llama a `assertContact`.
- Un módulo que enlaza contactos aporta `providers.contactUsage`. `list` solo se consulta si el módulo está activo y el miembro tiene acceso a él. `count`, que alimenta el aviso al borrar, se consulta siempre: devuelve un número y no revela qué registros son. Si falla, se omite y el aviso dice que el recuento puede estar incompleto.
- Componente del núcleo `<ContactPicker value onChange kinds />`, en la web y en la aplicación, con alta al vuelo.
- Herramienta MCP del núcleo, de solo lectura: `core_find_contact` (RF-NUC-165).
- Rutas: `contacts.*`. Eventos: `core.contact.created`, `.updated` y `.deleted`. Entidad `core`/`contact`.

### 6.13 Documentos — `@/core/documents`

**Fase 6a; RF-NUC-75, RF-NUC-76 y RF-NUC-167** (`docs/cambios/2026-12-20-contactos-y-archivador.md`; servidor y web; la aplicación, pendiente). El archivador del hogar: documentos generales y documentos de las entidades de los módulos, en `core_document`. Los ficheros siguen siendo adjuntos (apartado 6.3).

```ts
listDocumentsFor(ctx, ref: EntityRef): Promise<Document[]>
listExpiringDocuments(ctx, opts: { moduleId: ModuleId; before: string }): Promise<Document[]>   // de todas las entidades del módulo; sin archivados
archiveDocumentsFor(ctx, ref: EntityRef, opts?: { tx?: TenantDb }): Promise<void>               // al archivar la entidad
restoreDocumentsFor(ctx, ref: EntityRef, opts?: { tx?: TenantDb }): Promise<void>               // al recuperarla: solo los que archivó la anterior
removeDocumentsFor(ctx, refs: EntityRef | EntityRef[], opts?: { tx?: TenantDb }): Promise<void> // al borrarla, con lo que se va en cascada; después de bloquear sus filas y sus costes
```

- El módulo declara sus tipos en `descriptor.documentKinds`; los del núcleo valen para todos. No guarda identificadores de documentos ni tiene tablas propias.
- **Archivar en bloque**: `archiveDocumentsFor` marca los que archiva con `archivedWithSubject`; `restoreDocumentsFor` recupera solo esos, de modo que un documento que una persona archivó antes a mano sigue archivado.
- **Acceso**: siempre `core.document.*`; un documento con entidad exige **además** acceso a su módulo, de lectura para verlo y de escritura para crearlo, cambiarlo o borrarlo, y el `permission` de su tipo si lo declara. Vale también para descargar sus ficheros y para las dos funciones de lectura. `archiveDocumentsFor`, `restoreDocumentsFor` y `removeDocumentsFor` no piden `core.document.*`: las llama el servicio del módulo tras su propio `requirePermission` sobre la entidad.
- **Una sola regla de lectura**: `@/core/document-access` (`canReadDocument`, `whereDocumentReadable`), sin dependencias de otros servicios, la usan el archivador, los adjuntos, los recordatorios, la bandeja y la actividad.
- **Adjuntos de módulos en el archivador**: los `document` e `invoice` enlazados directamente a una entidad se muestran, y se descargan, con el `readPermission` de su `EntityDef`.
- **Caducidad**: con `expiresOn`, el núcleo crea el recordatorio `core.document.expiry` (`dedupeKey` `core:document:<id>`, 30 y 7 días antes). El módulo no crea ninguno.
- No son documentos, y siguen en su módulo, las entidades con lógica propia: pólizas, garantías, contratos, ITV, vacunas.
- Componente del núcleo `<DocumentList subject={ref} />`, en la web y en la aplicación. Rutas: `documents.*`. Eventos: `core.document.created`, `.updated` y `.deleted`. Entidad `core`/`document`.

### 6.14 Turnos — `@/core/rotations`

**Fase 6a (RF-NUC-168; `docs/cambios/2026-12-20-turnos-y-rutinas.md`).** Rotación de asignados para recordatorios, con o sin `recurrence`. Tablas `core_rotation` y `core_rotation_member`.

```ts
type RotationInput = { mode: "OCCURRENCE" | "DAY" | "WEEK"; memberIds: string[]; anchorDate?: string; currentMemberId?: string };

upsertRotation(ctx, ref: EntityRef, input: RotationInput, opts?: { tx?: TenantDb }): Promise<Rotation>   // una por entidad
getRotationFor(ctx, ref: EntityRef): Promise<Rotation | null>
getRotationsFor(ctx, refs: EntityRef[]): Promise<Rotation[]>            // por lotes; cada Rotation lleva su ref, sus miembros en orden y el miembro de turno
listRotationsByCurrentMember(ctx, memberId: string, opts: { moduleId: ModuleId }): Promise<Rotation[]>   // a quién le toca hoy
removeRotation(ctx, ref: EntityRef, opts?: { tx?: TenantDb }): Promise<void>

// @fogarr/core/lib/rotation — puro: el mismo cálculo en el servidor, la web y la aplicación
assigneeFor(rotation: Rotation, date: string): string | null            // DAY y WEEK: floor(periodos desde anchorDate) mod n
nextAssignee(members: string[], current: string | null): string | null  // OCCURRENCE: el siguiente de la lista
```

- El módulo llama a `upsertRotation` y pasa el `rotationId` resultante a `reminders.upsert`; el núcleo pone como único asignado a quien le toca y mueve el turno al completar u omitir.
- `OCCURRENCE` avanza una vez por ocurrencia, en la misma actualización condicional que la cierra. `DAY` y `WEEK` (de lunes a domingo) salen de la fecha prevista y no dependen de si se hizo.
- Las bajas de miembros las resuelve el núcleo: los módulos no consumen `core.member.left` para rotar.
- Un módulo que lleve su propia periodicidad, como las tareas de Mantenimiento, usa `assigneeFor` y `nextAssignee`, nunca un cálculo propio.

### 6.15 Propuestas a listas — `@/core/list-proposals`

**Construido (fase 6a; RF-NUC-170 y RF-NUC-171; `docs/cambios/2026-12-20-propuestas-a-listas.md`).** Un módulo propone y una persona confirma; nada entra solo en una lista. Como en los costes, el núcleo es dueño de la propuesta y Listas se enchufa como destino. Tabla `core_list_proposal`.

```ts
propose(ctx, input: { source: EntityRef; text: string; quantity?: string; note?: string; dedupeKey: string },
  opts?: { tx?: TenantDb; accept?: { listId?: string; proposalId?: string } }):
  Promise<{ available: false } | { available: true; proposalId: string; accepted?: { itemRef: EntityRef; href: string } }>
proposeFrom(origin: { householdId: string; db: TenantDb; now: Date }, input, opts?: { tx?: TenantDb }): Promise<…>   // desde un trabajo de hogar o la entrega de un evento; sin accept: no hay quien confirme
withdraw(ctx, source: EntityRef, opts?: { tx?: TenantDb }): Promise<void>   // elimina las pendientes de esa entidad

export interface ListTargetProvider {                                    // providers.listTarget, solo `lists`
  readonly readPermission: string;                                       // ver las propuestas (`lists.list.read`)
  readonly decidePermission: string;                                     // aceptarlas y descartarlas (`lists.item.create`)
  visibleItems(ctx: HouseholdContext, itemIds: readonly string[]): Promise<Set<string>>;   // qué elementos ve el miembro
  listTargets(ctx: HouseholdContext): Promise<Array<{ listId: string; name: string; isDefault: boolean }>>;
  addItem(ctx: HouseholdContext, input: { listId?: string; text: string; quantity?: string; note?: string }):
    Promise<{ itemRef: EntityRef; href: string }>;                       // exige el permiso de Listas de quien confirma
  lockTargets(ctx: HouseholdContext, listIds: ReadonlyArray<string | undefined>): Promise<void>;   // bloquea varias listas, en orden
}
```

- `text` mide de 1 a 120 caracteres, como el nombre de un elemento de Listas. Con la misma `dedupeKey` pendiente no se crea otra.
- Quien acepta varias en una transacción llama antes a `lockListTargets(ctx, listIds, { tx })`: si no, se interbloquea con quien escribe en la segunda lista.
- Sin Listas activo, `propose` no escribe nada y devuelve `{ available: false }`: el módulo sigue igual y su interfaz no muestra el botón.
- Al pulsar «Añadir a la lista», el cliente abre la confirmación; al aceptarla hay dos formas. Con `accept`, el procedimiento del módulo crea la propuesta y la acepta en la misma transacción, con el permiso de Listas de esa persona (si no lo tiene, `ForbiddenError` y no queda nada). Sin `accept`, el módulo solo propone y el cliente confirma con `listProposals.accept`; si se queda a medias, la propuesta sigue pendiente. Con una propuesta pendiente de la misma `dedupeKey`, `accept` acepta esa; si la persona tenía delante una pendiente, el módulo pasa su `proposalId` y, si otro la decidió mientras tanto, recibe 409 `PROPOSAL_ALREADY_DECIDED` (con `decidedByYou`) en vez de crear otra. Sin pendiente se crea otra (es otra intención): el reintento de la petición lo cubre la `Idempotency-Key` de la ruta del módulo, que debe ser `offline: true`. La `dedupeKey` es de cada módulo de origen. `propose` y `withdraw` van ANTES del `recordChanges` del módulo, que bloquea el hogar.
- `accept` marca la propuesta con una actualización condicional y llama a `addItem` en la misma transacción: dos confirmaciones a la vez añaden un elemento.
- Eventos: `core.listProposal.created`, `.accepted` y `.dismissed`, sin auditoría.
- `addItem` recibe `ctx.db` YA dentro de la transacción del núcleo y no abre otra; aceptar bloquea la propuesta (`FOR UPDATE`), llama a `addItem` y la marca: un error de Listas la deja pendiente.
- Réplica (RF-NUC-161): las pendientes son la entidad `listProposal` del ámbito del módulo proveedor (`lists`), para todo el hogar; el núcleo las anota solo si ese ámbito la declara. Decididas o retiradas llegan como retirada.

## 7. Anatomía interna de un módulo

```
packages/modules/vehicles/                 # COMPARTIDO: servidor, web y aplicación
├── package.json                           # name: @fogarr/module-vehicles
└── src/
    ├── descriptor.ts
    ├── domain/
    │   ├── types.ts                       # tipos de dominio y esquemas zod de entrada y salida (createVehicleSchema, vehicleSchema…)
    │   ├── service-intervals.ts           # lógica pura
    │   └── service-intervals.test.ts
    ├── contract/
    │   └── index.ts                       # vehiclesContract
    ├── client/
    │   ├── api.ts                         # useVehiclesApi(): utilidades de consulta tipadas con el contrato del módulo
    │   ├── use-vehicles.ts                # consultas y mutaciones (TanStack Query)
    │   ├── use-vehicle-form.ts            # lógica de formulario (react-hook-form + esquema zod), sin interfaz
    │   └── use-vehicle-form.test.ts
    └── i18n/{es,gl,en}.json

apps/server/src/modules/vehicles/          # SERVIDOR (sin interfaz)
├── manifest.ts
├── server/
│   ├── vehicles.service.ts                # funciones públicas: (ctx, input) → resultado. Permisos, transacción, eventos
│   ├── vehicles.repo.ts                   # consultas Kysely (siempre con ctx.db)
│   ├── resolvers.ts                       # EntityResolver
│   ├── calendar.ts                        # CalendarProvider
│   ├── jobs.ts
│   └── vehicles.service.int.test.ts
├── api/
│   ├── router.ts                          # implementación del contrato
│   └── router.int.test.ts
├── mcp/tools.ts
└── seed.ts

apps/web/src/modules/vehicles/             # WEB
├── manifest.ts                            # WebModuleManifest: widgets y mensajes
├── pages/                                 # vehicle-list-page.tsx, vehicle-detail-page.tsx, …
├── components/
└── widgets/
apps/web/src/routes/_app/h/$householdId/vehicles/   # ficheros finos de ruta + route.tsx (guarda de módulo)

apps/mobile/src/modules/vehicles/          # APLICACIÓN
├── manifest.ts
├── screens/                               # vehicle-list-screen.tsx, vehicle-detail-screen.tsx, …
├── components/
└── widgets/
apps/mobile/src/app/(app)/h/[householdId]/(tabs)/vehicles/  # ficheros finos de ruta
```

Flujo de una escritura (web y aplicación, idéntico hasta la red): pantalla → *hook* compartido de `@fogarr/module-<id>/client` → cliente tipado del contrato → `POST /api/v1/...` → `@/core/http` (actor, hogar, módulo, permiso, validación) → `api/router.ts` → `server/*.service.ts` (reglas, transacción, llamadas al núcleo, `recordChange` si procede) → `server/*.repo.ts` y, en esa misma transacción, `emit(..., { tx })` → tras confirmar: `publish(...)`. En la aplicación, si el procedimiento es `offline: true` y no hay conexión, el *hook* aplica el cambio de forma optimista y lo deja en la cola de escrituras.

Flujo de una lectura (**el mismo en web y aplicación**): pantalla → *hook* compartido → cliente tipado → `GET /api/v1/...` → servicio.

- En la web, el `loader` de la ruta puede **precargar** la consulta (`ensureQueryData`) para que la página pinte sin parpadeo; el *hook* lee después de la misma caché.
- En la aplicación, los módulos de nivel `replica` leen de la réplica local a través del mismo *hook*.

Regla para los servicios: **las funciones públicas de un servicio devuelven los tipos de salida definidos en `domain/types.ts`**, nunca filas de la base de datos. Así la API, MCP y la sincronización ven el mismo modelo.

## 8. Lista de comprobación para especificar un módulo

Cada especificación de módulo (`docs/spec/`) debe incluir, en este orden:

1. Objetivo y alcance.
2. Entidades y modelo de datos completo (tablas, columnas, restricciones e índices) siguiendo el apartado 5.
3. **Descriptor** (permisos, navegación, entidades, eventos emitidos, widgets, ajustes, nivel sin conexión) y **manifiesto de servidor** (eventos consumidos, trabajos, proveedores). Los manifiestos de la web y de la aplicación no se especifican: se deducen de los widgets declarados.
4. Reglas de negocio de `domain/`, indicando cuáles se ejecutan también en los clientes (previsualizaciones, validaciones de formulario).
5. **Contrato de API**: por cada ruta, nombre de procedimiento, método y ruta, permiso, entrada, salida, errores propios, `since` y si es `offline: true`.
6. ***Hooks* compartidos** de `client/` con lógica no trivial (editores, asistentes).
7. **Pantallas**, cada una marcada `web + app` o `solo web`, con su ruta (común a ambos clientes) y las diferencias de presentación entre web y aplicación si las hay. La especificación no nombra componentes de servidor: toda pantalla web es una página de la SPA que lee por la API.
8. **Comportamiento sin conexión** en la aplicación: qué se ve, qué se puede encolar y cómo se resuelven los conflictos.
9. Uso de cada servicio del núcleo (adjuntos, contactos, documentos y sus tipos, recordatorios y rutinas, turnos, propuestas a listas, notificaciones —con el texto del aviso push—, calendario, costes, sincronización). Un módulo no define tablas propias de contactos, documentos ni turnos.
10. Herramientas MCP, que se entregan con la primera versión del módulo, igual que sus pantallas en la web y en la aplicación.
11. Casos de prueba obligatorios, incluido el de aislamiento entre hogares.
12. Si procede, mapeo de migración desde killbill.

