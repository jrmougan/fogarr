# Guía para agentes y personas que tocan este repositorio

fogarr es un ERP de hogar modular y auto-alojado: **un servidor** (API con Hono, sin
interfaz), **una web** (SPA de React + Vite que el servidor sirve como ficheros estáticos) y
**una aplicación móvil nativa** (Android e iOS, Expo), en un monorepo que comparte reglas
de negocio, contrato de API y textos. Sustituye a killbill.

**Estado actual: esqueleto.** La estructura, los registros de módulos, el contrato de la
API y las comprobaciones existen y pasan; casi toda la funcionalidad es `TODO`. Antes de
implementar algo, lee su especificación.

## Documentos que mandan

| Para | Lee |
|---|---|
| Versiones y bibliotecas (no se instala nada fuera de ahí) | `docs/arquitectura/01-stack.md` |
| Estructura, contrato de módulo y límites de importación | `docs/arquitectura/02-arquitectura-modular.md` |
| Hogares, permisos, aislamiento, despliegue | `docs/arquitectura/03-tenancy-y-seguridad.md` |
| Nombres, pruebas, migraciones, dinero y fechas | `docs/arquitectura/04-convenciones.md` |
| API REST, versionado, aplicación móvil, sin conexión | `docs/arquitectura/05-clientes-y-api.md` |
| Qué hace cada módulo (requisitos `RF-<MOD>-nn`; lo único normativo sobre el comportamiento) | `docs/spec/00-vision-y-alcance.md` … `07-migracion-desde-killbill.md` |
| Cómo se propone un cambio grande | `docs/cambios/README.md` |
| Formatos de requisito y cómo citan las pruebas su `RF` | `docs/arquitectura/04-convenciones.md`, apartado 10 |
| Por qué se trabaja así (sustituye al piloto de OpenSpec de `0001`) | `docs/decisiones/0007-convencion-de-trabajo.md` |
| Por qué Hono + Vite y no Next.js | `docs/decisiones/0003-servidor-hono-y-web-vite.md` |
| Qué entra en el MVP, RLS, licencia | `docs/decisiones/0008-decisiones-de-alcance.md` (en parte modificado por `0014`) |
| Núcleo amplio y módulos finos, orden de las fases y cuándo se apaga killbill | `docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md` |
| Cómo se encajan los agentes (MCP) y cómo declara sus herramientas un módulo | `docs/arquitectura/05-clientes-y-api.md`, apartado 2.6 |
| Cómo se instala, actualiza y restaura (para quien no programa) | `docs/instalacion.md` |
| Avisos en Telegram con Hermes: por qué y cómo se configura | `docs/decisiones/0015-telegram-con-hermes.md` y `docs/hermes.md` |
| Cómo se emite y se entrega un evento, y qué garantiza el bus | `docs/decisiones/0010-bus-de-eventos.md` |

Si el código y la documentación se contradicen, se corrige uno de los dos en el mismo cambio.

## Cómo se trabaja un cambio

1. **Lee el requisito** en `docs/spec`. Es la única especificación: no hay otra copia.
2. **¿Cambio grande?** Si toca el contrato de la API o el esquema de la base de datos,
   afecta a más de un cliente (web y aplicación) o modifica requisitos, escribe antes una
   propuesta de una página en `docs/cambios/<AAAA-MM-DD>-<slug>.md` y espera a que se
   revise. Si no, planifica con tu modo de planificación y no crees ficheros.
3. **Pruebas que citan su requisito** en el título: `it("RF-GAS-16: …")`. Que un requisito
   está implementado se deduce **solo** de esas pruebas (`pnpm spec:check` da el avance por
   módulo y prioridad); no se anota en ningún otro sitio.
4. **`docs/spec` en el mismo cambio**: si el comportamiento cambia, cambia el requisito. No
   se renumeran ni se reutilizan identificadores.
5. **Cierra en el mismo PR**: `pnpm check` y `pnpm build` en verde, propuesta marcada
   `aplicado`, plantilla del PR rellenada.
6. **En paralelo**: no lances a la vez dos worktrees que editen el mismo documento de
   `docs/spec`.

Los procedimientos paso a paso son skills de `.agents/skills/` (enlazadas una a una desde
`.claude/skills/`): `implement-requirement`, `add-module` y `change-api-contract`.

## Mapa del repositorio

```
apps/server/            @fogarr/server  Hono + oRPC + Kysely (pg): API /api/v1, CLI. SIN React ni .tsx
  migrations/<owner>/   SQL plano: NNNN_<descripcion>.sql por propietario (core + un módulo cada uno)
  src/main.ts           entrada del proceso: entorno → bootstrap → HTTP → señales
  src/app.ts            createApp(): ÚNICO montaje de rutas y middlewares de Hono
  src/bootstrap.ts      entrega el registro de módulos al núcleo
  src/core/<servicio>/  servicios del núcleo; API pública en su index.ts
  src/core/http/        cadena de guardas (`api`), manejador oRPC, CSRF, cabeceras de seguridad
  src/core/db/          Kysely: schema.ts (tipos GENERADOS, no se edita), root.ts (sin acotar),
                        tenant.ts + tenant-plugin.ts (cliente acotado `ctx.db`), tables.ts
  src/modules/<id>/     manifest.ts, server/, api/, mcp/, seed.ts
  src/modules/registry.ts   único sitio que importa los manifiestos del servidor
  scripts/              CLI `fogarr` (cli.ts), migrador (migrate/), semillas (seed.ts),
                        tipos de la BD (db-types.ts) e importador de killbill
  build.mjs             esbuild: src/main.ts y scripts/cli.ts → dist/{main,cli}.js
apps/web/               @fogarr/web  React + Vite + TanStack Router + Tailwind
  src/routes/           SOLO enrutado (rutas por fichero): ficheros finos
  src/core/             api.ts (cliente), auth, i18n, theme, household (registro, guardas,
                        navegación, panel), components
  src/modules/<id>/     manifest.ts, pages/, widgets/ (y components/ cuando haga falta)
  src/modules/registry.ts   único sitio que importa los manifiestos de la web
  src/ui/               sistema de diseño (primitivas sin datos)
  e2e/                  Playwright contra el servidor compilado
apps/mobile/            @fogarr/mobile  Expo SDK 58 + expo-router
  src/app/              SOLO enrutado
  src/core/             conexión, API, i18n, registro, carcasa y base SQLite local (db/)
  src/modules/<id>/     manifest.ts, screens/, components/, widgets/
  src/modules/registry.ts   único sitio que importa los manifiestos de la aplicación
packages/core/          @fogarr/core    kernel, lib (dinero, fechas), contrato del núcleo, hooks, i18n, tokens
packages/api/           @fogarr/api     contrato completo, descriptores, cliente tipado, openapi.json
packages/modules/<id>/  @fogarr/module-<id>  descriptor, domain/, contract/, client/, i18n/
docker/                 Dockerfile, arranque del contenedor y recorte de dependencias
scripts/                api:generate, api:check, i18n:check, spec:check, image:check, check-raw-sql, check-logged-errors, prueba de las fronteras
docs/spec/              especificación (normativa); docs/cambios/ propuestas de cambio (no normativas)
.agents/skills/<name>/  procedimientos (Agent Skills); .claude/skills/<name> es un enlace a cada una
```

## Órdenes

Requisitos: Node 24 y pnpm 12 (`corepack enable`). Docker para la base de datos y la imagen.

```bash
pnpm install
pnpm check            # lint + lint:boundaries + typecheck + test + i18n:check + api:check + spec:check + deps:check
pnpm check:mobile     # fronteras, tipos y pruebas de la aplicación; fuera de `check` porque está congelada (`0015`)
pnpm build            # web (vite build) + servidor (esbuild); sin base de datos
pnpm dev              # servidor (API, :3000) y Vite (web, :5173, con proxy de /api) en paralelo
pnpm dev:server       # solo el servidor   ·   pnpm dev:web   solo la web
pnpm start            # servidor compilado sirviendo apps/web/dist (lo mismo que la imagen)
pnpm dev:mobile       # Metro para la aplicación (requiere un build de desarrollo instalado)
pnpm db:migrate       # aplica las migraciones SQL pendientes (`fogarr migrate`; necesita DATABASE_URL)
pnpm db:status        # lista migraciones aplicadas y pendientes, sin cambiar nada
pnpm db:seed          # datos de sistema idempotentes de cada módulo (`fogarr seed`)
pnpm db:types         # regenera apps/server/src/core/db/schema.ts desde la BD ya migrada
pnpm db:types:check   # falla si schema.ts no coincide con la BD migrada (lo ejecuta el CI)
pnpm api:generate     # regenera packages/api/openapi.json tras tocar el contrato
pnpm spec:check       # requisitos de docs/spec, citas de RF, propuestas de docs/cambios y avance (--detalle)
pnpm test:int         # integración (PostgreSQL real; necesita DATABASE_URL; las de copias, pg_dump y psql 18)
pnpm test:e2e         # compila y ejecuta Playwright (requiere `playwright install chromium`)
pnpm image:check      # compila la imagen, mide el tamaño y la arranca con Docker Compose (cola, copia y restauración incluidas)
```

Una migración nueva NO se genera con ninguna orden: se escribe a mano el fichero
`apps/server/migrations/<ownerId>/NNNN_<descripcion_snake>.sql` y después se ejecutan
`pnpm db:migrate` y `pnpm db:types` (reglas en `docs/arquitectura/04-convenciones.md`,
apartado 5).

`pnpm build` y `pnpm test` no necesitan base de datos, red ni secretos. El servidor en
desarrollo SÍ valida el entorno al arrancar: necesita `DATABASE_URL`, `FOGARR_URL`
(`http://localhost:5173` en desarrollo) y `FOGARR_SECRET`, en el entorno o en
`apps/server/.env`.

## Dependencias

- Versiones EXACTAS y solo las del catálogo de `pnpm-workspace.yaml` (sale de
  `docs/arquitectura/01-stack.md`). No instales nada con `@latest`.
- **Kysely: línea 0.29, versión exacta** (sustituye a Prisma; decisión en
  `docs/decisiones/0005-capa-de-datos-kysely.md`). No subas a 0.30: Better Auth 1.7.x
  declara `kysely ^0.28.17 || ^0.29.0` y usará su adaptador de Kysely sobre el mismo `Pool`
  (con otra línea se instalarían dos copias). `renovate.json` limita `kysely` a `<0.30.0`
  y descarta las versiones preliminares. Cualquier subida de Kysely exige pasar
  `apps/server/src/core/db/tenant.test.ts` y `tenant.int.test.ts`: el cliente acotado por
  hogar es un plugin propio sobre el árbol interno de consultas de una biblioteca 0.x.
- En `apps/server`, los paquetes `@fogarr/*` van en `devDependencies` (esbuild los mete en
  `dist`) y todo lo que el servidor importa de terceros va en `dependencies` (`build.mjs`
  falla si no). `mysql2` es `optionalDependencies`: solo lo usa `fogarr import-killbill`.

## Reglas que no se negocian

1. **Módulos aislados.** Un módulo no importa otro módulo; el núcleo no importa módulos
   (recibe los registros al arrancar). Las tres aplicaciones no se importan entre sí: la
   web no importa nada del servidor. Lo verifica `pnpm lint:boundaries`.
2. **Contrato primero.** Toda ruta se define en `packages/**/contract`, con
   `meta({ module, permission, since })`; el servidor la implementa con `api` de
   `@/core/http` y los clientes la consumen con los hooks de `client/`. Dentro de
   `/api/v1` solo hay cambios aditivos (`pnpm api:check`).
3. **Hogar en todo.** Toda tabla de módulo lleva `householdId NOT NULL` (salvo catálogos)
   y un índice que empieza por él. Los servicios reciben `HouseholdContext` y consultan
   SOLO con `ctx.db` (`TenantDb`: Kysely con un plugin que acota cada consulta al hogar y
   falla en cerrado). Con `ctx.db`, las tablas y las subconsultas se escriben con el
   constructor: un fragmento `sql` que nombre una tabla o contenga un `select` se rechaza
   (en `pnpm lint` y en ejecución), igual que `merge`, `insert … select` y el SQL crudo. El
   Kysely sin acotar (`getRootDb()` de `@/core/db/root`) solo se usa en `core/**`,
   `src/bootstrap.ts` y `scripts/**`; `pg`, solo en `core/db` y `scripts/**`. Las claves
   foráneas entre tablas de hogar son compuestas `("householdId", <id>)`. Un hogar ajeno
   responde 404, nunca 403.
4. **Permisos en el servidor.** Toda escritura de un servicio empieza por
   `requirePermission(ctx, "<modulo>.<recurso>.<accion>")`. En los clientes, `useCan` solo
   oculta controles.
5. **Dinero en céntimos enteros** (`@fogarr/core/lib/money`), nunca `float`. Fechas
   civiles como `"YYYY-MM-DD"` (`@fogarr/core/lib/dates`), también al leer y escribir
   columnas `DATE`; instantes en UTC (`Date`). Las sumas en SQL, con `sumInt` de `@/core/db`.
6. **`domain/` es puro**: sin acceso a datos, sin `fetch`, sin React, sin `Date.now()` implícito
   (`pnpm lint` rechaza `Date.now` y `fetch` en `packages/**/domain/**`).
7. **Idioma.** Documentación, comentarios y textos de interfaz en español (con tildes);
   identificadores, tablas, rutas y claves i18n en inglés. Todo texto visible sale de los
   ficheros `i18n` (`es` es la fuente de verdad; `gl` y `en` recurren a ella).
8. **Paquetes compartidos**: solo importaciones relativas dentro del paquete (prohibido
   `@/`); sin Hono, Vite, React DOM, React Native, Expo, Kysely, `pg` ni módulos `node:`.
9. **Tablas** `<propietario>_<snake_case>`. Migraciones en SQL plano, una carpeta por
   propietario (`apps/server/migrations/<ownerId>/NNNN_<descripcion_snake>.sql`); cada
   migración toca tablas de un solo propietario y cada tabla lleva junto a ella sus CHECK,
   índices (también parciales) y claves foráneas. Una migración ya aplicada no se edita ni
   se borra (el migrador compara su sha256 y aborta). Sin `BEGIN`/`COMMIT`; lo que no cabe
   en una transacción lleva `-- fogarr:no-transaction` en la primera línea. Los `id` los
   genera el servidor con `createId()` y `updatedAt` se fija a mano en cada actualización.
10. **Nada de `console.log`** fuera de `scripts/` (registro con `logger` de `@/core/kernel`).
    Nunca se registran importes con nombres, tokens ni secretos (única excepción: el código de
    instalación que genera el servidor, `03-tenancy-y-seguridad.md`, apartado 5.1).
11. **El servidor no contiene interfaz**: ni React, ni JSX, ni ficheros `.tsx`. `hono` solo
    se importa desde `src/main.ts`, `src/app.ts` y `src/core/http/`; toda ruta de negocio
    es un procedimiento del contrato, nunca una ruta de Hono suelta.
12. **La web es estática**: sin scripts ni estilos en línea (la CSP es `script-src 'self'`),
    sin `fetch` directo (todo va por el cliente del contrato de `@/core/api`; lo vigila
    `pnpm lint`), sin `Select` ni `ScrollArea` de Radix (inyectan un `<style>`) y sin leer
    nada «por dentro»: lo único que la une al servidor es la API. Las rutas de
    `src/routes` son ficheros finos que importan `pages` de los módulos.

## Añadir o ampliar un módulo

Sigue la skill `add-module` (`.agents/skills/add-module/SKILL.md`) y el `README.md` del módulo; para tocar el contrato, `change-api-contract`.

## Pendiente importante (no lo des por hecho)

- **Autenticación**: existen la de la web con correo y contraseña y la credencial de
  dispositivo (apartado siguiente). En la web: asistente `/setup`
  (`core.setup.status` / `core.setup.run`), inicio y cierre de sesión con Better Auth
  (`core/auth/auth.ts`, sobre el `Pool` del proceso) y `core.me.get`. De `/api/auth/*` solo
  se exponen `POST /sign-in/email`, `POST /sign-out`, el segundo paso y, con SSO, sus tres
  rutas (lista blanca en `core/auth/http.ts`);
  cualquier otra ruta de Better Auth responde 404 hasta que su cambio la abra. El registro
  (`core.registration.register`, `POST /api/v1/register`, según `FOGARR_REGISTRATION`) NO
  usa el de Better Auth: crea el usuario por el mismo camino que el asistente
  (`core/users/accounts.ts`), responde igual exista o no el correo y no abre sesión; con una
  invitación, une la cuenta nueva al hogar en la misma transacción y consume el uso, con los
  mismos pasos que el canje (`core/invites/claim.service.ts`). `resolveActor` acepta `Authorization: Bearer` con un *token* de acceso de
  dispositivo (`fgd_a_…`) o con una clave de API (`fgr_…`); cualquier otro, 401.
- **Instalación** (RF-NUC-01, 03 y 04, API revisión 45; `docs/instalacion.md`,
  `docs/cambios/2026-12-20-instalar-sin-conocer-al-autor.md`): la guía es para quien no programa; quien
  cambie una orden, una variable o un mensaje de arranque la actualiza, y toda orden que lleve se ha
  ejecutado tal cual. Compose publica el puerto en toda la red (`FOGARR_BIND`) y
  `docker-compose.https.yml` añade Caddy, sin registro de accesos, y lo limita a 127.0.0.1. El código de
  instalación lo pide `/setup` si `FOGARR_URL` no es local (`isLocalUrl`): `FOGARR_SETUP_TOKEN` o uno derivado de
  `FOGARR_SECRET` (`setupCodeOf`), que `main.ts` escribe en el registro: es la ÚNICA excepción a no registrar secretos.
  «Primeros pasos» (`@/core/first-steps`) guarda su estado en `core_member.preferences` y solo lo abren
  el asistente y `admitMember`. Faltan: pasar la guía a la imagen publicada (hoy compila en local; la propuesta dice
  qué cambia), el paso de las notificaciones, los enlaces a las tiendas, la tarjeta en la aplicación
  y medir los requisitos en una Raspberry Pi. Nadie ha probado un certificado real de Let's Encrypt. Sus
  decisiones están confirmadas (2026-12-23) en la propuesta.
- **Errores inesperados** (RNF-NUC-11): se pasan ENTEROS al registro (`logger.error({ requestId, err })`) y
  `core/kernel/describe-error.ts` elige qué sale (tipo, código, tabla y restricción, campos de una validación, traza, y el
  mensaje sin lo interpolado); un `err` que sea texto se registra tal cual, así que `pnpm lint` (`scripts/check-logged-errors.ts`) no
  admite `error.message` en el servidor; queda una excepción, en `core/auth/http.ts`. La
  respuesta es siempre `errors.INTERNAL_SERVER_ERROR` con el `X-Request-Id`: la dan `createApiHandler` y
  `app.onError`. En la web, todo fallo se explica con `failureText(error, t)` de `@/core/api`.
- **Segundo factor y SSO** (RF-NUC-15 y 16, API revisión 28;
  `docs/cambios/2026-12-20-segundo-factor-y-sso.md`): TOTP opcional; el plugin `twoFactor` de
  Better Auth solo lleva el segundo paso (`core/auth/two-factor`) y la gestión es propia
  (`core/users/two-factor.service.ts`: `twoFactor.*` y `me.security`, solo sesión web). Los
  códigos de recuperación se guardan como HMAC y un código TOTP no vale dos veces
  (`lastUsedStep`). SSO por OIDC (`core/auth/oidc`, `FOGARR_OIDC_*`) con `genericOAuth` en OTRA
  instancia de Better Auth, perezosa; una cuenta existente nunca se vincula sola y el alta
  automática exige además `FOGARR_REGISTRATION=open`. Con segundo factor activo se pide
  también tras el SSO. `fogarr user disable-2fa <correo>` es la salida de quien lo pierde.
  Un código del segundo paso comprobado y rechazado deja una fila `twoFactor.codeFailed` en
  `core_security_event`; con 10 en 30 días se avisa al titular en su hogar `PERSONAL`
  (`core.account.twoFactorFailures`, como mucho cada 7 días; `two-factor/failure-alert.ts`,
  `docs/cambios/2026-12-20-aviso-codigos-fallidos.md`), sin que la respuesta lo espere. Un aviso
  `core.account.…` enlaza fuera del hogar (`/account/…`) y su push es siempre genérico.
  Cambiar `FOGARR_SECRET` invalida los segundos factores. Las pruebas usan un proveedor FALSO
  (`apps/web/e2e/support/fake-oidc-server.mjs`): NADIE ha probado uno real. Faltan: aceptar una invitación creando la cuenta por SSO, cerrar la sesión del
  proveedor. Sus decisiones están
  confirmadas en la propuesta: el código se pide siempre, también tras el SSO, sin «confiar en
  este navegador».
- **Administración de la instancia** (`/admin`, solo web; `@/core/admin` y `@/core/instance`, API revisión
  44, migraciones `core/0021` y `0022`; `docs/cambios/2026-12-20-administracion-de-la-instancia.md`): estado,
  usuarios y sus dispositivos, hogares con su cuota, copias y ajustes (`householdCreation`,
  `defaultAttachmentQuotaMb`). Toda ruta lleva `meta({ admin: true })` y todo servicio empieza por
  `requireInstanceAdmin`: sesión web de un administrador activo; a lo demás, el 404 de una ruta
  desconocida ANTES de leer el cuerpo (`core/http/handler.ts`). Lo que decide quién administra va
  detrás de `lockInstanceAdmins`. Cada acción escribe `recordAdminEvent` en su transacción. Las delicadas (cuentas, enlaces, segundo
  factor, dispositivos) empiezan en cambio por `requireConfirmedAdmin` y van en `confirmedTransaction`: contraseña
  confirmada en ESA sesión hace menos de 10 minutos (`core_session.adminConfirmedAt`); sin contraseña
  (solo SSO), volver a entrar (`core/auth/session-create.ts`). Quien cierre o cambie algo de una sesión la anula. Desactivar
  cierra sesiones, dispositivos, claves de API e invitaciones creadas; una vía de acceso nueva se añade a esa purga (`cutAccess`). El estado
  devuelve motivos de `STATUS_REASON_LEVELS`; sus textos (`core.admin.status.reasons`) dicen qué hacer.
  Nada de `core/admin` lee contenido de un hogar, y del entorno solo ve lo que nombra `AdminConfig`.
  Faltan: el correo y borrar cuentas ajenas. Sus decisiones están confirmadas en la
  propuesta, salvo dos.
- **Claves de API** (`@/core/api-keys`, API revisión 11; web: `/account/api-keys`;
  `docs/decisiones/0011-claves-de-api-propias.md`): implementación PROPIA (tabla
  `core_api_key`), sin el plugin `@better-auth/api-key`, que sigue en el catálogo sin
  instalar. `fgr_` + 256 bits, guardada solo como sha256, vista una vez; caduca siempre
  (30, 90 o 365 días); opcionalmente limitada a un hogar (404 en los demás; 403 en las
  rutas sin hogar salvo `me` y la lista de hogares). Actor `kind = "api"` con los permisos
  de su usuario; la actividad lo anota como `api`. Crear, listar y revocar exigen sesión
  web. Cambiar o restablecer la contraseña revoca todas; salir de un hogar, las limitadas a
  él. Límite de 120 peticiones por minuto y clave, común a la API y a MCP (`resolveActor`). Al
  crear una, la web enseña también la configuración para un cliente MCP, con la clave dentro.
  Las de solo lectura (RF-NUC-141, `readOnly`) tienen dos barreras: la guarda HTTP rechaza todo lo que no
  sea GET salvo una lista cerrada, y `denial` todo permiso que no acabe en `.read`; un servicio que
  escriba con un permiso `.read` llama además a `requireWritingActor`. Falta la marca «mediante API» en una
  página de actividad. Sus diez
  decisiones conservadoras están confirmadas (`0011`, apartado 3).
- **Resolver entidades** (`@/core/entities`, `entities.resolve`, RF-NUC-164): existe en el
  servidor con su *hook* (`useResolvedEntities`); lo usa el widget «Actividad reciente» de la web. Del
  núcleo solo resuelve `member`; de los módulos, lo que devuelvan sus `EntityResolver`
  (hoy la entidad principal de cada uno; el resto son `resolveNothingYet`).
- **Dispositivos**: existe el lado del SERVIDOR y de la WEB (API revisión 7;
  `core/devices/`; web: `/pair`, `/account/devices`): código de autorización con PKCE S256
  y código QR, ambos de un solo uso y 5 minutos; *token* de acceso opaco de 1 hora y de
  refresco rotatorio (60 segundos de gracia; la reutilización revoca; 90 días sin uso),
  guardados solo como sha256; lista y revocación propias; al cambiar la contraseña (casilla)
  y al restablecerla se desvinculan. Con cabecera `Authorization` la cookie se ignora; crear
  códigos y cambiar la contraseña exigen sesión web (`isWebSession`). La APLICACIÓN ya
  empareja (apartado «Aplicación» más abajo). La reutilización avisa a su dueño en su
  hogar personal, en la transacción que revoca (RF-NUC-172), y por correo si lo hay. Sus
  decisiones están confirmadas (lista en
  `docs/cambios/2026-12-09-dispositivos-y-emparejamiento.md`).
- **Cuenta**: existen el perfil (`core.me.update`: nombre, avatar de UN emoji o de una imagen e idioma), el
  cambio de contraseña (`core.me.changePassword`: sesión web, contraseña actual, límite por
  usuario; cierra las demás sesiones) y el restablecimiento con un enlace de un solo uso
  (`core.passwordReset.complete`), todo en `core/users/` y sin abrir rutas de Better Auth
  (API revisión 5; web: `/account`, `/account/security`, `/reset-password`). El enlace lo
  generan `/admin/users` o `fogarr user reset-password <correo>`, o quien lo ha olvidado si hay correo (apartado «Correo»). Su token va en el fragmento de la URL y la
  base de datos guarda el sha256 en `core_verification`. Falta el idioma de las notificaciones.
  **Verificar y cambiar el correo** (RF-NUC-176 y 177, API revisión 57, migración `core/0032`;
  `docs/cambios/2026-12-25-flecos-del-correo.md`), solo con SMTP: `core/users/email*.ts` y la tabla
  `core_account_email`, único sitio con direcciones pendientes. El enlace (`/confirm-email#token=…`) solo vale con
  la sesión de SU cuenta, y todo fallo responde 403 `EMAIL_LINK_INVALID`. El token nace al enviar, en
  `core.mail.accountEmail`. Una vía nueva que corte el acceso o cambie la contraseña llama a `cancelEmailLinks`. El tope por dirección se cuenta al ENVIAR (`hasAddressQuota`). `fogarr user set-email` devuelve la cuenta a quien se lo han cambiado. Sin
  verificar no se pierde nada. A la dirección anterior se le escribe con una fila `NOTICE_*`, no con `notify`, que
  lee la actual. Falta la aplicación. Decisiones confirmadas (2026-12-26) en la propuesta.
- **Sesiones, historial, borrar la cuenta o un hogar** (API revisión 47, migración `core/0025`;
  `docs/cambios/2026-12-20-cuenta-y-ciclo-de-vida-del-hogar.md`): `@/core/account` (sesiones web,
  historial de seguridad propio, `me.remove`) y `@/core/household-removal` (`households.remove`). Lo que no se
  deshace pide la contraseña en la PROPIA petición (`confirmIdentity` de `@/core/identity`, repetida con
  `recheck(trx)` tras bloquear la cuenta); no usa ni abre la ventana de `/admin`. Toda baja de un miembro pasa por
  `applyDeparture` (`core/households`). La cabecera de `account/removal.service.ts` dice qué se hace con cada
  columna que apunta a la persona: una columna nueva con un `userId` se añade ahí, y toda tabla de hogar
  nueva lleva su FK directa a `core_household` con `ON DELETE CASCADE`: lo exigen
  `account-removal.int.test.ts` y `household-removal-tables.int.test.ts`. Los ficheros de un hogar borrado los quita
  `core.household.purgeFiles` a partir de `core_household_removal`. Una clase nueva de `core_security_event` se añade a
  `SECURITY_EVENT_KINDS` con su texto. Faltan: la aplicación (enlazar a `/account/delete`) y separar una cuenta
  de un miembro ya vinculado. Sus decisiones están confirmadas (2026-12-23) en la propuesta.
- **Hogar a la espera de borrarse** (RF-NUC-28, API revisión 50, migración `core/0031`;
  `docs/cambios/2026-12-23-borrar-hogar-con-plazo.md`): `households.remove` lo CIERRA ya y
  `core.household.removeDue` lo borra a los 7 días (`household-removal/schedule.ts`). Con `removalDueAt` puesto está cerrado y
  conserva su `status`: no hay estado nuevo. El cierre se aplica en `loadHouseholdContext`, `HouseholdTx.lock`,
  `forEachHousehold`, `forEachCoreHousehold`, `resolveInvite`, el bus, el push, el correo y las exportaciones: quien lea `core_household` o
  sus tablas con el Kysely sin acotar para enseñar, avisar o escribir filtra `removalDueAt IS NULL`. Solo lo ven y lo recuperan
  sus `OWNER` (`householdRemovals.*`, sesión web; `/households`). Dar el rol `OWNER` desde «Miembros», quitárselo a otra persona o expulsarla
  pide la contraseña (`confirmOwnership`). Falta la aplicación. Decisiones confirmadas (2026-12-24).
- **Hogares, miembros y módulos por hogar**: existen (API revisión 3 y web: `/households`,
  `/h/{id}/settings`). El estado «Saldando cuentas» (`SETTLING`, API revisión 23;
  `docs/cambios/2026-12-10-hogar-saldando-cuentas.md`) lo fija y lo quita el `OWNER` en la zona
  de peligro de los ajustes de la WEB (la aplicación solo lo muestra); los pagos los
  propone Gastos (RF-GAS-42); sus decisiones están confirmadas en
  la propuesta. Transferir la propiedad y pasar de `GROUP` a `HOME` están en `lifecycle.service.ts`. Faltan: cambiar la moneda, acceso por módulo,
  avatar y color de miembro, el correo de los miembros para `ADMIN`, los avisos al salir y
  el resto de efectos de una baja (las claves de API limitadas al hogar se revocan y deja de
  estar asignado a los recordatorios pendientes). Las escrituras
  emiten ya sus eventos, pero nada reacciona a ellos. `meta.features.ephemeral` es siempre `false` y crear `EPHEMERAL`
  responde 403 aunque `FOGARR_EPHEMERAL_ENABLED` valga `true`. En la web el selector es una
  página (no una hoja) y la cabecera lleva búsqueda y campana. El hogar de muestra
  (`/h/preview`) ya no existe ni en la web ni en la aplicación.
- **Invitaciones y registro**: existen (API revisión 4; web: `/h/{id}/settings/invites`,
  `/i/{token}`, `/register` y «Tengo una invitación»). El token solo se guarda como sha256
  y el enlace se copia a mano o, con SMTP, se envía por correo al crearlo (RF-NUC-49), también el de dar cuenta a un miembro. Una con
  `claimMemberId` (RF-NUC-33) da la ficha de un miembro ACTIVO sin cuenta a quien la canjee, con el rol que tenga
  la ficha; nunca la de quien salió o borró su cuenta. Faltan también: la clase `GUEST` y
  aceptar invitaciones desde la aplicación. `/i/{token}` lleva el token en la URL de la web:
  un proxy inverso que registre rutas lo verá (el servidor solo registra `/api/*`).
- Servicios del núcleo sin implementar: tiempo real y el límite de peticiones GENERAL (ningún requisito del MVP lo define;
  `@/core/rate-limit` solo lo aplican hoy el inicio de sesión, el asistente, el registro, la
  vista previa y el canje de invitaciones, la cuenta, los dispositivos, la creación de
  claves de API, la subida de adjuntos y la lectura de tickets de Gastos). Todo 429 de la API
  con `data.retryAfterSeconds` lleva la cabecera `Retry-After`.
- **Sincronización** (`@/core/sync`, RF-NUC-161, API revisión 31;
  `docs/cambios/2026-12-20-sincronizacion-y-replica.md`): existe en el SERVIDOR, con Listas como
  único ámbito, y la lógica pura del cliente (`@fogarr/core/lib/replica`,
  `@fogarr/module-lists/domain/replica`). TODA escritura de una tabla replicada llama a
  `recordChanges(tx, ctx, […])` UNA vez, después de sus escrituras y antes de `emit`, con los
  destinatarios de cada cambio (`modules/lists/server/changes.ts`); si se olvida, las pruebas de
  integración fallan al confirmar (`core/testing/sync-guard.ts`; para sembrar a mano,
  `seedReplicated`). En producción no hay disparadores: un olvido daría una réplica atrasada. El
  registro no guarda datos, se conserva 90 días (`core.sync.prune`, 04:50) y restaurar una copia lo
  reinicia. Faltan: la aplicación (tablas `r_lists_*`, `sync_state`, los ciclos) y el tiempo real.
- **MCP** (`@/core/mcp`, `/api/mcp`; `docs/cambios/2026-12-20-servidor-mcp.md`): sin estado, solo
  con claves de API. Un módulo declara sus herramientas como datos (`providers.mcp`,
  `defineMcpTool`); el núcleo añade `householdId` e `idempotencyKey`, valida (claves desconocidas,
  error), comprueba hogar, módulo (`MODULE_DISABLED`) y permiso, aplica la idempotencia con la ruta
  `mcp.<herramienta>` y añade `…Formatted` a cada `…Cents`. Las altas exigen `idempotencyKey`.
  Existen 15 del núcleo (`core_search`; 6 de recordatorios: `core/mcp/reminder-tools.ts`; 3 de imputar gastos, `core/mcp/cost-tools.ts`; `core_find_contact`, de `@/core/contacts`; y `core_list_calendar`, `core/mcp/calendar-tools.ts`), 16 de Gastos, 11 de Listas, 16 de Mantenimiento, 15 de Vehículos y 12 de Mascotas; las de los demás módulos nacen con ellos.
  `bootstrap().mcpToolNames` las enumera y cada `mcp*.int.test.ts` falla si queda alguna sin
  ejecutar. Recursos y plantillas (RF-NUC-146): `providers.mcpResources` y `mcpPrompts`, con la misma cadena que las
  herramientas y sin escribir nada; `mcp-prompts.int.test.ts` falla si queda alguno sin ejecutar, y una plantilla solo
  puede nombrar herramientas que existan. Falta OAuth (RF-NUC-150). Importes en céntimos, no en euros; sus
  decisiones están confirmadas en la propuesta.
- **Idempotencia** (`apps/server/src/core/http/idempotency.ts`, API revisión 10;
  `docs/cambios/2026-12-09-idempotencia-y-sincronizacion.md`): la cadena de guardas atiende
  `Idempotency-Key` en TODO procedimiento `offline: true` del contrato, sin código en el
  servicio (hoy: `attachments.upload`, las escrituras de Listas que se encolan,
  `expenses.create`, `receipts.scan`, `expenses.setReceipt` y `reminders.complete`; en los demás la cabecera se
  ignora y no se guarda nada). Reserva la clave antes de ejecutar (N peticiones simultáneas → una
  ejecución), guarda 30 días la respuesta correcta y la repite con `Idempotent-Replayed:
  true`; un error no se guarda; otro usuario u otra entrada con la misma clave, 409
  `CONFLICT`. Un procedimiento cuya respuesta lleve tokens, códigos o contraseñas NO puede
  ser `offline: true` (lo vigila `packages/api/src/contract.test.ts`). La respuesta se
  guarda después de la transacción del servicio, no dentro: si el proceso muere entre las
  dos, a los 60 s el reintento ejecuta otra vez. Faltan: el `id` generado en el cliente
  (ninguna creación `offline` con cuerpo JSON existe) y que la web
  envíe la cabecera. El cliente tipado la envía por llamada
  (`client.x.y(input, { context: { idempotencyKey } })`; `isOfflineProcedure(path)`) y la
  cola de la aplicación la usa (apartado «Aplicación»). Sus tres decisiones están
  confirmadas (en la propuesta).
- **Notificaciones** (`@/core/notifications`, API revisión 9;
  `docs/cambios/2026-12-09-notificaciones-en-la-web.md`): canales `IN_APP` y `PUSH`.
  `notify(ctx, input, { tx })` se llama DENTRO de la transacción de la escritura
  (`notifyFrom` en los servicios del núcleo sin contexto de hogar) y crea una fila de
  `core_notification` por destinatario activo con cuenta; con `recipients: "all"` el autor
  no recibe la suya; `dedupeKey` no duplica (índice único parcial). Se guardan claves i18n
  y parámetros (`notify` rechaza una clave sin texto en `es`; un miembro va como
  `{ member: id }`, nunca su nombre) y el texto se traduce al servir, al idioma de la
  petición. Quien no tiene acceso al módulo del aviso ni lo recibe ni lo ve. La bandeja es
  propia: `notifications.list`, `.get`, `.unreadCount` y `.markRead`
  (`core.notification.read`); la de otra persona responde 404. `households.list` trae
  `hasUnreadNotifications`. Web: campana con contador en la cabecera del hogar (sondeo cada
  60 s y al volver a la ventana, sin tiempo real), bandeja en `/h/{id}/notifications` y
  punto en el selector de hogares. Retención de 90 días en `core.maintenance.cleanup`.
  Avisos del núcleo que se emiten: «nuevo miembro» a `OWNER` y `ADMIN` al unirse alguien por
  invitación (RF-NUC-48), los de los recordatorios (`core.reminder.due`), los de la cuenta (`core.account.…`) (también la copia fallida, a quien administra) y, a quien
  pidió una exportación, que está lista o ha fallado (RF-NUC-134). De los módulos, Gastos (liquidaciones y «Ticket listo para
  revisar» / «No se ha podido leer el ticket», éstos también por push, y «Gasto recurrente sin
  crear») y Listas (asignación, lista compartida contigo y lista que se repite y está llena). Correo y preferencias: apartado siguiente. Faltan: horas de
  silencio, la hoja desplegable de la campana (hoy es un enlace a la página) y los demás
  avisos del núcleo (dependen de hogares efímeros). Sus cuatro
  decisiones están confirmadas en la propuesta.
- **Correo y preferencias de avisos** (RF-NUC-49, 92 y 94, API revisión 49, migración `core/0030`;
  `docs/cambios/2026-12-20-correo-y-preferencias.md`): sin `FOGARR_SMTP_URL`, apagado del todo. `@/core/mail` es el ÚNICO
  sitio con `nodemailer`: `sendMail` va SIEMPRE fuera de una transacción y lanza `MailError`, que solo lleva un código y si el correo quizá ha salido (`uncertain`: no se repite a ciegas) (lo que
  dice un servidor SMTP repite direcciones: nunca se registra). Los módulos no envían correo: llaman a `notify`, que marca
  `emailStatus` según `core_notification_preference` y el ámbito del aviso (`notifications/scope.ts`: `core.account.…` no se
  silencia; `reminders`; un módulo; `household`). `email: false` renuncia al correo; `push: false`, también. El trabajo
  `core.notifications.email` espera 15 minutos, junta los de una persona y hogar, vuelve a comprobar acceso y preferencias (el
  push también) y reserva las filas antes de enviar. Lo privado va sin título (`email/privacy.ts`). Quien resuelve algo ya
  avisado llama a `cancelPendingDelivery` en su transacción. «He olvidado la contraseña» no espera a nada que dependa de la
  cuenta, y su token se crea al enviar (`users/password-reset-request.service.ts`). Las pruebas usan un SMTP FALSO
  (`core/testing/smtp.ts`, `apps/web/e2e/support/fake-smtp-server.mjs`): NADIE ha probado uno real. Faltan: las preferencias en
  la aplicación (los *hooks* existen). Sus decisiones están confirmadas (2026-12-24) en la propuesta.
- **Telegram a través de Hermes** (RF-NUC-178; `@/core/notifications/chat`, API revisión 58, migración `core/0033`;
  `docs/cambios/2026-12-26-avisos-por-hermes.md`): canal `CHAT`, apagado sin `FOGARR_HERMES_URL`. Sale por él lo que iría
  por push, al perfil de `core_user.chatProfile`, que solo asigna `/admin/users/{id}`. Hermes apunta el identificador de un
  envío ANTES de entregarlo: `chatFailures` va en él y solo sube cuando Hermes confirma el fallo (502), nunca tras un corte.
  Lo que se comprueba antes de enviar (correo y chat) está en `still-worth.ts`; quien resuelve algo ya avisado llama a
  `cancelPendingDelivery`, que vale para los dos. Desde
  la v1.1 de Hermes un envío se reconoce por lo firmado (hora y cuerpo): un reintento se firma con la hora del aviso mientras
  valga (`chat/hermes.ts`). Las pruebas usan un Hermes FALSO (`core/testing/hermes.ts`); el aviso de prueba ha llegado a uno real.
- **Push** (RF-NUC-91; `@/core/notifications/push`, API revisión 18;
  `docs/cambios/2026-12-10-app-notificaciones-y-push.md`): `devices.setPushToken` y
  `.clearPushToken` (solo credencial de dispositivo) y `devices.testPush`; `notify()` deja
  `pushStatus = PENDING` a quien tiene un dispositivo con *token* y avisa a la cola; el
  trabajo `core.notifications.deliver` (por aviso y cada minuto) envía por lotes de 100 con
  un adaptador PROPIO sobre `fetch` (`push/http.ts`, `push/expo.ts`: plazo de 15 s, sin
  redirecciones, respuesta acotada, URL fija sin variable; `expo-server-sdk` no se usa),
  reintenta por notificación (5 intentos, 30 s × 4ⁿ⁻¹ o `Retry-After`) y vuelve a comprobar
  el acceso al módulo; `core.notifications.receipts` (cada 15 min) borra los *tokens* con
  `DeviceNotRegistered`. Solo viajan el *token*, título y cuerpo (genéricos salvo
  `FOGARR_PUSH_CONTENT=full`) y `{ notificationId, path }`. El *token* nunca se registra ni
  se devuelve. `FOGARR_PUSH=off`: sin trabajos push ni llamadas externas. Las pruebas usan un
  `fetch` falso inyectado (`configurePush`); NINGÚN aviso ha llegado a un móvil real (no hay
  proyecto de EAS, FCM ni APNs). Faltan: `FOGARR_PUSH_EXPO_ACCESS_TOKEN`, el botón de aviso
  de prueba en `/account/devices` de la web y las explicaciones de `/admin/settings`.
  Sus decisiones están confirmadas en la propuesta.
- **Recordatorios** (`@/core/reminders`, API revisión 27;
  `docs/cambios/2026-12-20-recordatorios.md`): las reglas (siguiente ocurrencia, avisos) son
  puras y están en `packages/core/src/kernel/reminder-policy.ts`; las filas solo las escribe
  `store.ts`. Los módulos DECLARAN los suyos con `upsert`, `syncFor` (el conjunto completo de
  una entidad) y `cancelFor`, en la transacción de su escritura, o con `upsertFrom`, `syncFrom` y
  `cancelForFrom` desde un trabajo o un suscriptor; `dedupeKey` los identifica y, si se repiten,
  pasa a la ocurrencia siguiente. Cada ocurrencia es una fila; las de una serie comparten
  `seriesId` y solo una está pendiente. El trabajo `core.reminders.scan` (cada 5 minutos,
  hogares `ACTIVE` y `SETTLING`) avisa con `notifyFrom` (`core.reminder.due`) y avanza
  `noticedUntil` en la misma transacción: repetirlo no duplica. Web: `/h/{id}/reminders`, alta y
  edición de los manuales y widget «Próximamente». Hoy los declaran Mantenimiento, Vehículos y Mascotas. Un tipo declarado en `EntityDef.reminderForms`
  (RF-NUC-175; las pautas de Mascotas) no se completa desde el núcleo: 409 `REMINDER_NEEDS_RECORD` y sigue
  pendiente; los de `unskippableReminders` (pautas y citas de Mascotas) no se omiten (`REMINDER_NOT_SKIPPABLE`, `canSkip`); «Hecho» abre el formulario de `completionForm.path` y lo cierra el módulo al guardar. Una toma
  sin confirmar queda a su hora prevista salvo `doneAt`, así que `completedAt` no siempre es cuándo se marcó. Una entidad con `privateReminderTitles` en su descriptor no
  deja el título de sus recordatorios en la actividad. Faltan: la pantalla y la cola en la aplicación
  (`reminders.complete` ya es `offline`), resumen semanal,
  horas de silencio. Sus decisiones están cerradas en la propuesta.
- **Turnos y rutinas** (`@/core/rotations`, RF-NUC-168 y 169, API revisión 33, migración
  `core/0017`, la única sin transacción, por el valor `UNCONFIRMED`;
  `docs/cambios/2026-12-20-turnos-y-rutinas.md`): el turno se calcula SOLO con
  `@fogarr/core/lib/rotation`; el asignado lo pone `insertReminder` y el turno `OCCURRENCE` solo lo
  mueve el cierre de una ocurrencia pendiente (`closeReminder`, `markUnconfirmed`). Orden de
  bloqueo: hogar → `lockSeries` → filas. `missedPolicy`: `KEEP` (lo de siempre), `SKIP` (el trabajo
  la omite al llegar la siguiente, `origin: "SYSTEM"`) y `CONFIRM` (solo módulos: queda
  `UNCONFIRMED` con UN aviso, `reminder:<id>:<vencimiento>:unconfirmed`). La baja de un miembro lo
  saca de los turnos y, si no queda nadie, avisa a `OWNER` y `ADMIN`. De los módulos, Mantenimiento y Mascotas. Web: «Por turnos», días de la semana y opciones de rutina en
  el formulario, «Sin confirmar (N)» en `/reminders` y «Próximamente». Faltan: la aplicación
  (pantalla y cola), intercambiar turnos, ausencias y herramientas MCP con turnos. Rutinas y tomas avisan siempre a su
  hora. Sus decisiones están confirmadas en la propuesta.
- **Eventos y actividad** (`@/core/events`, `@/core/activity`, API revisión 8;
  `docs/decisiones/0010-bus-de-eventos.md`): `emit(ctx, nombre, payload, { tx })` se llama
  DENTRO de la transacción de la escritura (`emitFrom` en los servicios del núcleo sin
  contexto de hogar): valida el payload, escribe `core_activity` si el evento lleva
  `audit: true` y una fila de `core_event_outbox` por suscriptor. Después, cada fila pasa a
  un trabajo `event.<evento>.<módulo>` (al menos una vez, sin orden; `core.events.dispatch`
  recoge cada minuto lo pendiente; con la cola parada, espera en la tabla). Los suscriptores
  (`manifest.consumes`) reciben un `EventDelivery`, no un `HouseholdContext`, y no se
  ejecutan donde su módulo no está activo. Consumen Listas, Mantenimiento,
  Vehículos, Mascotas y Gastos, este su propio
  `expenses.receiptScan.requested` y `core.attachment.deleted` (suelta el ticket borrado de
  su gasto). Lo que un módulo desactivado en el hogar no recibe se descarta: Listas y Gastos se
  ponen al día en su `onEnable`; el importe de un gasto editado entretanto, el núcleo
  (apartado «Costes»), y lo demás de Mantenimiento, Vehículos y Mascotas, en parte, su trabajo diario; las
  entregas de uno retirado de la instancia esperan en la tabla a que vuelva. Emiten
  las escrituras del núcleo de hogares, miembros, invitaciones, módulos y el borrado de
  adjuntos. `core_activity` es de solo inserción para `ctx.db` y solo se lee con
  `core.activity.list` (`GET …/activity`). Un módulo con entidades que no ve todo el hogar declara
  `providers.visibility` y TODO lo que enseñe la actividad a alguien filtra en SQL con
  `whereActivityVisible`; falla en cerrado (lo borrado siendo privado no reaparece). `changes` llega
  además como `details`, traducido (`core/activity/details.ts`): un campo nuevo se declara en
  `core/activity/fields.ts` y se etiqueta en `<propietario>.activity.field.<campo>`. Web: `/h/{id}/activity`,
  widget y `<ActivityTimeline household entity />` en las fichas. `core.activity.prune` borra lo que pasa de
  `FOGARR_ACTIVITY_RETENTION_DAYS`: NADA que decida un comportamiento puede leerse de `core_activity` (la pausa
  por archivado vive en `core_household.lastArchivedAt`/`lastReopenedAt`). Faltan: la aplicación, las reacciones del
  núcleo a sus eventos (efectos de una baja, avisos), los eventos de piezas sin construir
  (tipo y acceso por módulo), una vista de las
  entregas fallidas y un disparador que impida editar la tabla desde fuera del cliente
  acotado. Las ocho decisiones de `0010` (apartado 3) están confirmadas.
- **Búsqueda** (`@/core/search`, RF-NUC-120 a 122, API revisión 46; `docs/cambios/2026-12-20-actividad-y-busqueda.md`):
  sin índice ni extensiones. Cada módulo aporta `providers.search` (`server/search.ts`): decide sobre TODAS sus
  entidades (`entities`), compara con `matchesSearch` (`@/core/text-search`) y filtra en la consulta lo que el miembro no ve. El
  núcleo da 800 ms a cada fuente (transacción de solo lectura, cuatro a la vez en todo el proceso), pasa cada resultado por
  `readPermission` y por su resolutor y cuenta `hasMore` después. Una entidad nueva necesita su caso en
  `search-modules.int.test.ts`. Web: botón de la cabecera y `Ctrl/⌘+K`; MCP: `core_search`. Lo buscado no se
  guarda ni se registra. Faltan: la aplicación y buscar en varios hogares (RF-NUC-123). Decisiones por confirmar en la propuesta.
- **Adjuntos** (`@/core/attachments`, API revisión 6): existen la subida (`multipart`, tipo
  por contenido con `file-type`, imágenes recodificadas a WebP con `sharp` y miniatura), la
  descarga con control de acceso, la lista por entidad, el borrado lógico y, solo como
  servicio, `link`, `unlink`, `listFor`, `listForMany`, `openStream` y `copyToHousehold`.
  Ficheros en `${FOGARR_DATA_DIR}/attachments/<householdId>/<aaaa>/<mm>/<id>.<ext>` (en
  desarrollo hay que fijar `FOGARR_DATA_DIR` a una carpeta escribible). Consumidores:
  la imagen de perfil (`me.update` con `imageAttachmentId`, en el hogar personal) y el
  ticket de un gasto (rol `receipt`). La purga la hace el trabajo `core.attachments.purge`.
  La cuota (RF-NUC-77) se comprueba al insertar, con el hogar bloqueado. Faltan: las
  rutas HTTP `link`/`unlink`, `<AttachmentGallery>`, HEIC y el progreso de la subida en la
  web; la aplicación sube por la cola (apartado «Aplicación») (de los eventos solo existe `core.attachment.deleted`). La subida NO va en flujo al disco: el cuerpo
  entero (acotado por `bodyLimit`, `FOGARR_MAX_UPLOAD_MB` + 1 MiB) pasa por memoria.
  Su `Idempotency-Key` la atiende la cadena de guardas (apartado «Idempotencia»).
- **Agenda** (`@/core/calendar`, API revisión 35; web: `/h/{id}/calendar`;
  `docs/cambios/2026-12-20-agenda-del-hogar.md`): vista agregada SIN tabla de eventos: recordatorios
  pendientes (`core/reminders/calendar.ts`, ÚNICO punto de filtro) más los `providers.calendar` de los módulos activos y accesibles, en paralelo con 2 s de
  plazo cada uno (`errors` por módulo), validados, sin duplicados, con 366 días y 2000 elementos
  como mucho; solo los recordatorios `PENDING` con `showInCalendar` (las tomas `UNCONFIRMED` las
  enseñan `/reminders` y «Próximamente», que las pone delante de la agenda) y uno por turnos es uno
  más, con su asignado del turno. «Solo lo mío» deja SOLO lo asignado al miembro. Declaran
  proveedor Mantenimiento, Vehículos (sus trabajos hechos) y Mascotas (lo hecho y los cumpleaños). «Próximamente» lee de la agenda. La
  suscripción ICS (RF-NUC-105) está DESCARTADA (decisión del usuario del 2026-12-21: la agenda vive
  dentro de fogarr y avisa por push); `core/0020_drop_calendar_feed` borra `core_calendar_feed`,
  que nadie usaba. Faltan: la pantalla de la aplicación (contrato listo: `useCalendar`). Sus
  decisiones están confirmadas en la propuesta.
- **Costes** (`@/core/costs`, API revisión 29; `docs/cambios/2026-12-20-costes-y-gasto-asociado.md`):
  un módulo llama a `recordCost`, `updateCost` o `removeCost` con `{ ...ctx, db: tx }` DENTRO de la
  transacción de su escritura, después de su `requirePermission`; con Gastos activo nace y se
  mantiene un gasto enlazado (`CostProvider`, `modules/expenses/server/cost-provider.ts`). Editar
  o borrar ese gasto actualiza el coste en la MISMA transacción (`syncFromProvider`) y emite
  `core.cost.updated` o `.detached` con `origin: "PROVIDER"`. Orden de bloqueo en los dos
  sentidos: `lockCostSource` (origen) → gasto → hogar y miembros → coste; quien escriba importe,
  fecha o pagador de un gasto con origen, o lo borre, lo respeta. Si el proveedor
  rechaza CREAR el gasto (`PolicyError`, `ForbiddenError`), se deshace con `tx.savepoint` y el coste
  queda `UNLINKED` con `warning`; si el gasto ya enlazado no admite el nuevo importe, fecha o pagador,
  `COST_LOCKED_*` impide el cambio y revierte la operación del módulo, que no lo captura (solo con
  Gastos desactivado se guarda y se desenlaza). Un módulo con entidades `costable` declara
  `costs.readPermission` en su descriptor, aporta su resolutor y dice en `costReceiptRoles` qué
  adjuntos son la factura o el ticket: los únicos que pasan al gasto. El importe que el
  módulo guarda en su registro es una copia: declara dónde en `providers.costCopies`, sigue
  `core.cost.updated` con `followCostUpdated` y el núcleo la iguala además al reactivar el módulo y
  cada día (`core.costs.sync`: módulos retirados que vuelven y entregas fallidas), siempre con el
  registro bloqueado antes de leer el coste (`costs-copies.int.test.ts` recorre las entidades `costable`). Los
  originan Mantenimiento, Vehículos y Mascotas (que no guarda copia: su importe vive solo en el núcleo). Web: `<CostField />` y
  `<CostBadge />`, «Viene de» en el detalle del gasto y filtro
  «Vinculado a». Faltan: los componentes de la aplicación, la pantalla con el total y «Pasar a Gastos»
  en bloque por entidad (existen la ruta y `useLinkCosts`) y la interfaz de `costCategoryMap`.
- **«Imputar a»** (`core/costs/allocations.service.ts`, RF-NUC-174, API revisión 38;
  `docs/cambios/2026-12-20-imputar-gasto.md`): asociar un gasto YA CREADO a una entidad es un
  `core_cost` cuyo origen es el propio gasto (`isAllocatedCost`) y cuyo sujeto es la entidad; el
  módulo no crea nada y el gasto no lleva procedencia. Exige poder editar el gasto y
  `costAllocationPermission` y `costs.readPermission` en el destino. Un módulo que lo admita declara
  ese permiso, aporta `providers.costTargets` y llama a `removeAllocationsFor` al borrar la entidad:
  si lo olvida, el gasto sigue diciendo que está imputado a algo que no existe. Borrar el gasto borra
  ese coste (`syncFromProvider`), aunque el módulo esté desactivado; el que registró un módulo queda
  `DETACHED`. Hoy, las viviendas y los elementos de Mantenimiento, no los contratos, los vehículos y las mascotas. Faltan:
  la aplicación (los *hooks* existen); repartir un gasto entre varias entidades
  está fuera. Al imputar, la web avisa sin bloquear si el destino ya tiene un
  registro propio del mismo importe a tres días o menos (`costs.similar`, API revisión 40). Sus decisiones están confirmadas (2026-12-22) en la propuesta.
- **Propuestas a listas** (`@/core/list-proposals`, API revisión 34, migración `core/0019`;
  `docs/cambios/2026-12-20-propuestas-a-listas.md`; RF-NUC-170, 171 y RF-LIS-36): un módulo llama a
  `propose` (con `accept` si una persona pulsa «Añadir a la lista»), `proposeFrom` (trabajos) o
  `withdraw`, DENTRO de su transacción; sin Listas activo, `{ available: false }`. Listas aporta
  `providers.listTarget` (`modules/lists/server/list-target.ts`): destinos (compra, sin archivar,
  visibles) y `addItem`, que añade con las reglas de cualquier alta dentro de la transacción del
  núcleo. Aceptar bloquea la propuesta (`FOR UPDATE`): dos confirmaciones añaden UN elemento y la
  otra recibe 409 `PROPOSAL_ALREADY_DECIDED` con `data.decidedByYou` (el cliente toma su propio
  reintento por bueno; aceptar no va por la cola ni guarda `Idempotency-Key`). La cantidad libre
  («2 sacos») se separa en cantidad y unidad o va a la nota (`splitProposedQuantity`). Las
  pendientes se replican como `listProposal` del ámbito `lists` y salen en `core.json`. Web: franja
  «N propuestas» y diálogo en el índice y el detalle de Listas. Pruebas con una fuente de mentira
  (`@/core/testing/list-proposer`, `pets.supply`): de verdad proponen Mantenimiento (consumibles) y Mascotas (suministros). Faltan: la
  aplicación (franja, confirmación y réplica local; los *hooks* existen), la ficha de origen de
  cada módulo y avisar al módulo cuando se marca el elemento. Sus decisiones conservadoras están
  confirmadas (2026-12-21) en la propuesta.
- **Trabajos** (`@/core/jobs`, pg-boss; `docs/decisiones/0009-trabajos-y-copias.md`):
  existen `defineJob`, cron (zona horaria del proceso, `TZ`), reintentos, colas exclusivas
  y parada con plazo. pg-boss usa el `Pool` del proceso y su esquema `pgboss`, que instala
  él al arrancar: `fogarr migrate` no lo conoce, `db:types` lo excluye y no entra en las
  copias. `FOGARR_WORKER=inline` ejecuta en el servidor; con `off`, `fogarr worker`. Si la
  cola no arranca, el servidor sigue atendiendo HTTP y lo reintenta cada 30 s. Trabajos:
  `core.attachments.purge` (04:30), `core.maintenance.cleanup` (cada hora, minuto 17), `core.household.purgeFiles` (al borrar un hogar y cada hora), `core.household.removeDue` (cada hora, minuto 7),
  `core.events.dispatch`, `core.export.run` y `core.worker.heartbeat` (cada minuto), `core.backup.manual` (al pedirla en `/admin/backups`), `core.reminders.scan` (cada 5 minutos), `core.costs.sync` (04:15), `core.activity.prune` (05:10) y `core.backup.run` (`FOGARR_BACKUP_CRON`). Los de los módulos se declaran en
  `manifest.jobs` (de Gastos, `expenses.recurring.materialize`, cada hora en el minuto 5, `expenses.receiptScans.purge`, 04:20, y `expenses.budgets.sweep`, 09:00; de Listas, `lists.history.prune`, 04:45, y `lists.recurrence.run`, cada 15 minutos). Los
  datos de un trabajo no llevan secretos ni se registran. Un trabajo de hogar recorre los
  hogares con `forEachHousehold(moduleId, { now }, fn)`: solo los `ACTIVE` con el módulo
  activado, y `fn` recibe un `HouseholdJobScope` (hogar, `db` acotada, actor `system`, `now`)
  que NO es un `HouseholdContext`: sin miembro ni permisos, no puede llamar a servicios que
  empiecen por `requirePermission` (`docs/decisiones/0012-trabajos-de-hogar.md`,
  confirmada el 2026-12-18). Falta ver el estado de la cola fuera del registro.
- **Copias** (`@/core/backup`): copia automática con retención, `fogarr backup
  [--with-attachments]`, `fogarr restore <fichero> [--yes] [--overwrite]` y volcado previo
  a migrar (se conservan 3). `/admin/backups` las lista y pide una (`core.backup.manual`, en la
  cola; clase `web`, se conservan 5); si falla o está desactivada lo dice `/admin/status`. Si falla la automática en su último
  intento, avisa UNA vez por racha a cada administrador (`core/backup/failure-notice.ts`, `core.account.backupFailed`); cualquier copia correcta la cierra. Las pruebas de
  integración de copias necesitan `pg_dump` y `psql` 18 en el `PATH`: sin ellos se saltan
  en local y fallan en CI.
- **Exportación de un hogar** (`@/core/export`, API revisión 30; web: `/h/{id}/settings/export`;
  `docs/cambios/2026-12-20-exportacion-por-hogar.md`, formato en `docs/formato-exportacion.md`):
  un `OWNER` la pide, `core.export.run` (al pedirla y cada minuto) genera el ZIP en
  `${FOGARR_DATA_DIR}/exports` y avisa; caduca a los 7 días y solo la descarga quien la pidió,
  porque lleva SUS listas privadas. El escritor de ZIP es propio (`zip.ts`, sin dependencias). Cada
  módulo declara sus tablas en `server/export.ts` con `exportTable` y `tableExporter`: toda columna
  se exporta o se omite con un motivo (si falta, no compila) y toda tabla también
  (`registry.test.ts`). Al añadir una columna o una tabla hay que decidirlo, y si es una entidad,
  declararla en `entity`: sin eso no salen sus adjuntos, recordatorios ni costes. Faltan: importar
  el ZIP, el CSV por módulo y la pantalla de la aplicación. Sus
  decisiones están confirmadas en la propuesta.
- **Listas** (API revisión 17; `docs/cambios/2026-12-10-listas.md` y, en la aplicación,
  `2026-12-10-app-listas.md`): listas, elementos, pasillos, visibilidad privada y
  colaboración del MVP en servidor, web y aplicación (apartado «Aplicación»). La visibilidad y el
  archivado se aplican SOLO en `modules/lists/server/access.ts`; de una lista privada no se
  anota actividad (`emit(..., { audit: false })`, opción del núcleo), y lo anotado antes de que
  pasara a privada se oculta al leer (`providers.visibility`). Faltan: tiempo real
  (la web sondea cada 10 s y al recuperar el foco; la aplicación, la lista abierta cada 15 s),
  la réplica en la aplicación (el servidor ya la sirve: «Sincronización»), y
  en la aplicación, la asignación en dos toques desde la fila (RF-LIS-15 CA4; en la web, `components/assignee-sheet.tsx`) y purgar las privadas archivadas de quien se fue. Lo de después del MVP, en los dos apartados siguientes. La lista «Compra» la pone `lifecycle.onEnable`, que corre en la transacción que activa el
  módulo o crea el hogar (`insertOwnedHousehold` de `@/core/households`, también en `/setup` y el
  registro; el importador de killbill no lo ejecuta). Al reactivar el módulo aplica además las bajas
  de miembros ocurridas mientras estaba desactivado, que el bus no entrega (RF-LIS-06 CA5). Las palabras clave de
  pasillos son las de killbill, copiadas tal cual (`docs/decisiones/0013-importador-killbill.md`).
- **Listas, comprar mejor** (API revisión 53, migración `lists/0004`;
  `docs/cambios/2026-12-24-listas-comprar-mejor.md`): modo compra, artículos frecuentes, secciones, campos de
  deseo, pasillos del hogar y foto, en servidor y web. El historial (`history.service.ts`) lo ve todo el hogar: solo
  aprende de listas `HOUSEHOLD`, después de confirmar, y TODO cambio que deje de enseñar una lista a todo el hogar
  llama a `forgetList` en su transacción. Orden de bloqueo: lista → `lists.history`. El pasillo de lo que se escribe
  sale de `aisleRules` (elegido a mano → palabras del hogar → de sistema), nunca de `autoAssignAisle` a secas. Quien borre
  elementos llama a `releasePhotos`. Una entidad que no ve todo el hogar lleva `memberScoped` en su `EntityDef`: sus
  adjuntos se deciden una a una con su resolutor (`seenEntities`) y no admite documentos. Una sección o un pasillo ya borrados no
  rechazan una escritura: queda sin ellos. Faltan: la aplicación (los *hooks* existen) y sembrar el historial desde
  killbill. Sus decisiones están confirmadas (2026-12-24) en la propuesta.
- **Listas, organizar** (API revisión 56, migración `lists/0005`; `docs/cambios/2026-12-24-listas-organizar.md`): plantillas,
  listas que se repiten, tareas con fecha, listas compartidas con algunos (`RESTRICTED`, en
  `lists_list.sharedWithMemberIds`) y aviso de asignación, en servidor y web. TODO cambio de quién ve una lista anota
  lista, elementos y secciones con el antes y el después. Quien escriba elementos termina con `syncItemReminders`
  (antes de `recordChanges`): el recordatorio de una tarea sigue a su fila. `lists.recurrence.run` (cada 15 minutos,
  desde las 06:00 del hogar, `ACTIVE` y `SETTLING`) reclama con una actualización condicional de `nextRunDate`. Una
  plantilla la ve todo el hogar: guardar así una lista que no lo es exige `shareWithHousehold`. Faltan: la aplicación
  (los *hooks* existen) y la fecha de una lista entera. Una restringida la abre al hogar quien la creó o, si ya no está, cualquiera que la vea (`visibilityChange`). Una
  repetición que no cabe avisa a una sola persona (`notifyRecurrenceFull`). Sus decisiones están confirmadas (2026-12-25) en la propuesta.
- **Quién ve cada entidad** (`@/core/entity-visibility`): `providers.visibility` de un módulo decide, además de la actividad, los
  recordatorios, la agenda, los avisos (bandeja, push, correo, comprobados otra vez al entregar) y los turnos de lo que cuelga de una entidad `memberScoped`;
  sin regla, no lo ve nadie. Quien lea `core_reminder` o `core_notification` para enseñar algo filtra con `whereRefVisible` o
  `membersWhoSee`.
- Las decisiones conservadoras de `0009` (apartado 3) están confirmadas; la sexta la
  sustituyó `0012`.
- Órdenes de la CLI pendientes: `user create`, `user set-admin`, `household` (de `user`
  existen `reset-password`, `disable-2fa` y `set-email`).
- Las migraciones de los módulos son mínimas (de una a tres tablas por módulo; Gastos
  tiene veintitrés y Listas, ocho, todas las de su especificación); el resto de tablas de cada especificación está pendiente.
- **Gastos** (`expenses`, API revisión 16, `setReceipt` 19, lectura en segundo plano 20, liquidaciones idempotentes 21 y aviso tras liquidar 22; `docs/cambios/2026-12-09-gastos-base.md`,
  `2026-12-10-gastos-liquidaciones.md`, `2026-12-10-liquidaciones-idempotentes.md`, `2026-12-10-gastos-editar-tras-liquidar.md`, `2026-12-10-gastos-ticket-ocr.md`,
  `2026-12-10-gastos-presupuestos-y-recurrentes.md` y `2026-12-10-gastos-csv-y-analitica.md`):
  existen en el servidor y en la web el alta, la edición y el borrado de gastos, el reparto
  (`EQUAL`, `CUSTOM`, `PERCENT`, `SHARES`, `EXCLUSIVE` e `ITEMIZED`, por líneas del ticket), el libro mayor de partida doble,
  los saldos con el plan de pagos, las liquidaciones (declarar, editar, confirmar, rechazar,
  cancelar y anular, con sus asientos, su actividad y sus avisos dentro de fogarr; el alta
  admite el `id` del cliente, que web y aplicación generan al abrir el formulario, y editar,
  confirmar y rechazar, la versión vista: 409 `SETTLEMENT_CONFLICT`; editar una pendiente
  vuelve a avisar al receptor, «Pago corregido»), las
  categorías, las etiquetas, los perfiles de reparto, el reparto predeterminado y los métodos
  de pago, los presupuestos por categoría y los gastos recurrentes (web: `/h/{id}/expenses`,
  `/new`, `/{expenseId}`, `/edit`, `/balances`, `/settlements`, `/settlements/{id}`,
  `/budgets`, `/recurring`, `/categories`, `/tags`, `/settings`; widgets «Saldo»,
  «Pagos por confirmar» y «Últimos gastos»).
  **Presupuestos y recurrentes**: un presupuesto es una regla por meses `[validFrom, validTo)`
  que solo se fija del mes en curso en adelante; una serie nace con su gasto (`recurrence`)
  y sus fechas se calculan siempre desde el ancla (`domain/recurring.ts`). Las ocurrencias
  las crea el trabajo `expenses.recurring.materialize` como SISTEMA (reclamación condicional
  sobre `nextRunDate` + índice único; 60 por serie y ejecución); el gasto figura a nombre de
  quien creó la serie. Si quien paga o participa ya no es miembro, la ocurrencia no se crea
  y la serie queda marcada (`failureCode`); `OWNER` y `ADMIN` reciben UN aviso por fallo, solo
  dentro de fogarr (`expenses.recurring.failed`, `push: false`; `failureNotifiedAt` evita repetirlo
  y hace avisar una vez a las series marcadas antes de que existiera). El cron real de pg-boss no se ha
  ejecutado en ninguna prueba: se prueba el manejador. Editar, pausar y reanudar una serie
  (`recurring-update.service.ts`, RF-GAS-52, API revisión 52; `docs/cambios/2026-12-24-gastos-comodidad.md`, con sus decisiones confirmadas) solo
  toca lo que aún no ha creado: `nextRunDate` no se mueve al editar, y todo el que escribe una serie bloquea
  antes a los miembros y sube `updatedAt` con `nextVersion`, que es su versión.
  Cada ocurrencia avisa a quien le afecta (`expense-notices.ts`, RF-GAS-60 CA6), desde las 09:00 con `deliverAfter` de `notify`.
  Los avisos de presupuesto (`budget-alerts.service.ts`, RF-GAS-50) repasan TODO el mes en curso en cada evento que cambie lo
  gastado: quien añada una vía que lo cambie sin uno de esos eventos la suma a `consumes`. `expenses_budget_alert` impide repetirlos.
  «Terminar y crear otra igual» (`recreate`, API revisión 26, RF-GAS-51 CA12, solo web:
  `/expenses/recurring/{id}/recreate`; `docs/cambios/2026-12-11-gastos-terminar-y-crear-otra.md`)
  termina la serie y crea otra SIN gasto inicial desde su próxima fecha pendiente, en una
  transacción que bloquea la serie; la aplicación no tiene pantalla de series.
  Las categorías de sistema las pone `fogarr seed` (`pnpm db:seed` en desarrollo y antes de
  `pnpm test:e2e`): sin ellas, un alta sin categoría responde `INVALID_CATEGORY`.
  **Ticket y OCR**: la foto del ticket (adjunto con rol `receipt`), el desglose editable y
  la lectura síncrona (`receipts.scan`) tras el puerto `ReceiptOcrProvider`
  (`modules/expenses/server/ocr/`: `gemini`, `openrouter`, `openai-compatible`; HTTP directo
  con `fetch` inyectable, SIN el SDK `@google/genai`, que no está instalado). Las claves
  son `Secret` (`@/core/config`): no se serializan ni se registran; de un fallo solo se
  registra proveedor, modelo, código, estado HTTP y 300 caracteres saneados del cuerpo del
  error. La respuesta del modelo es entrada no fiable (`domain/receipt-scan.ts`). Las
  pruebas NO llaman a ningún proveedor real ni hay proveedor «de prueba» en el servidor: se
  configura `openai-compatible` contra un servidor HTTP local (`expenses-receipts.int.test.ts`,
  `apps/web/e2e/support/fake-ocr-server.mjs`). NADIE ha probado un proveedor real. La
  respuesta original se purga a los 30 días (`expenses.receiptScans.purge`). Cinco fallos seguidos del primer proveedor avisan
  a `OWNER` y `ADMIN` (`receipt-scan-health.ts`).
  **Lectura en segundo plano** (`docs/cambios/2026-12-10-gastos-ocr-al-volver.md`, API
  revisión 20): `setReceipt` con `scanInBackground: true` (solo lo envía la cola de la
  aplicación con una foto sin leer hecha SIN conexión o cuyo envío tuvo que esperar) anota una fila en
  `expenses_receipt_scan_request` (única por gasto y foto) y emite
  `expenses.receiptScan.requested`, que consume el propio módulo
  (`receipt-scan-requests.service.ts`, trabajo `event.expenses.receiptScan.requested.expenses`):
  lee con `openStreamForJob` del núcleo, la misma cuota que `receipts.scan`, guarda la lectura
  y avisa con `notifyFrom` SOLO a quien hizo la foto. `expense.pendingReceiptReview` (solo
  para esa persona) lleva a la revisión (`/expenses/{id}/review` en web y aplicación);
  guardar con el `scanId` o `receipts.dismissReview` la cierran. Sin OCR, nada. Sus
  decisiones están confirmadas en la propuesta.
  **Editar tras liquidar** (`docs/cambios/2026-12-10-gastos-editar-tras-liquidar.md`): editar o
  borrar un gasto anota en la actividad `changes.balanceByMember` (aportación al saldo de cada
  miembro, antes y después, por id y en céntimos) y el detalle trae `affectsSettledBalance`,
  con el que web y aplicación avisan de que cambiará un saldo ya liquidado. El asiento se sigue
  REEMPLAZANDO: el libro de solo inserción con asientos de ajuste queda para otra propuesta.
  Sus decisiones están confirmadas en la propuesta. Faltan:
  en la aplicación el ticket en cola SIN gasto
  y la cámara propia (apartado «Aplicación») y la migración desde killbill. `SETTLING` lo respetan los servicios de Gastos (corta los gastos
  y deja saldar) y lo fija el `OWNER` desde los ajustes del hogar en la web. Las decisiones conservadoras
  (confirmadas el 2026-12-18, también adelantar al MVP RF-GAS-40, RF-GAS-04 CA5 y los tres avisos de pagos de RF-GAS-60) están en las cinco propuestas; cada una vive en un solo sitio (`domain/policy.ts`,
  `domain/settlements.ts` o la tabla de permisos del descriptor).
  Importación, exportación y analítica (apartado 3.8) existen en el servidor y en la web
  (`/expenses/import`, `/expenses/export`, `/expenses/analytics` y el widget «Resumen del
  mes»). El CSV del banco se analiza EN EL NAVEGADOR con un analizador propio y puro
  (`domain/bank-csv.ts`; `papaparse` y `recharts` siguen en el catálogo SIN instalar): el
  servidor solo recibe filas normalizadas y las revalida. Los gráficos son SVG a mano, sin
  `style`. La huella de importación no se ha contrastado con datos reales de killbill
  (RF-GAS-53 CA4). `expenses_import_tombstone` la escriben la migración (`MOVED`) y el borrado
  de un gasto importado (`DELETED`, RF-GAS-05 CA6; API revisión 25,
  `docs/cambios/2026-12-11-gastos-lapida-al-borrar.md`): la vista previa
  (`imports.preview`) marca esas filas «Borrado antes» y solo vuelven marcándolas a mano
  (`includeDeleted`); «pasar a compartido» escribe `MOVED`. La
  aplicación no importa CSV. El periodo y el miembro de la analítica van en la URL de la web.
  **Pagar un gasto concreto** (RF-GAS-79, API revisión 62, migración `expenses/0018`;
  `docs/cambios/2027-01-01-pago-de-un-gasto.md`): `expenses_settlement.expenseId` SOLO informa; ni el libro, ni el plan, ni
  `verify-ledger` lo miran. Lo pagado de cada parte lo calcula al leer `domain/expense-payments.ts`. Falta la aplicación.
  **Dinero entre personas** (RF-GAS-08, 19 y 42, API revisión 51, migración `expenses/0014`;
  `docs/cambios/2026-12-20-gastos-dinero-entre-personas.md`): *tutores*: lo que se carga a cada tutor vive en
  `expenses_split_charge`, por gasto, y quien escriba partes escribe sus cargos con la MISMA función
  (`server/guardians.service.ts`); la deuda que el menor ya tenía la asumen al nombrarlos con un asiento propio
  (`expenses_guardian_transfer`): calcularla al vuelo volvería a reclamar lo ya pagado. Cada
  traspaso guarda el gasto o el cobro del que sale y solo `transfersForChange` decide cuánto queda de él. *Pasar a compartido* (`share.service.ts`): `inBothHouseholds` de
  `@/core/households` es el ÚNICO sitio que abre una transacción sobre dos hogares; el rastro
  (`expenses_shared_expense`) hace que repetirlo diga dónde está el gasto. *Saldar cuentas*
  (`closing.service.ts`): consume `core.household.statusChanged` y propone los pagos del plan con
  `origin = 'CLOSING'`. Falta la aplicación. Sus decisiones están
  confirmadas (2026-12-24) en la propuesta.
  **Aviso de gasto nuevo** (RF-GAS-60 CA5, API revisión 61; `docs/cambios/2026-12-31-aviso-de-gasto-nuevo.md`):
  lo da `createExpense`; las series y la importación no pasan por ahí. Un tipo de aviso con fila propia en las preferencias se
  añade a `OWN_ROW_NOTICES` y a los textos `core.notificationPreferences.ownRows`.
  **Datos de la compra** (RF-GAS-01 CA8 y CA9, API revisión 60, migración `expenses/0017`;
  `docs/cambios/2026-12-26-gastos-datos-del-comercio.md`): comercio, dirección, NIF, número de ticket y hora, en
  `domain/purchase.ts`. Son textos no fiables: ni a la actividad, ni a los avisos, ni al registro. Una serie no los lleva. La
  aplicación ni los enseña ni los envía.
  **Invariantes en la base de datos** (`docs/cambios/2026-12-11-invariantes-contables-en-la-base-de-datos.md`,
  migración `expenses/0010`): disparadores diferidos rechazan AL COMMIT un gasto cuyas partes no
  suman su importe y un asiento que no suma cero o no tiene entradas; una prueba que escriba
  gastos o asientos a mano lo hace en una transacción (para simular un libro antiguo,
  `withTriggersDisabled`). No revisan las filas anteriores: `fogarr verify-ledger
  [--household <id>]` regenera el libro desde partes y liquidaciones, compara sin escribir y
  sale con 1 si hay diferencias. Sus decisiones están confirmadas en la propuesta.
- Row Level Security de PostgreSQL: **políticas escritas, sin exigirlas**
  (`docs/decisiones/0008-decisiones-de-alcance.md`; forma exacta en
  `docs/arquitectura/03-tenancy-y-seguridad.md`, apartado 4). Todas las tablas de hogar
  tienen su política (`<tabla>_household_isolation`; migraciones `0002_household_rls` de cada
  propietario) y `core/db/tenant.test.ts` falla si a una tabla `tenant` o `catalog` le falta.
  Ninguna tabla tiene `ENABLE ROW LEVEL SECURITY`: PostgreSQL las ignora. El servidor sigue
  con un único rol de base de datos y nadie fija `fogarr.household_id`.
- **Hoja de ruta y corte con killbill**, decididos el 2026-12-20
  (`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`; detalle en
  `docs/spec/00-vision-y-alcance.md` §8): las fases conservan su número y se ejecutan en el
  orden 0, 1, 2, 3, 4, 6a, 6b a 6d, 5 y 7. La 6a (núcleo para los módulos) va antes que
  cualquier módulo nuevo, y las tiendas (5), después de los módulos. killbill no se apaga en
  ninguna fase: es un hito propio, sin fecha, con condiciones mínimas (exportación por hogar
  y pruebas con Maestro, entre otras) y el visto bueno del mantenedor. La réplica de Listas ya no es una de ellas
  (2026-12-25). Ese día se hizo un ensayo de importación con datos reales, con todas las verificaciones correctas y
  repetible sin duplicar; faltaban algunas fotos de tickets que tampoco estaban en killbill.
- **Agenda de contactos y archivador** (`@/core/contacts`, `@/core/documents`, API revisión 32;
  `docs/cambios/2026-12-20-contactos-y-archivador.md`; migración `core/0016_contacts_documents`):
  en el servidor y la web (`/h/{id}/contacts`, `/contacts/{id}`, `/documents?open=<id>`, en «Más»;
  `<ContactPicker>`, `<DocumentList>`, `<AttachmentGallery entity attachmentRole>`). Un módulo enlaza un
  contacto con `<papel>ContactId` (FK compuesta `ON DELETE SET NULL`), lo valida con `assertContact`
  y declara `providers.contactUsage`; declara sus tipos de documento en `descriptor.documentKinds`
  y `EntityDef.readPermission`, y archiva o borra los documentos de su entidad con
  `archiveDocumentsFor`/`restoreDocumentsFor`/`removeDocumentsFor` en su transacción, cuando ya tiene
  bloqueadas TODAS sus filas y los costes (toma las series de recordatorios), también los de los
  registros que se van en cascada. `documents-subjects.int.test.ts` recorre las entidades
  `attachable` y falla si una no tiene su caso. Borrar un gasto borra sus documentos, y la web avisa
  antes de cuántos son (`documentCount`, API revisión 41); los huérfanos anteriores no se han
  tocado (`docs/cambios/2026-12-22-documentos-huerfanos-e-importes.md`, con decisiones por confirmar). Quién lee un
  documento lo decide SOLO `@/core/document-access` (`core.document.read` + acceso al módulo +
  `readPermission` de la entidad + `permission` del tipo); lo aplican adjuntos, recordatorios
  (`core.document.expiry`, 30 y 7 días antes), bandeja y actividad. Ni la actividad ni los eventos
  llevan nombres, teléfonos ni títulos. Lo usan Mantenimiento y Vehículos. Faltan: la aplicación (pantallas,
  componentes y PDF, RF-NUC-173). Sus decisiones
  conservadoras están confirmadas en la propuesta.
- **Mantenimiento** (`maintenance`, API revisiones 36 y 37, migraciones `maintenance/0003` y
  `0004`; `docs/cambios/2026-12-20-modulo-mantenimiento.md` y
  `2026-12-21-mantenimiento-incidencias-y-contratos.md`): en el servidor, la web y MCP existen
  viviendas y estancias, inventario, garantías, plantillas, tareas, intervenciones con coste,
  «Tareas del hogar», incidencias (con su cita y sus avisos), contratos y recibos, informe de
  costes e historial de un contacto. La fecha de una tarea la gobierna el módulo (`nextDueDate`,
  la prevista; `seriesDate`, la teórica, que posponer no mueve; `occurrenceSeq`) y cada
  ocurrencia es un recordatorio del núcleo SIN repetición; el turno es solo del núcleo.
  Completar es una transacción en este orden: UPDATE condicional de la tarea → intervención y
  coste → `reminders.complete` → `upsert` del siguiente; marcarlo desde el núcleo llega por
  `core.reminder.completed` (se ignora `origin: "MODULE"`). `maintenance.reminders.reconcile`
  (03:35) repara lo que falte. «Tareas del hogar» (`chore`, RF-MAN-61 a 65) NO tiene tabla: es
  una serie de recordatorios que se repite, y se marca con `core.reminders.*`. Los importes van
  a `null` sin `maintenance.intervention.readCosts`. Una incidencia se cierra con
  `issues.resolve`, que registra el trabajo y su coste en la misma transacción; un recibo es el
  origen de su coste y crea su gasto salvo que se pida que no (si el hogar no puede, se guarda
  sin él). Lo que declare `readPermission` en su
  `EntityDef` (contratos, incidencias) solo sale en recordatorios, agenda, avisos y actividad de quien
  tiene ese permiso (`unreadableEntities` de `@/core/document-access`). Faltan: «Deshacer» al
  completar (el núcleo no reabre recordatorios) y TODA la aplicación (los *hooks*
  existen; `tasks.complete` es `offline`). La respuesta de completar se guarda, así que no lleva
  el coste entero, y un trabajo hecho va a la agenda con `done: true` (fuera de «Próximamente»).
  Orden de bloqueo: tareas (`lockTasks`) → series del núcleo; varias propuestas aceptadas a la
  vez, `lockListTargets` antes. «Tareas del hogar» las crean, editan y quitan solo `OWNER` y `ADMIN`
  (`maintenance.chore.manage`); marcarlas, cualquiera que las vea. Sus decisiones están confirmadas
  (2026-12-21) en las dos propuestas.
- **Vehículos** (`vehicles`, API revisiones 39 y 40, migraciones `vehicles/0003` y
  `0004`; `docs/cambios/2026-12-20-modulo-vehiculos.md` y
  `2026-12-22-vehiculos-averias-multas-y-coste-total.md`): en el servidor, la web y MCP existen garaje, ficha,
  conductores, cuentakilómetros, repostajes con consumo, planes con plantillas, intervenciones,
  averías, ITV, seguros, impuesto, multas, otros costes, costes por categoría, coste total de propiedad,
  historial, papeles, CSV (solo exportar) y borrado definitivo. TODA escritura acaba en `refreshVehicle` (`server/refresh.ts`): recalcula los
  kilómetros actuales, la última vez de cada plan (`lastDone*`, derivada de sus intervenciones o de
  `baseline*`) y declara, completa o cancela los recordatorios del vehículo; `vehicles.reminders.sync`
  (04:30) lo repasa. Ningún cálculo resta lo que marca el cuentakilómetros: pasa por `odometerScale`
  (`domain/odometer-rules.ts`), que acumula los cambios de cuentakilómetros (lectura `REPLACEMENT`).
  Las lecturas de otros registros son derivadas (`setDerivedReading`) y se cambian en su origen. El
  consumo no se guarda y se calcula con TODOS los repostajes de esa energía, aunque se pagine. Orden de
  bloqueo: contactos → vehículo (`lockVehicle`) → registros. Un plan vencido no manda aviso propio: su
  recordatorio pasa a hoy o a mañana. Lo que cuesta
  cada registro se lee SOLO en `server/cost-entries.ts`: desglose, coste total y CSV salen de ahí. Un
  seguro cuenta en su fecha de pago (`paidOn`, la de su gasto), no en la de inicio; impuesto y multas,
  cuando se pagan. Las periodicidades de la ITV son las del Real Decreto 920/2017 (§3.13). Admite gastos
  imputados (`server/cost-targets.ts`): suman una vez, categoría `ALLOCATED`. El borrado
  (`removeVehicle`) recorre `CHILD_TABLES`: una tabla nueva con registros se añade ahí. La entidad
  `odometer` tiene el id del vehículo: solo es el destino del aviso de lectura antigua. Al borrarlo, sus
  gastos se conservan salvo `deleteExpenses: true`. Las decisiones de las dos propuestas están
  confirmadas (2026-12-22). Falta
  TODA la aplicación (los *hooks* existen; `issues.create` y `.addAttachment` son `offline`).
- **Mascotas** (`pets`, API revisiones 42 y 43, migraciones `pets/0003` y `0004`;
  `docs/cambios/2026-12-20-modulo-mascotas.md` y `2026-12-22-mascotas-seguros-y-suministros.md`): en el servidor, la web y MCP existen fichas, pesos, pautas,
  vacunas, desparasitaciones, medicación y tomas, visitas con coste, rutinas, «Hoy», próximos cuidados,
  ajustes, seguros, dieta, suministros con sus compras, servicios, gasto por mascota, borrado definitivo e
  imprimibles. Orden de bloqueo: contactos → mascota (`lockPet`) → rutina o suministro → registros → costes →
  propuesta y hogar → series → documentos. Marcar (`doses.service.ts`, `care-logs.service.ts`) es de INTENCIÓN: vale la primera marca, y el
  segundo recibe la fila del primero con `alreadyLogged`; antes de escribir se mira si alguien la cerró ya
  desde los recordatorios. Deshacer una toma antes de su
  hora la deja pendiente y vuelve a avisar; después, sin confirmar. Una rutina desmarcada conserva su fila con `undoneAt`, para que un evento
  atrasado no la devuelva: quien lea `pets_care_log` filtra por ella. Una toma sin confirmar NO tiene fila:
  es un recordatorio `UNCONFIRMED`. Los recordatorios los declaran SOLO `health-reminders.ts` y
  `care-reminders.ts` (claves en `reminder-keys.ts`); `pets.medication.sweep` (03:30) lo repasa todo. La
  próxima fecha de una pauta sale siempre de sus registros (`care-plan-refresh.ts`). Sin plantillas
  sanitarias (`templateSet = "none"`): nadie las ha revisado y no se inventan. Ni la actividad ni los
  eventos llevan medicamentos, diagnósticos ni productos. Cuándo se acaba un suministro lo dice
  `domain/supply-forecast.ts`; `pets.supply.forecast` (04:00) avisa y propone la compra, una vez por ciclo.
  Un servicio reservado lleva fecha futura y su coste, la del pago; se cancela con `cancelledOn`, sin borrarlo. Las altas
  de compra y servicio pasan por `createOnce` (`client-id.ts`): repetirlas no duplica.
  Todo coste pasa por `cost-link.ts`. Borrar un registro que admita documentos llama a `removeDocumentsOf`.
  Una hoja con `data-print-sheet` se imprime sola, sin la carcasa. Falta TODA la aplicación (los *hooks* existen;
  `medicationDoses.create` y `careLogs.create` son `offline`).
- **Servicios del núcleo decididos el 2026-12-20 y SIN implementar** (solo especificación, fase
  6a): ninguno; las propuestas a listas ya existen (apartado «Propuestas a listas»). Un
  módulo no crea sus propios contactos, documentos ni turnos:
  `pets_contact`, `pets_document`, `vehicles_document` y `maintenance_provider` desaparecen de
  la especificación (ninguna migración las creó: `0001_init.sql` solo las nombra en un
  comentario). También decididos y sin construir: el aviso de códigos
  fallidos del segundo factor (RF-NUC-15) y PDF en la aplicación (RF-NUC-173).
- Alcance decidido el 2026-12-08 (`docs/decisiones/0008-decisiones-de-alcance.md`): el
  servidor MCP (ya construido), «pasar a compartido» y «cerrar para liquidar» son **v1**, no MVP; los
  hogares efímeros con invitados (`EPHEMERAL`, `GUEST`, `FOGARR_EPHEMERAL_ENABLED`) están
  **aplazados sin fecha**: existen en el esquema y en el kernel como reservados y no se
  implementan. `0014` cambió lo demás: el servidor MCP pasa a la fase 6a y el corte
  con killbill ya no es el final de la fase 4.
- Web: el idioma se elige en `/login` y en `/account` (`User.locale` → `fogarr_locale` →
  navegador); `gl` y `en` están a medias y recurren a `es`, así que del navegador solo se
  adopta un idioma traducido por completo, y el idioma por defecto de la instancia no
  entra en la resolución (`meta` no lo expone). Si falla la carga de un
  fragmento de ruta tras una actualización, el enrutador recarga la página UNA vez por fragmento; un único bloque de JavaScript inicial de
  unos 740 kB (221 kB con gzip) sin trocear por biblioteca.
- **Navegación, panel y tema de la web** (`docs/cambios/2026-12-09-panel-y-navegacion-web.md`):
  existen la navegación generada (barra lateral desde 1024 px; por debajo, barra inferior
  con «Inicio», hasta 3 módulos y la hoja «Más»; los apartados de un módulo salen en la lateral solo con él abierto y en «Más» siempre, bajo su nombre), el panel con un límite de error por
  widget y el widget del núcleo «Actividad reciente», y el tema (sistema, claro u oscuro;
  `fogarr_theme` en el navegador, aplicado por `public/theme.js`). Faltan: las entradas
  `secondary` de las pantallas que aún no existen (se pintan solas cuando su ruta se añade a
  `SECONDARY_ROUTES`; hoy solo las de Gastos: saldos, presupuestos, recurrentes, categorías y ajustes; el historial de pagos se abre desde las pestañas de Gastos) y guardar el tema en la cuenta. Los
  widgets de los módulos siguen siendo marcadores, salvo «Saldo», «Pagos por confirmar», «Últimos gastos» y «Listas». El acceso por módulo (RF-NUC-36) es v1:
  hoy un módulo solo se oculta a un miembro por los permisos de su rol. La web **no** es
  instalable: se retiró `manifest.webmanifest` (RF-NUC-06).
- **Panel a gusto y acciones rápidas** (RF-NUC-59, 65 y 66, API revisión 54;
  `docs/cambios/2026-12-24-panel-acciones-rapidas-y-mcp.md`): las reglas son puras (`packages/core/src/kernel/personalization.ts`) y valen
  para los dos clientes. Lo guardado (`core_member.preferences`, claves `dashboard` y `bar`, siempre FUSIONANDO: ahí vive
  también `firstSteps`) puede nombrar widgets o módulos que hoy no se ven: no se enseñan ni se pierden (`mergeArrangement`), y
  lo que no nombra es nuevo y aparece. Una acción del botón «+» se declara en `descriptor.quickActions` y su destino web en
  `QUICK_ACTION_ROUTES`; sin destino no se pinta. Los ajustes de un módulo viven en SU página (`descriptor.settings.href`); el
  núcleo no tiene otra. Una pantalla con cambios sin guardar pregunta antes de salir con `<UnsavedChangesDialog when>` (hoy, solo
  personalizar); elegir una acción estando ya en su pantalla la atiende `useQuickActionRepeat`. Falta la aplicación (los
  *hooks* existen). Decisiones confirmadas (2026-12-24) en la propuesta.
- **Aplicación** (`apps/mobile`; `docs/cambios/2026-12-10-app-conexion-y-emparejamiento.md`):
  existen la dirección del servidor (HTTPS; `http://` solo local y con aviso), la
  comprobación de versiones con `meta` (`MIN_SERVER_REVISION` = 7) y la pantalla bloqueante,
  el emparejamiento por el navegador (PKCE S256 y `state`, vuelta `fogarr://pair` por
  `+native-intent`), por QR (`expo-camera`, con confirmación del servidor) y tecleando el
  código, la credencial en `expo-secure-store` con renovación serializada y reintento tras
  una respuesta perdida, la revocación (`DEVICE_REVOKED` borra lo local), «Desvincular este
  dispositivo», el selector de hogar, las pestañas de los módulos activos, un panel mínimo y
  «Abrir en la web». `pnpm --filter @fogarr/mobile test:int` prueba ese código contra el
  servidor compilado. Avisos push y bandeja (`core/push`, `core/notifications`): permiso una
  vez tras emparejar, registro y renovación del *token* (sin guardarlo), «Avisos en este
  dispositivo» en la cuenta (activar, desactivar, aviso de prueba), abrir un aviso tocado
  (pide la notificación real, la marca leída y abre su ruta) y bandeja con campana y
  contador; sin `EAS_PROJECT_ID` al compilar no hay *token* y los avisos no están
  disponibles. Cola de escrituras y adjuntos (`core/outbox`, `core/attachments`;
  `docs/cambios/2026-12-10-app-adjuntos-y-cola.md`): la base SQLite local la abre la
  conexión; cada escritura `offline` se guarda en `outbox` con su `Idempotency-Key` (256
  bits), se envía en orden por hogar al abrir, al recuperar la red, al volver a primer plano
  y al vencer la espera (5 s doblando hasta 15 min, sin límite); 409 de clave reutilizada y
  otros 4xx → `FAILED` visible (no bloquea las siguientes), 404 descarta, `DEVICE_REVOKED`
  vacía la cola y sus fotos. Contador «N cambios pendientes» y pantalla `/pending`
  (reintentar, descartar, enviar ahora). Fotos con `expo-image-picker` (cámara del sistema
  o galería), reducidas a 2560 px JPEG, copiadas a `pending-uploads/<serverId>/` y subidas
  con la tarea multipart de `expo-file-system` (progreso); `<AttachmentUploader>` y la
  imagen de perfil en la cuenta (`purpose: "core.profileImage"`). LISTAS NATIVAS (`modules/lists`; `docs/cambios/2026-12-10-app-listas.md`): índice,
  detalle por pasillos, archivadas y widget; las escrituras de elementos (añadir, marcar,
  desmarcar, editar, borrar) van SIEMPRE por la cola, también con conexión, y lo que se ve es
  la instantánea en caché con la cola aplicada encima (`data/pending-writes.ts`: una
  escritura `FAILED` deja de pintarse; `manifest.outbox.onSent` confirma en la caché). Lo de
  la lista exige conexión. Lectura sin conexión: caché de TanStack Query persistida en la
  tabla `query_cache` (7 días; `@/core/cache`) y precarga de hasta 30 listas activas desde el
  índice y el widget; NO hay réplica en la aplicación (RF-LIS-17; el servidor ya tiene `/sync`), así que una lista nunca
  precargada no se abre sin red. Sin gestos de deslizar, háptica ni `flash-list` (módulos
  nativos nuevos); reordenar, modo compra y sugerencias, tampoco. Las pantallas de Listas no
  se han abierto en ningún simulador (solo pruebas `jest-expo` y de integración). GASTOS NATIVOS
  (`modules/expenses`; `docs/cambios/2026-12-10-app-gastos.md`): inicio (mi saldo con lo pendiente al
  lado, `domain/balance-summary.ts` como el widget de la web, pagos por confirmar, resumen del mes, «Nuevo gasto», cronología de 30 en 30 con las altas en cola arriba
  y filtros como los de la web, `domain/expense-search.ts`; con filtros no se pintan las altas en cola;
  `docs/cambios/2026-12-11-app-gastos-filtros-y-resumen.md`), detalle,
  alta y edición con reparto (`EQUAL`, `CUSTOM`, `PERCENT`, `SHARES`, `EXCLUSIVE`; la lógica del
  formulario es `domain/expense-draft.ts`, la parte de cada uno sale de `previewSplit`; etiqueta
  nueva al vuelo, con conexión y directa, nunca por la cola), saldos
  y plan, declarar, «Me han pagado», confirmar, rechazar y cancelar, historial y detalle de un
  pago, los presupuestos de SOLO LECTURA con selector de mes (`/expenses/budgets`, enlazados
  desde el inicio; fijarlos, cambiarlos o quitarlos, en la web: «Cambiar en la web»;
  `docs/cambios/2026-12-10-app-gastos-presupuestos.md`) y los cuatro widgets. Faltan en el
  inicio los filtros de la cronología y el resumen del mes, que §6 marca `web + app`. El alta va SIEMPRE por la cola con su `id` de cliente
  (`data/pending-expenses.ts`; el saldo no suma lo pendiente); editar (`expectedUpdatedAt`),
  borrar y los pagos exigen conexión. El alta sin conexión necesita haber abierto Gastos con
  conexión (precarga miembros, perfiles, categorías, etiquetas y ajustes). TICKET
  (`docs/cambios/2026-12-10-app-gastos-ticket.md`; servidor con API revisión 19): foto en el alta y
  en el detalle (cámara del sistema o galería); con conexión y OCR se sube por la cola, se
  espera (`outbox.uploadNow`/`waitFor`) y se lee, con revisión del desglose, asignación de
  líneas y reparto `ITEMIZED` (también al editar); sin conexión, o sin leerla, la foto se
  encola DETRÁS del alta con el destino `expenses.receipt` (`manifest.outbox.purposes`,
  datos en `input.target`), que al subirla llama a `expenses.expenses.setReceipt`
  (`offline: true`, compara con `replacesAttachmentId`: 409 `RECEIPT_CONFLICT` si otro lo
  cambió; 404 → `FAILED` `RECEIPT_EXPENSE_MISSING`). La foto sin leer va con
  `scanInBackground` si se hizo SIN conexión o si su envío tuvo que esperar en la cola (marca
  local `waited`: fallo pasajero o detrás de otra escritura de su hogar; se decide al enviar,
  porque `expo-network` puede decir «conectado» con el servidor inalcanzable), y solo si el
  servidor tiene la revisión 20: el servidor la lee al
  llegar y avisa «Ticket listo para revisar»; el aviso y «Ticket leído: revisar» del detalle
  abren `/h/{id}/expenses/{expenseId}/review` (la edición con la lectura guardada, sin volver
  a leer; «Descartar» llama a `receipts.dismissReview`). Miniatura y pantalla completa con
  `<AuthorizedImage>` (credencial en la cabecera, caché por servidor en `attachment-images/`,
  borrada al desvincular). Sin pantalla de cámara propia, PDF ni ticket en cola sin gasto. Las pantallas de Gastos (ticket incluido) tampoco se han abierto en ningún simulador. Solo se ha probado en un
  simulador de iOS (conexión, emparejamiento por el navegador y con código, revocación,
  «Abrir en la web», bandeja y cola con la imagen de perfil); faltan: un emulador de Android,
  un móvil real, los avisos push reales, «editar» en «Pendientes», PDF,
  la pantalla «Abrir en la web» de `/expenses/recurring` (el aviso de una serie que falla abre hoy un gasto que no existe),
  `<AttachmentGallery>`, las pantallas de los módulos que no son Listas ni Gastos (son «Abrir en la web»),
  el idioma elegido por el usuario y los enlaces a la tienda y a la guía de actualización. Las
  decisiones de sus propuestas están confirmadas, salvo dos que siguen abiertas
  (`docs/spec/99-preguntas-abiertas.md`): cámara del sistema o propia, y si el widget de Listas de la aplicación
  se iguala al de la web.
- Trazabilidad: `pnpm spec:check` da 399 de 457, con los avisos en Telegram (RF-NUC-178), Verificar y cambiar el correo (RF-NUC-176 y 177), Listas para comprar mejor y organizar (RF-LIS-19 a 30), el correo y las preferencias de avisos (RF-NUC-49, 92 y 94), la cuenta y el ciclo de vida del hogar (RF-NUC-14, 17, 26, 28, 33, 141 y 172), con «Primeros pasos» y el código de instalación, «Imputar a» (RF-NUC-174), Mantenimiento, Vehículos (46 de 56, sus 23 MVP incluidos), Mascotas (62 de 73, sus 39 MVP incluidos), las propuestas a listas (RF-NUC-170 y 171, RF-LIS-36) y la agenda (RF-NUC-105 descartado) (135 del núcleo, con la actividad y la búsqueda, cuyos 59 requisitos MVP
  tienen ya alguna prueba; los 53 MVP de Gastos y los 18 MVP de Listas, migración desde
  killbill incluida, 2 v1 de Listas en la aplicación, RF-LIS-17 y 18, en parte, y 2 v1 de
  Gastos: RF-GAS-57 y, en parte, RF-GAS-75 en la aplicación, sin «Editar» en «Pendientes»).
  RF-NUC-125 y 127
  están cubiertos en parte; del servidor MCP (v1), RF-NUC-143 a 148, RF-GAS-58 y
  RF-LIS-31; y de la exportación de un hogar (v1), RF-NUC-134 y la parte de exportar de
  RF-GAS-61 y RF-LIS-34. El informe cuenta
  «tiene al menos una prueba»: la mayoría de esos requisitos están cubiertos solo en parte
  y sus pruebas lo dicen entre paréntesis en el título (`RF-NUC-24 (sin moneda): …`).
  Política de IA para contribuciones y formularios de incidencias: no existen; se añadirán
  cuando haya colaboradores externos.
- **Importador de killbill** (`fogarr import-killbill`; `docs/cambios/2026-12-10-importador-killbill.md`,
  `docs/decisiones/0013-importador-killbill.md`, guía `docs/ensayo-migracion-killbill.md`):
  control previo, plan, carga idempotente en una transacción, verificación V-1 a V-7,
  sellado e informe de núcleo, Gastos y Listas (`07` §8.7). Un gasto con líneas asignadas
  solo queda `ITEMIZED` si el reparto por líneas del dominio reproduce sus partes; si no,
  `CUSTOM` con `A-ITEMIZED-AS-CUSTOM` (`docs/cambios/2026-12-10-importador-itemized-e-ids.md`,
  tres decisiones confirmadas); el id del adjunto de un ticket es `kb_` + 40 hex
  (uno por fichero y hogar). La fase 6 copia los tickets tras el `COMMIT`
  (`docs/cambios/2026-12-11-importador-tickets.md`): `storeImportedImage` y
  `recordImportedAttachment` de `@/core/attachments` (la misma normalización que una subida,
  sin `HouseholdContext`), un enlace `receipt` por gasto (la serie comparte adjunto), el
  puntero `receiptAttachmentId` (la carga no lo toca al reimportar), `B-DISK-SPACE` y V-6;
  un error de disco o V-6 en rojo salen con código 4 y relanzar continúa. Los primeros
  tickets reales pasaron por ella en el ensayo del 2026-12-25. Reimportar respeta la contraseña cambiada en fogarr
  (`docs/cambios/2026-12-20-importador-respeta-contrasena.md`): en una fila `credential` de `core_account`,
  `updatedAt` significa «alguien cambió la contraseña»; quien escriba esa fila sin cambiarla no lo mueve.
  También lo cambiado en fogarr de miembros, perfil, hogar, categorías, etiquetas y listas, campo a campo (`fogarr-changes.ts`, con huellas en el
  estado `import.killbill`; qué manda en cada dato, `07` §8.3): un campo nuevo que una persona pueda cambiar en esas tablas y que
  escriba el importador se añade ahí. Lo borrado en fogarr no vuelve, tampoco cuentas, hogares ni un gasto pasado a compartido
  (`exclusions.ts`: `buildPlan` lo deja fuera; `docs/cambios/2026-12-24-importador-borrados-y-esquema.md`, decisiones
  confirmadas el 2026-12-24): de quien borró su cuenta solo se guarda el id. La visibilidad de una lista que ya existe NO se escribe nunca.
  De una serie recurrente, igual (`docs/cambios/2026-12-24-importador-respeta-series.md`): el importe va con
  sus partes y la regla con sus fechas (`import-killbill/series.ts`). Sus gastos los crea SOLO killbill hasta `--finalize`
  (`docs/cambios/2026-12-24-importador-solo-killbill-crea.md`, decisiones confirmadas el 2026-12-25; API revisión 55, `expenses/0016`): llevan `awaitsImport`, que todo lo que
  cree gastos de series o prometa fechas respeta. `--finalize` importa por última vez, las activa y sella.
  Versiones de killbill admitidas: `KNOWN_KILLBILL_MIGRATIONS`, y el SQL de cada una en `fixtures/killbill-migrations.sql`.
  Faltan: los avatares con imagen
  y `lists_item_history`. La imagen `<versión>-importer` la publica `server-release`. Su prueba de integración necesita `FOGARR_TEST_KILLBILL_MYSQL_URL` (MySQL 8.0;
  en local se salta con un aviso, en CI falla). Sus decisiones conservadoras están
  confirmadas (`0013`, apartado 2).
- Imagen Docker: 279 MB (arm64), ya con Better Auth, `sharp` (sus binarios nativos y
  libvips son 19 MB) y pg-boss (4 MB); objetivo 350 MB, límite 450 MB. Memoria en reposo:
  108 MiB (arm64, con la cola en marcha; 123 MiB tras procesar una imagen). En amd64
  (2026-12-20, WSL con Docker Desktop, `pnpm image:check` completo en verde): 301 MB, 136 MiB
  en reposo y 147 MiB tras procesar una imagen con `sharp`, ya con el SDK de MCP (antes de él,
  289 MB, 130 y 142 MiB). `image:check` mide sumando las
  capas: con el almacén de containerd, `.Size` de `docker image inspect` suma también las
  comprimidas (daba 384 MB). La imagen de otra arquitectura (arm64 en el CI) se desempaqueta
  antes con `docker create`: sin eso medía 0 MB; un tamaño nulo es un error. Detalle en
  `docs/arquitectura/01-stack.md`, apartado 6.
- La web NO lleva *service worker* ni funciona sin conexión, **por diseño** (`01-stack.md`,
  apartado 2): no es un pendiente.

## Git

Commits convencionales con el módulo como ámbito y descripción en español:
`feat(vehicles): añade lecturas de cuentakilómetros`. No se versionan `node_modules`,
`dist`, `android/`, `ios/` ni ficheros `.env`. `apps/server/src/core/db/schema.ts` es
generado pero SÍ se versiona. Las etiquetas
del servidor son `vX.Y.Z`; las de la aplicación, `mobile-vX.Y.Z`.
