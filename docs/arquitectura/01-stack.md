# 01 · Decisión de stack

> Estado: **decidido** (revisión 3: servidor Hono + web Vite + aplicación Expo). Este documento es prescriptivo: las especificaciones de módulo y el esqueleto deben usar exactamente las piezas y versiones que aquí se fijan. Versiones comprobadas con `npm view` el 2026-12-08.
>
> **Qué cambia respecto a la revisión 2**: el servidor deja de ser Next.js. Ahora es **un proceso Node con Hono** (API, trabajos, MCP, CLI) que además sirve como ficheros estáticos **una web React + Vite** (SPA) construida aparte. Ya no hay Server Components ni Server Actions. Se mantienen TypeScript de extremo a extremo, el contrato oRPC + zod, PostgreSQL, Better Auth, pg-boss y la aplicación Expo. El registro de la decisión está en `docs/decisiones/0003-servidor-hono-y-web-vite.md` y el debate que la motivó, en `docs/decisiones/0002-debate-de-stack.md`.
>
> **Cambio posterior en la capa de datos**: el acceso a PostgreSQL ya no usa Prisma. Las consultas se escriben con **Kysely** sobre `pg` y las migraciones son **SQL plano** aplicado por la orden propia `fogarr migrate` (apartados 2.1 y 6). Decisión: `docs/decisiones/0005-capa-de-datos-kysely.md`; estudio previo: `docs/decisiones/0004-estudio-capa-de-datos.md`.

## 1. Contexto y restricciones

fogarr es un ERP de hogar modular (núcleo + Gastos, Listas, Mascotas, Vehículos, Mantenimiento) con estas restricciones, por orden de peso:

1. **Tres clientes de primera clase: web, Android e iOS** (requisito firme). Una PWA instalada no cuenta como aplicación de Android/iOS: las aplicaciones móviles son nativas y se publican en las tiendas.
2. **Las mismas reglas en servidor y en clientes sin conexión.** La especificación exige que el reparto de un gasto se previsualice en el dispositivo con el mismo resultado que calculará el servidor y que Listas funcione sin cobertura. Esta es **la razón por la que todo es TypeScript**: las reglas se escriben y se prueban una vez y se ejecutan en los tres sitios.
3. **Auto-alojado y open source**: terceros instalan el servidor con Docker (NAS, mini-PC, Raspberry Pi 4, VPS) con `docker compose up -d` y un `.env` corto. La aplicación móvil de la tienda se conecta **al servidor de cada usuario**, que se actualiza cuando su dueño quiere.
4. **Lo mantiene una sola persona con agentes de IA**: un único lenguaje, un único repositorio, las menos piezas posibles en ejecución.
5. **Uso principal desde el móvil**: fotografiar tickets, marcar productos en el súper (también sin cobertura), recibir recordatorios (ITV, vacunas, revisión de la caldera).
6. **Modular**: módulos activables por hogar, con límites verificables automáticamente; un módulo aporta pantallas en web y en móvil sin duplicar reglas.
7. **Sustituye a killbill**: hay que migrar sus datos sin perder un céntimo y conservar su comportamiento. Portar su código **no es una razón de la pila**: la lógica pura ronda el millar de líneas y se traduce en días, y su interfaz se reescribe en cualquier caso (véase la nota).

> **Nota sobre killbill (corrección de la revisión 2).** La revisión anterior justificaba Next.js porque «la web hereda la interfaz de killbill» y la describía como una web densa de escritorio. Es falso: killbill es una interfaz pensada para el móvil (sin tablas, sin Radix, columnas `max-w-md`, barra de navegación inferior). De killbill se reaprovechan **la lógica pura y sus pruebas** (`domain/`), el modelo de datos como punto de partida y el comportamiento como referencia; las pantallas se escriben de nuevo.

Punto de partida (killbill hoy): Next.js 16.2 App Router, React 19, Prisma 7.8 con `@prisma/adapter-mariadb` sobre MySQL 8, TypeScript 6, Tailwind 4, autenticación propia (JWT con `jose` + `bcryptjs`), Vitest + Playwright, oxlint, subidas en `public/uploads`.

## 2. Decisiones

Son cuatro decisiones. La base de datos y el contrato de API se conservan; el servidor y la web cambian en esta revisión.

### 2.1 Base de datos: PostgreSQL 18 con Kysely (se mantiene el motor; la capa de acceso cambia)

| Criterio | MariaDB/MySQL (igual que killbill) | **PostgreSQL** |
|---|---|---|
| Migrar datos de killbill | Hace falta ETL igualmente: el esquema cambia (`Couple` → `Household`, `userId` → `memberId`, prefijos de tabla) | ETL MySQL → PostgreSQL con script propio. Mismo esfuerzo real |
| Instalación para terceros | 2 contenedores; fricción conocida con `mysql_native_password` y diferencias MariaDB/MySQL | 2 contenedores; motor de referencia en el ecosistema auto-alojado |
| Modularidad en BD | Sin índices parciales, sin `LISTEN/NOTIFY`, sin cola de trabajos en el motor | Índices únicos parciales, `CHECK`, `jsonb`, `LISTEN/NOTIFY`, cola de trabajos en la misma BD (pg-boss) sin Redis |

Razones:

1. **El coste de cambiar de motor es casi nulo porque la migración necesita ETL de todos modos.**
2. **Elimina deuda del esquema de killbill**: todo cuelga de un `householdId NOT NULL` con índices únicos parciales donde hagan falta (véase `03-tenancy-y-seguridad.md`).
3. **Cola de trabajos y planificador dentro de la BD** (pg-boss): recordatorios, gastos recurrentes, purgas, copias y **entrega de notificaciones push** sin Redis ni cron externo.
4. **`LISTEN/NOTIFY`** para avisar en tiempo casi real a web y móvil.
5. **Sincronización con el móvil**: un número de revisión monótono por hogar, base de la sincronización incremental (`05-clientes-y-api.md`, apartado 6).
6. `pg_dump` da copias coherentes en caliente con un solo comando.

**Capa de acceso: Kysely 0.29.9 sobre `pg`, sin ORM** (sustituye a Prisma 7; decisión en `docs/decisiones/0005-capa-de-datos-kysely.md`, estudio en `0004-estudio-capa-de-datos.md`). Lo que fija esta decisión:

- **Consultas** con el constructor tipado de Kysely. Los tipos de las tablas están en `apps/server/src/core/db/schema.ts`, que **genera** `kysely-codegen` leyendo una base de datos migrada (`pnpm db:types`) y se versiona; `pnpm build` y `pnpm typecheck` no necesitan base de datos.
- **Migraciones** en SQL plano, una carpeta por propietario (`apps/server/migrations/<ownerId>/NNNN_<descripcion>.sql`), aplicadas por la orden propia `fogarr migrate` con `pg` (`04-convenciones.md`, apartado 5). No hay CLI de terceros en la imagen.
- **Aislamiento por hogar** con un plugin propio de Kysely y claves foráneas compuestas (`03-tenancy-y-seguridad.md`, apartado 4).
- **Kysely se fija en la línea 0.29 con versión exacta** y no se sube a la 0.30: Better Auth 1.7.x declara `kysely ^0.28.17 || ^0.29.0`, y su adaptador de Kysely usará el mismo `Pool` de `pg`. En una biblioteca 0.x una versión menor puede romper la API (apartado 7).

### 2.2 Servidor: un proceso Node con Hono (nueva)

`apps/server` es **un único proceso Node 24** que sirve la API REST (`/api/v1`), la autenticación (`/api/auth`), el servidor MCP (`/api/mcp`), la salud (`/api/health`), el flujo de tiempo real (SSE), el trabajador de pg-boss y, como ficheros estáticos, la web ya compilada. La misma imagen contiene la CLI `fogarr`.

| Criterio | Next.js 16 (revisión 2) | **Hono 5 sobre Node** | Fastify 5 |
|---|---|---|---|
| Papel | Marco de renderizado usado como servidor de API con un trabajador dentro: uso ajeno a su diseño | Enrutador HTTP mínimo sobre `Request`/`Response` estándar | Servidor HTTP clásico de Node, con ecosistema propio de *plugins* |
| Imagen | 1,16 GB medidos: el `standalone` no sirve para CLI, semillas ni migraciones y obliga a un segundo árbol de `node_modules` | Un solo árbol de producción y un paquete compilado (apartado 6) | Igual que Hono |
| Superficie | React Server Components en servidores que terceros actualizan tarde (CVE-2025-55182) | Sin React en el servidor | Sin React en el servidor |
| Encaje con oRPC, Better Auth y MCP | Manejadores de ruta | Los tres exponen un manejador `fetch` estándar: se montan sin adaptadores | oRPC tiene adaptador propio; el resto necesita puente |
| Riesgo | El más conocido para el usuario | La 5.0.0 se publicó el 2026-12-08; la rama 4 solo recibe parches de seguridad hasta abril de 2027 | La 6 ya está en alfa |

Se elige **Hono 5.0.0** con **`@hono/node-server` 2.1.11** por tres motivos:

1. **El marco HTTP queda reducido a pegamento sustituible.** oRPC se monta por su adaptador `fetch` (`@orpc/openapi/fetch`), Better Auth por `auth.handler(request)` y MCP por el transporte web estándar del SDK. Lo único que es propio de Hono son el enrutado, cuatro *middlewares* y el servidor de estáticos; cambiar a Fastify sería reescribir un fichero (`apps/server/src/app.ts`).
2. **Rama 5 y no rama 4.** La nota de publicación de Hono 5 fija el fin de la rama 4 (solo seguridad, hasta finales de abril de 2027), antes de que fogarr llegue a terceros; empezar en la 4 garantizaba una migración mayor en plena construcción. El uso que hace fogarr de Hono no toca ninguna de las API retiradas en la 5, y `@hono/node-server` 2.x declara compatibilidad con ambas (`hono: ^4 || ^5.0.0-0`). **Repliegue documentado**: si el esqueleto topase con un defecto de la 5.0.x, se fija `hono` 4.13.24 sin cambiar código. **Confirmado por el usuario** (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 2): fogarr se queda en la 5.0.0; el repliegue sigue siendo solo una salida ante un defecto, no una alternativa abierta.
3. **El servidor no contiene React ni JSX.** Desaparecen `instrumentation.ts`, `import "server-only"`, `--conditions=react-server`, `proxy.ts` y `next.config.ts`.

### 2.3 Clientes: web React + Vite y aplicación Expo, dos interfaces sobre paquetes compartidos (revisada)

| Opción | Veredicto |
|---|---|
| **(a) Dos interfaces: SPA React DOM (Vite + Tailwind) para la web y aplicación React Native (Expo) para Android e iOS, sobre paquetes TypeScript compartidos** | **Elegida** |
| (b) Expo universal (una sola interfaz React Native también para web) | **Descartada por ahora**: sin precedente auto-alojado, `react-native-web` sin tablas ni primitivas de escritorio, Metro en el camino crítico de la web. Solo se reabre tras la fase 4 y con un prototipo (AR-2, resuelta el 2026-12-20) |
| (c) Capacitor o WebView empaquetando la web | Descartada: con servidores auto-alojados la carcasa tendría que cargar una web remota, sin uso sin conexión real ni cámara controlada |
| (d) Flutter, Kotlin Multiplatform, Laravel o Go con clientes TypeScript | Descartadas: segundo lenguaje y reglas duplicadas en servidor y cliente (`0002`, apartados 3 y 4) |

Consecuencia asumida: **cada pantalla `web + app` se escribe dos veces** (una en React DOM, otra en React Native). Es el mayor coste recurrente de la decisión y se contiene así: reglas, esquemas, contrato, cliente tipado, consultas, mutaciones, lógica de formularios y textos viven **una sola vez** en `packages/` (`02-arquitectura-modular.md`); una pantalla solo pinta.

La web es una **SPA**: `apps/web` se compila con Vite a ficheros estáticos y el servidor Hono los sirve desde la misma imagen, con respaldo a `index.html` para las rutas del enrutador de cliente. No hay renderizado en servidor: la web obtiene **todos** sus datos por la misma API que la aplicación.

**Enrutador de la SPA: TanStack Router** (no React Router).

| Criterio | **TanStack Router 1.171** | React Router 8.5 |
|---|---|---|
| Tipado de rutas, parámetros y `search` | Completo e inferido; `search` validado con los esquemas zod que ya existen | Parcial fuera del «modo framework» |
| Integración con TanStack Query | Directa: el `loader` precarga con `queryClient.ensureQueryData` las mismas opciones de consulta que usan los *hooks* compartidos | Posible, a mano |
| Rutas por ficheros con división de código automática | Sí (`@tanstack/router-plugin`): misma disciplina de «ficheros finos» que `expo-router` en la aplicación | Solo en modo framework, que arrastra SSR y RSC que aquí no se quieren |
| Estabilidad | Rama 1 desde 2023, sin cambios incompatibles | Tres versiones mayores en dos años (6 → 7 → 8) |

### 2.4 API: REST con contrato compartido y OpenAPI generado (se mantiene)

La API REST versionada (`/api/v1`) es la **única** vía por la que la web y la aplicación leen y escriben. El contrato se escribe una vez con zod y oRPC (modo *contract-first* con rutas REST reales), y de él salen la validación del servidor, el cliente tipado de web y móvil y el documento OpenAPI. oRPC se fija en la rama 1 y queda aislado tras `@fogarr/api`; **el `openapi.json` versionado es el contrato real** con las aplicaciones de tienda. Comparación con tRPC y otras opciones en `05-clientes-y-api.md`, apartado 2.

### Qué se descarta y por qué

- **Next.js como servidor**: descartado en esta revisión (apartado 2.2 y `0003`). Solo se menciona en la documentación para explicar el descarte.
- **Renderizado en servidor (SSR, Server Components) y Server Actions**: no existen. Toda lectura y toda mutación pasan por la API.
- **«Solo PWA»**: descartado por requisito. La web **no** lleva *service worker* ni Web Push; quien quiera avisos en el móvil o uso sin conexión usa la aplicación. La web sí es adaptable y usable desde el navegador del móvil, pero **no** es instalable (sin manifiesto web, RF-NUC-06), y avisa con claridad cuando no hay conexión.
- **MariaDB/MySQL**: no ahorra el ETL, arrastra las fricciones del adaptador y obliga a añadir Redis o cron externo.
- **SQLite en el servidor** (un solo contenedor): obligaría a rediseñar piezas ya especificadas sobre PostgreSQL (cola, `LISTEN/NOTIFY`, revisión de sincronización). Queda como posible evolución, no como requisito. (La aplicación móvil sí usa SQLite **en el dispositivo**.)
- **Turborepo o Nx**: no se añaden. Con tres aplicaciones y unos pocos paquetes consumidos como código fuente, `pnpm --filter` y `pnpm -r` bastan.
- **Prisma (y Drizzle, un ORM clásico o SQL puro sin constructor)**: Prisma 7 fue la capa de datos del primer esqueleto y se sustituyó por Kysely (apartado 2.1). Las alternativas y las mediciones están en `docs/decisiones/0004-estudio-capa-de-datos.md`; la decisión, en `0005-capa-de-datos-kysely.md`.
- **tRPC**: su protocolo no es REST ni produce OpenAPI de forma nativa; fogarr necesita un contrato legible por terceros y estable entre versiones distintas de aplicación y servidor.
- **Autenticación propia (JWT sin estado, como killbill)**: descartada en favor de sesiones en BD con Better Auth para la web y **credenciales de dispositivo revocables** para el móvil (`03-tenancy-y-seguridad.md`, apartado 5).
- **`@better-auth/expo`**: no se usa. El móvil se empareja a través del navegador del sistema o de un código QR y recibe credenciales de dispositivo gestionadas por el núcleo.
- **`@hono/mcp` y `hono/csrf`**: no se usan. El SDK de MCP ya trae un transporte sobre `Request`/`Response` estándar, y la protección CSRF de fogarr cubre más casos que el *middleware* de Hono (`03-tenancy-y-seguridad.md`, apartado 5.1).
- **NativeWind**: la versión estable trabaja con Tailwind 3 y la que soporta Tailwind 4 sigue en `rc`. La aplicación móvil usa `StyleSheet` de React Native con los *tokens* de diseño compartidos.
- **Expo Go**: no se usa ni para desarrollar; se trabaja siempre con *development builds* (`expo-dev-client`).
- **Actualizaciones OTA (`expo-updates`)** en v1: no (resuelto el 2026-12-20; `05-clientes-y-api.md`, apartado 9).
- **TypeScript 7, oRPC 2 (beta) y la línea 0.30 de Kysely**: se fijan TypeScript 6.0.3 (la que usa la plantilla de Expo SDK 58), oRPC 1.17.3 y Kysely 0.29.9 (la línea que admite Better Auth, apartado 2.1).

## 3. Versiones fijadas

Gestor de paquetes: **pnpm 12.26.0** con workspaces y catálogo (`pnpm-workspace.yaml`). El `package.json` raíz declara `"packageManager": "pnpm@12.26.0"` y `"engines": { "node": ">=24.11.0 <25" }`. Las versiones se escriben **exactas** (sin `^`) en el catálogo y los paquetes las referencian con `catalog:`; Renovate propone las subidas según la política del apartado 7.

Reglas del monorepo que afectan a versiones:

1. **Una sola versión de React en todo el repositorio, y la marca Expo.** React Native exige la versión exacta de React con la que se compiló. Expo SDK 58 fija `react` 19.3.0 y `react-native` 0.88.1, así que la web usa también `react`/`react-dom` **19.3.0** (no 19.3.1). Con el servidor sin React esta regla ya no es una restricción dura (Vite podría deduplicar con `resolve.dedupe`), pero se mantiene porque los *hooks* compartidos de `packages/` se ejecutan en los dos clientes y una sola versión evita una clase entera de errores. React solo se sube al subir de SDK de Expo.
2. **Los paquetes de Expo y los nativos se instalan con `npx expo install`**, que elige la versión compatible con el SDK. Las versiones de la tabla móvil son las que resuelve SDK 58 hoy.
3. `pnpm-workspace.yaml` fija `nodeLinker: hoisted` (lo que mejor toleran Metro y los módulos nativos). Para compensar, dependency-cruiser prohíbe importar un paquete que no esté declarado en el `package.json` de quien lo importa.
4. Los paquetes compartidos se consumen **como código fuente TypeScript** (campo `exports` apuntando a `.ts`): Vite los compila como código enlazado del workspace, esbuild los incluye en el paquete del servidor y Metro los resuelve como workspaces. No hay paso de compilación ni artefactos intermedios.

### Entorno

| Pieza | Versión | Notas |
|---|---|---|
| Node.js | 24 LTS (`node:24-bookworm-slim` para compilar; la imagen final es `debian:bookworm-slim` con solo el binario `node` copiado de aquella, apartado 6) | Debian slim y no Alpine: evita problemas de `sharp` con musl. Hono 5 exige Node ≥ 22.12 |
| pnpm | 12.26.0 | Workspaces + catálogo. **No forma parte de la imagen final** |
| PostgreSQL | 18 (imagen `postgres:18-alpine`) | Versión mínima soportada: 16 |
| Docker Compose | v2 | Servicios `app` y `db` |
| Expo SDK | 58 (`expo` 58.1.1) | React Native 0.88.1, Nueva Arquitectura |
| EAS CLI | `eas-cli` 28.2.0 | Compilación y envío a tiendas; no es dependencia del repositorio (se usa con `npx`) |
| Maestro | Sin fijar: se elige y se anota aquí al adoptarlo | Pruebas automatizadas de las pantallas de Listas y Gastos de la aplicación en simulador o dispositivo, **antes del corte con killbill** (AR-3, resuelta el 2026-12-20). Es una herramienta aparte, con su propio instalador: no es un paquete de npm ni entra en el catálogo de pnpm. Todavía no se usa |
| Xcode / Android SDK | Los que exija Expo SDK 58 | Solo en la máquina de desarrollo o en EAS Build |

### Compartidas (catálogo de pnpm; las usan web, móvil y paquetes; el servidor, solo las que no son de React)

| Paquete | Versión | Licencia | Uso |
|---|---|---|---|
| `typescript` | 6.0.3 | Apache-2.0 | `strict: true` en todos los paquetes |
| `react` | 19.3.0 | MIT | Web y móvil (versión que fija Expo SDK 58). El servidor no depende de React |
| `@types/react` | 19.3.3 | MIT | |
| `zod` | 4.6.7 | MIT | Validación de entradas, contrato de API, variables de entorno, eventos |
| `@orpc/contract` | 1.17.3 | MIT | Definición del contrato de API (paquetes compartidos) |
| `@orpc/client`, `@orpc/openapi-client` | 1.17.3 | MIT | Cliente tipado sobre REST (web y móvil) |
| `@orpc/tanstack-query` | 1.17.3 | MIT | Claves y opciones de consulta derivadas del contrato (`createTanstackQueryUtils`) |
| `@tanstack/react-query` | 5.108.6 | MIT | Caché y mutaciones en web y móvil |
| `react-hook-form` / `@hookform/resolvers` | 7.93.0 / 7.0.12 | MIT | Formularios en web y móvil con los esquemas zod compartidos |
| `date-fns` + `@date-fns/tz` | 4.4.0 / 1.5.0 | MIT | Fechas y zonas horarias (solo a través de `@fogarr/core/lib/dates`) |
| `use-intl` | 4.15.2 | MIT | Motor de i18n (ICU) **de los tres**: la web y la aplicación usan `use-intl` (proveedor y *hooks* de React); el servidor, `use-intl/core` (`createTranslator`, sin React) |
| `@paralleldrive/cuid2` | 3.3.0 | MIT | Identificadores generados en cliente para creaciones sin conexión |

### Servidor (`apps/server`)

| Paquete | Versión | Licencia | Uso |
|---|---|---|---|
| `hono` | 5.0.0 | MIT | Enrutado HTTP y *middlewares* (`hono/secure-headers`, `hono/body-limit`, `hono/request-id`). El tiempo real (SSE) **no** usa `hono/streaming`: es una ruta del contrato servida por oRPC (`02-arquitectura-modular.md`, apartado 6.11) |
| `@hono/node-server` | 2.1.11 | MIT | Adaptador de Node (`serve`), estáticos (`@hono/node-server/serve-static`) e IP del cliente (`@hono/node-server/conninfo`) |
| `kysely` | 0.29.9 | MIT | Constructor de consultas tipado (sin ORM). **Versión exacta, línea 0.29**: no se sube a 0.30 mientras Better Auth no la admita (apartado 7) |
| `pg` | 8.23.1 | MIT | Controlador PostgreSQL: el `Pool` de Kysely, el migrador `fogarr migrate` (también `LISTEN/NOTIFY`) |
| `@orpc/server`, `@orpc/openapi`, `@orpc/zod` | 1.17.3 | MIT | Implementación del contrato, manejador REST (`OpenAPIHandler` de `@orpc/openapi/fetch`) y generación de OpenAPI |
| `better-auth` | 1.7.30 | MIT | Autenticación web: sesiones en BD, correo+contraseña, OIDC genérico, 2FA. Recibe el mismo `Pool` de `pg` del proceso y usa su adaptador de Kysely interno (`apps/server/src/core/auth/auth.ts`); las tablas `core_user`, `core_session`, `core_account` y `core_verification` las crean las migraciones propias, y una prueba de integración comprueba con el inspector de Better Auth que no les falta nada. Integrado: correo y contraseña. La web usa su cliente (`better-auth/react`) |
| `@better-auth/api-key` | 1.7.30 | MIT | **No se usa ni se instala**: las claves de API personales tienen implementación propia (`docs/decisiones/0011-claves-de-api-propias.md`). Se queda en el catálogo sin instalar (confirmado el 2026-12-20). Es un **paquete aparte**: `better-auth` 1.7.30 no trae ningún plugin de claves de API |
| `bcryptjs` | 3.0.3 | BSD-3-Clause | Solo para **verificar** contraseñas migradas de killbill (se re-hashean al iniciar sesión) |
| `pg-boss` | 12.41.0 | MIT | Cola de trabajos y planificador sobre PostgreSQL. Arrastra como «peer» obligatorio `@opentelemetry/api` (1.10.0, Apache-2.0), que importa aunque no haya telemetría |
| `expo-server-sdk` | 8.0.0 | MIT | **No se usa ni se instala**: el envío a Expo es un adaptador propio sobre `fetch` (plazo, sin redirecciones, respuesta acotada; `docs/cambios/2026-12-10-app-notificaciones-y-push.md`). Se queda en el catálogo sin instalar (confirmado el 2026-12-20) |
| `sharp` | 0.35.6 | Apache-2.0 | Normalizado de imágenes y miniaturas |
| `file-type` | 22.3.0 | MIT | Detección de tipo por bytes mágicos |
| `nodemailer` | 10.6.4 | MIT-0 | Correo (opcional, SMTP) |
| `@google/genai` | 3.7.0 | Apache-2.0 | Proveedor OCR Gemini. **Sin instalar todavía**: el proveedor `gemini` llama a la API por HTTP directo (`fetch`) |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | Servidor MCP (`WebStandardStreamableHTTPServerTransport`). **Sin instalar todavía**: entra con la fase 6a (`05-clientes-y-api.md`, apartado 2.6) |
| `papaparse` | 5.7.1 | MIT | Importación de CSV bancario. **Sin instalar**: Gastos analiza el CSV con un analizador propio y puro (`packages/modules/expenses/src/domain/bank-csv.ts`), con sus límites y pruebas |
| `ical-generator` | 11.1.4 | MIT | Exportación del calendario como ICS |
| `pino` | 10.4.0 | MIT | Registro estructurado |

### Web (`apps/web`)

| Paquete | Versión | Licencia | Uso |
|---|---|---|---|
| `react-dom` | 19.3.0 | MIT | UI web |
| `vite` | 8.4.2 | MIT | Servidor de desarrollo (con *proxy* hacia el servidor) y compilación a estáticos |
| `@vitejs/plugin-react` | 6.3.1 | MIT | React en Vite |
| `@tanstack/react-router` | 1.171.0 | MIT | Enrutador de la SPA |
| `@tanstack/router-plugin` | 1.170.1 | MIT | Rutas por ficheros y división de código por ruta (`@tanstack/router-plugin/vite`) |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | MIT | Estilos web (*plugin* de Vite; ya no se usa `@tailwindcss/postcss`) |
| `radix-ui` | 1.8.4 | MIT | Primitivas accesibles (diálogos, menús, pestañas). **Biblioteca de componentes**: sistema de diseño propio en `apps/web/src/ui` sobre Radix y Tailwind, con el código en el repositorio (patrón shadcn, sin depender de su CLI) |
| `lucide-react` | 1.88.0 | ISC | Iconos web (se almacenan por nombre) |
| `clsx` / `tailwind-merge` / `class-variance-authority` | 2.1.1 / 3.7.3 / 0.7.1 | MIT / MIT / Apache-2.0 | Utilidades de clases |
| `recharts` | 3.11.3 | MIT | Gráficas web. **Sin instalar todavía**: la analítica de Gastos dibuja sus gráficos en SVG a mano (`apps/web/src/modules/expenses/components/charts.tsx`), sin estilos en línea. Antes de usarla hay que comprobar que no los inyecta |
| `uqr` | 0.1.3 | MIT | Matriz del código QR de emparejamiento (RF-NUC-154). Sin dependencias; la web dibuja el SVG ella misma (`src/ui/qr-code.tsx`), sin `<style>` ni estilos en línea |
| `better-auth` | 1.7.30 | MIT | Solo el cliente (`better-auth/react`) para las pantallas de acceso |

Se **retiran** respecto a la revisión 2: `next`, `next-intl`, `@tailwindcss/postcss` y `server-only` (y las excepciones `@next/*` de `minimumReleaseAgeExclude`; las excepciones vigentes, con su motivo y su fecha de retirada, están en el apartado 7). De la revisión 1 siguen retiradas `serwist`, `@serwist/next` y `web-push`.

### Aplicación móvil (`apps/mobile`)

| Paquete | Versión (SDK 58) | Uso |
|---|---|---|
| `expo` | 58.1.1 | SDK |
| `react-native` | 0.88.1 | |
| `expo-router` | 58.0.34 | Navegación por ficheros (misma jerarquía de rutas que la web) |
| `expo-dev-client` | 58.0.22 | *Development builds* |
| `expo-camera` | 58.0.14 | Lectura del QR de emparejamiento. Una pantalla de cámara propia para los tickets sería una mejora posterior |
| `expo-image-picker` | 58.0.10 | Fotografiar con la cámara del sistema o elegir de la galería |
| `expo-document-picker` | 58.0.5 | Elegir un fichero que no es una imagen (PDF de una póliza, del permiso de circulación, de una factura) en `<AttachmentUploader />`. **Sin instalar todavía**: entra con RF-NUC-173 (fase 4) |
| `expo-sharing` / `expo-intent-launcher` | 58.0.24 / 58.0.3 | Abrir un PDF adjunto con el visor del sistema: el fichero se descarga con `Authorization` a la caché (`expo-file-system`) y se abre con la vista previa de iOS (`expo-sharing`) o con `ACTION_VIEW` en Android (`expo-intent-launcher`). No se integra ningún visor de PDF propio. **Sin instalar todavía**: entran con RF-NUC-173 (fase 4) |
| `expo-image-manipulator` | 58.0.16 | Reescalado y conversión a JPEG antes de subir |
| `expo-image` | 58.0.19 | Imágenes con caché en disco (miniaturas de adjuntos) |
| `expo-file-system` | 58.0.16 | Ficheros pendientes de subida |
| `expo-secure-store` | 58.0.3 | Credenciales de dispositivo (Keychain / Keystore) |
| `expo-sqlite` | 58.0.18 | Caché local, cola de escrituras y almacén clave-valor |
| `expo-notifications` | 58.1.11 | Permiso, token y recepción de notificaciones push |
| `expo-web-browser` / `expo-linking` | 58.1.0 / 58.0.17 | Emparejamiento por navegador del sistema y esquema `fogarr://` |
| `expo-network` | 58.0.6 | Estado de la conexión |
| `expo-crypto` | 58.0.9 | Aleatoriedad segura (PKCE, identificadores) |
| `expo-localization` | 58.0.5 | Idioma y zona del dispositivo |
| `expo-device`, `expo-application`, `expo-constants` | 58.0.5 / 58.1.2 / 58.0.16 | Nombre del dispositivo, versión y compilación de la aplicación |
| `expo-build-properties` | 58.0.12 | Ajustes nativos (tráfico en red local) |
| `expo-haptics`, `expo-status-bar`, `expo-splash-screen` | 58.0.8 / 58.0.5 / 58.0.15 | |
| `expo-system-ui` | 58.0.7 | Tema claro u oscuro según el sistema (`userInterfaceStyle: "automatic"`) |
| `react-native-screens` / `react-native-safe-area-context` | 4.30.1 / 5.11.1 | Requeridos por la navegación |
| `react-native-gesture-handler` / `react-native-reanimated` / `react-native-worklets` | 3.3.0 / 4.7.1 / 0.13.0 | Gestos y animaciones (deslizar para marcar, hojas inferiores) |
| `react-native-svg` | 15.16.0 | Iconos y gráficas sencillas |
| `@formatjs/intl-pluralrules` | 7.2.1 | `Intl.PluralRules` para Hermes, que no lo trae (ni hay opción de compilación de Expo que lo añada): sin él, `use-intl` no formatea ningún mensaje ICU con `plural` y pinta la clave. Solo lo carga la aplicación (`src/core/i18n/intl-polyfills.ts`), con los datos de `es`, `gl` y `en`; instala el suyo solo si el motor no tiene uno válido. Sus dependencias (`@formatjs/intl-localematcher`, `@formatjs/bigdecimal`) son también de FormatJS, el autor de `intl-messageformat`, que ya usa `use-intl`. Hermes tiene `NumberFormat`, `DateTimeFormat` y `Collator` (dinero y fechas); no tiene `Locale`, `RelativeTimeFormat`, `ListFormat` ni `DisplayNames`, que la aplicación no usa |
| `lucide-react-native` | 1.88.0 | Iconos (mismos nombres que `lucide-react`) |
| `@shopify/flash-list` | 2.3.2 | Listas largas |
| `@tanstack/react-query-persist-client` / `@tanstack/query-async-storage-persister` | 5.108.6 | Persistencia de la caché de consultas |

Todos con licencia MIT o ISC. Las gráficas en móvil se dibujan con `react-native-svg`; no se fija biblioteca de gráficas nativa hasta que una especificación lo exija.

### Dependencias de desarrollo

| Paquete | Versión | Dónde | Uso |
|---|---|---|---|
| `@types/node` | 24.19.4 | servidor, raíz | |
| `@types/react-dom` | 19.3.0 | web | |
| `@types/pg` | 8.23.1 | servidor | |
| `kysely-codegen` | 0.20.0 | servidor | Genera `apps/server/src/core/db/schema.ts` a partir de una base de datos migrada (`pnpm db:types`; `pnpm db:types:check` en CI). Licencia MIT. **No va en la imagen** |
| `esbuild` | 0.28.2 | servidor | Empaqueta el servidor y la CLI en `apps/server/dist` (apartado 6) |
| `tsx` | 4.23.15 | servidor, raíz | Solo en desarrollo: `tsx watch` del servidor y scripts del repositorio. **No va en la imagen** |
| `vitest` | 5.1.2 | servidor, web y paquetes | Pruebas unitarias y de integración |
| `@testing-library/react` / `@testing-library/dom` / `@testing-library/user-event` / `jsdom` | 16.3.3 / 10.4.2 / 14.6.14 / 31.0.1 | web y paquetes | Pruebas de componentes web y de *hooks* compartidos |
| `@playwright/test` | 1.65.2 | web | Pruebas de extremo a extremo de la web contra el servidor real |
| `jest` / `jest-expo` | 30.5.2 / 58.0.16 | móvil | Pruebas de pantallas y componentes nativos |
| `@testing-library/react-native` | 14.1.1 | móvil | |
| `oxlint` | 1.97.0 | raíz | Linter (como killbill) |
| `dependency-cruiser` | 18.9.0 | raíz | Verificación de límites entre módulos, capas y paquetes |
| `mysql2` | 3.26.1 | servidor (`optionalDependencies`, no `devDependencies`) | Solo para `fogarr import-killbill`. La imagen normal se construye con `--no-optional`; la imagen `importer` lo incluye (apartado 6) |

Todas las licencias son permisivas y compatibles con la licencia del proyecto (véase `03-tenancy-y-seguridad.md`, apartado 8.1, que trata además la publicación en tiendas).

## 4. Forma del sistema en ejecución

```
 navegador ───────────────┐                  ┌──────────────── contenedor app ─────────────────┐
 (SPA + cookie de sesión) ├── HTTPS ────────▶│ Node + Hono (un proceso):                       │
 app Android / iOS ───────┤                  │   /api/v1   contrato oRPC (REST + OpenAPI)      │
 (credencial de dispositivo)                 │   /api/auth Better Auth   /api/mcp   /api/health│
 agentes MCP ─────────────┘                  │   /*        estáticos de la web (SPA)           │
 (clave de API)                              │   trabajador pg-boss (mismo proceso)            │
                                             │ CLI `fogarr` (migrate, seed, backup, import…)   │
                                             └──────┬──────────────────┬──────────────┬────────┘
                                                    │                  │              │ salida opcional
                                           PostgreSQL 18 (db)    volumen /data        ▼
                                                              (adjuntos, copias)  servicio push de Expo
                                                                                  → FCM / APNs → móviles
```

- **Un proceso de servidor** sirve API, web estática y tareas. Arranca en `apps/server/src/main.ts`: valida el entorno, registra los módulos, levanta el HTTP y después el trabajador. Con `FOGARR_WORKER=off` el servidor solo encola y el trabajador se lanza en un segundo contenedor con la misma imagen (`fogarr worker`). Si la cola no puede arrancar, el servidor **sigue atendiendo HTTP**, lo registra y lo reintenta cada 30 s. pg-boss usa el `Pool` del proceso y su propio esquema `pgboss`, que instala él y que `fogarr migrate` y `db:types` ignoran ([`0009`](../decisiones/0009-trabajos-y-copias.md)).
- **La API es el contrato y la única puerta.** La web y la aplicación solo hablan con `/api/v1` (más `/api/auth` en la web). No hay un segundo modelo de datos para la web ni lecturas «por dentro».
- **La web no tiene desfase de versión** (sus estáticos van en la misma imagen que el servidor). **La aplicación móvil sí**: la versión de la tienda y la del servidor de cada usuario evolucionan por separado; las reglas de compatibilidad están en `05-clientes-y-api.md`, apartado 3.
- **Tiempo real** (v1; hasta entonces los clientes sondean): Server-Sent Events alimentados por `LISTEN/NOTIFY`. En el móvil solo con la aplicación en primer plano; en segundo plano, notificaciones push.
- **OCR**: en el servidor, tras la interfaz `ReceiptOcrProvider` (`gemini`, `openrouter`, `openai-compatible`, `none`). El cliente solo captura y sube la imagen.
- **Notificaciones**: en la aplicación siempre; push nativo en Android e iOS a través del servicio push de Expo, **un tercero sin acuerdo de nivel de servicio** (única llamada saliente que el servidor hace por defecto, desactivable; véase `05-clientes-y-api.md`, apartado 5); correo si hay SMTP.
- **Sin conexión**: solo en la aplicación móvil (caché local en SQLite y cola de escrituras para operaciones concretas). La web requiere conexión y lo avisa.

## 5. Portado desde killbill (resumen para el resto del equipo)

Se porta **lógica y pruebas**; la interfaz se escribe de nuevo (apartado 1, nota).

| killbill | fogarr |
|---|---|
| `src/lib/finance.ts`, `splits.ts`, `ledger.ts`, `recurring.ts`, `receipt.ts`, `ocr_parser.ts`, `bank-csv.ts`, `currency.ts` + tests | `packages/modules/expenses/src/domain/` (lógica pura compartida por servidor, web y móvil; tests copiados y adaptados, y exportados como vectores JSON de referencia: `04-convenciones.md`, apartado 4) |
| `src/lib/receipt-ocr-ai.ts` | `apps/server/src/modules/expenses/server/ocr/` tras la interfaz `ReceiptOcrProvider` |
| `src/lib/list-*.ts`, `aisles.ts` | Lógica pura en `packages/modules/lists/src/domain/`; acceso a datos en `apps/server/src/modules/lists/server/` |
| `src/lib/authz.ts`, `space-policy.ts`, `membership.ts`, `invite-token.ts` | Política pura en `packages/core/src/kernel/`; servicios en `apps/server/src/core/households/` y `apps/server/src/core/auth/` |
| `src/components/`, `src/app/` (interfaz web) | **No se copia.** Sirve de referencia de comportamiento para `apps/web/src/modules/<id>/`. La lógica de formularios complejos (editor de reparto, revisión de ticket) se escribe como *hooks* sin interfaz en `packages/modules/expenses/src/client/`, que usan la pantalla web y la móvil |
| `src/mcp/` | `apps/server/src/core/mcp/` (servidor) + `apps/server/src/modules/<id>/mcp/` (herramientas de cada módulo) |
| `public/uploads` | `/data/attachments` mediante el servicio de adjuntos (nunca en una carpeta pública) |
| Tablas `Couple`, `Membership`, `User` | `core_household`, `core_member`, `core_user` |
| Migración de datos | `apps/server/scripts/import-killbill/` (lee MySQL con `mysql2`, conserva los identificadores, es idempotente, tiene modo `--dry-run` y verifica que los saldos por espacio coinciden antes y después) |
| Captura de ticket con `<input capture>` | Web: igual. Móvil: cámara del sistema o galería (`expo-image-picker`) con cola de subida sin conexión |

## 6. Imagen Docker y recursos

La imagen anterior pesaba 1,16 GB porque llevaba dos árboles de `node_modules` (el `standalone` de Next.js y otro para CLI, semillas y migraciones), pnpm y `tsx`. La nueva se construye así (`docker/Dockerfile`, contexto = raíz del monorepo):

| Etapa | Qué hace |
|---|---|
| `build` | `pnpm install --frozen-lockfile` de `@fogarr/server` y `@fogarr/web`; **esbuild** empaqueta `apps/server/src/main.ts` y `apps/server/scripts/cli.ts` en `apps/server/dist/{main,cli}.js` (ESM, con mapas de fuente); `vite build` deja la web en `apps/web/dist` y un paso propio la precomprime (`.br` y `.gz` con `node:zlib`) |
| `deps` | `pnpm deploy --prod --no-optional` de `@fogarr/server`: **un único árbol** con solo las dependencias de producción de terceros, recortado después por `docker/prune-node-modules.sh` (quita lo que el contenedor no ejecuta: declaraciones de tipos, mapas de fuente y cachés) |
| `deps-importer` | Igual que `deps`, pero con las dependencias opcionales (`mysql2`) |
| `node` | `node:24-bookworm-slim`: de ella solo se copia el binario `node` |
| `runner-base` | `debian:bookworm-slim` (la misma base de la imagen oficial de Node) + el binario `node`, sin npm, corepack ni yarn (unos 30 MB menos). Del paquete `postgresql-client-18` del repositorio de PGDG se extraen **solo** `pg_dump`, `pg_restore` y `psql` (instalado entero arrastra Perl, unos 60 MB); `libpq5` y el resto de bibliotecas sí se instalan con apt. Copia `dist/`, `migrations/` (SQL plano, una carpeta por propietario) y la web en `/app/public`. Usuario no root |
| `runner` (por defecto) | `runner-base` + el árbol de `deps`. Sin pnpm, sin `tsx`, sin código fuente, sin dependencias de desarrollo |
| `importer` (`--target importer`) | `runner-base` + el árbol de `deps-importer`. Se usa una vez, para migrar desde killbill |

Reglas del empaquetado:

1. **El paquete incluye el código propio y deja fuera las dependencias de terceros.** esbuild resuelve y compila `apps/server` y los paquetes `@fogarr/*` (que son TypeScript fuente y por eso se declaran en `devDependencies` del servidor); todo lo demás (`hono`, `kysely`, `pg`, `sharp`, `pg-boss`…) queda como importación externa y se carga del único `node_modules`. Así los módulos nativos y los ficheros que algunas bibliotecas leen de su propio paquete funcionan sin trucos.
2. **CLI, migraciones y semillas usan el mismo árbol.** `fogarr <orden>` es `node /app/dist/cli.js <orden>`; las semillas son la orden `fogarr seed`; las migraciones las aplica la orden `fogarr migrate` con `pg`, leyendo el SQL de `/app/migrations`. Nada se ejecuta desde TypeScript en el contenedor.
3. **El `mysql2` del catálogo no va en la imagen normal.** Es una dependencia opcional del servidor; `fogarr import-killbill` lo importa de forma dinámica y solo la imagen `importer` lo instala.
4. **En el árbol solo está lo que el servidor importa.** La imagen ya no lleva ninguna herramienta de migraciones de terceros: hasta la sustitución de Prisma por Kysely, la CLI de `prisma` (usada solo para `migrate deploy`) arrastraba unos 165 MB de dependencias propias, entre ellas `react`, `@radix-ui/*` y una copia de `mysql2`. `apps/server/build.mjs` falla si el servidor importa algo que no esté en sus `dependencies`, y `pnpm image:check` sigue listando como «AVISO» cualquier paquete de ese tipo (`react`, `scheduler`, `mysql2`, `@radix-ui`, `prisma`, `@prisma`) que reapareciese en `/app/node_modules` por una dependencia transitiva. La imagen `importer` solo añade `mysql2`.
5. **La web se sirve sin mapas de fuente.** `vite build` no los genera salvo `FOGARR_WEB_SOURCEMAPS=true` (pesaban 2,9 MB, más que el resto de la web); `pnpm image:check` falla si la imagen los contiene.

Objetivos, comprobados en CI con `pnpm image:check` (`scripts/check-image.mjs`): superar un **límite** rompe el flujo; superar un **objetivo** sin llegar al límite emite un «AVISO» visible en el resumen del CI.

| Magnitud | Objetivo | Límite que rompe el CI | Medido en el esqueleto (diciembre de 2026) |
|---|---|---|---|
| Tamaño de la imagen sin comprimir, en **cada** arquitectura publicada (`linux/amd64` y `linux/arm64`) | ≤ 350 MB | 450 MB | **279 MB** en arm64 con Better Auth, `sharp` y pg-boss (275 MB antes de pg-boss; 254 MB antes de `sharp`: sus binarios nativos y libvips pesan 19 MB; antes de Better Auth: 229 MB en amd64 y 248 MB en arm64); **301 MB** en amd64 (2026-12-20, con el cliente de PostgreSQL 18 y el SDK de MCP, que añade 12 MB con sus dependencias: 289 MB sin él; arm64, sin medir con el SDK), por debajo del objetivo. Se mide sumando las capas sin comprimir (`docker history`): con el almacén de imágenes de containerd (Docker Desktop), `docker image inspect` suma también las capas comprimidas. Con la CLI de Prisma en la imagen eran 414 y 433 MB, por encima del objetivo |
| Memoria del proceso en reposo (RSS, trabajador incluido) | ≤ 150 MiB | — (se mide, se publica y avisa si se supera) | **108 MiB** en arm64 nativo (un portátil, con Better Auth y la cola de pg-boss en marcha; 96 MiB antes de pg-boss; 84 MiB antes de Better Auth; `sharp` se carga con la primera imagen: 123 MiB tras procesar una); antes del cambio de capa de datos eran 134 MiB. En amd64 nativo (2026-12-20, WSL2 en un Ryzen 9 5900X): **136 MiB** en reposo y 147 MiB tras procesar una imagen con `sharp` (130 y 142 MiB antes del SDK de MCP). La medición en amd64 **emulado** no es representativa. Falta la medición en una Raspberry Pi 4 |
| Memoria del proceso bajo carga de uso doméstico | ≤ 300 MiB | — | Sin medir |

**Estado del presupuesto de tamaño (resuelto; era la pregunta AR-4 de `99-preguntas-abiertas.md`).** Con Prisma, unos 165 de los 202 MB de `node_modules` eran su CLI y lo que arrastraba, y había dos salidas: (a) aplicar las migraciones sin esa CLI o (b) subir el presupuesto a 450/550 MB. Se eligió una variante más amplia de (a): se retira Prisma entero (`docs/decisiones/0005-capa-de-datos-kysely.md`). Las migraciones son SQL plano propio, las aplica `fogarr migrate` con `pg` y no hay que seguir el formato de ninguna herramienta ajena. El objetivo (350 MB) y el límite (450 MB) no cambian. La medición incluye ya Better Auth (5 MB más de imagen y 8 MiB más de memoria en reposo), además de pg-boss, `sharp` y el SDK de MCP.

El criterio de salida de la fase 0 (`05-clientes-y-api.md`, apartado 8.1) pedía anotar la cifra: es la de esta tabla.

- El montón de V8 se limita con `NODE_OPTIONS=--max-old-space-size=256` (valor por defecto de la imagen, modificable) y `docker-compose.yml` recomienda `mem_limit: 512m` para `app`. `sharp` se configura con `sharp.concurrency(1)` y sin caché para que el normalizado de imágenes no dispare la memoria nativa.
- Imagen multi-arquitectura (`linux/amd64`, `linux/arm64`). El CI construye las dos, mide el tamaño de las dos y arranca de verdad la de amd64; arm64 pesa más y bajo emulación solo se mide.
- **Requisitos mínimos publicados**: antes de la primera versión pública se mide en una Raspberry Pi 4 (confirmado el 2026-12-20) y las cifras reales se publican en `docs/instalacion/` como requisitos mínimos. Objetivo de diseño: funcionar con holgura en 2 GB de RAM junto a PostgreSQL. Si la medición real no bajase de unos 400 MB de RAM, se reabre la discusión de `0002` (apartado 3.6).

## 7. Política de actualizaciones

| Pieza | Regla |
|---|---|
| **Kysely** | Línea 0.29, versión exacta. Renovate lleva una regla que limita `kysely` a `<0.30.0` y descarta las preliminares. Antes de subir de versión menor hay que comprobar (1) que Better Auth la admite en su rango declarado (hoy `^0.28.17 \|\| ^0.29.0`; si no, se instalarían dos copias) y (2) que pasan las pruebas del cliente acotado por hogar (`apps/server/src/core/db/tenant.test.ts` y `tenant.int.test.ts`), porque el plugin de aislamiento trabaja sobre el árbol interno de consultas de una biblioteca 0.x (`0005-capa-de-datos-kysely.md`) |
| **oRPC** | Rama 1, versión exacta e idéntica en todos los paquetes `@orpc/*`. Qué carpeta puede importar qué paquete `@orpc/*` lo fijan **únicamente** las tablas de `02-arquitectura-modular.md`, apartado 4 (y lo verifica `pnpm lint:boundaries`); aquí no se repite la lista. En resumen: `@orpc/server` y `@orpc/openapi` solo en `apps/server/src/core/http` y en los scripts de la raíz que generan `openapi.json`; el resto de paquetes `@orpc/*`, solo en `packages/`. El contrato real con las aplicaciones de tienda es `packages/api/openapi.json`; oRPC podría sustituirse sin cambiar ese documento |
| **Hono** | Rama 5, versión exacta. Parches de seguridad en cuanto se publiquen. Solo `apps/server/src/app.ts`, `main.ts` y `core/http/` importan `hono` |
| **Expo SDK** | **Una subida al año**, la que obligue Apple para seguir publicando. React y React Native solo se suben con el SDK |
| **Versiones mayores** de cualquier dependencia | Solo con ventana planificada y nota en `CHANGELOG.md`; nunca dentro de un cambio funcional |
| **Menores y parches** | Renovate las agrupa semanalmente; se aceptan con `pnpm check`, `test:int` y `test:e2e` en verde |
| **Seguridad** | Se aplican fuera de calendario. La antigüedad mínima de publicación de pnpm (`minimumReleaseAge`) sigue activa; cada excepción se justifica y se retira cuando deja de hacer falta (lista vigente bajo esta tabla) |
| **PostgreSQL** | La imagen lleva `postgresql-client` de la **misma versión mayor** que el servidor de base de datos recomendado. Subir de versión mayor de PostgreSQL es un procedimiento documentado y probado (`03-tenancy-y-seguridad.md`, apartado 8.4), no un cambio de etiqueta |

### 7.1 Excepciones vigentes a la antigüedad mínima de publicación

La fuente es el bloque `minimumReleaseAgeExclude` de `pnpm-workspace.yaml` (con su comentario). Cada excepción vale solo para la versión exacta indicada.

| Paquetes | Motivo | Retirada |
|---|---|---|
| `oxlint` 1.97.0 y sus binarios `@oxlint/binding-*`; `use-intl` | Versiones exactas fijadas en el apartado 3 que eran más recientes que el umbral al crear el repositorio | Con el bloque entero |
| `hono` 5.0.0 | Rama mayor publicada el mismo día en que se adoptó (apartado 2.2). Es la excepción de más riesgo: se revisó el paquete publicado y existe repliegue a 4.13.24. La rama está **confirmada por el usuario** (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 2; cierra AR-1) | Con el bloque entero |
| `vite` 8.4.2 | Versión fijada al crear `apps/web` | Con el bloque entero |
| `radix-ui` 1.8.4 y sus paquetes `@radix-ui/*` (unos 55) | El metapaquete fija versiones exactas de todos ellos, publicadas a la vez | Con el bloque entero |

**Decidido el 2026-12-20: se retiran ya, en un cambio propio**, sin esperar a la fecha límite.

**Fecha límite de retirada: antes del 2027-01-08** (marca `# RETIRAR ANTES DE:` en `pnpm-workspace.yaml`). `pnpm deps:check` (`scripts/check-release-age-exceptions.mjs`, parte de `pnpm check` y del CI) falla si el bloque existe sin fecha o si la fecha ha pasado: entonces se borra el bloque y se ejecuta `pnpm install`; si pnpm rechaza todavía alguna versión, se deja solo esa, con su motivo y una fecha nueva. No se añaden excepciones nuevas sin revisar el paquete y sin anotarlas aquí.
