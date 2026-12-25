# 05 · Clientes y API

> Prescriptivo (revisión 3: servidor Hono + web Vite + aplicación Expo). Define cómo se construyen las dos interfaces (la web y la aplicación de Android e iOS), la API como contrato entre servidor y clientes, la compatibilidad entre versiones, la autenticación de dispositivos móviles, la distribución en tiendas, las notificaciones push, el uso sin conexión y el orden de construcción. Las versiones están en `01-stack.md`; la estructura de carpetas y el contrato de módulo, en `02-arquitectura-modular.md`; el detalle de seguridad, en `03-tenancy-y-seguridad.md`.

Vocabulario de este documento:

| Término | Significado |
|---|---|
| **Servidor** | La instalación de fogarr de cada usuario (`apps/server`, Hono sobre Node): API + trabajador + MCP, y los estáticos de la web |
| **Web** | La interfaz de navegador (`apps/web`): una SPA React + Vite que el servidor entrega como ficheros estáticos |
| **Aplicación** | La aplicación nativa de Android e iOS (`apps/mobile`, React Native con Expo). Es **un solo código** para las dos plataformas |
| **Contrato** | La definición tipada de la API (`@fogarr/api`), compartida por servidor, web y aplicación |
| **Dispositivo** | Una instalación de la aplicación emparejada con un servidor y un usuario (`core_device`) |

## 1. Cómo se construyen los clientes

### 1.1 Opciones comparadas

| Criterio | (a) Servidor API + SPA React DOM (web) + Expo (móvil) + paquetes compartidos | (b) Expo universal (React Native Web) + servidor API | (c) Capacitor o WebView empaquetando la web | (d) Flutter + servidor API |
|---|---|---|---|---|
| Una persona + agentes de IA | Un lenguaje, un repositorio. **Dos capas de pantallas** | Un lenguaje, una capa de pantallas, con Metro y `react-native-web` en el camino crítico de la web | Un solo código de interfaz | Dos lenguajes (Dart + TypeScript); reglas duplicadas |
| Cámara para tickets | Nativa (`expo-camera`): enfoque, linterna, resolución completa | Nativa en móvil; `<input capture>` en web | La del WebView (`<input capture>` o complemento); peor control | Nativa |
| Notificaciones push | Nativas (FCM/APNs) | Nativas | Complemento nativo; viable | Nativas, pero sin el servicio de Expo: relé propio |
| Sin conexión (listas en el súper) | SQLite local + cola de escrituras | Igual en móvil | Service worker + IndexedDB dentro del WebView, y el WebView tendría que **cargar la web del servidor de cada usuario** | SQLite local |
| Modularidad (pantallas en web y móvil sin duplicar reglas) | Reglas, contrato, consultas, lógica de formularios y textos en paquetes; solo se duplica la vista | Sin duplicación, salvo las pantallas de escritorio que haya que rehacer con React DOM | Sin duplicación | Reglas duplicadas (servidor en TS, cliente en Dart) |
| Calidad de la web | React DOM con Tailwind y Radix: tablas, gráficas y accesibilidad maduras | `react-native-web` no tiene tablas ni primitivas de escritorio; sin precedente entre proyectos auto-alojados | La misma web | Flutter Web dibuja sobre *canvas*: sin HTML real |
| Revisión de tiendas | Aplicación nativa normal | Aplicación nativa normal | Riesgo no verificado: hay aplicaciones publicadas con ese patrón (Home Assistant, Actual Budget), pero la web no puede ir dentro del paquete porque cada servidor sirve su propia versión | Aplicación nativa normal |
| Coste | Cuentas de desarrollador; compilación con EAS o local | Igual | Igual | Igual |

### 1.2 Decisión: opción (a), dos interfaces

**Un servidor Hono que sirve la API y, como estáticos, una web React + Vite; y una aplicación React Native con Expo para Android e iOS; en un monorepo pnpm que comparte paquetes TypeScript.** Decisión del usuario tras el debate de `docs/decisiones/0002-debate-de-stack.md`, registrada en `docs/decisiones/0003-servidor-hono-y-web-vite.md`.

Razones, por orden de peso:

1. **Las mismas reglas deben ejecutarse en el servidor y en el dispositivo sin conexión** (previsualización del reparto, Listas). Eso descarta (d) y cualquier pila con dos lenguajes: el cálculo de repartos tendría que existir dos veces, con dos baterías de pruebas.
2. **(c) no cumple el requisito móvil.** Una carcasa solo puede incluir una web fija, y fogarr tiene tantas versiones de web como servidores; cargar la web remota deja la aplicación en blanco sin cobertura y sin cámara controlada. (Que Apple rechace este patrón se afirmaba en la revisión anterior; **no está verificado** y no se usa como argumento.)
3. **(b) frente a (a) era la decisión real**, y se resuelve a favor de (a) **por ahora**: (b) ahorraría escribir dos veces las pantallas `web + app`, pero nadie tiene datos de que funcione para una web de gestión, no hay precedente auto-alojado, y pondría Metro y `react-native-web` en el camino del primer hito (la web con paridad con killbill). (a) duplica **solo la capa de vista**, con el comportamiento fijado y probado una vez en *hooks* compartidos. (b) queda como hipótesis para más adelante; no condiciona el diseño, porque los *hooks* compartidos ya son independientes de la plataforma.
4. La web y la aplicación tienen prioridades distintas: la web cubre todo (también informes, importación de CSV y administración, que piden pantalla grande); la aplicación es de bolsillo (capturar, marcar, consultar, avisar). Dos capas de vista permiten que cada una sea buena en lo suyo.

**Lo que esta decisión cuesta y cómo se contiene.** Escribir dos veces cada pantalla `web + app` es el mayor coste recurrente (unas 70 pantallas en las especificaciones actuales). Se contiene con tres reglas: una pantalla no contiene reglas (apartado 1.3); los módulos de fichas usan en la web componentes genéricos de tabla, formulario y detalle (`02-arquitectura-modular.md`, apartado 3.4); y la web es la referencia completa mientras la aplicación cubre el uso diario (apartado 1.4).

**Premisas de la revisión anterior que eran falsas y se retiran**: que killbill aporta «una web densa de escritorio con tablas y Radix» que se reaprovecha (killbill es una interfaz de móvil sin tablas ni Radix, y sus pantallas se reescriben en cualquier plan), y que conservar Next.js era necesario para heredarla.

### 1.3 Qué se comparte y qué no

| Pieza | Dónde vive | Web | Aplicación |
|---|---|---|---|
| Reglas de negocio puras (`domain/`) | `packages/modules/<id>` y `packages/core` | importa | importa |
| Esquemas zod de entrada y salida | ídem | importa | importa |
| Contrato de API y cliente tipado | `packages/api` (compone los de cada módulo) | importa | importa |
| Consultas, mutaciones y lógica de formularios (*hooks* sin interfaz) | `packages/modules/<id>/src/client`, `packages/core/src/client` | importa | importa |
| Textos (`es`, `gl`, `en`) | `packages/*/src/i18n` | `use-intl` | `use-intl` |
| *Tokens* de diseño (colores, espaciado, tipografía, radios) | `packages/core/src/tokens` | variables CSS de Tailwind | `StyleSheet` |
| Descriptor del módulo (navegación, permisos, entidades, capacidades sin conexión) | `packages/modules/<id>/src/descriptor.ts` | importa | importa |
| **Componentes, pantallas y rutas** | **cada cliente** | `apps/web/src/modules/<id>` y `apps/web/src/routes` | `apps/mobile/src/modules/<id>` y `apps/mobile/src/app` |
| Acceso a datos, eventos, trabajos, OCR, MCP | solo `apps/server` | — | — |

Regla de trabajo: **una pantalla no contiene reglas**. Si al escribir la segunda versión de una pantalla hay que copiar un cálculo, una validación o una transformación de datos, ese código está en el sitio equivocado y se mueve al paquete del módulo.

### 1.4 Paridad entre web y aplicación

- La **web es completa**: todo lo que fogarr hace se puede hacer en la web.
- La **aplicación cubre el uso diario** de cada módulo. Cada especificación de módulo marca cada pantalla como `web + app` o `solo web`. Pueden ser `solo web`: administración de la instancia, asistente `/setup`, importación de CSV bancario, exportación del hogar, ajustes avanzados de módulo, informes de escritorio.
- Para todo lo que la aplicación no tiene (pantalla `solo web`, módulo aún sin pantallas nativas o ruta que una aplicación antigua no conoce), la aplicación muestra la pantalla estándar **«Abrir en la web»**, que abre esa misma ruta del servidor en el navegador del sistema. Por eso **web y aplicación comparten la misma jerarquía de rutas** (`/h/{householdId}/<moduleId>/...`): un enlace, una notificación o un `href` de entidad valen para las dos.

### 1.5 Captura de tickets (requisito de paridad con killbill)

| | Web | Aplicación |
|---|---|---|
| Captura | `<input type="file" accept="image/*" capture="environment">` (como killbill) | Cámara del sistema o galería, con `expo-image-picker` |
| Preparación | Reescalado en `canvas` a 2560 px de lado mayor, JPEG | `expo-image-manipulator`: lado mayor 2560 px, JPEG calidad 0,85 (convierte HEIC) |
| Subida | `POST .../attachments` | Mismo punto de entrada; si no hay conexión, la foto queda en la cola de subida (apartado 6) |
| OCR | En el servidor (`ReceiptOcrProvider`) | Igual. La aplicación **no** hace OCR en el dispositivo en v1 |
| Revisión y reparto por líneas | Páginas web nuevas (el comportamiento de killbill es la referencia) sobre los *hooks* `useReceiptReview` y `useSplitEditor` de `@fogarr/module-expenses/client` | Pantallas nativas sobre los **mismos *hooks*** |

Una pantalla de cámara propia con `expo-camera` (vista previa, linterna, guía de encuadre, repetir) es una mejora posterior. Si es condición del corte con killbill **sigue abierto** (`corte-camara`, `00-vision-y-alcance.md` §10, n.º 16). Si `expo-camera` resultase insuficiente en dispositivos concretos, la alternativa prevista es `react-native-vision-camera` detrás de la misma pantalla. La detección de bordes y el recorte automático quedan fuera de v1.

## 2. La API como contrato

### 2.1 Estilo: REST + OpenAPI, definido con oRPC en modo *contract-first*

| Opción | A favor | En contra | Veredicto |
|---|---|---|---|
| REST a mano + OpenAPI escrito aparte + cliente generado | Estándar | Dos fuentes de verdad (código y documento) que divergen; paso de generación de código | No |
| tRPC | Tipos de extremo a extremo sin generar nada | Protocolo propio, sin OpenAPI nativo; acopla cliente y servidor a la misma versión, justo lo contrario de lo que necesita una aplicación de tienda contra servidores que se actualizan cuando quieren | No |
| GraphQL | Evolución flexible | Otra capa entera (esquema, resolutores, caché) para una sola persona | No |
| **oRPC *contract-first* con rutas REST reales** | Una única definición (zod) de la que salen: validación en servidor, cliente tipado **sin generación de código**, claves de TanStack Query y documento OpenAPI. Las URL siguen siendo REST legibles y utilizables con `curl` | Biblioteca joven: se fija la rama 1 y se aísla tras `@fogarr/api` | **Elegida** |

Consecuencias:

- **El contrato es código compartido, no un documento.** Cada módulo define su parte en `packages/modules/<id>/src/contract/`; el núcleo, en `packages/core/src/contract/`; `packages/api` los compone en un único `contract`.
- **El servidor implementa el contrato** con `implement(contract)` de `@orpc/server` y lo sirve con `OpenAPIHandler` (`@orpc/openapi/fetch`), montado una sola vez en la aplicación Hono bajo `/api/v1` (apartado 2.3). Si un procedimiento del contrato no está implementado, **no compila**. oRPC trabaja sobre `Request`/`Response` estándar: el marco HTTP es sustituible.
- **Los clientes consumen el contrato** con `@orpc/openapi-client` (peticiones HTTP REST normales) y `@orpc/tanstack-query`. No hay código generado que versionar.
- **OpenAPI 3.1 se genera** del contrato con `OpenAPIGenerator`: se sirve en `GET /api/v1/openapi.json` y se guarda en `packages/api/openapi.json` (versionado, para revisar cambios en cada PR y para terceros).
- Para terceros, la API es REST corriente: no necesitan oRPC ni TypeScript.

### 2.2 Forma del contrato

```ts
// packages/core/src/contract/base.ts
import { oc } from "@orpc/contract";

export interface RouteMeta {
  module?: OwnerId;          // guarda de módulo activo (omitido en rutas sin hogar)
  permission?: string;       // clave de permiso exigida
  public?: boolean;          // sin autenticación (solo meta, health y emparejamiento)
  since: number;             // revisión de la API en la que apareció (apartado 3)
  offline?: boolean;         // la aplicación puede encolarla sin conexión (apartado 6)
}
export const base = oc.$meta<RouteMeta>({ since: 1 }).errors(commonErrors);
export const householdRoute = (path: string) => `/households/{householdId}${path}` as const;
```

```ts
// packages/modules/vehicles/src/contract/index.ts
export const vehiclesContract = {
  vehicles: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles") })
      .input(householdParams.extend(pageQuerySchema.shape))
      .output(pageOf(vehicleSchema)),
    create: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.create", since: 1 })
      .route({ method: "POST", path: householdRoute("/vehicles/vehicles"), successStatus: 201 })
      .input(householdParams.extend(createVehicleSchema.shape))
      .output(vehicleSchema),
  },
};
```

```ts
// packages/api/src/contract.ts
export const contract = {
  core: coreContract,
  expenses: expensesContract, lists: listsContract, pets: petsContract,
  vehicles: vehiclesContract, maintenance: maintenanceContract,
};
```

Reglas del contrato:

1. **Rutas**: `/api/v1/households/{householdId}/<moduleId>/<recurso-plural>[/{id}[/<acción>]]` para módulos; las del núcleo cuelgan de `/api/v1/households/{householdId}/<servicio>` o de `/api/v1/me`, `/api/v1/devices`, `/api/v1/meta`. Métodos: `GET` lee, `POST` crea o ejecuta una acción, `PATCH` modifica parcialmente, `PUT` reemplaza o fija un estado, `DELETE` borra.
2. **Nombre de procedimiento**: `contract.<ownerId>.<recurso>.<acción>` (`contract.expenses.expenses.create`, `contract.core.members.list`). Es también el `operationId` de OpenAPI (`expenses.expenses.create`) y la clave de consulta de TanStack Query.
3. **Entrada**: un solo objeto zod que reúne parámetros de ruta, de consulta y cuerpo (oRPC reparte cada campo según el método y la ruta). **Toda ruta de hogar incluye `householdId` en la entrada.**
4. **Salida**: siempre con esquema. Un recurso se devuelve **directamente** (sin envoltorio). Una colección se devuelve como `{ "items": [...], "nextCursor": "..." | null }` (`pageOf(schema)`). Una acción sin resultado devuelve 204.
5. **Errores**: formato nativo de oRPC, `{ "defined": true, "code": "HOUSEHOLD_NOT_WRITABLE", "status": 409, "message": "...", "data": {...} }`. Los códigos comunes (`UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` 409, `VALIDATION_ERROR` 422, `RATE_LIMITED` 429, `CLIENT_TOO_OLD` 426, `DEVICE_REVOKED` 401, `HOUSEHOLD_NOT_WRITABLE` 409) están en `commonErrors`; cada procedimiento declara los suyos con `.errors()`. El cliente traduce `errors.<CODE>`; si no conoce el código (aplicación más antigua que el servidor) muestra `message`, que el servidor ya devuelve en el idioma del usuario. El servidor busca ese texto en `errors.<CODE>` del núcleo y, si no está, en `<módulo>.errors.<CODE>` de los mensajes del módulo de la ruta: los códigos propios de un módulo viven en sus textos.
6. **Metadatos obligatorios**: `module` y `permission` (o `public: true`) y `since`. Un test del contrato falla si una ruta de hogar no declara permiso.
7. **Fechas e importes**: instantes en ISO 8601 UTC, fechas civiles `"YYYY-MM-DD"`, importes en céntimos enteros (`04-convenciones.md`).
8. **Texto generado por el servidor**: los títulos y cuerpos de notificaciones, los resúmenes de actividad y los títulos de entidades resueltas (`resolveEntities`) viajan **ya traducidos** al idioma del usuario. Una aplicación antigua no puede traducir claves que no conoce.

### 2.3 Implementación en el servidor

```ts
// apps/server/src/modules/vehicles/api/router.ts
import { api } from "@/core/http";            // implement(contract) + contexto + guardas
import { createVehicle, listVehicles } from "../server/vehicles.service";

export const vehiclesRouter = api.vehicles.router({
  vehicles: {
    list: api.vehicles.vehicles.list.handler(({ input, context }) => listVehicles(context.ctx, input)),
    create: api.vehicles.vehicles.create.handler(({ input, context }) => createVehicle(context.ctx, input)),
  },
});
```

`@/core/http` aplica a **todas** las rutas, leyendo los metadatos del contrato, esta cadena única (ningún módulo la reimplementa): resolución del actor (cookie, credencial de dispositivo o clave de API) → comprobación de versión del cliente → `getHouseholdContext(householdId)` → módulo activo → permiso → límite de peticiones → idempotencia → manejador → traducción de errores de `@fogarr/core/kernel/errors`. La validación de entrada y de salida la hace oRPC con los esquemas del contrato. Los manejadores son de una línea: llaman al servicio del módulo. El paso de idempotencia solo actúa en los procedimientos `offline: true` (apartado 6.4, regla 2). El límite de peticiones no tiene todavía una regla general por metadatos: cada servicio que lo necesita aplica la suya con `@/core/rate-limit` (`03-tenancy-y-seguridad.md`, apartado 5).

El contrato completo se sirve con un único manejador, montado en Hono según el adaptador documentado por oRPC:

```ts
// apps/server/src/core/http/handler.ts
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { onError } from "@orpc/server";

export const createApiHandler = (router: ApiRouter, logger: Logger) =>
  new OpenAPIHandler(router, {
    interceptors: [onError((error) => logger.error({ err: error }, "error no controlado en la API"))],
  });

// apps/server/src/app.ts
app.use("/api/v1/*", async (c, next) => {
  const { matched, response } = await apiHandler.handle(c.req.raw, {
    prefix: "/api/v1",
    context: { request: c.req.raw, clientIp: http.clientIp(c) },   // el actor se resuelve dentro, en la cadena de guardas
  });
  if (matched) return c.newResponse(response.body, response);
  await next();
});
```

- Ningún *middleware* de Hono anterior a este puede leer el cuerpo de la petición (oRPC lo lee una sola vez); `bodyLimit` no lo consume.
- No se activa el *plugin* de CORS de oRPC: no hay CORS (`03-tenancy-y-seguridad.md`, apartado 5.1).
- Las pruebas de integración usan el mismo manejador a través de `app.request(...)`, sin abrir un puerto.

### 2.4 Clientes tipados

```ts
// packages/api/src/client.ts
export function createApiClient(opts: {
  baseUrl: string;                                   // "https://casa.ejemplo.org/api/v1" o "/api/v1"
  fetch?: typeof fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
}): ApiClient;                                       // ContractRouterClient<typeof contract, ApiCallContext>
export interface ApiCallContext { idempotencyKey?: string }  // cabeceras de UNA llamada
export function isOfflineProcedure(path: string): boolean;   // "lists.items.check" → meta.offline
export function createApiQueryUtils(client: ApiClient): ApiQueryUtils;   // @orpc/tanstack-query
```

- **Web**: `apps/web/src/core/api.ts` crea el cliente con `baseUrl: "/api/v1"` (mismo origen: la cookie de sesión viaja sola), la cabecera `Accept-Language` con el idioma resuelto y `X-Fogarr-Client: web/<versión>`. Ante un 401 vacía la caché y navega a `/login`. `src/main.tsx` crea el `QueryClient`, las utilidades de consulta (`createApiQueryUtils`, sobre `createTanstackQueryUtils` de `@orpc/tanstack-query`) y las pasa al `ApiProvider` y al contexto del enrutador, para que los `loader` de las rutas precarguen las mismas consultas que usan los *hooks*.
- **Aplicación**: `apps/mobile/src/core/api/` lo crea con la URL del servidor emparejado, `X-Fogarr-Client`, `Accept-Language` y un `fetch` (`createDeviceAuth`, en `apps/mobile/src/core/auth/device-auth.ts`) que pone la cabecera `Authorization` con el *token* de acceso, lo renueva al recibir 401 y trata la revocación (apartado 4). Las piezas sin React Native (cliente, credencial, emparejamiento) se prueban también contra el servidor real compilado (`pnpm --filter @fogarr/mobile test:int`).
- **Cabeceras por llamada**: `client.lists.items.check(input, { context: { idempotencyKey } })` envía `Idempotency-Key` solo en esa petición (`IDEMPOTENCY_KEY_HEADER`, `IDEMPOTENT_REPLAYED_HEADER`). Sin contexto, el cliente se comporta igual que antes; la web no lo usa todavía.
- Los *hooks* compartidos no crean clientes: los obtienen de un contexto (`ApiProvider` de `@fogarr/core/client`) que cada aplicación provee. Así el mismo *hook* funciona en web y en aplicación.
- Un paquete de módulo no puede importar `@fogarr/api` (sería una dependencia circular: `@fogarr/api` compone los módulos). Por eso cada módulo obtiene **su rebanada** del cliente, tipada con su propio contrato, mediante `useApiSlice` de `@fogarr/core/client`:

```ts
// packages/modules/vehicles/src/client/api.ts
import { useApiSlice } from "@fogarr/core/client";
import type { vehiclesContract } from "../contract";
export const useVehiclesApi = () => useApiSlice<typeof vehiclesContract>("vehicles");

// packages/modules/vehicles/src/client/use-vehicles.ts
export function useVehicles(householdId: string) {
  const api = useVehiclesApi();
  return useQuery(api.vehicles.list.queryOptions({ input: { householdId } }));
}
```

### 2.5 Subida de imágenes y ficheros

- **Un único punto de entrada**: `POST /api/v1/households/{householdId}/attachments`, `multipart/form-data` con el campo `file` y, opcionalmente, `title`. Devuelve el adjunto (`id`, `mimeType`, `sizeBytes`, `width`, `height`, `hasThumb`). Está en el contrato y en OpenAPI como cualquier otra ruta.
- Flujo en dos pasos para todo lo que lleva ficheros: (1) subir → `attachmentId`; (2) llamar al procedimiento de negocio con ese identificador (`contract.expenses.receipts.scan`, crear gasto con `attachmentIds`, etc.). Los procedimientos de módulo **nunca** reciben ficheros.
- Acepta la cabecera `Idempotency-Key` (apartado 6.4): reintentar la misma subida devuelve el mismo adjunto; la misma clave con otro fichero responde 409.
- **Web**: `FormData` con el `File` a través del cliente tipado.
- **Aplicación**: la función `uploadAttachment()` de `apps/mobile/src/core/attachments/upload.ts` envía el fichero local por su URI (sin cargarlo en memoria) al mismo punto de entrada, con `Idempotency-Key` y progreso, mediante la tarea de subida de `expo-file-system` (`File.createUploadTask`, multipart, sesión de primer plano). Es la única llamada de la aplicación que no pasa por el cliente tipado; la credencial la pone `DeviceAuth.authorized`, con la misma renovación y revocación que el cliente, y valida la respuesta con el esquema de salida del contrato. La foto llega ya preparada (lado mayor 2560 px, JPEG 0,85) y siempre a través de la cola (apartado 6.4).
- **PDF en la aplicación** (RF-NUC-173, fase 4; hoy la aplicación solo maneja imágenes): se elige con `expo-document-picker`, se sube al mismo punto de entrada y se abre con el visor del sistema. `<AttachmentGallery>` muestra juntas imágenes y PDF.
- **Descarga**: `GET .../attachments/{id}/content?variant=thumb|original`. La web usa la cookie; la aplicación usa `expo-image` con la cabecera `Authorization` y caché en disco. No hay URL firmadas ni públicas.
- Límites y validación: `03-tenancy-y-seguridad.md`, apartado 7.

### 2.6 Cómo encaja el servidor MCP

El servidor MCP es **v1** y se adelantó a los módulos nuevos, como parte de la **fase 6a** (`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`, que modifica el punto 3 de `0008`; `docs/cambios/2026-12-20-servidor-mcp.md`). **Existe**, con las herramientas del núcleo (recordatorios incluidos), de Gastos y de Listas (RF-NUC-145, RF-GAS-58 y RF-LIS-31). Cada módulo nuevo nace ya con las suyas. No condiciona el corte con killbill:

- El servidor MCP **no es un cliente de la API HTTP**: es un segundo adaptador sobre los mismos servicios. Vive en el servidor (`POST /api/mcp`, `apps/server/src/core/mcp/` y `apps/server/src/modules/<id>/mcp/`).
- Cada herramienta llama al **servicio** del módulo con un `HouseholdContext`, igual que el manejador de la API. Por tanto comparte permisos, reglas y eventos.
- Los esquemas de entrada de las herramientas **reutilizan los esquemas zod del paquete del módulo**, adaptados al borde MCP: descripciones para el agente, importes en céntimos enteros (`…Cents`) que las respuestas acompañan de su texto (`…Formatted`, lo añade el núcleo) y claves desconocidas rechazadas.
- **Reintentos**: las altas exigen el argumento `idempotencyKey`; las demás escrituras lo admiten. Lo atiende el mismo mecanismo que la cabecera `Idempotency-Key` (apartado 6.4), con la ruta `mcp.<herramienta>`.
- Autenticación: claves de API personales (`Authorization: Bearer fgr_...`), no credenciales de dispositivo. No hay OAuth para MCP en v1 (confirmado el 2026-12-20).
- La aplicación móvil **no** incluye ni usa MCP.
- Las herramientas no participan en el versionado de `/api/v1`; sus cambios se anotan en el `CHANGELOG.md`.

## 3. Versionado y compatibilidad

El problema: la web se distribuye con su servidor (mismos estáticos, misma imagen), pero **la aplicación de la tienda se actualiza sola y cada servidor se actualiza cuando su dueño quiere** (o nunca). En un momento dado habrá aplicaciones más nuevas que su servidor y, con menos frecuencia, más antiguas.

### 3.1 Dos números

| Número | Qué es | Cuándo cambia |
|---|---|---|
| **Versión mayor de la API** (`/api/v1`) | El prefijo de la ruta | Solo con un cambio incompatible. Se evita: v1 debe durar años |
| **Revisión de la API** (`API_REVISION`, entero) | Constante en `packages/api/src/revision.ts` | Sube en 1 en cada versión publicada que **añade** algo al contrato |

Además, `packages/api/src/revision.ts` declara `MIN_SERVER_REVISION` (el servidor más antiguo con el que esta aplicación sabe trabajar) y `MIN_CLIENT_REVISION` (el cliente más antiguo que este servidor acepta).

### 3.2 Reglas de evolución dentro de `/api/v1` (solo cambios aditivos)

Permitido: rutas nuevas; campos **opcionales** nuevos en entradas; campos nuevos en salidas; valores nuevos en enumerados de salida; códigos de error nuevos.

Prohibido: eliminar o renombrar rutas o campos; cambiar tipos o significados; convertir en obligatorio un campo de entrada; endurecer una validación de entrada ya publicada; cambiar el código HTTP de un caso existente.

Obligaciones que lo hacen posible:

1. **Los clientes ignoran lo que no conocen**: los esquemas de salida no son estrictos; el cliente no valida las respuestas con zod (se fía del contrato) y nunca falla por un campo de más.
2. **Los enumerados de salida son abiertos**: se declaran con `openEnum([...])` de `@fogarr/core/contract`, cuyo tipo incluye el caso desconocido, y todo `switch` sobre ellos tiene rama por defecto. Una aplicación antigua que recibe una estrategia de reparto nueva la muestra como «no disponible en esta versión», no se rompe.
3. **Cada procedimiento declara `since`**. Un campo opcional añadido después lleva `/** @since N */` y se anota en `packages/api/CHANGES.md`.
4. **La aplicación comprueba antes de usar**: `useServerSupports(contract.x.y.z)` compara `since` con la revisión del servidor. Lo que el servidor no tiene se oculta o se sustituye por un aviso «Actualiza tu servidor de fogarr para usar esto».
5. **Cambios incompatibles**: se añade la ruta o el campo nuevo junto al antiguo (expandir/contraer, como en base de datos). Lo antiguo solo se retira con `/api/v2`, que convive con `/api/v1` durante al menos 12 meses.

### 3.3 Negociación

`GET /api/v1/meta` (público, sin datos sensibles) es lo primero que llama la aplicación al conectar y en cada arranque:

```json
{
  "app": "fogarr",
  "serverVersion": "1.4.2",
  "api": { "version": 1, "revision": 12, "minClientRevision": 1 },
  "instanceName": "Casa",
  "features": { "push": "expo", "ocr": true, "ephemeral": false, "oidc": false }
}
```

La aplicación envía en todas las peticiones `X-Fogarr-Client: mobile/1.6.0 (ios; build 57; api 14)`; la web envía `web/<versión>`. El servidor responde siempre con `X-Fogarr-Api-Revision`.

| Situación | Comportamiento |
|---|---|
| Revisión del servidor < `MIN_SERVER_REVISION` de la aplicación | Pantalla bloqueante: «Tu servidor (1.1.0) es demasiado antiguo para esta versión de la aplicación. Actualízalo a la 1.3 o posterior», con enlace a la guía de actualización. No se borra nada local |
| Revisión de la aplicación < `minClientRevision` del servidor | El servidor responde 426 `CLIENT_TOO_OLD`; pantalla bloqueante «Actualiza la aplicación» con enlace a la tienda |
| Aplicación más nueva que el servidor, dentro del margen | Funciona; lo no soportado se oculta (`useServerSupports`) |
| Aplicación más antigua que el servidor, dentro del margen | Funciona; ignora campos y valores nuevos; las rutas que no conoce abren «Abrir en la web» |
| El servidor no responde como fogarr (`app !== "fogarr"`) | «En esta dirección no hay un servidor de fogarr» |
| **Web**: una pestaña abierta quedó con la compilación anterior tras actualizar el servidor | La web compara la cabecera `X-Fogarr-Api-Revision` y la versión del servidor con las de su compilación; si difieren, ofrece «Hay una versión nueva: recargar». Si falla la descarga de un fragmento de código (ya no existe en el servidor), recarga la página. Como dentro de `/api/v1` solo hay cambios aditivos, la pestaña antigua sigue funcionando hasta que se recarga |

### 3.4 Política de soporte

- **La aplicación soporta servidores publicados en los últimos 12 meses** (`MIN_SERVER_REVISION` no sube antes). Hoy vale 7, la revisión del emparejamiento: ningún servidor anterior se publicó y con ellos la aplicación no podría ni vincularse (confirmado el 2026-12-20; `docs/cambios/2026-12-10-app-conexion-y-emparejamiento.md`). El `CHANGELOG.md` de cada versión de la aplicación indica el servidor mínimo.
- **El servidor acepta cualquier aplicación de la misma versión mayor de API**; `MIN_CLIENT_REVISION` solo sube por un fallo de seguridad.
- La web no entra en esta política: va en la misma imagen que el servidor y siempre es de su misma versión.
- **Versiones independientes**: el servidor y la aplicación tienen cada uno su SemVer y su etiqueta de git (`v1.4.2` y `mobile-v1.6.0`). Lo que los relaciona es la revisión de la API, no el número de versión.

### 3.5 Verificación automática

- `pnpm api:generate` regenera `packages/api/openapi.json`; el CI falla si el fichero versionado no coincide con el contrato.
- `pnpm api:check` (`scripts/check-api-compat.ts`) compara el contrato actual con la última instantánea publicada (`packages/api/snapshots/v1-r<N>.json`, una por versión publicada) y **falla** ante cualquier cambio de la lista «prohibido», o si el contrato cambió y `API_REVISION` no subió.
- La batería de integración de la aplicación (apartado 8) se ejecuta contra el servidor actual y, en el CI de publicación, contra la imagen del servidor más antiguo soportado.

## 4. Autenticación de la aplicación contra un servidor auto-alojado

Decisión: **la aplicación no tiene pantalla de usuario y contraseña**. Se **empareja** con el servidor, y el inicio de sesión ocurre siempre en la web del servidor (en el navegador del sistema). Así la contraseña nunca pasa por la aplicación, y 2FA, SSO por OIDC y cualquier método futuro funcionan sin escribirlos dos veces. El resultado del emparejamiento es una **credencial de dispositivo** revocable. Modelo de datos y reglas de seguridad: `03-tenancy-y-seguridad.md`, apartado 5.2.

### 4.1 Conectar con el servidor

1. Primera pantalla: «Dirección de tu servidor» (campo de texto) y «Escanear código QR».
2. Normalización de la dirección: se añade `https://` si falta el esquema; se quita la barra final; se admite subruta.
3. **HTTPS obligatorio**, con una excepción: `http://` solo se acepta si el anfitrión es de red local (rangos privados IPv4/IPv6, `localhost`, `*.local`, `*.lan`, `*.home.arpa`), tras un aviso explícito. Nunca `http://` hacia Internet.
4. La aplicación llama a `GET {url}/api/v1/meta`, valida `app === "fogarr"` y las revisiones (apartado 3.3) y muestra el nombre de la instancia para que el usuario confirme.
5. Certificados: se aceptan los de autoridades públicas y los de autoridades privadas **instaladas por el usuario en el sistema** (en Android, mediante configuración de seguridad de red que confía en autoridades de usuario). No hay opción de «ignorar errores de certificado».

### 4.2 Emparejamiento

Dos flujos, mismo resultado. Ambos terminan en `POST /api/v1/devices/token`.

**A. Desde el propio móvil (flujo de código de autorización con PKCE)**

```
aplicación                          navegador del sistema                 servidor
   │ genera codeVerifier + state            │                                │
   │── abre {url}/pair?challenge=…&state=…&device=…&platform=… ─────────────▶│
   │                                        │  inicio de sesión web normal   │
   │                                        │  (contraseña, 2FA, OIDC)       │
   │                                        │  pantalla de consentimiento:   │
   │                                        │  «Vincular "Pixel 9 de Ana"»   │
   │◀── fogarr://pair?code=…&state=… ───────│◀───────── redirección ─────────│
   │── POST /api/v1/devices/token { grant: "pairing_code", code, codeVerifier } ▶│
   │◀── { deviceId, accessToken, accessTokenExpiresAt, refreshToken, user } ─│
```

`/pair` es una página de la SPA: tras el inicio de sesión, al pulsar «Vincular» llama a `POST /api/v1/devices/pairings` (con la cookie de sesión y el `codeChallenge`), recibe el código y navega a `fogarr://pair?code=…&state=…`. El destino está fijo en el código de la web. Se abre con `expo-web-browser` (`openAuthSessionAsync`), nunca con un WebView incrustado. El código de emparejamiento es de un solo uso y caduca a los 5 minutos; sin el `codeVerifier` no sirve.

**B. Con código QR desde una sesión web ya abierta** (el flujo más cómodo: no hay que teclear ni la dirección)

1. En la web, `/account/devices` → «Añadir dispositivo» muestra un QR con `fogarr://pair?server=<FOGARR_URL>&code=<código>` y el mismo código en texto (8 caracteres) para teclearlo a mano.
2. La aplicación lo escanea (`expo-camera`), llama a `/api/v1/meta` de ese servidor, muestra «Vas a conectarte a *Casa*» con su dirección (casa.ejemplo.org) y, al confirmar, envía `POST /api/v1/devices/token { grant: "pairing_code", code, device: { name, platform, ... } }`. El nombre del usuario llega en la respuesta del canje: se enseña después («Conectado como *Ana*»). El QR no entra en la navegación: lo recoge `+native-intent` (enlace abierto por otra aplicación) o la pantalla de escaneo, y la pantalla `pair` pide la confirmación.
3. El código es de un solo uso, caduca a los 5 minutos y lo genera un usuario autenticado; el punto de canje tiene límite de peticiones estricto.

### 4.3 Credenciales

| | *Token* de acceso | *Token* de refresco |
|---|---|---|
| Formato | Opaco, aleatorio (32 bytes), prefijo `fgd_a_` | Opaco, aleatorio (32 bytes), prefijo `fgd_r_` |
| Vida | 1 hora | 90 días deslizantes desde el último uso |
| Uso | `Authorization: Bearer` en toda petición a `/api/v1` | Solo en `POST /api/v1/devices/token { grant: "refresh_token" }` |
| En servidor | Solo su sha256, en `core_device` | Solo su sha256, en `core_device`. **Rota en cada uso** |

- No son JWT: cada petición consulta `core_device`, de modo que **la revocación es inmediata**.
- **Rotación tolerante a fallos de red**: al renovar, el servidor conserva el *token* de refresco anterior como válido durante 60 segundos (por si la respuesta se perdió en un túnel). Presentar un *token* de refresco más antiguo que ese se considera robo: el dispositivo queda revocado.
- La aplicación renueva de forma **serializada** (una sola renovación en curso; las demás peticiones esperan) cuando faltan menos de 5 minutos para caducar o al recibir 401.
- **Respuesta perdida al renovar** (sin red o 5xx): la aplicación reintenta con el **mismo** *token* de refresco a 1, 3 y 8 segundos, sin pasar de 40 segundos desde el primer intento, para caber en la gracia de 60. Si se rinde, conserva las credenciales y sigue usando el *token* de acceso mientras no caduque. Un 401 al renovar (revocado o *token* desconocido) se trata como revocación (apartado 4.5).
- **Flujo A en la aplicación**: el verificador y el `state` (32 bytes de `expo-crypto` cada uno) viven solo en memoria y caducan a los 10 minutos; la vuelta `fogarr://pair` se acepta una sola vez, con el `state` comparado en tiempo constante, y si llega por dos caminos (la sesión del navegador y el enlace del sistema en Android) los dos reciben el mismo canje. Una vuelta sin flujo en curso, con otro `state`, caducada o con parámetros de más (`server`) se ignora.

### 4.4 Almacenamiento en el dispositivo

- *Tokens* e identificador de dispositivo: `expo-secure-store` (Keychain en iOS, Keystore en Android), con accesibilidad `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`: no migran a otro dispositivo ni entran en copias de seguridad, y permiten sincronizar en segundo plano.
- Dirección del servidor, usuario y preferencias: almacén clave-valor de `expo-sqlite`.
- Nunca en `AsyncStorage` sin cifrar, ni en registros, ni en informes de error.
- v1 admite **un servidor emparejado por instalación**. El almacenamiento local ya está particionado por identificador de servidor para permitir varios más adelante.

### 4.5 Revocación y cierre

- **Desde la web**: `/account/devices` lista los dispositivos (nombre, plataforma, versión de la aplicación, último uso) y permite revocar cada uno. Un administrador de instancia puede revocar los de cualquier usuario.
- **Desde la aplicación**: «Desvincular este dispositivo» llama a `DELETE /api/v1/me/devices/current`.
- **Automática**: al eliminar o desactivar al usuario; al detectar reutilización de un *token* de refresco; a los 90 días sin uso. Cambiar la contraseña ofrece «Desvincular también todos los dispositivos» (marcado por defecto).
- Efecto en la aplicación: la siguiente petición recibe 401 `DEVICE_REVOKED`; la aplicación **borra la base de datos local, la cola de escrituras, las imágenes pendientes y las credenciales** y vuelve a la pantalla de conexión.

### 4.6 Convivencia con la sesión por cookie de la web

Un único punto del servidor, `resolveActor(request)` en `apps/server/src/core/auth/`, decide quién llama:

| Credencial | Quién la usa | Actor resultante |
|---|---|---|
| Cookie de sesión de Better Auth | Web | Usuario (o invitado, cuando se retomen los hogares efímeros). Se exige comprobación de `Origin` (CSRF) |
| `Authorization: Bearer fgd_a_…` | Aplicación | Usuario, con `deviceId`. Sin comprobación de `Origin` |
| `Authorization: Bearer fgr_…` | Scripts y MCP | Usuario, `actor.kind = "api"`, con el hogar al que está limitada la clave, si lo está. Sin comprobación de `Origin`. No gestiona la seguridad de la cuenta (`03-tenancy-y-seguridad.md`, apartados 5.1 y 5.3) |

- A partir de ahí todo es idéntico: `getHouseholdContext` lee la pertenencia de la BD en cada petición y los servicios no saben por dónde entró la llamada.
- Si una petición trae cabecera `Authorization`, **la cookie se ignora**.
- Los hogares efímeros con invitados están aplazados sin fecha (`03-tenancy-y-seguridad.md`, apartado 2). Cuando se retomen, los invitados no podrán emparejar dispositivos (usarán la web).
- La aplicación no necesita CORS (no es un navegador); el servidor **no** habilita CORS para `/api/v1`.

## 5. Distribución y notificaciones push

### 5.1 Una única aplicación publicada por el proyecto

| Opción | Valoración |
|---|---|
| **Una aplicación «fogarr» en Google Play y App Store, que cada usuario apunta a su servidor** | **Elegida.** Es el modelo de Home Assistant, Immich, Jellyfin o Nextcloud. El usuario instala desde la tienda y empareja |
| Que cada persona compile y firme su propia aplicación | Inviable como vía principal: exige cuenta de desarrollador de Apple, Xcode y renovar firmas. Se documenta como opción avanzada |

Canales de distribución:

| Canal | v1 | Notas |
|---|---|---|
| App Store (iOS) | Sí | TestFlight para las versiones de prueba |
| Google Play (Android) | Sí | |
| APK firmado en GitHub Releases | Sí | Para Android sin Google Play. Misma aplicación y misma firma |
| F-Droid | No (evolución) | Exige una variante sin bibliotecas de Google; va unida a UnifiedPush (5.5) |
| Compilación propia | Documentada | `docs/instalacion/compilar-la-aplicacion.md`: identificador de paquete propio, proyecto EAS propio y credenciales push propias |

Identidad de la aplicación: nombre `fogarr`, identificador `app.fogarr.mobile` en ambas plataformas, esquema de enlaces `fogarr://`. No se usan enlaces universales (cada servidor tiene un dominio distinto).

### 5.2 Cuentas, costes y compilación

| Concepto | Coste | Notas |
|---|---|---|
| Apple Developer Program | 99 USD al año | Imprescindible para App Store, TestFlight y APNs. Cuenta individual: no requiere número D-U-N-S |
| Google Play Console | 25 USD, pago único | Las cuentas personales nuevas deben completar una **prueba cerrada con al menos 12 probadores durante 14 días** antes de publicar en producción: hay que empezarla pronto (apartado 8) |
| Expo Application Services (EAS) | Plan gratuito | Compilación en la nube con cuota mensual limitada; `eas build --local` compila en la máquina propia sin coste (iOS exige macOS con Xcode) |
| Servicio push de Expo | Gratuito | Véase 5.4 |
| Instancia de demostración | Un VPS pequeño | **Necesaria para la revisión de Apple** (ver abajo) |

Qué exige la revisión de tiendas y cómo se cumple:

1. **Cuenta de demostración**: el revisor necesita un servidor que funcione. El proyecto mantiene una instancia pública de demostración con datos de ejemplo que se restauran cada noche; sus credenciales se indican en las notas de revisión. La pantalla de conexión de la aplicación ofrece «Probar con el servidor de demostración».
2. **Política de privacidad** pública: el desarrollador de la aplicación no recoge ningún dato; los datos viven en el servidor del usuario. Se declara el único tercero implicado (el servicio push).
3. **Eliminación de cuenta**: la aplicación enlaza a «Eliminar mi cuenta» de la web del servidor.
4. **Cifrado**: solo TLS estándar del sistema (`ITSAppUsesNonExemptEncryption = false`).
5. **Permisos con texto justificado**: cámara (fotografiar tickets y documentos, escanear el QR de emparejamiento), galería, notificaciones y red local (`NSLocalNetworkUsageDescription`: conectar con un servidor en casa).
6. **Tráfico sin cifrar**: iOS permite solo el de red local (`NSAllowsLocalNetworking`); Android lo permite a nivel de sistema y la aplicación lo restringe a redes locales (apartado 4.1). Se configura con `expo-build-properties` y un *config plugin* propio en `apps/mobile/plugins/`.
7. Sin compras, sin anuncios, sin analítica, sin SDK de terceros más allá de Expo y Firebase Messaging (Android).

Compilación y publicación: perfiles `development`, `preview` y `production` en `apps/mobile/eas.json`; `eas build` y `eas submit` lanzados a mano o desde el flujo de CI `mobile-release` al crear una etiqueta `mobile-v*`. Sin actualizaciones OTA en v1.

### 5.3 Notificaciones push: el problema

FCM y APNs solo aceptan envíos firmados con las credenciales **de la aplicación** (su identificador de paquete). Como la aplicación es una sola y la publica el proyecto, **un servidor auto-alojado no puede enviar directamente**: tendría que tener las credenciales privadas del proyecto. Hace falta un intermediario que las custodie.

| Opción | Cómo funciona | A favor | En contra |
|---|---|---|---|
| **A. Servicio push de Expo como relé** | El servidor envía a `exp.host` con el *token* de Expo del dispositivo; Expo, que custodia las credenciales FCM/APNs de la aplicación, entrega | Sin infraestructura propia, gratuito, un solo protocolo para Android e iOS, ya integrado en `expo-notifications` | El contenido que se envíe pasa por Expo, Google y Apple. **Dependencia de un tercero sin contrato ni acuerdo de nivel de servicio**, que además depende de que Expo siga admitiendo envíos sin credenciales del proyecto |
| B. Relé propio del proyecto | Servicio mínimo del proyecto que custodia las credenciales y reenvía a FCM/APNs | Control total; puede no guardar nada | Un servicio que mantener, vigilar y pagar para siempre; punto único de fallo a cargo de una persona |
| C. Credenciales FCM/APNs por instancia | Cada servidor con sus propias credenciales | Sin intermediario del proyecto | **Imposible con la aplicación de la tienda**; solo vale para quien compila su propia aplicación |
| D. UnifiedPush / ntfy (Android) | La aplicación recibe por un distribuidor (p. ej. ntfy) que el usuario elige o auto-aloja | Sin Google; totalmente auto-alojable | Solo Android; exige instalar y configurar un distribuidor; no existe equivalente en iOS |
| E. Sin push: sondeo en segundo plano | La aplicación consulta al servidor periódicamente | Sin terceros | Android e iOS limitan el segundo plano: avisos tardíos o perdidos |

### 5.4 Decisión para v1: opción A, con el contenido protegido por defecto

**El servidor envía a través del servicio push de Expo** (adaptador propio sobre `fetch` en `apps/server/src/core/notifications/push/`, sin `expo-server-sdk`: plazo máximo, sin redirecciones, respuesta acotada y URL fija en el código), con estas reglas. El valor por defecto del punto 2 (avisos **activos y con contenido genérico**) está **confirmado por el usuario** (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 7):

1. **Qué pasa por el relé**. Por cada envío: el *token* push del dispositivo, un título, un cuerpo y un bloque de datos `{ notificationId, path }`. Nunca credenciales, nunca identificadores de usuario ni la dirección del servidor.
2. **Contenido genérico por defecto** (`FOGARR_PUSH_CONTENT=generic`): el título es el nombre del módulo o servicio («Vehículos», «Gastos», «Recordatorio») y el cuerpo es fijo («Tienes un aviso nuevo»). Sin nombres, sin importes, sin textos escritos por el usuario. Al abrir la aplicación (o al tocar el aviso) se obtiene la notificación real del servidor con `notificationId`.
3. **Contenido completo, opcional** (`FOGARR_PUSH_CONTENT=full`): el aviso lleva el título y el cuerpo reales («ITV del Seat León: vence en 7 días»). Lo decide el administrador de la instancia sabiendo que ese texto transita por Expo, Google y Apple. La pantalla de administración lo explica con estas palabras.
4. **Desactivable**: `FOGARR_PUSH=off` hace que el servidor no llame a ningún servicio externo. Las notificaciones siguen existiendo dentro de la aplicación y por correo.
5. **Ciclo del *token***: tras emparejar y conceder permiso, la aplicación obtiene su *token* de Expo y lo registra con `PUT /api/v1/me/devices/current/push-token`. El servidor lo guarda en `core_device`. Al desvincular se borra. Si Expo responde `DeviceNotRegistered`, se borra.
6. **Entrega**: trabajo `core.notifications.deliver` (pg-boss), envíos en lotes, reintentos con espera creciente y un segundo trabajo que consulta los recibos de entrega. Nunca dentro de la petición.
7. **Limitación conocida**: quien posea un *token* push de Expo puede enviarle avisos (el modo de «seguridad reforzada» de Expo exige un secreto por proyecto, que no se puede repartir entre servidores auto-alojados). El *token* solo lo conocen el dispositivo y el servidor del usuario, se trata como secreto (no se registra, no se devuelve por la API) y el peor caso es recibir avisos falsos, no una fuga de datos.
8. Quien compile su propia aplicación usa su propio proyecto de Expo y sus credenciales, y podrá activar la seguridad reforzada con `FOGARR_PUSH_EXPO_ACCESS_TOKEN` (pendiente: el servidor aún no la lee).

Estado (`docs/cambios/2026-12-10-app-notificaciones-y-push.md`): existen los puntos 1 a 6 en el servidor y en la aplicación, con pruebas contra un servicio push falso. La aplicación necesita el proyecto de EAS (`EAS_PROJECT_ID` al compilar) para obtener un *token*; sin él, «Avisos en este dispositivo» dice que no están disponibles. Ningún aviso ha llegado todavía a un móvil real: faltan las cuentas de Apple y Google, FCM y APNs.
9. **Dependencia declarada.** El servicio push de Expo es un tercero gratuito, sin contrato ni acuerdo de nivel de servicio, y el diseño depende de su modo de envío sin credenciales del proyecto. fogarr lo asume así: (a) nada esencial depende del push (las notificaciones existen siempre dentro de la aplicación y por correo); (b) el envío está tras la interfaz `PushProvider`; (c) la salida está documentada y **no se construye** hasta que haga falta: la aplicación obtendría el *token* nativo con `getDevicePushTokenAsync` y un relé propio, sin estado y de código abierto, custodiaría las credenciales FCM/APNs (paso 4 del apartado 5.5); (d) antes de la fase 3 se vuelve a comprobar en la documentación de Expo que el envío sin credenciales sigue admitido, y la política de privacidad y la pantalla de administración nombran a Expo como tercero.

### 5.5 Evolución documentada

El modelo de datos ya lo prevé: `core_device.pushProvider` es un enumerado (`EXPO` hoy; `UNIFIED_PUSH`, `RELAY` más adelante) y el envío está tras la interfaz `PushProvider` en `apps/server/src/core/notifications/push/`.

| Paso | Qué añade | Cuándo |
|---|---|---|
| 1. Recordatorios locales | La aplicación programa en el propio dispositivo avisos locales para los recordatorios ya sincronizados (ITV, vacunas, tareas). Funcionan sin relé y con `FOGARR_PUSH=off` | Primera versión menor tras v1 |
| 2. Contenido cifrado de extremo a extremo | El dispositivo genera un par de claves al emparejar; el servidor cifra el contenido; el relé solo ve texto cifrado. Requiere una extensión nativa de notificaciones en iOS | Cuando haya demanda de `full` sin exponer contenido |
| 3. UnifiedPush en Android | Variante sin bibliotecas de Google, apta para F-Droid; el usuario elige distribuidor (ntfy auto-alojado) | Junto con la publicación en F-Droid |
| 4. Relé propio del proyecto | Sustituye a Expo si sus condiciones o límites cambian. Sin estado y de código abierto | Solo si es necesario |

## 6. Uso sin conexión y sincronización

Alcance: **solo la aplicación**. La web requiere conexión y no lleva *service worker* ni manifiesto de instalación (RF-NUC-06); muestra un aviso claro cuando no hay conexión, y no guarda datos ni encola escrituras.

### 6.1 Tres niveles

Cada módulo declara su nivel en el descriptor (`offline`), y cada especificación de módulo lo detalla.

| Nivel | Qué ofrece | Cómo | Quién en v1 |
|---|---|---|---|
| `cache` | Ver sin conexión lo último que se consultó, con la marca «Sin conexión · actualizado hace 2 h». No se puede escribir | Caché de TanStack Query persistida en SQLite (máximo 7 días) | Es la base de todos: lo que un módulo no encola ni replica se queda en este nivel |
| `queue` | Además, **encolar acciones concretas** que se enviarán al recuperar la conexión | Cola de escrituras local + procedimientos marcados `offline: true` en el contrato | Gastos (capturar un ticket, crear un gasto rápido); Mascotas, Vehículos y Mantenimiento (tabla de abajo); núcleo (subir adjuntos, completar un recordatorio) |
| `replica` | Además, **leer y escribir con normalidad sin conexión** sobre una copia local completa | Réplica local en SQLite + sincronización incremental + cola de escrituras | Listas |

**Hoy** la aplicación implementa `cache` (caché persistida en `query_cache`) y `queue`; `replica` NO existe todavía en la aplicación (faltan las tablas `r_*` y los ciclos; el servidor ya sirve `GET …/sync`, RF-NUC-161). Es v1 y no condiciona el corte con killbill (apartado 8.1). Listas, que declara `replica`, funciona de momento como `queue` con precarga: el índice y el widget dejan en la caché la instantánea de cada lista activa (máximo 30), para abrirlas sin conexión aunque no se hubieran abierto (`docs/cambios/2026-12-10-app-listas.md`).

Mascotas, Vehículos y Mantenimiento nacen en `queue` (decisión del 2026-12-20; `0014`). Solo encolan estas operaciones; todo lo demás exige conexión:

| Módulo | Qué se encola | Procedimientos |
|---|---|---|
| Mascotas | Marcar una toma de medicación y una rutina | `medicationDoses.create`, `careLogs.create` |
| Vehículos | Apuntar un repostaje, una lectura de kilómetros y una avería | `refuels.create`, `odometerReadings.create`, `issues.create` |
| Mantenimiento | Completar una tarea y abrir una incidencia | `tasks.complete`, `issues.create` |

Consecuencia aceptada: un conflicto se descubre al enviar. Si otra persona ya había marcado la toma, o si los kilómetros no cuadran con los de otra lectura, se sabe al recuperar la conexión; lo que el servidor rechaza queda en «Pendientes» (apartado 6.4). El detalle de cada operación está en la especificación de su módulo. Subir de nivel un módulo es una decisión de su especificación, no un cambio de arquitectura.

### 6.2 Almacenamiento local

Una base de datos `expo-sqlite` por servidor emparejado (`fogarr-<serverId>.db`), a la que solo se accede por la capa tipada y las migraciones locales numeradas de `apps/mobile/src/core/db` (`04-convenciones.md`, apartado 5):

| Tabla | Contenido |
|---|---|
| `kv` | Almacén clave-valor (`expo-sqlite/kv-store`): preferencias, último hogar |
| `query_cache` | Caché persistida de TanStack Query: una fila (`key`, `value` JSON, `updated_at`) con el estado deshidratado de las consultas correctas; máximo 7 días y descartada si cambia `API_REVISION` |
| `outbox` | Cola de escrituras: `id`, `householdId`, `procedure`, `input` (JSON), `idempotencyKey`, `attachmentLocalUri`, `attachmentMimeType`, `attachmentName`, `purpose` (qué hacer con el adjunto confirmado), `display` (clave i18n y valores para describirla en «Pendientes»), `status` (`PENDING` \| `SENDING` \| `FAILED`), `attempts`, `lastErrorCode`, `lastErrorStatus`, `nextAttemptAt`, `createdAt`, `updatedAt`. El orden es el de inserción (`rowid`) |
| `sync_state` | Por hogar y ámbito: última `revision` aplicada |
| `r_<moduleId>_<entidad>` | Tablas de réplica de los módulos de nivel `replica` (p. ej. `r_lists_list`, `r_lists_item`): columnas indexables + el objeto completo en JSON tal como lo define el contrato |

- La réplica es **desechable**: el esquema local se versiona con migraciones numeradas (`PRAGMA user_version`); ante un cambio incompatible, la migración borra las tablas de réplica y se vuelven a descargar. La tabla `outbox` nunca se borra con elementos pendientes.
- Las fotos pendientes de subir se guardan en el directorio de documentos de la aplicación (`pending-uploads/<serverId>/`) hasta que el servidor confirma el adjunto; al arrancar se borran las que ya no tiene ninguna fila.
- La base local no se cifra en v1 (la protegen el aislamiento de la aplicación y el cifrado del dispositivo) y se borra al desvincular. Cifrarla con SQLCipher queda como endurecimiento futuro.

### 6.3 Sincronización de lectura (nivel `replica`)

Base: un **número de revisión monótono por hogar**.

- `core_household.syncRevision` (entero). Toda escritura sobre una entidad sincronizable lo incrementa **en la misma transacción** (`UPDATE ... SET "syncRevision" = "syncRevision" + n ... RETURNING`; el bloqueo de fila, hasta confirmar, ordena las escrituras del hogar) y anota los cambios en `core_sync_change (householdId, revision, scope, entityType, entityId, op, audience)` con `op` = `UPSERT` | `DELETE` y `audience` = los miembros que lo reciben (`NULL`, todo el hogar). El módulo no lo hace a mano: llama UNA vez, al final de sus escrituras, a `recordChanges(tx, ctx, cambios)` de `@/core/sync`.
- `GET /api/v1/households/{householdId}/sync?scope=lists&since=<revisión>&cursor=&limit=` devuelve `{ revision, changes: [{ entityType, id, op, data? }], hasMore, reset, nextCursor }`. `data` es la entidad con el **mismo esquema que la API normal**, cargada al servir; los borrados y lo que el miembro ya no ve llegan como `DELETE` sin datos.
- Primera vez (`since` ausente), o si `since` es anterior a lo que el servidor conserva (90 días de registro de cambios, `syncFloorRevision`), a la entrada del miembro, o posterior a la revisión actual: `reset: true` y una instantánea completa paginada con `nextCursor`. Restaurar una copia la fuerza en todos los dispositivos.
- El módulo aporta en el servidor un `SyncProvider` (`providers.sync`): ámbito, permiso de lectura, tipos de entidad con su tabla, `load` por identificador respetando permisos y visibilidad, y `snapshot` por páginas en orden estable. La lógica del cliente es pura y compartida: `@fogarr/core/lib/replica` (qué pedir y qué escribir con cada página) y la proyección de cada módulo (`@fogarr/module-lists/domain/replica`).
- Cuándo sincroniza la aplicación: al abrir el hogar, al volver a primer plano, al recuperar la conexión, al recibir una notificación push, tras vaciar la cola de escrituras, y en tiempo real mientras la pantalla está abierta.
- **Tiempo real en primer plano** (v1; hoy no existe y los clientes sondean: la web cada 10 s y la aplicación cada 15 s con una lista abierta): la aplicación abre el flujo SSE del hogar (con `fetch` en modo *streaming* de Expo y la cabecera `Authorization`); cada mensaje dispara una sincronización incremental. Si el flujo falla, sondea `/sync` cada 15 segundos mientras haya una pantalla de nivel `replica` abierta.

### 6.4 Escrituras sin conexión (niveles `queue` y `replica`)

Solo se pueden encolar los procedimientos con `offline: true` en el contrato. Para llevar esa marca, un procedimiento debe cumplir **todo** esto:

1. **Identificadores generados en el cliente**: las creaciones aceptan un `id` opcional (cuid2, generado con `@fogarr/core/lib/ids`). El servidor lo valida y lo usa; si ya existe en ese hogar con el mismo contenido, devuelve el existente.
2. **Idempotencia**: acepta `Idempotency-Key` (el servidor guarda clave y respuesta 30 días en `core_idempotency_key`). Reenviar no duplica. Lo hace la cadena de guardas (`apps/server/src/core/http/idempotency.ts`) para todo procedimiento `offline: true`, sin código en el servicio:
   - La clave (texto imprimible sin espacios, de 1 a 128 caracteres; la aplicación usa un identificador aleatorio por operación de la cola) se **reserva antes de ejecutar**: de varias peticiones simultáneas ejecuta una; las demás esperan hasta 10 segundos su respuesta y, si sigue en curso, reciben 409 `CONFLICT` con `data.reason = "idempotency-in-progress"` y `retryAfterSeconds`.
   - Una respuesta correcta se guarda (estado y cuerpo JSON) y se sirve a cada reenvío con la cabecera `Idempotent-Replayed: true`. **Un error no se guarda**: tras un 4xx o un 5xx el reintento vuelve a ejecutar.
   - La clave pertenece al hogar, al procedimiento, al usuario y a la petición (se guarda un sha256 de la entrada; un fichero cuenta por su contenido). Con otro usuario o con otra entrada: 409 `CONFLICT` con `data.reason = "idempotency-key-reused"`, nunca la respuesta guardada.
   - Como la respuesta se guarda 30 días, un procedimiento cuya respuesta lleve un secreto (tokens, códigos, contraseñas) **no puede ser `offline: true`** (prueba del contrato en `packages/api`).
   - La respuesta se guarda después de la transacción del servicio. Si el proceso muere entre las dos, la reserva caduca a los 60 segundos y el reintento ejecuta otra vez: por eso valen también las reglas 1 y 3.
   - En un procedimiento que no es `offline: true` la cabecera se ignora.
3. **Operaciones de intención, no de alternancia**: «marcar como comprado» (`checked: true`), nunca «alternar». Aplicarla dos veces da el mismo resultado.
4. **Sin dependencia de una lectura previa**: el servidor no rechaza por «datos obsoletos». Resolución de conflictos: **gana la última escritura que llega al servidor, campo a campo**; un borrado gana a cualquier edición. Si el objetivo ya no existe, el servidor responde 404 y la aplicación descarta la operación sin molestar.
5. **Sin efectos que el usuario deba ver al momento** (nada de liquidar deudas ni confirmar pagos sin conexión).

Funcionamiento de la cola:

- La escritura se aplica **de forma optimista** (a la réplica o a la caché de consultas) y se inserta en `outbox`. La interfaz marca el elemento como «pendiente de enviar».
- Con conexión, la cola se vacía **en orden**, una operación cada vez por hogar. Si hay foto, primero se sube el adjunto y su `attachmentId` se inyecta en la operación.
- Errores transitorios (sin red, 5xx, 429, 408 y el 409 con `data.reason = "idempotency-in-progress"`, que significa que el envío anterior sigue en curso): reintento con espera creciente. 401: renovar *token* y reintentar. Otros 4xx: la operación pasa a `FAILED`, se deshace el cambio optimista volviendo a sincronizar y aparece en la pantalla **«Pendientes»** (reintentar, editar o descartar).
- La cola se vacía al recuperar la conexión, al volver a primer plano y al abrir la aplicación. El vaciado en segundo plano con la aplicación cerrada no forma parte de v1.
- Un contador global «N cambios pendientes» es visible en la carcasa de la aplicación.
- **Lo que hace hoy** (`apps/mobile/src/core/outbox`; `docs/cambios/2026-12-10-app-adjuntos-y-cola.md`, con sus decisiones confirmadas el 2026-12-20, salvo la de la cámara del sistema, que sigue abierta): la clave son 256 bits de `expo-crypto` en base64url, se guarda con la fila y se repite en cada reintento; solo «Reintentar» tras `idempotency-key-reused` la cambia. Un envío sin respuesta (sin red o con el servidor caído) es pasajero: el `fetch` de la aplicación pasa por `networkFetch` (`@/core/api`), que convierte el fallo de transporte de cada `fetch` (el `FetchError` de `expo/fetch`, que Expo SDK 58 instala como global, o el `TypeError` de React Native y de Node) en `NETWORK`. La espera empieza en 5 s y se duplica hasta 15 min, sin límite de intentos, o la que diga `retryAfterSeconds`; recuperar la red, volver a primer plano o «Enviar ahora» no esperan a que venza. Un fallo transitorio detiene su hogar (orden) y los demás siguen; una operación `FAILED` no detiene las siguientes. 404 descarta. 401 `DEVICE_REVOKED` (o la credencial ya borrada) vacía la cola y sus ficheros y la aplicación borra la base local. Una subida con `purpose` aplica el adjunto confirmado (`core.profileImage` → `me.update`; `expenses.receipt` → `expenses.expenses.setReceipt`, aportado por el manifiesto del módulo en `outbox.purposes`, con los datos del destino guardados en la escritura: `input.target`); si ese segundo paso falla de forma pasajera, se reintenta todo y el servidor repite la misma subida (mismo adjunto). `waitFor(id)` da la respuesta de una escritura concreta y `uploadNow` la usa para subir por la cola y esperar (lectura del ticket con conexión); si no sale a la primera, se retira de la cola. Una operación en `SENDING` cuando la aplicación muere vuelve a `PENDING` al arrancar. Cambio optimista (Listas; `docs/cambios/2026-12-10-app-listas.md`): la pantalla no copia nada; pinta la instantánea de la caché con las escrituras `PENDING` y `SENDING` de la cola aplicadas en orden encima, así que una `FAILED` o descartada deja de verse sola (la reversión). Cuando el servidor confirma una escritura, el manejador `onSent` del módulo (`manifest.outbox.onSent`) aplica su respuesta a la caché ANTES de sacarla de la cola, para que no parpadee; después se invalidan las consultas. Gastos (`docs/cambios/2026-12-10-app-gastos.md`) sigue el mismo patrón con un solo procedimiento, `expenses.expenses.create`, y su `id` de cliente: la cronología pinta las altas en cola arriba y `onSent` mete el gasto confirmado en la cronología y el detalle guardados; la foto del ticket de un gasto (`docs/cambios/2026-12-10-app-gastos-ticket.md`) se encola DETRÁS del alta, en el mismo hogar, así que llega después del gasto. El ticket en cola SIN gasto (`receipts.scan` encolado) no existe. «Pendientes» dice el error con el texto del módulo del procedimiento (`<módulo>.errors.<CODE>`) si lo tiene. No hay «editar» en «Pendientes».

### 6.5 Ejemplos que deben funcionar en v1

- **Lista de la compra en el súper sin cobertura**: abrir la lista, marcar y desmarcar productos, añadir y renombrar elementos. Al salir, se sincroniza sola y la pareja ve los cambios.
- **Ticket fotografiado sin cobertura**: la foto queda en la cola unida a su gasto («Ticket pendiente», con la foto local a la vista); al recuperar la conexión llega después del gasto, una sola vez, se vincula (`expenses.setReceipt` con `scanInBackground`, API revisión 20) y el servidor lanza el OCR en segundo plano (un trabajo de la cola de trabajos, nunca dentro de la petición); quien hizo la foto recibe el aviso «Ticket listo para revisar» (dentro de fogarr y push) y, al tocarlo, revisa la lectura guardada y reparte el gasto (`docs/spec/02-gastos.md` §6.6; `docs/cambios/2026-12-10-gastos-ocr-al-volver.md`). Falta el ticket en cola SIN gasto.
- **Consulta**: ver sin conexión el último saldo, los últimos gastos, la ficha de un vehículo o una mascota ya visitados.

## 7. Monorepo y contrato de módulo

La estructura exacta de carpetas, los paquetes, el contrato de módulo (descriptor y paquete compartido, manifiesto de servidor, manifiestos de la web y de la aplicación), el montaje del servidor Hono y los límites de importación están en `02-arquitectura-modular.md`. Resumen de lo que cambia respecto a la revisión 2 (servidor Next.js):

| Antes (revisión 2) | Ahora |
|---|---|
| `apps/server` = Next.js: API + web + trabajador | `apps/server` = Hono sobre Node (API + trabajador + MCP + CLI, sin interfaz) y `apps/web` = SPA React + Vite, servida como estáticos por el servidor |
| Manejador comodín `src/app/api/v1/[[...rest]]/route.ts` | `OpenAPIHandler` montado en `apps/server/src/app.ts` bajo `/api/v1` |
| `apps/server/src/modules/<id>/ui` (`pages/`, `components/`, `widgets.ts`) | `apps/web/src/modules/<id>` (`pages/`, `components/`, `widgets/`, `manifest.ts`) |
| Páginas como Server Components que leen el servicio directamente y siembran la caché | Páginas de la SPA que leen por la API con los *hooks* compartidos; precarga opcional en el `loader` de la ruta |
| Rutas web por ficheros de Next.js (`src/app`) | Rutas por ficheros de TanStack Router (`apps/web/src/routes`) |
| `proxy.ts` redirige a `/login` | Guarda `beforeLoad` en el cliente; el servidor no protege estáticos |
| `/pair` crea el código de emparejamiento al renderizar en servidor | `/pair` (SPA) llama a `POST /api/v1/devices/pairings` y navega a `fogarr://pair` |
| `next-intl` en la web | `use-intl` en la web y en la aplicación; `use-intl/core` en el servidor |
| Cookies `fogarr_locale` y `fogarr_last_household` leídas por el servidor | Preferencias locales del navegador; el idioma viaja en `Accept-Language` |
| `import "server-only"`, `"use client"`, `instrumentation.ts` | Desaparecen; la frontera es el límite entre workspaces |
| Imagen con `standalone` + segundo árbol para CLI y migraciones (1,16 GB) | Un paquete compilado con esbuild + un árbol de producción (objetivo ≤ 350 MB) |

No cambian: `packages/*` (dominio, contrato, *hooks*, textos, *tokens*), `apps/mobile`, el contrato de la API, el modelo de datos, la autenticación de dispositivos, la sincronización ni los servicios del núcleo.

## 8. Orden de construcción y esqueleto inicial

### 8.1 Orden recomendado

La tabla sigue el **orden de ejecución**, que no es el de los números: 0 → 1 → 2 → 3 → 4 → 6a → 6b a 6d → 5 → 7 (`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`). La fase 7, de consolidación, está en `docs/spec/00-vision-y-alcance.md`, apartado 8.

| Fase | Contenido | Criterio de salida |
|---|---|---|
| **0. Esqueleto del monorepo (rehacer sobre Hono + Vite)** | Las tres aplicaciones y todos los paquetes creados y enlazados, CI completo, límites de importación activos, imagen Docker nueva. **La aplicación móvil se conserva** del esqueleto anterior (casi vacía), para validar desde el primer día que Metro, Vite y esbuild resuelven los mismos paquetes compartidos con la única versión de React | `pnpm check`, `test:int`, `test:e2e` e `image:check` en verde; la web (servida por Hono desde la imagen) y la aplicación muestran el mismo dato obtenido con el mismo *hook* compartido; tamaño de imagen y memoria en reposo medidos y anotados |
| **1. Servidor: núcleo y API** | Autenticación web, hogares, miembros, invitaciones, permisos, activación de módulos, adjuntos, `meta`, dispositivos y emparejamiento, notificaciones dentro de la aplicación, OpenAPI y verificación de compatibilidad | Pruebas de integración del núcleo; `openapi.json` publicado |
| **2. Web + Gastos + Listas + migración** | Carcasa de la SPA, sistema de diseño, Gastos y Listas en la web con paridad de comportamiento con killbill; `fogarr import-killbill` verificado con los vectores de referencia y con una **migración de ensayo** sobre una copia de producción | La web de fogarr alcanza la paridad con killbill y la migración de ensayo sale en verde. **killbill sigue en producción** |
| **3. Aplicación: carcasa** | Conexión, emparejamiento, selector de hogar, navegación por módulos, notificaciones y push, subida de adjuntos, cola de escrituras, «Abrir en la web» | Aplicación instalable por TestFlight y prueba interna de Google Play. **Como muy tarde aquí se abren las cuentas de desarrollador y se inicia la prueba cerrada de Google (14 días)** |
| **4. Aplicación: Listas y Gastos** | Listas con copia local sin conexión (réplica con `/sync`: RF-NUC-161 y RF-LIS-17); Gastos con ticket fotografiado, revisión, reparto, saldos y liquidaciones; PDF en la aplicación (RF-NUC-173) | Los dos primeros ejemplos del apartado 6.5 funcionan en un dispositivo real (CE-18 y CE-19). **killbill sigue en producción** |
| **6a. Núcleo para los módulos** | Recordatorios y agenda, turnos y rutinas, costes, 2FA, SSO, servidor MCP con las herramientas de Gastos y Listas, agenda de contactos, archivador de documentos y propuestas a las listas. No espera a la 3 ni a la 4 en el servidor y la web | El de `00-vision-y-alcance.md`, apartado 8. Ningún módulo nuevo empieza antes |
| **6b a 6d. Mantenimiento, Vehículos, Mascotas** | Cada módulo se entrega completo; en la web, sobre los componentes genéricos de tabla, formulario y detalle. El orden entre ellos sigue abierto (V-13); este es el propuesto | Véase la definición de «terminado» |
| **5. Publicación en tiendas** | Instancia de demostración, fichas, política de privacidad, revisión | Aplicación pública en App Store y Google Play |

En la fase 4, la aplicación tiene hoy caché, precarga y cola de escrituras; **falta la réplica**. El 2026-12-10 se había dejado para después del corte; entre el 2026-12-20 y el 2026-12-25 fue condición para apagar killbill, y ya no lo es.

**Corte con killbill: un hito propio, sin fecha ni fase.** killbill no se apaga hasta que haya una versión final que satisfaga a quien lo usa. Condiciones mínimas, todas necesarias:

1. La fase 4 está terminada, sin contar la réplica de Listas.
2. Existe la exportación por hogar (RF-NUC-134).
3. Pasan las pruebas con Maestro de las pantallas de Listas y Gastos de la aplicación.
4. La migración definitiva cumple CE-01 y CE-02.
5. El usuario da su visto bueno expreso.

La réplica de Listas con `/sync` (RF-NUC-161 y RF-LIS-17) **ya no es condición** (decidido el 2026-12-25). Sigue pendiente, sin bloquear el corte, y tampoco lo bloquea la parte de CE-19 que la necesita.

El corte no espera a las tiendas: la aplicación se instala por TestFlight y por la prueba interna de Google Play, lo que pone las cuentas de desarrollador en el camino del corte. Hasta entonces fogarr se prueba con migraciones de ensayo, que se pueden repetir; la definitiva se hace una sola vez (`docs/spec/07-migracion-desde-killbill.md`, apartado 9).

Regla a partir de la fase 4, **definición de «terminado» de un módulo**: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` en su especificación + herramientas MCP + textos en `es`. Un módulo no se da por terminado solo con la web.

Dentro de cada módulo, el orden de trabajo es siempre: (1) `domain/` con sus tests; (2) esquemas y contrato; (3) servicios, repositorios e implementación de la API con pruebas de integración; (4) *hooks* compartidos en `client/`; (5) páginas web; (6) pantallas de la aplicación; (7) herramientas MCP (las de Gastos y Listas se añaden en la fase 6a; los módulos nuevos las entregan con el módulo).

### 8.2 Qué debe contener el esqueleto

El esqueleto existente se **rehace en su sitio**: se conservan `packages/*`, `apps/mobile`, el esquema de la base de datos (hoy las migraciones SQL de `apps/server/migrations`), los servicios de `apps/server/src/core` y los manifiestos de servidor; se sustituye la capa Next.js por Hono y se crea `apps/web` (tabla de movimientos en `02-arquitectura-modular.md`, apartado 2).

**Raíz**: `package.json` (scripts de `04-convenciones.md`, incluidos `dev:server`, `dev:web` e `image:check`), `pnpm-workspace.yaml` (workspaces, catálogo actualizado según `01-stack.md`: entran `hono`, `@hono/node-server`, `vite`, `@tanstack/react-router`, `@tanstack/router-plugin`, `@tailwindcss/vite`, `esbuild`, `@testing-library/dom`, `@testing-library/user-event`; salen `next`, `next-intl`, `@tailwindcss/postcss`, `server-only` y las excepciones `@next/*`), `tsconfig.base.json`, `.dependency-cruiser.cjs` con todas las reglas de `02-arquitectura-modular.md` (incluidas las nuevas de `apps/web` y la prohibición de React en el servidor), configuración de oxlint, reglas de Renovate que limitan Kysely a la línea 0.29 y descartan las versiones preliminares, `AGENTS.md` actualizado (pila nueva), `.env.example`, `docker/`, ficheros de comunidad y flujos de CI (`ci`, `server-release`, `mobile-release`).

**`packages/core`**: `kernel/` (tipos, `EntityRef`, roles, errores, política de hogares), `lib/` (`money`, `dates`, `ids`, `text`) con sus tests, `contract/` (base, errores comunes, paginación, `openEnum`, y las rutas `meta`, `me`, `households`, `members`, `devices`, `attachments`), `client/` (`ApiProvider`, `useApiSlice`, `useServerSupports`, `useCan`, `useHouseholds`), `i18n/` (mensajes del núcleo en `es`, `gl`, `en`), `tokens/`.

**`packages/modules/<id>`** (los cinco): `descriptor.ts` real, `contract/index.ts` con al menos una ruta de ejemplo, `domain/`, `client/` e `i18n/` con la estructura y un fichero mínimo.

**`packages/api`**: `contract.ts`, `descriptors.ts`, `client.ts`, `revision.ts`, `openapi.json` generado, `snapshots/`.

**`apps/server`** (Hono): `src/main.ts` (arranque y parada ordenada), `src/app.ts` con `createApp()` y todo el montaje de `02-arquitectura-modular.md`, apartado 2.1 (salud, Better Auth, `OpenAPIHandler` bajo `/api/v1`, `bodyLimit`, MCP, 404 de `/api/*`, estáticos con respaldo de SPA, cabeceras de seguridad); `@/core/http` con la cadena completa de guardas, incluida la comprobación de `Origin`; Kysely sobre `pg` con la migración SQL inicial del núcleo (incluidos `core_device` y `core_device_pairing`), el migrador propio y los tipos generados (`core/db/schema.ts`); Better Auth; registro de módulos con los cinco manifiestos de servidor (vacíos pero válidos); trabajador pg-boss en el mismo proceso y orden `fogarr worker`; `GET /api/health` y `GET /api/v1/meta`; `build.mjs` (esbuild) y CLI `fogarr` con `check-env`, `db-wait`, `pre-migrate`, `migrate`, `post-migrate`, `seed`, `worker`, `backup`; **sin ningún fichero `.tsx`**; una prueba unitaria, una de integración a través de `app.request` y las pruebas HTTP de `04-convenciones.md`, apartado 4.

**`apps/web`** (Vite): `index.html`, `vite.config.ts` (TanStack Router, React, Tailwind y *proxy* de `/api`), `src/main.tsx` y `src/router.ts` (contexto con `queryClient` y cliente de API), rutas `_public` (`/login`, `/setup`, `/i/$token`) y `_app` (guarda de sesión, `/pair`, `/account/devices`, selector de hogares y carcasa de `/h/$householdId` con navegación generada desde los descriptores, panel con widgets y una carpeta por módulo con su guarda); `core/` (cliente de API, cliente de Better Auth, i18n con carga bajo demanda, contexto de hogar, transporte de tiempo real); registro web con los cinco manifiestos; componentes base de `src/ui` sobre Radix, Tailwind y los *tokens* compartidos; aviso de «sin conexión» (sin manifiesto de instalación); una prueba de componente y una e2e de Playwright contra el servidor compilado.

**`apps/mobile`**: sin cambios respecto al esqueleto actual: proyecto Expo SDK 58 con `expo-router` (rutas en `src/app`), `expo-dev-client`, `app.config.ts` (identificador, esquema `fogarr://`, permisos, *plugins*), `eas.json`, `metro.config.js` preparado para el monorepo; proveedor de API, de TanStack Query con persistencia y de i18n (`use-intl`); pantallas: conexión con el servidor (dirección y QR), emparejamiento, bloqueo por incompatibilidad de versiones, selector de hogar, carcasa del hogar con pestañas generadas desde los descriptores y el registro de módulos de la aplicación, ajustes (dispositivo, desvincular, idioma), «Abrir en la web» como ruta no encontrada; almacenamiento seguro de credenciales y renovación serializada de *tokens*; base SQLite con la capa tipada, las migraciones locales, `kv` y `outbox`; registro del *token* push; componentes base de `src/ui` sobre los *tokens* compartidos; una prueba con `jest-expo`.

**`docker/`**: `Dockerfile` nuevo por etapas (las describe `01-stack.md`, apartado 6: `build`, `deps`, `deps-importer`, `node`, `runner-base`, `runner` e `importer`), con `prune-node-modules.sh` para recortar el árbol de dependencias; `entrypoint.sh` con los mismos siete pasos, ahora sobre `node /app/dist/cli.js`; `healthcheck.js`; `docker-compose.yml` con `mem_limit`.

## 9. Decisiones abiertas para el usuario

Todas están recogidas, con su valor por defecto, en `docs/spec/99-preguntas-abiertas.md` (se indica el código entre paréntesis). Las tachadas ya están decididas. Además, `docs/decisiones/0008-decisiones-de-alcance.md` sacó el servidor MCP del MVP y aplazó los hogares efímeros con invitados, y `docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md` fijó el orden de las fases, la fase del servidor MCP (apartado 2.6) y el momento del corte con killbill (apartado 8.1). **Solo sigue abierta la 2.**

1. ~~Identificador y nombre en tiendas (V-7)~~ **Resuelta (2026-12-20)**: `app.fogarr.mobile` y el nombre «fogarr». Falta comprobar que el nombre está libre en ambas tiendas.
2. **Cuentas de desarrollador** (V-8): a nombre personal (más simple; el nombre legal aparece como vendedor en la App Store) o de una organización (exige D-U-N-S). Sigue abierta.
3. ~~Contenido de las notificaciones push (V-9)~~ **Decidido** (`0008`, punto 7): activas con contenido genérico por defecto.
4. ~~Instancia de demostración pública (V-10)~~ **Resuelta (2026-12-20)**: sí, al llegar a la fase 5. La exige la revisión de Apple; implica mantener un VPS pequeño.
5. ~~Aceptar la dependencia del servicio push de Expo en v1~~ **Decidido** (`0003`, punto 5): se asume y se declara como dependencia de un tercero sin acuerdo de nivel de servicio; `FOGARR_PUSH=off` la evita y el relé propio queda como evolución (apartado 5). El contenido de los avisos también está decidido (punto 3).
6. ~~Paridad en la aplicación (V-12)~~ **Resuelta (2026-12-20)**: la administración de la instancia, las importaciones, la exportación y los informes de escritorio son `solo web`.
7. ~~Propuestas del debate (`0002`, apartado 6.1) que no se habían adoptado (AR-3)~~ **Resuelta (2026-12-20)**: se adoptan **solo las pruebas automatizadas con Maestro**, de las pantallas de Listas y Gastos de la aplicación, y son condición del corte (apartado 8.1). No se adoptan los recordatorios locales en v1, el vaciado de la cola en segundo plano, las actualizaciones OTA ni adelantar las cuentas de desarrollador, que se abren como muy tarde en la fase 3.
8. ~~Hono 5.0.0 recién publicada (AR-1)~~ **Decidido** (`0008`, punto 2): se queda la 5.0.0. El repliegue a `hono` 4.13.24 sigue documentado en `01-stack.md`, apartado 2.2, solo como salida ante un defecto.
9. ~~Interfaz única con Expo universal (AR-2)~~ **Resuelta (2026-12-20)**: descartada. Solo se reabre tras la fase 4 y con un prototipo, sin tocar servidor ni paquetes.
10. ~~Presupuesto de tamaño de la imagen (AR-4)~~ **Decidido** (`docs/decisiones/0005-capa-de-datos-kysely.md`): la imagen medía 414 MB (amd64) y 433 MB (arm64) frente a un objetivo de 350 MB porque llevaba la CLI de Prisma solo para aplicar migraciones. Se retiró Prisma (consultas con Kysely, migraciones SQL aplicadas por `fogarr migrate`) y el presupuesto no cambia; la imagen mide ahora 289 MB (amd64) y 279 MB (arm64), ya con Better Auth, `sharp` y pg-boss (`01-stack.md`, apartado 6).
