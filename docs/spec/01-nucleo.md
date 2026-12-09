# 01 · Núcleo de la plataforma (`core`)

> Especificación de producto y técnica del núcleo de fogarr. Es normativa para el esqueleto y para las especificaciones de módulo en todo lo que no contradiga a `docs/arquitectura/` (que manda en caso de conflicto).
>
> Fuentes: `docs/arquitectura/01-stack.md`, `02-arquitectura-modular.md`, `03-tenancy-y-seguridad.md`, `04-convenciones.md` y `05-clientes-y-api.md` (todos en revisión 3: servidor Hono + web React/Vite + aplicación de Android e iOS) y `docs/decisiones/0003-servidor-hono-y-web-vite.md`; `docs/killbill/04-espacios-auth-permisos.md` y `docs/killbill/06-listas-mcp-ux-despliegue.md`.
>
> Marcas usadas: **[KB]** = existe hoy en killbill y se conserva o se porta; **[KB+]** = existe en killbill pero se corrige o se generaliza; **NUEVO** = no existe en killbill. **[AMPLÍA]** = necesita algo que `docs/arquitectura/` no recoge todavía (tabla, columna, variable o punto del contrato); todas las ampliaciones se resumen en el apartado 4.6 para que el equipo de arquitectura las acepte o las rechace.
>
> Nota de ubicación: las especificaciones viven en `docs/spec/` (`02-arquitectura-modular.md` §2 y §8); este documento es `docs/spec/01-nucleo.md`.
>
> Vocabulario de clientes (el de `05-clientes-y-api.md`): **servidor** = la instalación de fogarr de cada usuario (`apps/server`, Hono sobre Node: API + trabajador + MCP + CLI, sin interfaz; sirve además los ficheros estáticos de la web desde la misma imagen); **web** = la interfaz de navegador (`apps/web`: SPA React + Vite, sin renderizado en servidor), que lee y escribe solo por la API; **aplicación** = la aplicación nativa de Android e iOS (`apps/mobile`, un solo código); **dispositivo** = una instalación de la aplicación emparejada con un servidor y un usuario. Cuando un requisito no distingue, vale para la web y para la aplicación. Las rutas `@/core/...` son de `apps/server/src/core/` salvo que se diga otra cosa; lo propio de la web del núcleo vive en `apps/web/src/core/`.

## 1. Propósito y alcance

El núcleo es todo lo que fogarr necesita **antes y alrededor** de cualquier módulo de negocio: que alguien pueda instalar el servidor, crear su hogar, invitar a su familia, decidir qué módulos usa y encontrar en un solo sitio lo que cada módulo tiene que decirle hoy (qué vence, qué ha pasado, qué se debe). También es el dueño de los servicios que los módulos comparten para no reimplementarlos ni importarse entre sí. Desde la revisión 2 de la arquitectura es además el dueño de lo que une a los tres clientes (web, Android e iOS): la parte del núcleo del contrato de API, el emparejamiento y las credenciales de los dispositivos, la negociación de versiones entre aplicación y servidor, la sincronización y las carcasas de la web y de la aplicación.

### Entra

1. **Instalación y primer arranque**: asistente `/setup`, comprobaciones de estado de la instancia.
2. **Identidad**: usuarios, sesiones web, contraseña, 2FA, SSO opcional, claves de API y **dispositivos móviles emparejados** (credenciales de dispositivo).
3. **Hogares**: alta, tipos (`PERSONAL`, `HOME`, `GROUP`; `EPHEMERAL` aplazado sin fecha), ciclo de vida, ajustes, borrado.
4. **Miembros y roles**: miembros con y sin cuenta, roles, acceso por módulo, bajas, transferencia de propiedad.
5. **Invitaciones** por enlace. La entrada de invitados sin cuenta está aplazada sin fecha (prioridad «futuro»).
6. **Sistema de módulos**: registro, activación por hogar, ajustes de módulo.
7. **Carcasas de los clientes**: en la web, navegación, selector de hogar, panel de inicio agregado y ajustes; en la aplicación, además, conexión con el servidor, emparejamiento, bloqueo por incompatibilidad de versiones, cola de escrituras («Pendientes») y la pantalla «Abrir en la web».
8. **Servicios transversales**: adjuntos y documentos, recordatorios, notificaciones, calendario/agenda, registro de actividad, búsqueda global, costes («gasto asociado»), exportación, copias de seguridad, API para agentes y servidor MCP (este último en v1), y sincronización para el uso sin conexión de la aplicación.
9. **Administración de la instancia**.
10. **API como contrato**: la parte del núcleo del contrato `/api/v1` (`packages/core/src/contract/`), `GET /api/v1/meta`, compatibilidad entre versiones de aplicación y servidor, idempotencia.

### No entra

- Ninguna regla de negocio de Gastos, Listas, Mascotas, Vehículos o Mantenimiento (ni el reparto, ni el ledger, ni el OCR). El núcleo no sabe qué es un gasto ni un vehículo: solo maneja `EntityRef`.
- El significado contable de `SETTLING` (lo decide el módulo de Gastos; el núcleo solo guarda y transiciona el estado).
- La migración campo a campo desde killbill (pertenece a la especificación de Gastos y a `scripts/import-killbill/`); aquí solo se fija el mapeo de usuarios, espacios y pertenencias (apartado 8.4).
- Carga dinámica de módulos de terceros, multimoneda dentro de un hogar, Row Level Security como barrera activa, almacenamiento S3: fuera de v1 (decisiones de `docs/arquitectura/`). Las políticas RLS sí se escriben en las migraciones desde ya, sin exigirlas (`03-tenancy-y-seguridad.md` §4; `docs/decisiones/0008-decisiones-de-alcance.md`, punto 1).
- PWA, *service worker* y Web Push: descartados por la arquitectura (`01-stack.md` §2). La web requiere conexión y los avisos en el móvil llegan por la aplicación. Tampoco entran en v1: inicio de sesión con contraseña dentro de la aplicación, varios servidores por instalación, actualizaciones OTA, F-Droid y UnifiedPush, cifrado de extremo a extremo del contenido push, recordatorios locales programados en el dispositivo y widgets de la pantalla de inicio del sistema operativo.
- La compilación y la publicación de la aplicación en las tiendas (cuentas de desarrollador, EAS, fichas, instancia de demostración): `05-clientes-y-api.md` §5. Aquí solo se especifica lo que el núcleo debe ofrecer para ello.
- Infraestructura interna ya especificada en arquitectura y que aquí solo se usa: bus de eventos, trabajos pg-boss, tiempo real (SSE + `LISTEN/NOTIFY`), la cadena de guardas de `@/core/http` sobre el contrato oRPC, `tenantDb` y el almacenamiento local de la aplicación (SQLite: `kv`, `outbox`, `sync_state`, réplicas).

## 2. Personas y casos de uso

| Persona | Quién es | Qué necesita del núcleo |
|---|---|---|
| **Instaladora** (administradora de la instancia) | Quien despliega fogarr en su NAS o VPS. En el caso de partida, el propio autor | `docker compose up -d`, asistente de primer arranque, saber si falta algo (HTTPS, correo, OCR), copias automáticas, actualizar sin miedo, dar de alta o bloquear usuarios |
| **Propietaria del hogar** (`OWNER`) | Quien crea el hogar familiar | Invitar a la familia, elegir módulos, repartir roles, exportar o borrar el hogar |
| **Miembro adulto** (`MEMBER`/`ADMIN`) | Pareja, compañero de piso, familiar | Entrar desde el móvil con la aplicación (o desde la web), ver de un vistazo qué hay pendiente, recibir avisos, encontrar cualquier cosa |
| **Miembro limitado** (`LIMITED`) | Menor con móvil, persona cuidadora, canguro | Ver y marcar lo que le toca, sin tocar el dinero ni la configuración |
| **Miembro sin cuenta** | Niño pequeño, abuela sin móvil | No inicia sesión, pero figura en repartos, asignaciones y como dueño de cosas |
| **Invitado** (`GUEST`) — aplazado sin fecha | Amigo en un viaje, solo en hogares `EPHEMERAL` | Entrar con un enlace y un nombre, apuntar gastos, sin registrarse |
| **Agente** | Asistente de IA del usuario (MCP, en v1) o script propio (API REST) | Actuar en nombre del usuario con sus mismos permisos, con credenciales revocables |

Casos de uso principales:

- **CU-1 Instalar y arrancar**: la instaladora levanta los contenedores, abre la URL, crea su cuenta y su hogar, activa módulos e invita a su pareja en menos de 5 minutos.
- **CU-2 Unirse a un hogar**: la pareja abre el enlace en el móvil, crea su cuenta en la web del servidor y acepta unirse; después instala la aplicación desde la tienda, la empareja escaneando el QR de `/account/devices` (o escribiendo la dirección del servidor) y activa las notificaciones.
- **CU-3 Familia de cinco**: la propietaria añade a dos hijos pequeños como miembros sin cuenta (aparecen en repartos y asignaciones) y a la hija de 15 años con cuenta `LIMITED` (ve las listas y sus tareas, no ve Gastos).
- **CU-4 «¿Qué toca hoy?»**: un miembro abre fogarr y el panel le enseña el saldo del hogar, la lista de la compra abierta, la vacuna de la perra que vence el viernes y la ITV del mes que viene; el viernes por la mañana recibe un aviso en el móvil.
- **CU-5 Viaje con amigos** (aplazado sin fecha, con los hogares efímeros): se crea un hogar `EPHEMERAL` con solo Gastos, los amigos entran como invitados con un enlace, se liquida y se archiva.
- **CU-6 Cambiar de contexto**: un usuario alterna entre «Personal», «Casa» y «Casa de mis padres» con el selector de hogar.
- **CU-7 Guardar y encontrar documentos**: se fotografía la póliza del seguro del coche, queda adjunta al vehículo con fecha de caducidad y recordatorio, y se encuentra desde la búsqueda global escribiendo «póliza».
- **CU-8 Agente** (v1, con el servidor MCP): el usuario genera una clave de API, la pega en su cliente MCP y le pide «añade leche a la lista y dime qué recordatorios vencen esta semana».
- **CU-9 Salir de la plataforma**: la propietaria exporta el hogar completo a un ZIP legible.
- **CU-10 Desastre**: se rompe el disco; la instaladora restaura la copia de la noche anterior siguiendo la guía.
- **CU-11 Emparejar el móvil**: un miembro instala la aplicación de la tienda, escribe la dirección de su servidor (o escanea el QR que le muestra la web), inicia sesión en el navegador del sistema con su contraseña y su 2FA y confirma «Vincular "Pixel 9 de Ana"»; la contraseña nunca pasa por la aplicación.
- **CU-12 Móvil perdido**: desde la web, en `/account/devices`, el usuario revoca el dispositivo; la aplicación de ese móvil pierde el acceso en su siguiente petición y borra sus datos locales.
- **CU-13 Sin cobertura**: en el garaje, un miembro marca como hecho el recordatorio «Revisar presión de neumáticos» y fotografía una factura; al recuperar la conexión, la aplicación envía ambas cosas sin duplicarlas.

## 3. Requisitos funcionales

Prioridades: **MVP** = imprescindible para sustituir a killbill y usar el primer módulo; **v1** = primera versión pública completa; **futuro** = fuera de v1, se deja preparado. Las prioridades se refieren al servidor y a la web, que son las que alcanzan la paridad con killbill (fases 1 y 2 de `05-clientes-y-api.md` §8.1); killbill se apaga más tarde, al final de la fase 4, cuando la aplicación tiene Listas y Gastos (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 6). Lo que es propio de la aplicación (marcado «aplicación») se entrega con su carcasa (fase 3), aunque la parte de servidor que necesita (contrato, `meta`, dispositivos y emparejamiento) pertenece al MVP (fase 1).

**Corte del MVP (coherente con `00-vision-y-alcance.md` §7.1 y con la fase 1 de `05-clientes-y-api.md` §8.1).** Recordatorios (§3.9), agenda y calendario (§3.11), costes (§3.14) y los canales push y correo de las notificaciones (§3.10) son **v1**: killbill no los tiene y ningún requisito MVP de Gastos o de Listas los usa. Se construyen cuando un módulo los estrena (push con la carcasa de la aplicación, fase 3; recordatorios, calendario y costes con la fase 6). Sus tablas pueden migrarse antes, pero ni sus servicios ni sus pantallas son condición para apagar killbill. 

**Decisiones de alcance de `0008` (2026-12-08).** (a) **El servidor MCP baja a v1**: RF-NUC-143, RF-NUC-144, RF-NUC-145 y RF-NUC-147 pasan de MVP a v1 (§3.16). Las claves de API (RF-NUC-140) siguen en el MVP porque también autentican la API REST; lo que sus criterios dicen de MCP (el fragmento de configuración, `/api/mcp`) se entrega con el servidor MCP. Donde un requisito MVP nombra las herramientas MCP de un módulo (RF-NUC-57, RF-NUC-58), esa parte se aplica cuando existan. (b) **Los hogares efímeros con invitados quedan aplazados sin fecha**: RF-NUC-27 y RF-NUC-50 a RF-NUC-53 pasan de v1 a «futuro», y RF-NUC-29 ya lo era. Hasta que se retomen, ningún hogar `EPHEMERAL` ni miembro `GUEST` se crea por ninguna vía, `FOGARR_EPHEMERAL_ENABLED` no tiene efecto y `meta.features.ephemeral` vale siempre `false`; el tipo, el rol y las columnas correspondientes (`expiresAt`, `isGuest`, `guestTokenHash`, la clase de invitación `GUEST`) siguen reservados en el modelo. Todo lo que un requisito MVP o v1 de este documento diga de `EPHEMERAL`, de `GUEST` o de los invitados (RF-NUC-21, RF-NUC-24, RF-NUC-34, RF-NUC-38, RF-NUC-45, RF-NUC-60, la matriz de permisos del apartado 7 y las rutas `invites.claim` con enlace `GUEST`, `me.upgradeGuest` y `members.regenerateGuestLink`) queda en suspenso con ellos. Los espacios efímeros de killbill se migran como hogares `GROUP` archivados (§8.2).

Salvo indicación contraria, un requisito vale para la web y para la aplicación; el apartado 6 marca cada pantalla como `web + app`, `solo web` o `solo app`.

### 3.1 Instalación y primer arranque

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-01 | **Arranque validado** [KB+]. El proceso valida las variables de entorno al iniciar y no arranca si falta algo obligatorio o es inseguro | MVP | Con `FOGARR_SECRET` ausente, de menos de 32 bytes o igual al valor de `.env.example`, el contenedor termina con código ≠ 0 y un mensaje en español que nombra la variable. Con el `.env` mínimo (`FOGARR_URL`, `FOGARR_SECRET`, `POSTGRES_PASSWORD`) arranca y `GET /api/health` devuelve 200 `{ status: "ok", version, db: "ok" }` |
| RF-NUC-02 | **Asistente `/setup`** [KB+]. Si no existe ningún usuario, toda ruta de la web redirige a `/setup` (lo decide la SPA en el cliente a partir de `GET /api/v1/setup`; el servidor entrega la misma carcasa estática a cualquier ruta). El asistente crea, en una única transacción, el usuario administrador de la instancia, su hogar `PERSONAL` y su primer hogar `HOME`, e inicia sesión | MVP | (a) Pasos: 1) cuenta (nombre, correo, contraseña ≥ 10); 2) hogar (nombre, zona horaria detectada del navegador, moneda, idioma); 3) módulos a activar (por defecto los de `defaultEnabled.HOME`); 4) resumen. (b) Al terminar, el usuario está dentro de `/h/{id}` con sesión abierta (killbill redirigía a `/login`). (c) Dos envíos simultáneos crean un solo administrador: el segundo recibe 409 `SETUP_ALREADY_DONE` (bloqueo consultivo de PostgreSQL). (d) Con un usuario ya creado, `POST /api/v1/setup` devuelve 404 y la página `/setup` muestra «no encontrado». (e) `GET /api/v1/setup` solo devuelve `{ required: boolean }`, nunca el número de usuarios. (f) El asistente solo existe en la web (`solo web`); hasta que no hay un usuario no se puede emparejar ningún dispositivo. (g) El resumen final explica cómo instalar la aplicación (App Store, Google Play o APK) y emparejarla desde `/account/devices`, y avisa de la única llamada saliente activa por defecto: el servicio push de Expo, con contenido genérico y desactivable con `FOGARR_PUSH=off` |
| RF-NUC-03 | **Código de instalación** NUEVO [AMPLÍA]. Para instancias expuestas a Internet antes de completar el asistente: si `FOGARR_SETUP_TOKEN` está definida, `/setup` exige ese valor | v1 | Sin el código correcto, 403 `SETUP_TOKEN_REQUIRED`; el intento cuenta para el límite de peticiones. Sin la variable, el asistente funciona como en RF-NUC-02 |
| RF-NUC-04 | **Bienvenida tras el alta** NUEVO. Tras el asistente y tras unirse a un hogar por invitación se muestra una lista de primeros pasos descartable: invitar miembros, instalar y emparejar la aplicación en el móvil, activar notificaciones | v1 | Cada paso se marca solo al completarse; la tarjeta desaparece al completarlos o al descartarla y no vuelve a aparecer para ese usuario y hogar. El paso «Instalar la aplicación» enlaza a las tiendas y al APK y abre `/account/devices` → «Añadir dispositivo» (QR); se marca cuando el usuario tiene al menos un dispositivo emparejado. El paso de notificaciones se completa en la aplicación (permiso del sistema) y se marca cuando algún dispositivo del usuario tiene *token* push; la web explica que los avisos push llegan solo por la aplicación. Con `FOGARR_DEVICE_PAIRING=off` ambos pasos se omiten |
| RF-NUC-05 | **Estado del sistema** NUEVO. `/admin/status` muestra qué capacidades opcionales están configuradas | v1 | Lista con estado correcto/aviso para: HTTPS (`FOGARR_URL`), correo (SMTP), emparejamiento de dispositivos (`FOGARR_DEVICE_PAIRING`), notificaciones push (`FOGARR_PUSH` y `FOGARR_PUSH_CONTENT`, con la explicación de qué transita por Expo, Google y Apple en cada modo), OCR (proveedor), copia programada (última ejecución y resultado), versión instalada y revisión de la API (`API_REVISION`), espacio usado en `/data`. Nunca muestra valores de secretos |
| RF-NUC-06 | **Clientes: web adaptable y aplicación nativa** [KB+] (sustituye al requisito «PWA instalable» de la revisión 1; se conserva el identificador) | MVP | (a) La web es adaptable y usable desde el navegador del móvil, pero **no** lleva manifiesto de instalación, *service worker* ni Web Push, y requiere conexión; `/` redirige al último hogar, no a una página comercial. (b) `GET /api/v1/meta` (pública) identifica el servidor ante la aplicación (RF-NUC-151). (c) La aplicación de Android e iOS es única, la publica el proyecto (App Store, Google Play y APK en GitHub Releases) y cada usuario la apunta a su servidor; el núcleo aporta su carcasa (apartado 6), que arranca sin depender de ningún módulo. (d) Sin conexión, la aplicación muestra lo último consultado con la marca «Sin conexión · actualizado hace …» (RF-NUC-163); la web no ofrece nada sin conexión |

### 3.2 Usuarios, sesión y cuenta

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-10 | **Registro según política** [KB+]. `FOGARR_REGISTRATION` = `invite` (por defecto) \| `open` \| `closed` | MVP | `invite`: solo se puede crear cuenta al canjear una invitación `MEMBER` válida de un hogar, o si la crea el administrador (RF-NUC-18). `open`: además existe `/register` libre. `closed`: solo el administrador crea cuentas; las invitaciones solo las canjean usuarios ya existentes (la pantalla lo explica). En los tres casos, crear una cuenta crea su hogar `PERSONAL` y su `Member` `OWNER` en la misma transacción. El correo se normaliza a minúsculas y sin espacios en todos los puntos de entrada. El alta es `registration.register` (`POST /api/v1/register`): con `invite` exige el token de una invitación `MEMBER` válida (sin él, o con uno que no sirva por cualquier motivo, 403 `INVITE_REQUIRED`, siempre el mismo); con `closed` responde 403 `REGISTRATION_CLOSED`. La contraseña sigue las reglas del asistente (10 a 128 caracteres). La cuenta nunca nace administradora. La respuesta es la misma (202) exista o no el correo, y no abre sesión: la web inicia sesión después; si el correo ya existía, la cuenta existente no cambia. Con token de invitación (también con `open`), el registro crea la cuenta **y la une al hogar que invita en la misma transacción**, con las garantías del canje (RF-NUC-48): hogar bloqueado, enlace revalidado dentro, tope de miembros, uso consumido con la actualización condicional y rol exacto; un enlace de un uso crea como mucho una cuenta, y dos registros simultáneos con el último uso dejan una sola cuenta y un solo miembro. Si el enlace no sirve (403 `INVITE_REQUIRED`) o el hogar está lleno (409 `HOUSEHOLD_FULL`) no se crea nada. El enlace y el tope se comprueban antes de mirar el correo: con un correo que ya existe no se crea nada ni se consume ningún uso, y la respuesta es la de un alta. Quien ya tiene cuenta se une iniciando sesión y canjeando. Con `open` y sin token se crea solo la cuenta. Límite: 10 intentos de registro por IP en 10 minutos |
| RF-NUC-11 | **Inicio y cierre de sesión** [KB+]. Correo y contraseña; sesiones en base de datos, 30 días deslizantes | MVP | Es el inicio de sesión de la **web**; la aplicación no tiene pantalla de usuario y contraseña: se empareja (RF-NUC-153 y RF-NUC-154). Credenciales incorrectas, usuario inexistente o usuario sin contraseña devuelven el mismo error genérico. Cerrar sesión borra la fila de `core_session`: la cookie copiada deja de valer en la siguiente petición. Límite: 10 intentos por IP en 5 minutos (429) |
| RF-NUC-12 | **Perfil** [KB+]. Nombre, avatar (emoji o imagen), idioma (`es`, `gl`, `en`) | MVP | Cambiar el idioma cambia la interfaz sin recargar la página (la web descarga los mensajes del idioma nuevo) y el idioma de las notificaciones. En la web el idioma se resuelve en el cliente como `User.locale` → `localStorage` `fogarr_locale` (lo elegido antes de iniciar sesión) → `navigator.languages` → idioma por defecto de la instancia (`meta`); en la aplicación, como `User.locale` → idioma del dispositivo → `es`. Los dos clientes envían el idioma resuelto en `Accept-Language`; el servidor no lee ninguna cookie de idioma (`04-convenciones.md` §6). El nombre de usuario es el valor inicial del `displayName` al unirse a un hogar; cambiarlo después no renombra miembros existentes salvo que el usuario marque «aplicar a mis hogares», que renombra sus miembros activos de los hogares no archivados (un hogar `ARCHIVED` no admite escrituras, RF-NUC-25). El avatar es un único emoji (`image`) o una imagen (`imageAttachmentId`): un adjunto de imagen que el propio usuario ha subido a su hogar personal, enlazado a la `EntityRef` `core`/`user` con `role` `avatar`; al cambiarla o quitarla, la anterior se borra; el correo, la administración de la instancia y la desactivación no se cambian desde el perfil (`me.update` descarta cualquier otro campo). La web tiene además un selector de idioma en `/login`, que guarda `fogarr_locale` |
| RF-NUC-13 | **Cambiar y restablecer la contraseña** NUEVO | MVP | Solo en la web. Cambiar (`me.changePassword`) exige sesión web y la contraseña actual (403 `PASSWORD_INCORRECT` si no lo es; 5 intentos por usuario en 15 minutos, acierten o no), cierra el resto de sesiones en la misma transacción —la que hace el cambio sigue abierta—, anula los enlaces de restablecimiento pendientes de la cuenta y ofrece «Desvincular también todos los dispositivos» (marcado por defecto): con la casilla marcada —o si la petición no dice nada (`revokeDevices` omitido)— todos los dispositivos del usuario quedan revocados (`PASSWORD_CHANGED`) en la misma transacción; desmarcada, siguen funcionando. La respuesta dice cuántos se han desvinculado (`revokedDevices`). La contraseña nueva sigue las reglas del asistente (10 a 128 caracteres). Restablecer: con SMTP, enlace de un solo uso por correo (caduca en 1 h); sin SMTP, el administrador genera el enlace en `/admin/users` o con `fogarr user reset-password <correo>`. El enlace es `/reset-password#token=…`: el token (256 bits) va en el fragmento, que el navegador no envía al servidor, y la base de datos solo guarda su sha256 (`core_verification`); caduca en 1 h, sirve una sola vez y un enlace nuevo anula los anteriores de la misma cuenta. Canjearlo (`passwordReset.complete`) fija la contraseña, cierra **todas** las sesiones de la cuenta, **desvincula todos sus dispositivos** (`PASSWORD_RESET`) y no abre ninguna; no reactiva una cuenta desactivada; un enlace que no sirve, por el motivo que sea, responde siempre 403 `RESET_LINK_INVALID`; límite: 10 canjes por IP en 10 minutos. La orden de la CLI no pide ni muestra ninguna contraseña. La respuesta de «he olvidado la contraseña» es idéntica exista o no el correo (sin SMTP no existe esa petición: la página `/reset-password` sin enlace solo explica cómo pedirlo) |
| RF-NUC-14 | **Sesiones activas** NUEVO | v1 | `/account/security` lista las sesiones (dispositivo, última actividad, actual) y permite revocar una o todas las demás; la sesión revocada recibe 401 en su siguiente petición. Son las sesiones **web**; los dispositivos emparejados se gestionan aparte, en `/account/devices` (RF-NUC-156) |
| RF-NUC-15 | **2FA TOTP** NUEVO | v1 | Activar exige confirmar un código; se entregan códigos de recuperación de un solo uso; con 2FA activo, el inicio de sesión pide el código tras la contraseña. El administrador puede desactivar el 2FA de un usuario que lo ha perdido |
| RF-NUC-16 | **SSO por OIDC** NUEVO | v1 | Con `FOGARR_OIDC_*` definidas aparece «Entrar con SSO». Con `FOGARR_OIDC_AUTO_REGISTER=false`, un usuario OIDC sin cuenta previa (por correo verificado) es rechazado con mensaje claro |
| RF-NUC-17 | **Borrar mi cuenta** NUEVO | v1 | Se bloquea con 409 `SOLE_OWNER` si el usuario es el único `OWNER` de un hogar con más miembros activos (debe transferir antes). Al confirmar (contraseña): se borra su hogar `PERSONAL` con todos sus datos, sus `Member` en otros hogares quedan con `userId = NULL`, `status = LEFT` y nombre conservado o sustituido por «Antiguo miembro» según elija; se borran sesiones y claves de API y se revocan sus dispositivos emparejados (`USER_DELETED`), con sus *tokens* push. Se hace en la web; la aplicación enlaza a esta pantalla («Eliminar mi cuenta», exigencia de las tiendas). Los saldos de los hogares no cambian |
| RF-NUC-18 | **Administración de usuarios** NUEVO (killbill solo gestionaba códigos de registro) | v1 | En `/admin/users` el administrador de la instancia puede: listar usuarios (nombre, correo, alta, último acceso, n.º de hogares), crear un usuario (se genera enlace de un solo uso para fijar contraseña), desactivar/reactivar (un usuario desactivado no puede iniciar sesión y se revocan sus sesiones y sus dispositivos), conceder o retirar administración de instancia (siempre queda al menos un administrador activo), generar enlace de restablecimiento, ver y revocar los dispositivos emparejados de cualquier usuario. No puede ver datos de hogares ajenos. Pantalla `solo web` |

### 3.3 Hogares

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-20 | **Hogar personal automático** [KB+] (sustituye al modo individual virtual). Cada usuario no invitado tiene un hogar `PERSONAL` de un solo miembro | MVP | Se crea con la cuenta; aparece como «Personal» en el selector; no admite invitaciones ni miembros sin cuenta (409 `POLICY_NOT_ALLOWED`); solo admite los módulos `expenses` y `lists`; no se puede archivar ni borrar por separado; siempre `ACTIVE` |
| RF-NUC-21 | **Crear hogar** [KB+]. Tipos creables: `HOME`, `GROUP` y, con `FOGARR_EPHEMERAL_ENABLED=true`, `EPHEMERAL` | MVP (el tipo `EPHEMERAL`: futuro, `0008`) | El creador queda como `OWNER`/`ACTIVE` en la misma transacción; se insertan las filas de `core_household_module` según `defaultEnabled[type]`; se emite `core.household.created`. Campos: nombre (obligatorio, 1–60), tipo, zona horaria, moneda, idioma (valores por defecto de la instancia) y `expiresAt` solo en `EPHEMERAL` (debe estar en el futuro). Con la bandera apagada, crear `EPHEMERAL` devuelve 403 `FEATURE_DISABLED` (en killbill la bandera no lo impedía). Un usuario puede crear y pertenecer a varios hogares |
| RF-NUC-22 | **Quién puede crear hogares** NUEVO [AMPLÍA]. Ajuste de instancia `householdCreation` = `anyUser` (por defecto) \| `adminOnly` | v1 | Con `adminOnly`, `POST /api/v1/households` devuelve 403 a quien no sea administrador de la instancia y el botón no se muestra |
| RF-NUC-23 | **Selector de hogar** [KB+]. El hogar activo viaja en la URL (`/h/{householdId}/...`), no en una cookie | MVP | La hoja del selector lista: «Personal», hogares activos (nombre, tipo, n.º de miembros), sección «Archivados» atenuada, «Crear hogar» y «Tengo una invitación» (pegar enlace → navega a `/i/{token}`). `/` redirige (en el cliente, con los hogares que devuelve `me.get`) al último hogar, guardado como preferencia local del navegador (`localStorage` `fogarr_last_household`), si el usuario sigue siendo miembro activo; si no, al hogar `HOME` más antiguo; si no tiene, a «Personal». Manipular esa preferencia no da acceso a nada: el servidor no la lee. En la aplicación el último hogar es también una preferencia local con la misma regla de respaldo, y el selector es la pantalla `/households`. Para invitados el selector está bloqueado |
| RF-NUC-24 | **Editar ajustes del hogar** [KB+] | MVP | `ADMIN` puede cambiar nombre, zona horaria, idioma, icono/emoji y, en `EPHEMERAL`, `expiresAt` (killbill no lo permitía). La **moneda** solo se puede cambiar mientras ningún módulo tenga importes registrados (409 `CURRENCY_LOCKED`; el núcleo pregunta a cada módulo mediante el exportador, véase 5.6). En un hogar `ARCHIVED` solo se puede cambiar el estado |
| RF-NUC-25 | **Ciclo de vida** [KB+]. `ACTIVE → SETTLING → ARCHIVED`, reabrible | MVP | Transiciones válidas: `ACTIVE→SETTLING`, `ACTIVE→ARCHIVED`, `SETTLING→ACTIVE`, `SETTLING→ARCHIVED`, `ARCHIVED→ACTIVE` (esta última es NUEVA: en el código de killbill `ARCHIVED` era terminal). Cualquier otra, o la identidad, devuelve 409 `INVALID_TRANSITION`. Requiere `core.household.archive` (`OWNER`). Al archivar se sella `archivedAt`; al reabrir se anula. En `ARCHIVED` toda escritura de cualquier módulo y del núcleo (salvo cambiar el estado, salir del hogar, exportar, borrar y revocar invitaciones, RF-NUC-46) devuelve 409 `HOUSEHOLD_NOT_WRITABLE`. En `SETTLING` el núcleo y los módulos distintos de Gastos siguen siendo escribibles; qué bloquea Gastos lo define su especificación. Se emite `core.household.statusChanged`. Al archivar se pausan los recordatorios (no notifican) y se revocan las sesiones de invitado. El 409 es para quien tendría el permiso con el hogar activo; a quien no le alcanza el rol se le responde 403, como siempre. Mientras no exista «cerrar para liquidar» (v1, `0008`), `households.setStatus` solo admite `ACTIVE` y `ARCHIVED` |
| RF-NUC-26 | **Cambio de tipo** [KB+]. Único cambio permitido: `GROUP → HOME` | v1 | Requiere `OWNER`. Tras el cambio quedan disponibles (no activados) los módulos exclusivos de `HOME`. Cualquier otro cambio devuelve 409 `INVALID_TYPE_CHANGE`. (En killbill el cambio era `COUPLE → GROUP`; desaparece con el tope de 2) |
| RF-NUC-27 | **Caducidad de efímeros** NUEVO (en killbill `expiresAt` era solo orientativo y no había planificador). Trabajo diario `core.households.expire` | futuro (antes v1; aplazado por `0008`, punto 4) | Al llegar `expiresAt`, los `OWNER`/`ADMIN` reciben la notificación «El viaje ha terminado: ¿liquidar y archivar?» una sola vez; el hogar **no** se archiva solo. Las sesiones de invitado no se renuevan más allá de `expiresAt` |
| RF-NUC-28 | **Borrar hogar** NUEVO | v1 | Solo `OWNER`, solo tipos distintos de `PERSONAL`. Exige escribir el nombre del hogar y ofrece antes la exportación. Borra en cascada todas las filas del hogar y encola el borrado de su carpeta de adjuntos y de sus exportaciones. Tras el borrado, cualquier URL del hogar devuelve 404. Se registra en el log de la instancia (no hay actividad de hogar que conservar) |
| RF-NUC-29 | **Purga de archivados** [KB+]. Ajuste de instancia opcional «borrar hogares efímeros archivados hace más de N días» | futuro | Desactivado por defecto. Nunca afecta a `HOME`, `GROUP` ni `PERSONAL` |

### 3.4 Miembros y roles

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-30 | **Lista de miembros** [KB+] | MVP | `/h/{id}/settings/members` muestra miembros activos (nombre, avatar, color, rol, «sin cuenta» si procede) y, plegados, los antiguos (`LEFT`/`REMOVED`). El orden es estable: `joinedAt` ascendente y, a igualdad, `id` ascendente; `getMembers()` devuelve siempre ese orden. Nunca se devuelven correo, hash ni filas `User` completas de otros miembros (el correo de un miembro solo lo ven `ADMIN`+) |
| RF-NUC-31 | **Tope de miembros** [KB+]. `PERSONAL` 1; el resto `FOGARR_MAX_MEMBERS` (por defecto 20). Desaparece el tope de 2 de las parejas | MVP | El recuento de miembros `ACTIVE` (con y sin cuenta) se comprueba dentro de la transacción de alta con bloqueo de la fila del hogar (`SELECT … FOR UPDATE`): dos altas simultáneas en el último hueco dejan entrar a una y la otra recibe 409 `HOUSEHOLD_FULL` |
| RF-NUC-32 | **Miembros sin cuenta** NUEVO. `ADMIN` puede crear miembros gestionados (`userId = NULL`): niños, mayores, personas sin móvil | MVP | Campos: nombre, avatar, color, rol (`MEMBER` o `LIMITED`; nunca `OWNER`/`ADMIN`). Aparecen en `getMembers()` con `hasAccount: false` y los módulos pueden usarlos como pagador, parte de un reparto, asignado o titular. No reciben notificaciones ni cuentan como destinatarios. No permitido en `PERSONAL` |
| RF-NUC-33 | **Vincular una cuenta a un miembro sin cuenta** NUEVO | v1 | Una invitación con `claimMemberId` hace que quien la canjee ocupe ese `Member` (se fija `userId`) en lugar de crear uno nuevo: conserva su `id`, `joinedAt`, saldos y asignaciones. Falla con 409 `MEMBER_ALREADY_CLAIMED` si ya tiene cuenta. Es de un solo uso |
| RF-NUC-34 | **Roles** [KB+]. `OWNER > ADMIN > MEMBER > LIMITED > GUEST`. Se implementa lo que killbill dejó a medias: asignar y retirar `ADMIN` y transferir la propiedad | MVP | `ADMIN` puede cambiar roles entre `MEMBER` y `LIMITED`; solo `OWNER` concede o retira `ADMIN` y `OWNER`. Nadie cambia su propio rol hacia arriba. `GUEST` solo existe en `EPHEMERAL` y no se asigna a mano. Cada cambio emite `core.member.roleChanged` y surte efecto en la siguiente petición del afectado (el rol se lee de la BD en cada petición) |
| RF-NUC-35 | **Siempre hay un propietario** NUEVO (en killbill un espacio podía quedarse sin `OWNER`) | MVP | Degradar, expulsar o dar de baja al último `OWNER` activo devuelve 409 `LAST_OWNER`. Transferir la propiedad (`core.household.transferOwnership`) solo a un miembro activo con cuenta, pide confirmación y deja al anterior como `ADMIN`. Puede haber varios `OWNER` |
| RF-NUC-36 | **Acceso por módulo** NUEVO. Por miembro y módulo: `NONE` \| `READ` \| `WRITE` (`core_member_module_access`) | v1 | Para `MEMBER`: sin fila = `WRITE`. Para `LIMITED`: sin fila = `NONE`; al crear un miembro `LIMITED` se insertan los valores por defecto `lists: WRITE`, `maintenance: WRITE`, `pets: READ`, `vehicles: READ`, `expenses: NONE` (solo módulos activos). Para `OWNER`/`ADMIN` las filas se ignoran. Con `NONE` el módulo no aparece en navegación, panel, calendario, búsqueda ni actividad de ese miembro y su API devuelve 403; con `READ` solo pasan los permisos `*.read`. Lo edita `ADMIN` en la ficha del miembro |
| RF-NUC-37 | **Salir del hogar** [KB+] | MVP | Cualquier miembro con cuenta puede salir (también en `SETTLING`/`ARCHIVED`), salvo el último `OWNER` (RF-NUC-35) y salvo en `PERSONAL`. El miembro pasa a `LEFT` con `leftAt`; nunca se borra la fila. Antes de confirmar, la pantalla muestra los avisos que aporten los módulos (p. ej. Gastos: «tienes un saldo pendiente de 23,40 €»); salir no se bloquea por ello. Existe **una sola ruta** de salida (killbill tenía dos con efectos distintos). Se emite `core.member.left` |
| RF-NUC-38 | **Expulsar** [KB+] | MVP | `ADMIN` expulsa a `MEMBER`/`LIMITED`/`GUEST`; solo `OWNER` expulsa a `ADMIN` u `OWNER`. El miembro pasa a `REMOVED`; sus sesiones de invitado dejan de valer en la siguiente petición. Opción «anonimizar nombre» disponible para miembros sin cuenta e invitados; la respuesta indica si se aplicó de verdad (en killbill decía que sí aunque no hiciera nada) |
| RF-NUC-39 | **Efectos de una baja** NUEVO. Al pasar a `LEFT`/`REMOVED`: se le quita de los asignados de recordatorios pendientes, se eliminan sus preferencias y feeds ICS de ese hogar, se revocan sus claves de API acotadas a ese hogar | MVP | Tras la baja, `GET /api/v1/households/{id}` devuelve 404 a ese usuario; la aplicación, al recibir ese 404, borra de inmediato la caché, las réplicas y las escrituras pendientes de ese hogar. Sus datos históricos (gastos, actividad) conservan su nombre. Los módulos reaccionan por su cuenta consumiendo `core.member.left` |
| RF-NUC-40 | **Reingreso** [KB+] | v1 | Quien salió (`LEFT`) y canjea una invitación válida **recupera su misma fila** `Member` (mismo `id` y `joinedAt`, por tanto su posición en el orden y su historial) con el rol de la invitación. Quien fue expulsado (`REMOVED`) solo puede volver con una invitación **creada después** de su expulsión (NUEVO: en killbill el expulsado volvía con el mismo enlace) |
| RF-NUC-41 | **Editar mi ficha de miembro** NUEVO | MVP | Cada miembro puede cambiar su `displayName`, avatar y color en ese hogar; `ADMIN` puede hacerlo para cualquiera. Los colores de miembro son únicos dentro del hogar mientras queden colores libres en la paleta |

### 3.5 Invitaciones e invitados

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-45 | **Enlaces de invitación** [KB]. Un único mecanismo (desaparecen el código clásico de 6 hex y los códigos de registro del administrador) | MVP | Token `base64url(32 bytes)`; se guarda solo `sha256` + los 8 primeros caracteres; el texto en claro se devuelve **una vez**. Crear exige `core.member.invite` y hogar `ACTIVE` distinto de `PERSONAL`. Clase `MEMBER`: rol a conceder `MEMBER` (por defecto), `LIMITED` o `ADMIN` (este último solo si lo crea un `OWNER`), `expiresAt` obligatorio (futuro, máximo 30 días; la interfaz propone 7), `maxUses` 1–50 (por defecto 1). Clase `GUEST`: solo `EPHEMERAL` con la bandera activa, `expiresAt` por defecto +30 días, `maxUses` por defecto 10. En `EPHEMERAL` solo se admite la clase `GUEST` |
| RF-NUC-46 | **Listar y revocar** [KB] | MVP | La lista muestra prefijo, clase, rol, usos, caducidad, estado (`VALID`, `REVOKED`, `EXPIRED`, `EXHAUSTED`) y creador; nunca el token. Revocar es inmediato. Funcionan también con el hogar no activo: como en `ARCHIVED` el permiso efectivo `core.member.invite` desaparece, los dos procedimientos pasan la guarda con `core.household.read` y es el servicio quien exige el rol que daría `core.member.invite` con el hogar activo (403 si no alcanza). Un `ADMIN` no revoca una invitación que concede `ADMIN`. Una invitación cuyo creador ya no podría crearla hoy (salió, fue expulsado o perdió el rol necesario) se muestra y se trata como `REVOKED`, aunque `revokedAt` siga vacío |
| RF-NUC-47 | **Pantalla de consentimiento `/i/{token}`** [KB]. Nunca hay unión silenciosa | MVP | `/i/{token}` es una página pública de la SPA: obtiene la vista previa con `invites.preview` (`POST /api/v1/invites/preview`, con el token en el cuerpo, nunca en la URL de la API; [AMPLÍA] A22), que no consume usos ni une a nadie. El token no sale del origen: todas las respuestas llevan `Referrer-Policy: same-origin` (`03-tenancy-y-seguridad.md` §5.1) y la página no carga recursos de terceros. Enlace válido y con sesión: muestra nombre y tipo del hogar, quién invita, el rol, y el botón «Unirme». Sin sesión la vista previa devuelve SOLO el estado del enlace, sin ningún dato del hogar, y la página ofrece «Iniciar sesión» o «Crear cuenta» (si la política de registro lo permite); «Iniciar sesión» vuelve a `/i/{token}` tras autenticar, y **solo entonces** se confirma la unión con el botón; «Crear cuenta» con el enlace une directamente al hogar (RF-NUC-10: rellenar el formulario de alta desde la invitación es el consentimiento) y, tras iniciar sesión, lleva al hogar. Enlace inválido: mensaje según el motivo, por orden de severidad revocado → caducado → agotado; hogar no `ACTIVE`: «ya no admite nuevos miembros». La resolución del token vive en una sola función del servidor (`resolveInvite`), que usan la vista previa y el canje. Las invitaciones se aceptan en la web (`solo web`): la aplicación abre `/i/{token}` en el navegador del sistema y, tras la unión, el hogar nuevo aparece en su selector al refrescar |
| RF-NUC-48 | **Canje atómico e idempotente** [KB] | MVP | El uso se consume con `updateMany` condicional dentro de la transacción; dos canjes simultáneos del último uso dejan ganar a uno (el otro, 409 `INVITE_EXHAUSTED`). Canjear siendo ya miembro activo devuelve éxito con `alreadyMember: true` sin consumir uso. El tope de miembros se recomprueba dentro de la transacción. Los pasos del canje (bloqueo del hogar, revalidación, tope, consumo condicional y alta del miembro) son los mismos que usa el registro con invitación (RF-NUC-10); canjear después de haberse registrado con el enlace devuelve `alreadyMember: true`. Límite: 10 canjes por IP en 10 minutos (la vista previa, 30). El miembro nuevo recibe exactamente el rol de la invitación y, como nombre, el de su usuario. Errores del canje: 404 si el token no existe; 409 `INVITE_REVOKED`, `INVITE_EXPIRED`, `INVITE_EXHAUSTED`, `INVITE_CLOSED` (hogar no `ACTIVE`), `MEMBER_REMOVED` (RF-NUC-40) y `HOUSEHOLD_FULL`. Se emite `core.member.joined` y se notifica a `OWNER`/`ADMIN` (notificación `core.member.joined`, «Nuevo miembro», a los activos con cuenta salvo quien se une, en la misma transacción que la unión; vale igual para el registro con invitación, RF-NUC-10) |
| RF-NUC-49 | **Enviar la invitación por correo** NUEVO | v1 | Si hay SMTP, al crear el enlace se puede indicar un correo; se envía un mensaje con el enlace en el idioma del hogar. El enlace no queda ligado a ese correo |
| RF-NUC-50 | **Entrada de invitados** [KB] (tras `FOGARR_EPHEMERAL_ENABLED`) | futuro (antes v1; aplazado por `0008`, punto 4) | Con un enlace `GUEST` válido y un nombre (obligatorio, máximo 40) se crean en una transacción un usuario sombra (`isGuest = true`) y un `Member` `GUEST`, y se abre una sesión de 72 h deslizante con tope en `Household.expiresAt`, revalidada contra la BD en cada petición. Se muestra **una vez** el enlace personal de recuperación (`/i/{token}`, hash en `Member.guestTokenHash`), que reabre la misma identidad en otro dispositivo. Con la bandera apagada todo el flujo responde 403 `FEATURE_DISABLED` |
| RF-NUC-51 | **Regenerar el enlace de recuperación** NUEVO (en killbill no se podía rotar) | futuro (antes v1; aplazado por `0008`, punto 4) | El propio invitado o un `ADMIN` pueden regenerarlo; el anterior deja de valer al instante |
| RF-NUC-52 | **Convertir invitado en cuenta** [KB] | futuro (antes v1; aplazado por `0008`, punto 4) | Sobre la **misma fila** `User`: se fijan correo y contraseña, `isGuest = false`, `upgradedAt`; el `Member` pasa de `GUEST` a `MEMBER`; se anula el enlace de recuperación; se crea su hogar `PERSONAL`; la sesión pasa a ser normal. Correo ya existente → 409 `EMAIL_TAKEN`, sin fusión. Respeta `FOGARR_REGISTRATION`: con `closed` no se ofrece. La pantalla de invitado nunca ofrece caminos que luego se rechazan (el callejón sin salida de killbill) |
| RF-NUC-53 | **Confinamiento del invitado** [KB+] | futuro (antes v1; aplazado por `0008`, punto 4) | Un `GUEST` solo puede ver su hogar efímero y solo los módulos permitidos en él; no tiene `/account` salvo «Crear cuenta», ni claves de API, ni dispositivos emparejados (usa solo la web), ni calendario, ni actividad, ni búsqueda. Se aplica en `getHouseholdContext` y en los permisos, no en una lista de prefijos de ruta |

### 3.6 Sistema de módulos

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-55 | **Registro estático de módulos** NUEVO. Contrato de módulo en cuatro sitios de `02-arquitectura-modular.md` §3: `ModuleDescriptor` y contrato de API compartidos, `ServerModuleManifest`, `WebModuleManifest` y `MobileModuleManifest` | MVP | `defineRegistry` falla en el arranque y en `apps/server/src/modules/registry.test.ts` ante cualquiera de las violaciones listadas en arquitectura (identificador duplicado, prefijo de permiso/evento/tabla incorrecto, nombre de evento mal formado o repetido, evento consumido que nadie emite o consumido dos veces por el mismo módulo, órdenes de navegación repetidos, tipo de entidad sin resolutor, ruta del contrato sin implementar, módulo de nivel `replica` sin `providers.sync`). Los tests de coherencia comprueban que los descriptores (`packages/api/src/descriptors.ts`), el contrato y el registro de servidor listan los mismos módulos; `apps/web/src/modules/registry.test.ts` valida que la web tiene los mismos módulos, un componente por widget declarado y la guarda de módulo en cada carpeta de rutas; `apps/mobile/src/modules/registry.test.ts` valida el registro de la aplicación. Un módulo en `FOGARR_DISABLED_MODULES` no aparece en ningún hogar ni en la pantalla de módulos y sus rutas devuelven 404 |
| RF-NUC-56 | **Pantalla de módulos del hogar** NUEVO | MVP | `/h/{id}/settings/modules` lista los módulos permitidos para el tipo de hogar con icono, nombre, descripción y un interruptor. Activar/desactivar exige `core.household.manageModules`. Activar un módulo no permitido para el tipo devuelve 409 `MODULE_NOT_ALLOWED` |
| RF-NUC-57 | **Activar** NUEVO | MVP | Al activar: `enabled = true`, `enabledAt`; se ejecuta `lifecycle.onEnable` (idempotente); se emite `core.module.enabled`; la navegación, los widgets y las herramientas MCP del módulo aparecen sin reiniciar nada (en la aplicación, al refrescar `contract.core.households.get`; un módulo que la aplicación instalada no conoce o para el que aún no tiene pantallas nativas aparece en «Más» con el nombre y el icono que devuelve el servidor y se abre en la web); se reanudan sus recordatorios |
| RF-NUC-58 | **Desactivar sin perder datos** NUEVO | MVP | Al desactivar se pide confirmación explicando que los datos se conservan. Efectos: la API del módulo devuelve 404 y sus páginas web muestran «no encontrado» (guarda de módulo de la ruta) (las escrituras que la aplicación tuviera en cola para ese módulo reciben 404 y se descartan); desaparece de navegación, panel, calendario, búsqueda y MCP; sus recordatorios dejan de notificar; sus trabajos saltan ese hogar; la actividad pasada se conserva y sigue visible. Reactivar lo restaura todo tal cual. Los costes (`core_cost`) de entidades de un módulo desactivado se conservan |
| RF-NUC-59 | **Ajustes de módulo por hogar** NUEVO | v1 | Si el descriptor declara `settings`, `/h/{id}/settings/modules/{moduleId}` muestra la pantalla de ajustes que aporta el módulo; el núcleo valida con el `schema` zod antes de guardar en `core_household_module.settings` y devuelve `defaults` cuando no hay nada guardado. Pantalla `solo web` |
| RF-NUC-60 | **Módulos por tipo de hogar** NUEVO | MVP | Al crear un hogar se activan exactamente los módulos de `defaultEnabled[type]` que además estén en `allowedHouseholdTypes` y no retirados en la instancia: `HOME` todos; `PERSONAL` y `GROUP` Gastos y Listas; `EPHEMERAL` Gastos |

### 3.7 Navegación, panel de inicio y ajustes

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-62 | **Navegación construida desde los módulos activos** [KB+] (en killbill era una lista fija centrada en gastos) | MVP | Sale de `navigation` de los descriptores, cruzado con los módulos y los permisos efectivos que devuelve `contract.core.households.get`. Web en móvil y aplicación: barra inferior (pestañas en la aplicación) con «Inicio», hasta **3** entradas `primary` de los módulos activos y accesibles para el miembro (por `order`) y «Más» (hoja con el resto de módulos, Calendario, Actividad, Ajustes). Si hay 3 o menos módulos, caben todos y «Más» sigue existiendo. Web de escritorio (≥ 1024 px): barra lateral con todas las entradas `primary` y `secondary`. Una entrada con `permission` que el miembro no tiene, o cuyo `clients` no incluye al cliente, no se pinta. En la aplicación, un módulo activo sin pantallas nativas (no está en su registro, o la aplicación es más antigua que el servidor) se lista en «Más» y se abre en la web; las entradas `solo web` (ajustes del hogar) llevan a «Abrir en la web» (RF-NUC-159). Cambiar la activación de un módulo cambia la barra en la siguiente navegación (web) o al refrescar el hogar (aplicación) |
| RF-NUC-63 | **Cabecera** [KB+] | MVP | Contiene el selector de hogar (nombre + icono), el acceso a la búsqueda y la campana de notificaciones con contador de no leídas. En hogares `SETTLING` o `ARCHIVED` muestra una franja de estado persistente |
| RF-NUC-64 | **Panel de inicio agregado** NUEVO. `/h/{id}` pinta los widgets declarados en `dashboard` de los descriptores de los módulos activos más los del núcleo | MVP | (a) Widgets del núcleo: «Próximamente» (recordatorios vencidos y de los próximos 14 días, con marcar hecho y posponer), «Actividad reciente» (5 últimas entradas) y «Primeros pasos» (RF-NUC-04). (b) Cada widget tiene **un componente por cliente** (web: `widgets` del manifiesto web del módulo, `apps/web/src/modules/<id>/manifest.ts`, con los componentes en `widgets/`; aplicación: `widgets` de su manifiesto de la aplicación) y obtiene sus datos con un *hook* compartido sobre una ruta normal del contrato; el servidor no pinta ni precarga nada: en la web, el `loader` de la ruta puede precargar esa misma consulta en el cliente (`ensureQueryData`). Cada widget se pinta dentro de su propio límite de error y estado de carga: si uno falla o tarda, el resto del panel se ve y el fallido muestra «No se ha podido cargar» con reintento. (c) Solo se pintan widgets de módulos activos, accesibles para el miembro (RF-NUC-36), cuyo `permission` tenga y cuyo `clients` incluya al cliente; en la aplicación, además, solo los de módulos presentes en su registro. (d) Orden por `order`; tamaños de `DashboardWidgetDef`: `small` (media anchura en móvil) y `wide` (anchura completa). (e) Con todos los módulos desactivados, el panel muestra un estado vacío con enlace a «Módulos». (f) En la aplicación sin conexión, el panel muestra los últimos datos en caché con su marca de antigüedad |
| RF-NUC-65 | **Personalizar el panel** NUEVO [AMPLÍA] | v1 | Cada miembro puede ocultar y reordenar widgets y elegir qué 3 módulos van en su barra inferior; la preferencia se guarda por miembro en el servidor, vale para la web y para la aplicación y no afecta a los demás |
| RF-NUC-66 | **Acciones rápidas** NUEVO [AMPLÍA]. Botón «+» global con las acciones que declare cada módulo (p. ej. «Escanear ticket», «Añadir a la lista») | v1 | Requiere añadir `quickActions` al descriptor (solo datos: clave, icono y ruta de destino), para que lo lean la web y la aplicación. Mientras no exista, cada widget lleva su propia acción principal (el widget de Gastos incluye «Escanear ticket»: en la aplicación abre la cámara nativa; en la web, el selector de fichero con captura) |
| RF-NUC-67 | **Ajustes en tres niveles** NUEVO | MVP | `/account`: perfil, seguridad (contraseña, 2FA, sesiones, historial de seguridad), dispositivos (`/account/devices`), notificaciones, claves de API, idioma, borrar cuenta. `/h/{id}/settings`: general, miembros, invitaciones, módulos, calendario (feeds), exportación, zona de peligro (archivar, transferir, borrar, salir). `/admin` (solo administrador de instancia): usuarios, hogares, ajustes de instancia, copias, estado. Cada sección solo se muestra a quien tiene el permiso; la URL directa devuelve 404 a quien no lo tiene. En la aplicación, `/account` se reduce a perfil, idioma, preferencias de notificación, «Este dispositivo» y «Desvincular»; la seguridad de la cuenta, las claves de API, `/h/{id}/settings` y `/admin` son `solo web` (varias exigen sesión web) y se abren con «Abrir en la web» |
| RF-NUC-68 | **Vista de hogares de la instancia** NUEVO | v1 | `/admin/households`: nombre, tipo, estado, n.º de miembros, espacio ocupado por adjuntos, fecha de creación. Sin acceso a su contenido. El administrador puede fijar una cuota de adjuntos por hogar |
| RF-NUC-69 | **Tema e idioma** NUEVO | MVP | Tema claro y oscuro (según el sistema, con conmutador manual); toda cadena visible sale de i18n (`es` completo; `gl` y `en` con recurso a `es`). Sin `alert()`/`confirm()` nativos del navegador. La web y la aplicación comparten textos (`packages/*/src/i18n`) y *tokens* de diseño (`@fogarr/core/tokens`), y ambas tienen tema claro y oscuro |

### 3.8 Adjuntos y documentos

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-70 | **Subida única y segura** [KB+] (killbill guardaba en `public/uploads`, con URL pública). `POST …/attachments` | MVP | Acepta JPEG, PNG, WebP y PDF detectados por bytes mágicos; rechaza el resto con 422 `UNSUPPORTED_FILE_TYPE` aunque la extensión o el `Content-Type` mientan; rechaza > `FOGARR_MAX_UPLOAD_MB` con 413. Las imágenes se recodifican (rotación EXIF, sin metadatos ni ubicación, lado mayor 2560 px, WebP) y se genera miniatura de 400 px; una imagen de más de 50 megapíxeles o que no se puede descodificar se rechaza con 422. El fichero queda en `/data/attachments/{householdId}/{aaaa}/{mm}/{id}.{ext}`, nunca bajo `public/`: el nombre que envía el cliente no forma parte de la ruta y se guarda saneado (sin rutas ni caracteres de control, 120 caracteres) solo para mostrarlo. 30 subidas por minuto y usuario (y 50 al día por hogar para sus `GUEST`); un hogar `ARCHIVED` no admite subidas. Es el punto de entrada único para la web y la aplicación y acepta `Idempotency-Key` (reintentar la misma subida devuelve el mismo adjunto; con otro fichero, 409: RF-NUC-160), que usa la cola de subida de la aplicación |
| RF-NUC-71 | **Descarga con control de acceso** NUEVO | MVP | `GET …/attachments/{id}/content` sin actor autenticado (cookie en la web, cabecera `Authorization` en la aplicación) → 401; con un usuario que no es miembro del hogar → 404; con un `attachmentId` de otro hogar → 404. Para adjuntos enlazados a entidades de un módulo, además se exige que el módulo esté activo y que el miembro tenga acceso a él (RF-NUC-36); si está enlazado a varias entidades basta el acceso a una. Un adjunto sin enlaces solo lo descargan quien lo subió y `ADMIN` o superior. Se sirve con `Content-Type` `image/webp` o `application/pdf`, `X-Content-Type-Options: nosniff` y `Content-Disposition` (`inline` las imágenes, `attachment` los PDF). No hay URL públicas ni firmadas |
| RF-NUC-72 | **Enlaces a entidades** NUEVO. Un adjunto se enlaza a una o varias `EntityRef` con un `role` (`receipt`, `photo`, `document`, `invoice`, `avatar`) | MVP | `link` falla con 422 si la entidad no declara `attachable: true` o no pertenece al hogar, y con 404 si el adjunto no es del hogar o quien llama no puede verlo. Del núcleo admiten adjuntos `user`, `member` y `household`. Un mismo adjunto puede estar enlazado a dos entidades (p. ej. la factura del taller en el registro de servicio y en el gasto). Borrar un enlace no borra el fichero mientras queden otros |
| RF-NUC-73 | **Componentes compartidos** NUEVO. `<AttachmentUploader>` y `<AttachmentGallery>`, con el mismo nombre y las mismas propiedades en la web (`apps/web/src/core/components`, con la captura y la subida en `apps/web/src/core/attachments`) y en la aplicación (`apps/mobile/src/core/components`) | MVP | Web: el cargador usa `<input type="file" accept="image/*" capture="environment">` cuando se le pide `capture` (cámara trasera en móvil), convierte HEIC y reescala en `canvas` (lado mayor 2560 px, JPEG) antes de subir, muestra progreso y permite reintentar. Aplicación: pantalla de cámara propia (`expo-camera`: vista previa, linterna, repetir) o galería (`expo-image-picker`), preparación con `expo-image-manipulator` (2560 px, JPEG 0,85) y subida por URI sin cargar el fichero en memoria; sin conexión, la foto queda en la cola de subida y se envía al recuperarla (RF-NUC-162). La galería muestra miniaturas (en la aplicación, con caché en disco), abre imágenes a pantalla completa con zoom y descarga o comparte los PDF. **PDF y otros ficheros**: con `accept="document"` el cargador ofrece «Elegir un fichero» (web: selector de ficheros; aplicación: `expo-document-picker`) y la galería abre el PDF con el visor del sistema (aplicación: descarga a caché y `expo-sharing` en iOS o `expo-intent-launcher` en Android; `01-stack.md` §2). Los PDF no entran en la cola sin conexión en v1 |
| RF-NUC-78 | **Copia de un adjunto a otro hogar del mismo actor** NUEVO [AMPLÍA]. `attachments.copyToHousehold(ctxOrigen, ctxDestino, attachmentId)` (`02-arquitectura-modular.md` §6.3). Solo servicio; sin ruta HTTP | MVP | Crea en el destino un adjunto nuevo (otro `id`, copia del fichero y de la miniatura, mismo `sha256`, `uploadedByMemberId` = miembro del actor en el destino, sin enlaces). Falla con `ForbiddenError` si los dos contextos no son del mismo actor o si no tiene `core.attachment.upload` en el destino, y con `NotFoundError` si el adjunto no es del hogar de origen. El adjunto de origen no se toca. Cuenta para la cuota del destino. La usa Gastos en «Pasar a un hogar compartido» (`02-gastos.md` RF-GAS-08) |
| RF-NUC-74 | **Borrado y purga** NUEVO | MVP | Borrar es lógico (`deletedAt`) y exige ser quien lo subió o `ADMIN`. El trabajo `core.attachments.purge` elimina definitivamente del disco (fichero y miniatura) y de la BD los borrados hace más de 30 días y los que llevan más de 24 h sin ningún enlace; nunca un adjunto enlazado y sin borrar. El mismo trabajo borra del área temporal de subidas los restos de más de 1 hora |
| RF-NUC-75 | **Documentos con caducidad** NUEVO | v1 | Un adjunto con `role = "document"` lleva título. La interfaz compartida permite indicar una fecha de caducidad al enlazarlo; el módulo dueño de la entidad crea entonces un recordatorio (`kind` `<moduleId>.documentExpiry`) mediante el servicio de recordatorios. El núcleo no guarda la caducidad en el adjunto |
| RF-NUC-76 | **Archivador del hogar** NUEVO [AMPLÍA]. Vista `/h/{id}/documents` con todos los adjuntos de `role` `document` e `invoice` del hogar, agrupados por entidad, más documentos generales del hogar (enlazados a la `EntityRef` `core`/`household`) | v1 | Filtra por módulo y texto; respeta el acceso por módulo; permite subir un documento general con título y caducidad opcional (recordatorio manual del núcleo). Véase la pregunta abierta 9 sobre el solape con Mantenimiento |
| RF-NUC-77 | **Cuota por hogar** NUEVO | v1 | Si el administrador fija una cuota, una subida que la supere devuelve 413 `QUOTA_EXCEEDED`; los ajustes del hogar muestran el espacio usado |

### 3.9 Recordatorios

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-80 | **Servicio de recordatorios para módulos** NUEVO. API de `02-arquitectura-modular.md` §6.4 | v1 | `upsert` con el mismo `dedupeKey` no duplica y actualiza fecha, título y asignados. El título se da como texto (`title`) o como clave i18n con parámetros (`titleKey` + `titleParams`), exactamente uno: con clave, cada destinatario lo ve en su idioma (un hogar con miembros en `es` y `gl` no queda fijado al idioma de quien creó el dato); los módulos usan siempre la clave. Exactamente uno de `dueDate`/`dueAt` (restricción `CHECK`). `cancelFor(ref)` deja en `CANCELLED` todos los pendientes de esa entidad. La entidad debe declarar `remindable: true` |
| RF-NUC-81 | **Avisos por antelación** NUEVO. Trabajo `core.reminders.scan` cada 5 minutos | v1 | Para un recordatorio con `dueDate` y `leadTimes = [10080, 1440]`, los destinatarios reciben una notificación 7 días antes, otra 1 día antes y otra el propio día, cada una a las 09:00 de la zona del hogar, y **ninguna duplicada** aunque el trabajo se ejecute varias veces o en varias réplicas (clave de deduplicación por recordatorio, vencimiento y antelación). Los de `dueAt` avisan a su hora. Un recordatorio creado con la antelación ya pasada no envía avisos atrasados, solo los que quedan |
| RF-NUC-82 | **Destinatarios** NUEVO | v1 | Con asignados: solo ellos. Sin asignados: todos los miembros activos con cuenta que tengan acceso al módulo de la entidad (o todos, en recordatorios manuales). Nunca se notifica a miembros sin cuenta, de baja o sin acceso al módulo |
| RF-NUC-83 | **Completar, omitir, posponer** NUEVO | v1 | Completar exige `core.reminder.complete`; sella `completedAt` y `completedByMemberId` y emite `core.reminder.completed`. Si es recurrente crea el siguiente: con `anchor: "DUE"` a partir de la fecha prevista, con `"COMPLETION"` a partir de la fecha real (admite `completedOn` anterior a hoy). «Omitir» deja el actual en `SKIPPED` y crea el siguiente. «Posponer» fija `snoozedUntil`: no hay avisos hasta entonces y ese día se avisa una vez. Completar dos veces a la vez crea **un** solo siguiente (`updateMany` condicional). Completar es además la operación de recordatorios que la aplicación puede **encolar sin conexión** (`offline: true`): es de intención, acepta `Idempotency-Key`, lleva el `completedOn` del día en que el usuario la marcó y, si el recordatorio ya no existe, responde 404 y la aplicación la descarta sin molestar. Omitir y posponer exigen conexión |
| RF-NUC-84 | **Recordatorios manuales** NUEVO | v1 | Cualquier miembro con `core.reminder.create` crea un recordatorio sin entidad (título, fecha o fecha y hora, repetición, asignados, notas) desde la agenda. Editar exige `core.reminder.update` y, por debajo de `ADMIN`, ser su creador o estar asignado |
| RF-NUC-85 | **Vencidos** NUEVO | v1 | Un recordatorio pendiente pasada su fecha se muestra como «Vencido» en panel y agenda. Tras el aviso del día, se reenvía un único aviso de «sigue pendiente» a los 3 días y después entra solo en el resumen semanal (RF-NUC-93). No hay avisos diarios indefinidos |
| RF-NUC-86 | **Pausa por módulo o por hogar** NUEVO | v1 | Los recordatorios de un módulo desactivado o de un hogar `ARCHIVED` no notifican ni aparecen en panel, agenda ni feed; al reactivar vuelven a aparecer y **no** se envían los avisos perdidos |
| RF-NUC-87 | **Disparadores no temporales** NUEVO | v1 | El núcleo no conoce kilómetros ni horas de uso: el módulo estima una fecha y llama a `upsert` con el mismo `dedupeKey`; si la estimación cambia, el recordatorio se mueve sin duplicarse y sin repetir avisos ya enviados para una fecha idéntica |

### 3.10 Notificaciones

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-90 | **Bandeja de notificaciones** (canal `IN_APP`, en la web y en la aplicación) NUEVO | MVP | Toda llamada a `notify()` crea una fila por destinatario con cuenta. `/h/{id}/notifications` y la campana muestran la lista (más recientes primero, paginada por cursor), con título y cuerpo que el servidor entrega ya traducidos al idioma **actual** del destinatario (una aplicación antigua no puede traducir claves que no conoce), enlace a la entidad (`ref` → ruta `/h/{id}/…` válida en la web y en la aplicación) y estado leído/no leído. «Marcar todo como leído». El contador de la cabecera suma las no leídas del hogar actual; el selector de hogar muestra un punto en los hogares con no leídas. Retención: 90 días |
| RF-NUC-91 | **Notificaciones push nativas** NUEVO (sustituye a Web Push; se conserva el identificador) | v1 (fase 3: servidor y aplicación, con la carcasa) | El canal `PUSH` entrega a cada dispositivo emparejado del destinatario que tenga *token* push en `core_device`; la web no tiene push de navegador. (a) Alta: tras emparejar, la aplicación pide el permiso del sistema, obtiene su *token* de Expo y lo registra con `PUT /api/v1/me/devices/current/push-token`; al desvincular o revocar se borra, y también si Expo responde `DeviceNotRegistered`. El *token* es secreto: no se registra ni se devuelve por la API. (b) Envío por el servicio push de Expo (`FOGARR_PUSH=expo`, por defecto) en el trabajo `core.notifications.deliver`, por lotes, con reintentos de espera creciente y un segundo trabajo que consulta los recibos de entrega; nunca dentro de la petición. Con `FOGARR_PUSH=off` el servidor no llama a ningún servicio externo, y la bandeja y el correo siguen funcionando. (c) Contenido: con `FOGARR_PUSH_CONTENT=generic` (por defecto) el aviso lleva como título el nombre del módulo o del servicio («Recordatorio», «Gastos», «Hogar») y el cuerpo fijo «Tienes un aviso nuevo», más los datos `{ notificationId, path }`; con `full` lleva el título y el cuerpo reales en el idioma del destinatario. Nunca viajan credenciales, identificadores de usuario ni la dirección del servidor. (d) Al tocar el aviso, la aplicación obtiene la notificación real con `notificationId` y abre `path`. (e) En `/account/devices` (web) el usuario ve sus dispositivos, si tienen los avisos activados, y puede enviar un aviso de prueba a cada uno; en la aplicación, «Este dispositivo» permite activar o desactivar los avisos. (f) El asistente `/setup` y `/admin/settings` explican qué transita por Expo, Google y Apple en cada modo |
| RF-NUC-92 | **Correo opcional** NUEVO | v1 | Solo si `FOGARR_SMTP_URL` está definida. Por defecto se envían por correo: recordatorios vencidos, invitaciones (RF-NUC-49) y mensajes de cuenta (restablecer contraseña). Cada correo va en el idioma del destinatario, en texto y HTML sin recursos externos, con enlace a la entidad y a las preferencias. Sin SMTP, la columna «Correo» de las preferencias no aparece |
| RF-NUC-93 | **Resumen semanal** NUEVO | futuro | Correo o push opcional los lunes a las 09:00 con lo que vence esa semana y lo vencido, por hogar |
| RF-NUC-94 | **Preferencias** NUEVO | v1 | Matriz por hogar: filas = «Recordatorios» + cada módulo activo; columnas = canales disponibles (`PUSH`, `EMAIL`). `IN_APP` no se puede desactivar. Valores por defecto: `PUSH` activo en todo; `EMAIL` solo en recordatorios. Opción «silenciar este hogar». Cambiar una preferencia afecta a los envíos posteriores. La matriz se edita en la web y en la aplicación; con `FOGARR_PUSH=off` la columna `PUSH` no aparece, y si el usuario no tiene ningún dispositivo con avisos activados se indica junto a ella |
| RF-NUC-95 | **Horas de silencio** NUEVO | futuro | El usuario define un tramo horario en el que los push se retienen y se entregan al terminar |
| RF-NUC-96 | **Sin duplicados** NUEVO | MVP | Dos llamadas a `notify()` con el mismo `dedupeKey` para el mismo destinatario producen una sola notificación (índice único). El autor de una acción no recibe la notificación de su propia acción cuando `recipients = "all"` |

Estado (`docs/cambios/2026-12-09-notificaciones-en-la-web.md`): existe el canal `IN_APP` en el servidor y en la web (RF-NUC-90 y RF-NUC-96); la aplicación, push, correo y preferencias no. Precisiones de lo implementado:

- `notify()` se llama dentro de la transacción de la escritura: si esta se deshace, la notificación no existe. Solo reciben los miembros activos con cuenta; quien no tiene acceso al módulo del aviso (RF-NUC-36) no lo recibe ni lo ve, y un módulo desactivado no avisa (RF-NUC-58).
- Se guardan claves y parámetros; el nombre de un miembro no se guarda (se resuelve al leer). El texto se traduce al idioma de la **petición** (`Accept-Language`, que los clientes fijan con el idioma resuelto del usuario, RF-NUC-12).
- La bandeja es propia: la notificación de otra persona responde 404, igual que una que no existe. Se puede leer y marcar también con el hogar archivado.
- En la web la campana es un enlace a `/h/{id}/notifications` con el contador (no una hoja desplegable) y se refresca cada 60 segundos y al volver a la ventana (no hay tiempo real). El enlace de una notificación sale de `ref`: el `href` del descriptor para las entidades de módulo y, para las del núcleo, `member` → `/h/{id}/settings/members` y `household` → `/h/{id}/settings`; sin `ref`, la notificación no enlaza a nada.
- La retención de 90 días la aplica el trabajo `core.maintenance.cleanup` (apartado 9.3), leídas o no.
- Único aviso del núcleo que se emite hoy: el de RF-NUC-48. Los demás que nombra este documento (RF-NUC-27, RF-NUC-81, RF-NUC-134) dependen de servicios sin construir.

### 3.11 Calendario y agenda unificada

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-100 | **Agenda agregada** NUEVO. `/h/{id}/calendar`, sin tabla de eventos propia | v1 | Muestra, fusionados y ordenados, los recordatorios pendientes del núcleo y los elementos de los `providers.calendar` de los módulos activos y accesibles. Vista por defecto en móvil: **agenda** (lista por días: «Vencido», «Hoy», «Mañana», «Esta semana», después por mes). Cada elemento muestra icono del módulo, título, miembros implicados y enlace a su entidad. Un elemento no aparece dos veces (los proveedores no devuelven lo que ya es un recordatorio; el núcleo además deduplica por `id`) |
| RF-NUC-101 | **Vista mensual** NUEVO | v1 | Cuadrícula mensual (semana desde el lunes en `es`/`gl`) con puntos por día y lista del día seleccionado. Navegación por meses |
| RF-NUC-102 | **Filtros** NUEVO | v1 | Por módulo y por miembro («solo lo mío»). El filtro se conserva en la URL |
| RF-NUC-103 | **Acciones desde la agenda** NUEVO | v1 | Sobre un recordatorio: completar, omitir, posponer (mañana, una semana, fecha). Botón «Nuevo recordatorio» (RF-NUC-84) |
| RF-NUC-104 | **Proveedor lento o roto** NUEVO | v1 | Cada proveedor se consulta en paralelo con un límite de 2 s; si falla, la agenda se pinta con el resto y un aviso «No se han podido cargar los datos de Vehículos» |
| RF-NUC-105 | **Suscripción ICS** NUEVO | v1 | Cada miembro puede crear feeds de solo lectura (`…/calendar/feed/{token}.ics`) para su calendario del móvil, eligiendo qué módulos incluye. La URL se muestra una vez; el token se guarda como hash; se puede revocar. El feed contiene desde 30 días atrás hasta 365 días adelante, con `UID` estable por elemento, en el idioma del hogar y con sus permisos **en el momento de cada descarga** (si pierde el acceso a un módulo o sale del hogar, el feed deja de incluirlo o devuelve 404). No incluye importes salvo que el usuario lo marque al crearlo |

### 3.12 Registro de actividad

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-110 | **Registro automático** NUEVO | MVP | Todo evento declarado con `audit: true` genera una fila en `core_activity` al emitirse, en la misma transacción que la escritura que lo origina (si esta se deshace, no hay fila), con actor (`actorMemberId`, `actorKind`), entidad y resumen traducible. Ningún módulo inserta a mano. La tabla solo admite inserciones: el cliente acotado rechaza `update` y `delete` sobre ella y la API solo tiene la lectura (`activity.list`). Reintentar la entrega de un evento no duplica la fila. Ni la fila ni el payload del evento llevan tokens, contraseñas ni correos; los nombres de los miembros no se guardan: se resuelven al leer |
| RF-NUC-111 | **Página de actividad** NUEVO | v1 | `/h/{id}/activity`: cronología paginada por cursor, con filtros por módulo y miembro. Cada entrada: quién, qué (resumen que el servidor entrega traducido al idioma del lector), cuándo, enlace a la entidad si sigue existiendo. Las acciones hechas con clave de API se marcan «mediante API». Solo se ven entradas de módulos a los que el miembro tiene acceso; la actividad de un módulo desactivado sigue visible |
| RF-NUC-112 | **Cronología por entidad** NUEVO | v1 | `<ActivityTimeline ref />` (web y aplicación) muestra en la ficha de cualquier entidad su historial, con el detalle de cambios (`changes`: campo, antes, después) cuando el emisor lo aporta |
| RF-NUC-113 | **Actividad del núcleo** NUEVO | MVP | Quedan registrados: alta y cambios de ajustes del hogar, cambios de estado, altas, bajas, expulsiones y cambios de rol de miembros, creación y revocación de invitaciones, activación y desactivación de módulos, exportaciones solicitadas |
| RF-NUC-114 | **Retención** NUEVO | v1 | El trabajo `core.activity.prune` borra entradas más antiguas que `FOGARR_ACTIVITY_RETENTION_DAYS` (730 por defecto) |

### 3.13 Búsqueda global

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-120 | **Búsqueda en el hogar** NUEVO | v1 | Desde la cabecera (y `Ctrl/⌘+K` en escritorio) se busca con 2 o más caracteres. El núcleo consulta en paralelo los `providers.search` de los módulos activos y accesibles y su propio proveedor (miembros, recordatorios, títulos de adjuntos). Resultados agrupados por módulo (máximo 5 por grupo, con «ver más» hacia la pantalla del módulo), cada uno con icono, título, subtítulo y enlace (ruta derivada del `href` del descriptor, válida en la web y en la aplicación). Sin distinción de mayúsculas ni tildes («poliza» encuentra «Póliza») |
| RF-NUC-121 | **Rendimiento y degradación** NUEVO | v1 | Cada proveedor tiene 800 ms; el que no responde se omite sin romper la respuesta. La petición se cancela al seguir escribiendo (espera de 250 ms). p95 < 1 s con 10 000 gastos y 2 000 elementos en otros módulos |
| RF-NUC-122 | **Aislamiento** NUEVO | v1 | Nunca devuelve resultados de otro hogar ni de módulos sin acceso; incluido en la prueba `expectTenantIsolation()` |
| RF-NUC-123 | **Búsqueda en todos mis hogares** NUEVO | futuro | — |

### 3.14 Costes («gasto asociado»)

El servicio está especificado por completo en `02-arquitectura-modular.md` §6.8, que es normativo. Aquí solo se fijan los requisitos de producto que le corresponden al núcleo.

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-125 | **Campo y distintivo de coste** NUEVO. `<CostField />` y `<CostBadge />` (en la web y en la aplicación; la lógica está en `useCostField` de `@fogarr/core/client`) | v1 | En el formulario de cualquier entidad `costable`, el campo pide importe, fecha y pagador (cualquier miembro activo, con o sin cuenta) y muestra la casilla «Añadir a Gastos» solo si Gastos está activo y el miembro puede crear gastos. Tras guardar, el distintivo muestra el importe y, si hay gasto enlazado, el enlace «Ajustar reparto» |
| RF-NUC-126 | **Funciona sin Gastos** NUEVO | v1 | Con Gastos desactivado, `recordCost` guarda el coste como `UNLINKED` y `sumCostsBySubject` devuelve los totales. Activar Gastos después no crea gastos retroactivos |
| RF-NUC-127 | **«Pasar a Gastos»** NUEVO | v1 | Acción por coste y en bloque (por entidad) sobre costes `UNLINKED` o `DETACHED`; crea los gastos mediante el `CostProvider` y los enlaza. Es idempotente: relanzarla no duplica gastos |
| RF-NUC-129 | **El proveedor rechaza la creación** NUEVO (regla 7 de `02-arquitectura-modular.md` §6.8) | v1 | Si `CostProvider.create` lanza `PolicyError` (hogar `SETTLING` o `ARCHIVED`) o `ForbiddenError` (el miembro no puede crear gastos), `recordCost` guarda el coste `UNLINKED`, devuelve `warning: "COST_NOT_LINKED"` con el motivo y **no lanza**: la operación del módulo de origen (intervención, repostaje, visita al veterinario) se guarda. La interfaz muestra «No se ha podido añadir a Gastos» junto al distintivo. Cualquier otro error del proveedor se propaga y revierte |
| RF-NUC-128 | **El importe no diverge** NUEVO | v1 | Si el gasto enlazado se edita en Gastos, el coste refleja el nuevo importe y fecha; si se borra, el coste pasa a `DETACHED` y conserva su último importe |

### 3.15 Exportación y copias de seguridad

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-130 | **Copia automática** NUEVO. Trabajo `core.backup.run` según `FOGARR_BACKUP_CRON` | MVP | Tras 8 noches con la configuración por defecto hay exactamente 7 ficheros `fogarr-<versión>-<fecha>.sql.gz` en `/data/backups` (modo 600 en carpeta 700). La retención solo cuenta y solo borra las copias automáticas: ni las manuales ni las previas a una migración. La programación se interpreta en la zona horaria del proceso (`TZ`; UTC si no se define). Si `pg_dump` falla, no se borra ninguna copia anterior, no queda ningún fichero a medias con nombre de copia, se registra el error (también en `core_instance_setting`, clave `lastBackup`) y los administradores de la instancia lo ven en `/admin/backups` (y reciben un correo si hay SMTP). `FOGARR_BACKUP_CRON=off` la desactiva y `/admin/status` lo advierte |
| RF-NUC-131 | **Copia y restauración por CLI** NUEVO | MVP | `fogarr backup [--with-attachments]` genera el volcado `fogarr-manual-<versión>-<fecha>.sql.gz` (o un `.tar` con volcado y adjuntos). `fogarr restore <fichero>` dice qué va a hacer y pide confirmación (escrita en un terminal; sin terminal, `--yes`, y si la base de datos de destino tiene usuarios u hogares, además `--overwrite`), restaura en una sola transacción y deja la instancia operativa; rechaza un volcado corrupto, que no sea de fogarr, de versión **posterior** a la de la imagen o con migraciones que la imagen no conoce, sin tocar la base de datos. Los adjuntos que hubiera se apartan, no se borran. Las colas de trabajos (esquema `pgboss`) no forman parte de las copias. Una prueba e2e del CI hace copia → borrado → restauración y comprueba que un hogar con adjuntos queda idéntico |
| RF-NUC-132 | **Copia previa a migraciones** NUEVO | MVP | Al arrancar una imagen con migraciones pendientes existe `/data/backups/pre-migrate-<versiónAnterior>-<fecha>.sql.gz` antes de aplicarlas; se conservan las 3 últimas. Si la migración falla, el contenedor no arranca y los datos quedan intactos |
| RF-NUC-133 | **Panel de copias** NUEVO | v1 | `/admin/backups` lista las copias (fecha, tamaño, tipo, resultado) y permite lanzar una ahora. **No** permite descargar volcados desde la web: contienen datos de todos los hogares y el administrador de la instancia no debe poder leer hogares ajenos desde fogarr; se obtienen del volumen. Pantalla `solo web` |
| RF-NUC-134 | **Exportación por hogar** NUEVO | v1 | `OWNER` solicita la exportación (pantalla `solo web`); un trabajo genera un ZIP con `manifest.json` (versión de fogarr, fecha, módulos incluidos, versión del formato), `core.json` (hogar, miembros sin correos ajenos, módulos, recordatorios, costes, actividad), un `<moduleId>.json` por módulo **incluidos los desactivados** (lo produce su `providers.export`) y la carpeta `attachments/` con los ficheros originales normalizados. Al terminar se notifica al solicitante; el ZIP se descarga solo por `OWNER`, caduca a los 7 días y solo existe una exportación viva por hogar. Los importes van en céntimos y las fechas según `04-convenciones.md` |
| RF-NUC-135 | **Exportación tabular** NUEVO | futuro | CSV por módulo además del JSON (lo decide cada módulo) |
| RF-NUC-136 | **Importar una exportación en otra instancia** NUEVO | futuro | `fogarr import-household <zip>`. El formato de RF-NUC-134 se versiona pensando en ello |

### 3.16 Servidor MCP y API para agentes

El servidor MCP y sus herramientas son **v1** (decisión `0008`, punto 3): no forman parte del MVP ni condicionan el corte con killbill. Las claves de API y la API REST para scripts siguen en el MVP.

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-140 | **Claves de API personales** [KB+] (en killbill: token JWT sin estado, no revocable y válido como cookie de navegador) | MVP | En `/account/api-keys` el usuario crea una clave con nombre, caducidad (30, 90 —por defecto—, 365 días) y ámbito opcional a un hogar. La clave (`fgr_…`) se muestra **una sola vez** junto con un fragmento de configuración genérico para clientes MCP (URL `…/api/mcp` + cabecera `Authorization: Bearer`), sin nombrar ningún cliente concreto. Se guarda solo el hash. La lista muestra nombre, prefijo, ámbito, creación, **último uso** y caducidad, y permite revocar al instante. Una clave **no** sirve como cookie de sesión ni puede crear otras claves, cambiar la contraseña o acceder a `/admin`. Los invitados no pueden crearlas. Gestionarlas exige **sesión web**: ni una clave ni una credencial de dispositivo pueden hacerlo. Las respuestas llevan `Cache-Control: private, no-store` |
| RF-NUC-141 | **Claves de solo lectura** NUEVO [AMPLÍA] | v1 | Una clave marcada «solo lectura» solo pasa permisos `*.read`; toda escritura devuelve 403 `API_KEY_READ_ONLY` |
| RF-NUC-142 | **API REST `/api/v1` como contrato** NUEVO | MVP | La API es la única vía por la que la aplicación y la web leen y escriben (la web es una SPA sin lectura «por dentro»), y la misma que usan los scripts con una clave: mismas rutas, mismas validaciones y mismos permisos del usuario. Se define una sola vez como contrato oRPC (`packages/core/src/contract/` para el núcleo, compuesto en `@fogarr/api`) y se sirve desde un único manejador (apartado 5). Formato de respuesta y de error de `05-clientes-y-api.md` §2.2: recurso directo, colecciones `{ items, nextCursor }` y errores con `code`. Una clave acotada al hogar A recibe 404 en cualquier ruta del hogar B. Para terceros es REST corriente: no necesitan oRPC ni TypeScript |
| RF-NUC-143 | **Servidor MCP** [KB+]. `POST /api/mcp` (Streamable HTTP) | v1 (antes MVP; `0008`, punto 3) | Acepta solo `Authorization: Bearer fgr_…`. Funciona **sin estado de sesión en memoria** (en killbill las sesiones vivían en un `Map` y se perdían en cada reinicio): reiniciar el contenedor no obliga al cliente a reinicializar. Las herramientas llaman a los servicios directamente con un `HouseholdContext` de `actor.kind = "api"`, no por HTTP a `localhost`. La aplicación no incluye ni usa MCP, y una credencial de dispositivo (`fgd_…`) se rechaza en `/api/mcp` |
| RF-NUC-144 | **Herramientas por módulo y por hogar** [KB+] | v1 (antes MVP; `0008`, punto 3) | `tools/list` devuelve las herramientas del núcleo y las de los módulos no retirados en la instancia; si la clave está acotada a un hogar, solo las de sus módulos activos. **Toda** herramienta de hogar recibe `householdId` explícito (opcional solo si la clave está acotada), corrigiendo la dependencia de killbill del «espacio activo». Llamar a una herramienta de un módulo inactivo en ese hogar devuelve un error `MODULE_DISABLED` legible. Los importes viajan en unidades con decimales (euros), como en killbill |
| RF-NUC-145 | **Herramientas del núcleo** [KB+] | v1 (antes MVP; `0008`, punto 3) | `core_ping` (devuelve de verdad la identidad: usuario, ámbito de la clave, versión), `core_list_households` (equivale a `list_spaces` de killbill: hogares, tipo, estado, mi rol, módulos activos), `core_get_household` (miembros con `memberId`, nombre y rol). v1: `core_list_reminders`, `core_create_reminder`, `core_complete_reminder`, `core_list_calendar`, `core_search` |
| RF-NUC-146 | **Recursos y plantillas** [KB+] | v1 | Recurso `fogarr://households`. Los módulos pueden registrar recursos y *prompts* (los tres de killbill pasan a Gastos y Listas). Los argumentos declarados como opcionales lo son de verdad en el esquema |
| RF-NUC-147 | **Pruebas de extremo a extremo de cada herramienta** NUEVO | v1 (antes MVP; `0008`, punto 3) | El CI ejecuta cada herramienta registrada al menos una vez contra servicios reales con un cliente MCP en memoria (killbill solo comprobaba que estaban registradas, de ahí sus tres herramientas rotas) |
| RF-NUC-148 | **Trazabilidad** NUEVO | v1 | Las acciones hechas con clave quedan en la actividad con `actorKind = "api"`; límite de 120 peticiones por minuto y clave (429) |
| RF-NUC-149 | **Descripción OpenAPI** NUEVO | MVP (antes «futuro»: la arquitectura la genera del contrato) | `GET /api/v1/openapi.json` (OpenAPI 3.1) se genera del contrato con `pnpm api:generate` y se versiona en `packages/api/openapi.json`; el CI falla si el fichero versionado no coincide con el contrato |
| RF-NUC-150 | **OAuth para clientes MCP** NUEVO | futuro | Alta de clientes MCP por OAuth 2.1 (sin copiar claves a mano), necesario para conectores de asistentes en la nube |

### 3.17 Dispositivos, compatibilidad de la API y uso sin conexión

Requisitos que añade la revisión 2 de la arquitectura (`05-clientes-y-api.md` §3, §4 y §6; `03-tenancy-y-seguridad.md` §5.2 y §5.3, normativos). Se numeran a continuación de los existentes. «(aplicación)» indica que el criterio se cumple en `apps/mobile`.

| ID | Requisito | Prio. | Criterios de aceptación |
|---|---|---|---|
| RF-NUC-151 | **Metadatos de la instancia** NUEVO. `GET /api/v1/meta`, pública | MVP | Devuelve `{ app: "fogarr", serverVersion, api: { version, revision, minClientRevision }, instanceName, features: { push, ocr, ephemeral, oidc, devicePairing } }` (`devicePairing`: si se puede emparejar, RF-NUC-153), sin datos sensibles (ni número de usuarios ni de hogares). Toda respuesta de `/api/v1` lleva la cabecera `X-Fogarr-Api-Revision`. Es lo primero que llama la aplicación al conectar y en cada arranque |
| RF-NUC-152 | **Conectar con el servidor** NUEVO (aplicación) | v1 | Primera pantalla: «Dirección de tu servidor» y «Escanear código QR». La dirección se normaliza (se añade `https://` si falta, se quita la barra final, se admite subruta). `http://` solo se acepta hacia redes locales (rangos privados, `localhost`, `*.local`, `*.lan`, `*.home.arpa`) y tras un aviso explícito; nunca hacia Internet. La aplicación llama a `meta`, valida `app === "fogarr"` (si no: «En esta dirección no hay un servidor de fogarr») y muestra el nombre de la instancia para confirmar. No existe la opción de ignorar errores de certificado. v1 admite un servidor emparejado por instalación |
| RF-NUC-153 | **Emparejar desde el móvil** NUEVO (flujo A: código de autorización con PKCE). Página web `/pair` | MVP | La aplicación abre `{url}/pair?challenge=…&state=…&device=…&platform=…` en el navegador del sistema (nunca en un WebView incrustado). `/pair` es una página de la SPA que exige sesión web (inicio de sesión normal, con 2FA u OIDC si procede), muestra el nombre y la plataforma del dispositivo y pide confirmación explícita. Los parámetros de `/pair` se validan antes de enseñar nada (reto de 43 caracteres base64url; `state` de 8 a 128 caracteres `[A-Za-z0-9._~-]`; nombre de 1 a 60; plataforma `ios` o `android`; un parámetro repetido o `method` distinto de `S256` invalida la petición) y abrir la página no crea nada. Al confirmar, la página crea el código con `POST /api/v1/devices/pairings` (con la cookie de sesión, el origen propio y `{ codeChallenge, codeChallengeMethod?: "S256", deviceName, platform }`; devuelve `{ code, expiresAt, serverUrl }`) y navega a `fogarr://pair?code=…&state=…`, que es la única redirección admitida: el destino está fijo en el código de la web, no se lee de la URL ni lo devuelve el servidor. La aplicación canjea el código en `POST /api/v1/devices/token { grant: "pairing_code", code, codeVerifier }`. PKCE es siempre S256 (`plain` no existe). El código (256 bits; nadie lo teclea) es de un solo uso (actualización condicional sobre `consumedAt`), caduca a los 5 minutos, se guarda solo como sha256 y no sirve sin el `codeVerifier`: un canje con el verificador incorrecto o ausente **quema el código**. El dispositivo nace con el nombre y la plataforma aprobados en `/pair`, diga lo que diga el canje. Cualquier código que no sirva (desconocido, usado, caducado, verificador incorrecto) responde el mismo 403 `PAIRING_CODE_INVALID`. Canje limitado a 10 intentos por IP cada 10 minutos; crear códigos, a 30 por usuario cada 10 minutos. Los invitados no pueden emparejar. Con `FOGARR_DEVICE_PAIRING=off`, la creación del código y el canje responden 403 `FEATURE_DISABLED`, `/pair` muestra ese error y la web no ofrece la opción |
| RF-NUC-154 | **Emparejar con código QR** NUEVO (flujo B). `/account/devices` → «Añadir dispositivo» | MVP | Un usuario con sesión web genera el código (`POST /api/v1/devices/pairings`); la web muestra un QR con `fogarr://pair?server=<FOGARR_URL>&code=<código>` y el mismo código en texto (8 caracteres sin ambigüedades, del alfabeto `ABCDEFGHJKMNPQRSTVWXYZ23456789`; se enseña como `ABCD-2345` y se admite tecleado con guion, espacios o minúsculas). Solo vale el código que está en pantalla: generar otro anula los anteriores sin canjear del mismo usuario. El canje exige `device.name` y `device.platform` (sin ellos, error de validación que no gasta el código). La aplicación lo escanea, llama a `meta` de ese servidor, muestra «Vas a conectarte a *Casa* (casa.ejemplo.org) como *Ana*» y, al confirmar, canjea con `{ grant: "pairing_code", code, device: { name, platform, … } }`. Misma caducidad, mismo uso único y mismo límite que en RF-NUC-153. Los parámetros de `fogarr://` y el contenido del QR se validan con zod |
| RF-NUC-155 | **Credenciales de dispositivo** NUEVO | MVP | El canje crea una fila en `core_device` y devuelve `{ deviceId, accessToken, accessTokenExpiresAt, refreshToken, user }`. *Token* de acceso opaco (`fgd_a_…`), válido 1 hora; *token* de refresco opaco (`fgd_r_…`), que **rota en cada uso** y caduca a los 90 días sin uso; de ambos se guarda solo el sha256. Al renovar, el *token* de refresco anterior sigue valiendo 60 segundos; dentro de ese margen se emite un par nuevo y vale la última respuesta, sin alargar el margen; presentar el anterior pasado el margen, o cualquiera más antiguo (el servidor conserva sus sha256 en `core_device_refresh_history`), revoca el dispositivo (`REUSE_DETECTED`), lo anota en el historial de seguridad y notificará al usuario cuando existan las notificaciones. Un *token* de refresco desconocido responde 401 `UNAUTHORIZED`; renovar está limitado a 30 por IP cada 10 minutos y no depende de `FOGARR_DEVICE_PAIRING`. Un *token* de acceso caducado o desconocido responde 401 `UNAUTHORIZED`, sin distinguir el motivo; el de un dispositivo revocado, 401 `DEVICE_REVOKED`. Tras 20 `Bearer` fallidos por IP en 5 minutos, 429 `RATE_LIMITED` (solo cuentan los fallos: un *token* válido no se bloquea). No son JWT: cada petición consulta `core_device`, así que revocar es inmediato. `resolveActor` es el único código que lee credenciales: si hay cabecera `Authorization`, la cookie se ignora y un *token* inválido devuelve 401 sin probar otras vías. Una credencial de dispositivo da los mismos permisos que la sesión web del usuario, salvo administrar la instancia y la seguridad de la cuenta (contraseña, 2FA, claves de API, emparejar otros dispositivos), que exigen sesión web. (aplicación) Las credenciales se guardan en `expo-secure-store` y se renuevan de forma serializada cuando faltan menos de 5 minutos para caducar o al recibir 401 |
| RF-NUC-156 | **Lista y revocación de dispositivos** NUEVO | MVP | `/account/devices` (web) lista los dispositivos del usuario (nombre, plataforma, versión de la aplicación, último uso, avisos activados) y permite revocar cada uno, con confirmación; solo los propios (el de otra persona responde 404). Revocar borra también su *token* push. En la aplicación, «Desvincular este dispositivo» llama a `DELETE /api/v1/me/devices/current`. El administrador de la instancia puede revocar los de cualquier usuario (RF-NUC-18). Revocación automática: al eliminar o desactivar al usuario (`USER_DISABLED`: en la primera petición del dispositivo tras la desactivación; reactivar la cuenta no lo recupera), al detectar reutilización de un *token* de refresco, a los 90 días sin uso (`EXPIRED`; lo aplica también la limpieza horaria), al restablecer la contraseña y, si el usuario lo deja marcado, al cambiarla (RF-NUC-13). Emparejar y revocar quedan en el historial de seguridad del usuario, visible en `/account/security` [AMPLÍA], y se notifican por correo si hay SMTP |
| RF-NUC-157 | **Efecto de la revocación** NUEVO (aplicación) | v1 | La siguiente petición del dispositivo recibe 401 `DEVICE_REVOKED`; la aplicación borra las credenciales, la base de datos local, la cola de escrituras y las imágenes pendientes, y vuelve a la pantalla de conexión. El servidor borra el *token* push del dispositivo |
| RF-NUC-158 | **Compatibilidad entre versiones** NUEVO | MVP en el servidor; v1 en la aplicación | Dentro de `/api/v1` el contrato del núcleo solo cambia de forma aditiva; cada procedimiento declara `since` y `pnpm api:check` lo verifica en CI. La aplicación envía `X-Fogarr-Client: mobile/<versión> (<plataforma>; build <n>; api <revisión>)`; la web, `web/<versión>`. Si la revisión del cliente es menor que `minClientRevision`, el servidor responde 426 `CLIENT_TOO_OLD` y la aplicación muestra la pantalla bloqueante «Actualiza la aplicación» con enlace a la tienda. Si la revisión del servidor es menor que `MIN_SERVER_REVISION`, la aplicación muestra la pantalla bloqueante «Tu servidor es demasiado antiguo para esta versión de la aplicación», con enlace a la guía de actualización y sin borrar nada local. Dentro del margen: la aplicación oculta con `useServerSupports` lo que el servidor no tiene, e ignora los campos y los valores de enumerado que no conoce (los enumerados de salida del núcleo son abiertos y todo `switch` sobre ellos tiene rama por defecto) |
| RF-NUC-159 | **«Abrir en la web»** NUEVO (aplicación) | v1 | Para toda pantalla `solo web`, todo módulo sin pantallas nativas y toda ruta que la aplicación no conoce, la aplicación muestra una pantalla estándar que abre esa misma ruta del servidor en el navegador del sistema. La web y la aplicación comparten la jerarquía de rutas (`/h/{householdId}/…`): un enlace, una notificación o un `href` de entidad valen para las dos |
| RF-NUC-160 | **Idempotencia de escrituras** NUEVO | MVP | La cadena de guardas de `@/core/http` acepta la cabecera `Idempotency-Key` (texto imprimible sin espacios, de 1 a 128 caracteres; si no, 422) en los procedimientos marcados `offline: true`, entre ellos la subida de adjuntos; en los demás la ignora y no guarda nada. (a) **Un solo efecto**: la clave se reserva en `core_idempotency_key` antes de ejecutar, así que de varias peticiones simultáneas con la misma clave ejecuta una sola; las demás esperan su respuesta hasta 10 segundos y, si sigue en curso, reciben 409 `CONFLICT` con `data.reason = "idempotency-in-progress"` y `retryAfterSeconds`. (b) **Misma respuesta**: si el procedimiento termina bien, guarda el estado y el cuerpo 30 días y, ante un reenvío, devuelve la misma respuesta con la cabecera `Idempotent-Replayed: true`, sin repetir el efecto. (c) **Los errores no se guardan**: tras un 4xx o un 5xx la clave queda libre y el reintento vuelve a ejecutar (sobre un objetivo ya borrado, cada reintento recibe su 404). (d) **De quién es la clave**: del hogar, del procedimiento, del usuario y de la petición (se guarda el sha256 de la entrada, no la entrada); con otro usuario o con otra entrada responde 409 `CONFLICT` con `data.reason = "idempotency-key-reused"`, nunca la respuesta guardada. Un actor sin cuenta no puede usar claves (la cabecera se ignora). (e) **Sin secretos guardados**: ningún procedimiento `offline: true` devuelve tokens, códigos ni contraseñas, y los que los emiten (emparejamiento, invitaciones, registro, contraseña) no pueden marcarse `offline`; lo verifica una prueba del contrato. (f) La respuesta se guarda después de la transacción del servicio: si el proceso muere entre ambas, la reserva caduca a los 60 segundos y el reintento ejecuta de nuevo, por lo que todo procedimiento `offline` es además una operación de intención (`05-clientes-y-api.md` §6.4). (g) `openapi.json` declara la cabecera y la marca `x-fogarr-offline` en esos procedimientos. Las creaciones `offline: true` aceptan además un `id` generado en el cliente (cuid2), cuyo formato valida el servidor (la subida de adjuntos no: su `id` lo genera el servidor) |
| RF-NUC-161 | **Sincronización por revisión de hogar** NUEVO. `GET …/sync` | v1 (la necesita Listas en la aplicación) | `recordChange(tx, ctx, ref, op)` incrementa `core_household.syncRevision` y anota el cambio en `core_sync_change` dentro de la misma transacción que la escritura. `GET /api/v1/households/{id}/sync?scope=&since=` devuelve `{ revision, changes: [{ entityType, id, op, data? }], hasMore, reset }`, donde `data` tiene el mismo esquema que la API normal y los borrados no llevan datos. Sin `since`, o con uno anterior a los 90 días que se conserva el registro, responde `reset: true` y una instantánea completa paginada. Pasa por `getHouseholdContext` y por los permisos del módulo del ámbito como cualquier lectura. El núcleo no declara ámbito propio en v1: su nivel sin conexión es `queue`. Un test del núcleo compara, para cada módulo de nivel `replica`, la réplica reconstruida con la lectura directa |
| RF-NUC-162 | **Cola de escrituras y «Pendientes»** NUEVO (aplicación) | v1 | Hay una única cola (`outbox`, en `apps/mobile/src/core/outbox`); los módulos no crean la suya. Solo admite procedimientos `offline: true`. La escritura se aplica de forma optimista y se marca «pendiente de enviar». La cola se vacía en orden, una operación cada vez por hogar, al recuperar la conexión, al volver a primer plano y al abrir la aplicación; si la operación lleva foto, primero se sube el adjunto. Errores transitorios (sin red, 5xx, 429, 408): reintento con espera creciente. 401: renovar el *token* y reintentar. 404: se descarta sin molestar. Otros 4xx: la operación pasa a `FAILED`, se deshace el cambio optimista y aparece en la pantalla «Pendientes» (`/pending`: reintentar, editar o descartar). La carcasa muestra el contador global «N cambios pendientes». Operaciones del núcleo que se pueden encolar: subir un adjunto y completar un recordatorio. El vaciado con la aplicación cerrada no forma parte de v1 |
| RF-NUC-163 | **Lectura sin conexión** NUEVO (aplicación, nivel `cache`) | v1 | Todo lo del núcleo ya consultado (hogares, miembros, panel, agenda, bandeja, actividad) se ve sin conexión desde la caché de consultas persistida en SQLite (máximo 7 días), con la marca «Sin conexión · actualizado hace 2 h». Las acciones que exigen conexión se muestran deshabilitadas. Los datos locales se particionan por servidor y se borran al desvincular o revocar el dispositivo |
| RF-NUC-164 | **Resolver entidades para los clientes** NUEVO | MVP | `POST /api/v1/households/{id}/entities/resolve` recibe una lista de `EntityRef` y devuelve `{ ref, title, subtitle?, icon, href }` por cada una, con el título ya traducido y el `href` del descriptor. Omite las entidades que no existen, las de módulos inactivos y las que el miembro no puede ver. Lo usan la web y la aplicación para pintar procedencias, destinos de notificación y enlaces entre módulos |

## 4. Modelo de datos

Convenciones de `02-arquitectura-modular.md` §5 y `04-convenciones.md`: identificadores `cuid`, instantes `timestamptz(3)`, fechas civiles `date`, tablas `core_*`, todas las tablas de hogar con `householdId NOT NULL` (`ON DELETE CASCADE`) y un índice que empieza por él. Solo se detallan los campos; `createdAt`/`updatedAt` se dan por incluidos donde aplica. Las tablas se crean con las migraciones SQL de `apps/server/migrations/core/`; las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`.

### 4.1 Identidad (gestionadas en parte por Better Auth)

**`core_user`** (`User`)

| Campo | Tipo | Notas |
|---|---|---|
| `id` | cuid | Se conserva el de killbill al migrar |
| `name` | text | |
| `email` | text, único, anulable | Siempre en minúsculas. `NULL` solo si `isGuest` |
| `emailVerified` | boolean | |
| `image` | text, anulable | Emoji o id de adjunto del hogar personal |
| `locale` | text, anulable | `es` \| `gl` \| `en` |
| `isInstanceAdmin` | boolean | Se relee de la BD en cada acción de administración |
| `isGuest` | boolean | Usuario sombra |
| `upgradedAt` | timestamptz, anulable | |
| `disabledAt` | timestamptz, anulable | [AMPLÍA] Desactivación por el administrador (RF-NUC-18) |
| `lastSeenAt` | timestamptz, anulable | [AMPLÍA] Se actualiza como mucho una vez por hora |

**`core_session`**, **`core_account`** (hash de contraseña scrypt o bcrypt heredado), **`core_verification`** (enlaces de restablecimiento y de fijar contraseña), **`core_api_key`**: esquema de Better Auth. `core_api_key` usa además: `name`, `prefix`, `expiresAt`, `lastUsedAt`, y en `metadata` `{ householdId?: string, readOnly?: boolean }`. **`core_two_factor`** [AMPLÍA]: tabla del plugin `twoFactor` (secreto cifrado y códigos de recuperación), no listada en arquitectura.

**`core_device`** (`Device`) y **`core_device_pairing`** (`DevicePairing`): tal como están definidas en `03-tenancy-y-seguridad.md` §5.2 (normativo, no se repiten). Son del usuario, no del hogar (`userId`, `ON DELETE CASCADE`): un dispositivo ve todos los hogares de su usuario. `core_device` guarda solo los sha256 de los *tokens* de acceso y de refresco, el *token* push (secreto), la revisión de API con la que se compiló la aplicación y la revocación (`revokedAt`, `revokedReason`). Sustituyen a la tabla `core_push_subscription` de la revisión 1.

**`core_security_event`** [AMPLÍA]: `id`, `userId` (`Cascade`), `kind text` (`device.paired`, `device.revoked`, `device.reuseDetected`), `deviceId` anulable, `ip`, `detail jsonb`, `createdAt`; índice `(userId, createdAt DESC)`. Respalda el «historial de seguridad del usuario» que exige `03-tenancy-y-seguridad.md` §5.2 y para el que arquitectura no define tabla (RF-NUC-156).

### 4.2 Hogares, miembros, invitaciones y módulos

**`core_household`** y **`core_member`**: tal como están definidos en `03-tenancy-y-seguridad.md` §1 (normativo), incluida `Household.syncRevision` (entero; revisión de sincronización, RF-NUC-161). Ampliaciones propuestas [AMPLÍA]: `Household.icon text?` (emoji o nombre lucide) y `Member.preferences jsonb?` (orden y visibilidad de widgets, módulos de la barra inferior, primeros pasos descartados; RF-NUC-04 y RF-NUC-65).

Restricciones adicionales (en la migración, junto a su tabla):

- `CHECK (type = 'EPHEMERAL' OR "expiresAt" IS NULL)`.
- `CHECK (type <> 'PERSONAL' OR status = 'ACTIVE')`.
- Índice único parcial `core_member (householdId) WHERE role = 'OWNER' AND status = 'ACTIVE'` **no** se usa (puede haber varios propietarios); la regla «al menos uno» se garantiza en el servicio con bloqueo de fila.
- `CHECK (status <> 'ACTIVE' OR "userId" IS NOT NULL OR role IN ('MEMBER','LIMITED'))`: un miembro **activo** sin cuenta solo puede ser `MEMBER` o `LIMITED`. (Los miembros de baja pueden quedar con `userId = NULL` y cualquier rol tras borrarse la cuenta.)

**`core_household_invite`** (`HouseholdInvite`)

| Campo | Tipo | Notas |
|---|---|---|
| `id`, `householdId` | | |
| `tokenHash` | text, único | sha256 hex |
| `tokenPrefix` | text | 8 primeros caracteres |
| `kind` | enum `core_invite_kind` (`MEMBER`, `GUEST`) | |
| `role` | `MemberRole` | Rol a conceder. `GUEST` si y solo si `kind = GUEST`; nunca `OWNER` |
| `claimMemberId` | FK `Member`, anulable, `SetNull` | Vincular a un miembro sin cuenta |
| `maxUses` | int | `CHECK (maxUses BETWEEN 1 AND 50)` |
| `usedCount` | int, por defecto 0 | `CHECK (usedCount <= maxUses)` |
| `expiresAt` | timestamptz | Obligatorio |
| `revokedAt` | timestamptz, anulable | |
| `sentToEmail` | text, anulable | Solo informativo (RF-NUC-49) |
| `createdByMemberId` | FK `Member`, `SetNull` | |

Índice `(householdId, createdAt)`.

**`core_household_module`** (`HouseholdModule`): `householdId`, `moduleId text`, `enabled boolean`, `settings jsonb`, `enabledAt`, `disabledAt`; clave primaria `(householdId, moduleId)`.

**`core_member_module_access`** (`MemberModuleAccess`): `householdId`, `memberId` (FK, `Cascade`), `moduleId text`, `access` enum `core_module_access` (`NONE`, `READ`, `WRITE`); clave primaria `(memberId, moduleId)`; índice `(householdId, memberId)`.

### 4.3 Adjuntos, recordatorios, notificaciones, calendario, actividad

**`core_attachment`** y **`core_attachment_link`**: campos de `02-arquitectura-modular.md` §6.3. Restricciones: `core_attachment_link` único `(attachmentId, refModule, refType, refId, role)`; índice `(householdId, refModule, refType, refId)`; `role` texto con `CHECK` sobre la lista cerrada; `attachmentId` `ON DELETE CASCADE`; `uploadedByMemberId` `SET NULL`. Índice `core_attachment (householdId, sha256)` para detectar resubidas del mismo fichero.

**`core_reminder`** (`Reminder`)

| Campo | Tipo | Notas |
|---|---|---|
| `id`, `householdId` | | |
| `refModule`, `refType`, `refId` | text, anulables | Los tres o ninguno (`CHECK`). `NULL` = recordatorio manual |
| `kind` | text | `<ownerId>.<clave>`; `core.manual` para los manuales |
| `title` | text, anulable | Texto escrito por el usuario (recordatorios manuales). `CHECK`: exactamente uno de `title` / `titleKey` |
| `titleKey`, `titleParams` | text / jsonb, anulables | Clave i18n del módulo y sus parámetros; el servidor los resuelve al idioma de cada destinatario (API, agenda, avisos) y al del hogar en el feed ICS |
| `notes` | text, anulable | |
| `dueDate` | date, anulable | `CHECK`: exactamente uno de `dueDate` / `dueAt` |
| `dueAt` | timestamptz, anulable | |
| `recurrence` | jsonb, anulable | `{ unit, every, anchor, until? }` validado con zod |
| `leadTimes` | int[] | Minutos; por defecto `{10080,1440}`; máximo 5 valores |
| `status` | enum `core_reminder_status` (`PENDING`, `DONE`, `SKIPPED`, `CANCELLED`) | |
| `snoozedUntil` | timestamptz, anulable | |
| `completedAt`, `completedByMemberId` | anulables; FK `SetNull` | |
| `createdByMemberId` | FK `SetNull`, anulable | `NULL` si lo creó el sistema |
| `dedupeKey` | text, anulable | Único parcial `(householdId, dedupeKey) WHERE dedupeKey IS NOT NULL` |

Índices: `(householdId, status, dueDate)`, `(householdId, status, dueAt)`, `(householdId, refModule, refType, refId)`. Los avisos ya enviados no necesitan columna: se deduplican con `core_notification.dedupeKey = "reminder:<id>:<vencimiento>:<antelación>"`.

**`core_reminder_assignee`**: `householdId`, `reminderId` (`Cascade`), `memberId` (`Cascade`); clave primaria `(reminderId, memberId)`.

**`core_notification`** (`Notification`)

| Campo | Tipo | Notas |
|---|---|---|
| `id`, `householdId` | | |
| `recipientMemberId` | FK `Member`, `Cascade` | |
| `type` | text | `<ownerId>.<suceso>` |
| `titleKey`, `bodyKey` | text | Claves i18n. Se guardan clave y parámetros; el servidor los resuelve al idioma del destinatario al servir la API y al enviar push o correo |
| `params` | jsonb | |
| `refModule`, `refType`, `refId` | text, anulables | Destino del enlace |
| `dedupeKey` | text, anulable | Único parcial `(householdId, recipientMemberId, dedupeKey)` |
| `readAt` | timestamptz, anulable | |
| `pushStatus`, `emailStatus` | enum `core_delivery_status` (`SKIPPED`, `PENDING`, `SENT`, `FAILED`) | |
| `createdAt` | | |

Índice `(householdId, recipientMemberId, readAt, createdAt DESC)`.

**`core_notification_preference`**: `id`, `userId` (`Cascade`), `householdId` (`Cascade`), `scope text` (`reminders` o un `moduleId`; `*` = todo el hogar), `channel` enum `core_notification_channel` (`IN_APP`, `PUSH`, `EMAIL`), `enabled boolean`. Único `(userId, householdId, scope, channel)`. La ausencia de fila significa valor por defecto.

**`core_push_subscription`**: **eliminada** (era de Web Push). El destino del canal `PUSH` es `core_device.pushToken` (apartado 4.1). Las tablas del núcleo sin `householdId` son las de identidad, las de dispositivos y las de instancia.

**`core_calendar_feed`**: `id`, `householdId`, `memberId` (`Cascade`), `tokenHash` único, `tokenPrefix`, `name`, `filters jsonb` (`{ modules?: string[], onlyMine?: boolean, includeAmounts?: boolean }`), `lastAccessedAt`, `revokedAt`.

**`core_activity`**: campos de `02-arquitectura-modular.md` §6.7. `actorMemberId` `SetNull`. Índices `(householdId, createdAt DESC, id DESC)` y `(householdId, refModule, refType, refId, createdAt DESC)`.

**`core_event_outbox`** [AMPLÍA] (ampliación A23; `02-arquitectura-modular.md` §6.11): entregas de eventos pendientes, una fila por evento y suscriptor. `id`, `householdId` (`Cascade`), `event`, `consumer` (módulo suscriptor), `payload jsonb`, `actorMemberId` (`SetNull`), `actorKind`, `occurredAt`, `createdAt`. Índices `(householdId, createdAt)` y `(createdAt, id)`. La escribe `emit` en la transacción de la escritura y la vacía la entrega; sin suscriptores está vacía.

**`core_cost`**: definida en `02-arquitectura-modular.md` §6.8 (normativa, no se repite).

### 4.4 Instancia, API y sincronización

**`core_instance_setting`**: `key text` (clave primaria), `value jsonb`, `isEncrypted boolean`, `updatedAt`. Claves previstas: `version` (versión instalada), `householdCreation`, `defaultAttachmentQuotaMb`, `lastBackup` (`{ at, ok, file, error? }`).

**`core_rate_limit`**: `key text`, `windowStart timestamptz`, `count int`; clave primaria `(key, windowStart)`; un trabajo borra ventanas antiguas.

**`core_idempotency_key`** (`02-arquitectura-modular.md` §6; `05-clientes-y-api.md` §6.4): `householdId`, `key text`, `route text` (nombre del procedimiento), `actorUserId`, `requestHash text` (sha256 del procedimiento y de la entrada; anulable en las filas antiguas), `lockedUntil timestamptz` (reserva de una petición en curso), `responseStatus int` (anulable: `NULL` mientras está en curso), `responseBody jsonb`, `createdAt`; clave primaria `(householdId, key, route)`; CHECK: en curso (sin respuesta y con reserva) o completada (con respuesta y sin reserva); se purga a los **30 días** de `createdAt`, completada o no (`core.maintenance.cleanup`). Solo la escribe la cadena de guardas de `@/core/http`. Respalda la cabecera `Idempotency-Key` de los procedimientos `offline: true`, entre ellos la subida de adjuntos (RF-NUC-160).

**`core_sync_change`** (`02-arquitectura-modular.md` §6.10): `householdId`, `revision int`, `scope text`, `entityType text`, `entityId text`, `op` (`UPSERT` \| `DELETE`), `createdAt`; clave primaria `(householdId, revision)`; índice `(householdId, scope, revision)`. Solo la escribe `recordChange`; se conserva 90 días (`core.sync.prune`).

### 4.5 Tablas nuevas propuestas [AMPLÍA]

**`core_household_export`**: `id`, `householdId`, `requestedByMemberId` (`SetNull`), `status` (`PENDING`, `RUNNING`, `READY`, `FAILED`, `EXPIRED`), `storageKey`, `sizeBytes`, `error`, `createdAt`, `readyAt`, `expiresAt`. Único parcial `(householdId) WHERE status IN ('PENDING','RUNNING')`.

### 4.6 Resumen de ampliaciones respecto a `docs/arquitectura/`

| # | Ampliación | Motivo | Requisito |
|---|---|---|---|
| A1 | Variable `FOGARR_SETUP_TOKEN` | Proteger `/setup` en instancias expuestas | RF-NUC-03 |
| A2 | Ajuste de instancia `householdCreation` | Controlar quién crea hogares | RF-NUC-22 |
| A3 | Columnas `User.disabledAt`, `User.lastSeenAt` | Administración de usuarios | RF-NUC-18 |
| A4 | Columnas `Household.icon`, `Member.preferences` | Selector y personalización | RF-NUC-65 |
| A5 | Tabla `core_two_factor` | La exige el plugin de 2FA | RF-NUC-15 |
| A6 | Tabla `core_household_export` (`core_idempotency_key` ya la recoge arquitectura) | Exportación asíncrona | RF-NUC-134 |
| A7 | `quickActions` en `ModuleDescriptor` (antes, `providers.quickActions` en el manifiesto único) | Botón «+» global en la web y en la aplicación | RF-NUC-66 |
| A8 | Ruta `/h/{id}/documents` | Archivador del hogar | RF-NUC-76 |
| A9 | Marca `readOnly` en claves de API | Claves de solo lectura | RF-NUC-141 |
| A10 | Permisos `core.reminder.delete`, `core.notification.read`, `core.search.use`, `core.apiKey.manage` y eventos añadidos del apartado 9 | Completar la matriz | apartados 7 y 9 |
| A11 | Método opcional `summary(ctx)` en `HouseholdExporter` que devuelva `{ hasMonetaryData: boolean, leaveWarnings(memberId): Warning[] }` | Bloquear el cambio de moneda y avisar al salir sin que el núcleo conozca los módulos | RF-NUC-24, RF-NUC-37 |
| A12 | Transición `ARCHIVED → ACTIVE` (arquitectura dice «reabrible»; el código de killbill la trataba como terminal) | Confirmar el comportamiento | RF-NUC-25 |
| A13 | Tabla `core_security_event` | El historial de seguridad del usuario (emparejar y revocar dispositivos) no tiene tabla en arquitectura | RF-NUC-156 |
| A14 | Rutas `public` del contrato además de `meta` y emparejamiento: `setup.status`, `setup.run`, `invites.claim` con enlace `GUEST` y `calendarFeeds.download` (autenticada por el token del feed) | `05-clientes-y-api.md` §2.2 limita `public` a meta, health y emparejamiento | apartado 5.1 |
| A16 | `core.attachment.upload` y `core.attachment.delete` (propios) con rol mínimo `GUEST` — **aprobada**: recogida en `03-tenancy-y-seguridad.md` §3 y §7, con un tope de 50 subidas al día por hogar para sus invitados | Un invitado fotografía tickets, como en killbill | RF-NUC-70, `02-gastos.md` §7 |
| A17 | `attachments.copyToHousehold` — **aprobada** (`02-arquitectura-modular.md` §6.3) | Pasar un gasto personal con ticket a un hogar compartido | RF-NUC-78 |
| A18 | `completedByMemberId` y `dedupeKey` en el payload de `core.reminder.completed` y `.skipped` — **aprobada** (`02-arquitectura-modular.md` §6.4) | Vehículos y Mantenimiento registran quién hizo la tarea y rotan asignados sin releer el recordatorio | apartado 9.1 |
| A19 | `titleKey` + `titleParams` en `ReminderInput` y en `core_reminder` — **aprobada** (`02-arquitectura-modular.md` §6.4) | Título del recordatorio en el idioma de cada destinatario | RF-NUC-80 |
| A20 | `href` opcional en la salida de `EntityResolver` y convención única `/<moduleId>/go/{entityType}/{entityId}` — **aprobada** (`02-arquitectura-modular.md` §3.1, §3.3 y §6.11) | Enlace canónico de entidades hijas (un repostaje, una garantía) | apartado 5.6 |
| A21 | Regla de `recordCost` cuando el proveedor rechaza — **aprobada** (`02-arquitectura-modular.md` §6.8, regla 7) | El módulo de origen no falla | RF-NUC-129 |
| A22 | Ruta `public` `invites.preview` (`POST /api/v1/invites/preview`), con límite de peticiones | Sin renderizado en servidor, la página `/i/{token}` necesita una ruta de API para la vista previa (`docs/decisiones/0003-servidor-hono-y-web-vite.md` §4); se suma a las rutas `public` de A14 | RF-NUC-47, apartado 5.1 |
| A23 | Tabla `core_event_outbox` y emisión dentro de la transacción (arquitectura decía «tras confirmar») — pendiente de confirmar (`docs/decisiones/0010-bus-de-eventos.md`) | Que un proceso que cae tras confirmar no pierda la auditoría ni la entrega | RF-NUC-110, apartado 9 |
| A24 | Ruta `notifications.unreadCount` (`GET H/notifications/unread-count`) y campo `hasUnreadNotifications` en `households.list` — pendiente de confirmar (`docs/cambios/2026-12-09-notificaciones-en-la-web.md`) | El contador de la campana y el punto del selector (RF-NUC-90) no tenían de dónde salir sin descargar la bandeja | apartado 5 |
| A15 | Rutas del núcleo no listadas en `03-tenancy-y-seguridad.md` §5.2: `devices.testPush` y las de administración `adminDevices.*` | Aviso de prueba y revocación por el administrador | RF-NUC-91, RF-NUC-18 |

## 5. API

La API `/api/v1` es **el contrato** que consumen la web (una SPA: no tiene otra vía de datos) y la aplicación, además de los scripts con clave de API. No hay rutas HTTP sueltas para datos de negocio, y desaparece `defineRoute`: cada ruta es un **procedimiento del contrato** oRPC.

- **Dónde vive**: la parte del núcleo se define en `packages/core/src/contract/` (`coreContract`), se compone con la de los módulos en `packages/api/src/contract.ts` y la sirve un único manejador oRPC (`OpenAPIHandler`, creado en `apps/server/src/core/http/handler.ts`) que `apps/server/src/app.ts` monta en Hono bajo `/api/v1` (`02-arquitectura-modular.md` §2.1). `@/core/http` aplica a toda ruta, leyendo los metadatos del contrato: actor (`resolveActor`: cookie, credencial de dispositivo o clave de API) → versión mínima del cliente → `getHouseholdContext` → módulo activo → permiso → límite de peticiones → idempotencia → manejador de una línea que llama al servicio → traducción de errores.
- **Procedimiento**: `contract.core.<recurso>.<acción>`; las tablas lo dan sin el prefijo `contract.core.`. Es también el `operationId` de OpenAPI y la clave de consulta de TanStack Query.
- **Metadatos**: permiso (o `public`), `since` y `offline`. **Todos los procedimientos de este apartado son `since: 1`** y `offline: false`, salvo los marcados «`offline`».
- **Entrada**: un único objeto zod que reúne parámetros de ruta, de consulta y cuerpo; toda ruta de hogar incluye `householdId`.
- **Salida**: siempre con esquema. Un recurso se devuelve directamente (sin envoltorio `{ data }`); una colección, como `{ items, nextCursor }`; una acción sin resultado, 204.
- **Errores**: formato de oRPC, `{ defined, code, status, message, data }`. Los comunes (`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `VALIDATION_ERROR`, `RATE_LIMITED`, `CLIENT_TOO_OLD`, `DEVICE_REVOKED` y `HOUSEHOLD_NOT_WRITABLE`, que la cadena de guardas puede devolver en cualquier escritura de hogar) están en `commonErrors`; los propios del núcleo que cita el apartado 3 (`SETUP_ALREADY_DONE`, `LAST_OWNER`, `INVITE_EXHAUSTED`…) los declara cada procedimiento con `.errors()`. `message` llega en el idioma del usuario, para los clientes que no conozcan el código.
- **Enumerados de salida abiertos** (`openEnum`): tipo y estado de hogar, rol y estado de miembro, estado de invitación, de recordatorio, de coste y de exportación, y plataforma de dispositivo.
- **Texto compuesto por el servidor** (título y cuerpo de notificaciones, resúmenes de actividad, títulos de entidades resueltas, nombre de los módulos en `households.get`): viaja ya traducido.
- Importes en céntimos; instantes ISO 8601 UTC; fechas civiles `YYYY-MM-DD`.
- «Sesión web» en la columna de permiso significa que el procedimiento solo admite la cookie de sesión: con una clave de API o una credencial de dispositivo responde 403 (`03-tenancy-y-seguridad.md` §5.3). `RouteMeta` no tiene una marca para ello; lo comprueba el servicio a partir de `ctx.actor`.
- `H` = `/api/v1/households/{householdId}`.

Fuera del contrato (no pasan por la cadena de guardas; las monta directamente `apps/server/src/app.ts`): `GET /api/health` (`{ status, version, db }`, sin autenticación), `/api/auth/*` (Better Auth, tras una lista blanca: hoy solo el inicio y el cierre de sesión; 2FA y OIDC se abrirán con sus cambios; **solo lo usa la web**, con el cliente `better-auth/react`. El registro, el perfil y el cambio y el restablecimiento de contraseña NO van por aquí: son rutas del contrato, `registration.register`, `me.update`, `me.changePassword` y `passwordReset.complete`) y `/api/mcp`. `GET /api/v1/openapi.json` (documento generado del contrato) lo sirve el mismo manejador de `/api/v1`. Cualquier otra ruta bajo `/api/*` devuelve 404 con el formato de error de la API; el resto de rutas `GET` devuelven los estáticos de la web o, como respaldo, su `index.html`.

### 5.1 Públicas, de cuenta y de dispositivos

| Procedimiento | Método y ruta | Permiso / requisito | Descripción |
|---|---|---|---|
| `meta.get` | `GET /api/v1/meta` | `public` | Identidad del servidor y negociación de versiones (RF-NUC-151) |
| `setup.status` · `setup.run` | `GET /api/v1/setup` · `POST /api/v1/setup` | `public`, solo sin usuarios | Estado y ejecución del asistente (RF-NUC-02). Solo lo usa la web |
| `invites.preview` | `POST /api/v1/invites/preview` | `public`, con límite de peticiones | Entrada `{ token }`. Devuelve `{ status: "valid" \| "revoked" \| "expired" \| "exhausted" \| "closed", kind?, household?: { name, type }, invitedBy?, role?, alreadyMember?, householdId? }` sin consumir usos (RF-NUC-47; A22). `kind`, `household`, `invitedBy` y `role` solo con sesión y enlace válido; `alreadyMember`, solo con sesión; `householdId`, solo si ya es miembro. Token desconocido o mal formado → 404. Solo lo usa la web, y exige el origen propio |
| `registration.register` | `POST /api/v1/register` | `public`, con límite de peticiones, según `FOGARR_REGISTRATION` | Entrada `{ name, email, password, locale?, inviteToken? }`. Con `inviteToken`, crea la cuenta y la une al hogar consumiendo un uso. Devuelve 202 `{ accepted: true }`, igual exista o no el correo; no abre sesión (RF-NUC-10). Errores: 403 `REGISTRATION_CLOSED`, 403 `INVITE_REQUIRED`, 409 `HOUSEHOLD_FULL`. Solo lo usa la web, y exige el origen propio |
| `invites.claim` | `POST /api/v1/invites/claim` | actor autenticado, o `public` si el enlace es `GUEST` | Entrada `{ token, displayName? }`. Devuelve `{ householdId, alreadyMember, guestRecoveryUrl? }`. Solo lo usa la web |
| `me.get` · `me.update` | `GET /api/v1/me` · `PATCH /api/v1/me` | actor autenticado | Perfil; incluye `households[]` con rol, estado y no leídas. `me.update` recibe `{ name?, image?, imageAttachmentId?, locale?, applyNameToHouseholds? }` (RF-NUC-12) y devuelve el perfil; `image` es un único emoji o `null`, e `imageAttachmentId`, un adjunto de imagen propio del hogar personal o `null`; el perfil lo devuelve en `imageAttachment` |
| `me.changePassword` | `POST /api/v1/me/password` | sesión web, con límite de peticiones | Entrada `{ currentPassword, newPassword, revokeDevices? }` (omitido equivale a `true`). Devuelve `{ revokedSessions, revokedDevices }` (RF-NUC-13). Errores: 403 `PASSWORD_INCORRECT`. Solo lo usa la web, y exige el origen propio |
| `passwordReset.complete` | `POST /api/v1/password-reset` | `public`, con límite de peticiones | Entrada `{ token, password }`. Devuelve `{ reset: true }`; no abre sesión (RF-NUC-13). Errores: 403 `RESET_LINK_INVALID`. Solo lo usa la web, y exige el origen propio |
| `me.remove` | `DELETE /api/v1/me` | sesión web + contraseña | Borrar cuenta (RF-NUC-17) |
| `me.upgradeGuest` | `POST /api/v1/me/guest-upgrade` | sesión web de invitado | Convertir en cuenta (RF-NUC-52) |
| `apiKeys.list` · `apiKeys.create` · `apiKeys.remove` | `GET/POST /api/v1/me/api-keys` · `DELETE …/{keyId}` | sesión web | Claves de API |
| `devices.createPairing` | `POST /api/v1/devices/pairings` | sesión web (no invitados) | Crea el código de emparejamiento de un solo uso. Flujo B (RF-NUC-154): sin entrada. Flujo A (RF-NUC-153): lo llama la página `/pair` al confirmar, con `{ codeChallenge, codeChallengeMethod?, deviceName, platform }`. Devuelve `{ code, expiresAt, serverUrl }` (201). Exige el origen propio. Errores: 403 `FEATURE_DISABLED` |
| `devices.token` | `POST /api/v1/devices/token` | `public`, con límite de peticiones estricto | `{ grant: "pairing_code", code, codeVerifier?, device? }` o `{ grant: "refresh_token", refreshToken }`. Devuelve las credenciales (RF-NUC-155). Errores: 403 `PAIRING_CODE_INVALID`, 403 `FEATURE_DISABLED` (solo el canje), 401 `UNAUTHORIZED` o `DEVICE_REVOKED` (renovación) |
| `devices.list` | `GET /api/v1/me/devices` | actor autenticado | Mis dispositivos no revocados, el más reciente primero: `{ items: [{ id, name, platform, appVersion, lastSeenAt, createdAt, pushEnabled, current }] }`; nunca incluye *tokens* |
| `devices.remove` | `DELETE /api/v1/me/devices/{deviceId}` | actor autenticado | Revocar un dispositivo propio: `{ id, revoked: true }`; 404 si no es suyo; repetirlo no cambia nada |
| `devices.removeCurrent` | `DELETE /api/v1/me/devices/current` | credencial de dispositivo | «Desvincular este dispositivo» |
| `devices.setPushToken` · `devices.clearPushToken` | `PUT` · `DELETE /api/v1/me/devices/current/push-token` | credencial de dispositivo | Registro y baja del *token* push (RF-NUC-91) |
| `devices.testPush` | `POST /api/v1/me/devices/{deviceId}/test-push` | actor autenticado | Aviso de prueba [AMPLÍA] |
| `notificationPreferences.get` · `notificationPreferences.set` | `GET/PUT /api/v1/me/notification-preferences` | actor autenticado | Matriz por hogar |
| `calendarFeeds.download` | `GET /api/v1/calendar/feed/{token}.ics` | token del feed | Calendario ICS (respuesta `text/calendar`) |

Los procedimientos `me/push-subscriptions` y `me/push-public-key` de la revisión 1 (Web Push y clave VAPID) desaparecen.

### 5.2 Hogar

| Procedimiento | Método y ruta | Permiso | Descripción |
|---|---|---|---|
| `households.list` | `GET /api/v1/households` | actor autenticado | Mis hogares; cada uno con `hasUnreadNotifications` (RF-NUC-90) |
| `households.create` | `POST /api/v1/households` | actor autenticado (RF-NUC-22) | Crear hogar |
| `households.get` | `GET H` | `core.household.read` | Hogar, mi miembro (con sus preferencias de panel), **módulos del hogar** (`id`, `enabled`, y `name` e `icon` ya resueltos) y **permisos efectivos** del miembro. Con ello y con los descriptores, cada cliente construye la navegación y el panel |
| `households.update` | `PATCH H` | `core.household.update` | Nombre, zona, idioma, moneda, icono, `expiresAt` |
| `households.setStatus` | `POST H/status` | `core.household.archive` | `{ status }` (RF-NUC-25) |
| `households.setType` | `POST H/type` | `core.household.archive` (`OWNER`) | `{ type }`; solo `GROUP → HOME` |
| `households.remove` | `DELETE H` | `core.household.delete` | Entrada `{ confirmName }` |
| `households.transferOwnership` | `POST H/transfer-ownership` | `core.household.transferOwnership` | `{ memberId }` |
| `members.list` | `GET H/members` | `core.household.read` | `?includeInactive=true` |
| `members.create` | `POST H/members` | `core.member.createManaged` | Miembro sin cuenta |
| `members.update` | `PATCH H/members/{memberId}` | propio, o `core.member.manage` | Nombre, avatar, color; rol solo con `core.member.manage` |
| `members.remove` | `DELETE H/members/{memberId}` | propio (salir) o `core.member.manage` (expulsar) | Cuerpo `{ anonymize? }`; responde `{ id, status, anonymized }` |
| `members.leaveCheck` | `GET H/members/{memberId}/leave-check` | propio | Avisos de los módulos antes de salir, ya traducidos |
| `members.getModuleAccess` · `members.setModuleAccess` | `GET/PUT H/members/{memberId}/module-access` | `core.member.manage` | Acceso por módulo |
| `members.regenerateGuestLink` | `POST H/members/{memberId}/guest-link` | propio o `core.member.manage` | Regenerar enlace de recuperación |
| `members.setPreferences` | `PUT H/members/{memberId}/preferences` | propio | Personalización del panel y de la barra inferior |
| `invites.list` · `invites.create` · `invites.revoke` | `GET/POST H/invites` · `DELETE H/invites/{inviteId}` | `core.member.invite` (listar y revocar: lo exige el servicio, también en `ARCHIVED`; RF-NUC-46) | Invitaciones. Crear devuelve el token una sola vez |
| `modules.list` | `GET H/modules` | `core.household.read` | Módulos permitidos y estado |
| `modules.set` | `PUT H/modules/{moduleId}` | `core.household.manageModules` | `{ enabled }` |
| `modules.getSettings` · `modules.setSettings` | `GET/PUT H/modules/{moduleId}/settings` | `core.household.manageModules` | Ajustes del módulo |

`GET H/dashboard` de la revisión 1 desaparece: los widgets no se pintan ni se precargan en el servidor. Cada cliente decide cuáles mostrar a partir de `descriptor.dashboard`, de `households.get` (módulos activos, permisos, preferencias del miembro) y de su propio registro de widgets, y cada widget pide sus datos por una ruta normal del contrato.

### 5.3 Servicios transversales

| Procedimiento | Método y ruta | Permiso | Descripción |
|---|---|---|---|
| `attachments.upload` (`offline`) | `POST H/attachments` | `core.attachment.upload` | `multipart/form-data`: `file`, `title?`. Acepta `Idempotency-Key`. Devuelve el adjunto (`id`, `mimeType`, `sizeBytes`, `width`, `height`, `hasThumb`, `originalName`, `title`, `uploadedByMemberId`, `createdAt`). La aplicación lo llama desde `uploadAttachment()` (envío por URI), única llamada que no pasa por el cliente tipado |
| `attachments.list` | `GET H/attachments?refModule&refType&refId&role` | acceso a la entidad | Adjuntos de una entidad |
| `attachments.content` | `GET H/attachments/{id}/content?variant=thumb\|original` | acceso a la entidad | Contenido binario; cookie en la web, `Authorization` en la aplicación |
| `attachments.link` · `attachments.unlink` | `POST H/attachments/{id}/links` · `DELETE H/attachments/{id}/links` | permiso de escritura sobre la entidad | Enlazar y desenlazar. **Sin publicar**: hoy solo enlazan los servicios (`link` y `unlink` de `@/core/attachments`), porque el núcleo no sabe qué permiso de escritura corresponde a cada entidad |
| `attachments.remove` | `DELETE H/attachments/{id}` | `core.attachment.delete` | Borrado lógico |
| `reminders.list` | `GET H/reminders?from&to&status&refModule&refType&refId&assignee` | `core.calendar.read` | Lista |
| `reminders.create` | `POST H/reminders` | `core.reminder.create` | Recordatorio manual |
| `reminders.update` · `reminders.remove` | `PATCH H/reminders/{id}` · `DELETE H/reminders/{id}` | `core.reminder.update` · `core.reminder.delete` | Solo manuales; los de módulo se gestionan desde el módulo |
| `reminders.complete` (`offline`) | `POST H/reminders/{id}/complete` | `core.reminder.complete` | `{ completedOn? }`. Devuelve el recordatorio y, si lo hay, el siguiente. Acepta `Idempotency-Key` (RF-NUC-83) |
| `reminders.skip` · `reminders.snooze` | `POST H/reminders/{id}/skip` · `/snooze` | `core.reminder.complete` | — · `{ until }` |
| `calendar.list` | `GET H/calendar?from&to&modules&member` | `core.calendar.read` | Elementos agregados + `errors[]` por proveedor |
| `calendarFeeds.list` · `calendarFeeds.create` · `calendarFeeds.revoke` | `GET/POST H/calendar/feeds` · `DELETE …/{feedId}` | `core.calendar.read` | Feeds ICS propios |
| `notifications.list` | `GET H/notifications?cursor&limit&unread` | `core.notification.read` | Bandeja propia, con título y cuerpo ya traducidos y la ruta de destino. Cada una: `id`, `type`, `module`, `title`, `body`, `path`, `ref`, `readAt`, `createdAt` |
| `notifications.unreadCount` | `GET H/notifications/unread-count` | `core.notification.read` | `{ count }`: el contador de la campana ([AMPLÍA] A24) |
| `notifications.get` | `GET H/notifications/{id}` | `core.notification.read` | Una notificación propia (la de otra persona, 404); la usa la aplicación al tocar un aviso push genérico |
| `notifications.markRead` | `POST H/notifications/read` | `core.notification.read` | `{ ids? }` (máximo 100); sin `ids` = todas. Devuelve `{ marked, unreadCount }`. Si algún `id` no es propio, 404 y no marca ninguna |
| `activity.list` | `GET H/activity?cursor&limit&module&member&refModule&refType&refId` | `core.activity.read` | Cronología de la más reciente a la más antigua, con el resumen ya traducido. Cada entrada: `id`, `event`, `module`, `actorKind`, `actor` (`{ memberId, displayName }` o `null`), `summary`, `ref`, `changes`, `createdAt`. Solo lectura: no hay rutas para crear, editar ni borrar entradas |
| `search.query` | `GET H/search?q&limit` | `core.search.use` | Resultados agrupados |
| `entities.resolve` | `POST H/entities/resolve` | `core.household.read` | `{ refs[] }` → `{ ref, title, subtitle?, icon, href }[]` (RF-NUC-164) |
| `costs.list` | `GET H/costs?subjectModule&subjectType&subjectId&from&to` | lectura del módulo de origen | Costes de una entidad |
| `costs.link` | `POST H/costs/link` | permiso de crear gastos (lo decide el `CostProvider`) | «Pasar a Gastos»: `{ costIds[] }` |
| `exports.create` · `exports.getCurrent` · `exports.download` | `POST H/exports` · `GET H/exports/current` · `GET H/exports/{id}/download` | `core.household.export` | Exportación |
| `sync.pull` | `GET H/sync?scope&since` | `core.household.read` + permiso de lectura del módulo del ámbito | Cambios desde una revisión (RF-NUC-161) |
| `realtime.stream` | `GET H/stream?topics=` | `core.household.read` | SSE (tiempo real). Se consume con `useLiveTopic` de `@fogarr/core/client`: `EventSource` en la web; `fetch` en modo *streaming* con `Authorization` en la aplicación, solo en primer plano |

### 5.4 Administración de la instancia (`isInstanceAdmin`, sesión web)

`adminUsers.list` · `adminUsers.create` (`GET/POST /api/v1/admin/users`), `adminUsers.update` (`PATCH /api/v1/admin/users/{id}`: desactivar, administrador, quitar 2FA), `adminUsers.createResetLink` (`POST /api/v1/admin/users/{id}/reset-link`), `adminDevices.list` · `adminDevices.revoke` (`GET /api/v1/admin/users/{id}/devices`, `DELETE …/devices/{deviceId}`) [AMPLÍA], `adminHouseholds.list` (`GET /api/v1/admin/households`), `adminHouseholds.update` (`PATCH /api/v1/admin/households/{id}`: cuota), `adminSettings.get` · `adminSettings.set` (`GET/PUT /api/v1/admin/settings`), `adminBackups.list` · `adminBackups.run` (`GET/POST /api/v1/admin/backups`), `adminStatus.get` (`GET /api/v1/admin/status`). Ninguno lo usa la aplicación.

### 5.5 MCP y CLI

- `POST /api/mcp` (también `GET`/`DELETE` según el transporte), autenticado con clave de API. Es un segundo adaptador sobre los mismos servicios, no un cliente de la API HTTP; sus herramientas no participan en el versionado de `/api/v1`. Herramientas del núcleo: RF-NUC-145.
- CLI `fogarr` (fuente en `apps/server/scripts/cli.ts`; dentro del contenedor es `node /app/dist/cli.js`, compilado con esbuild): `migrate`, `worker`, `backup [--with-attachments]`, `restore <fichero>`, `import-killbill …`, `user create`, `user reset-password <correo>`, `user set-admin <correo>`, `household list`.

### 5.6 API interna para módulos (servidor)

Las firmas de `@/core/households`, `permissions`, `attachments`, `reminders`, `notifications`, `calendar`, `activity`, `costs`, `sync`, `events`, `jobs`, `realtime`, `search` y `mcp` son las de `02-arquitectura-modular.md` §6. Puertos que implementan los módulos en su manifiesto de servidor y el núcleo consume: `CalendarProvider`, `SearchProvider`, `CostProvider`, `McpToolRegistrar`, `HouseholdExporter`, `SyncProvider`, `EntityResolver`. Las funciones públicas de los servicios del núcleo devuelven los tipos de salida del contrato, nunca filas de la base de datos.

Precisiones sobre esas firmas:

- **`attachments.copyToHousehold(ctxOrigen, ctxDestino, attachmentId)`** (RF-NUC-78): única función del núcleo que recibe dos `HouseholdContext`. Los dos deben ser del mismo actor; copia el fichero, no lo mueve ni lo comparte, de modo que cada hogar sigue siendo dueño de sus ficheros.
- **`EntityResolver`** devuelve `{ id, title, subtitle?, icon, href? }`. Con `href`, el módulo da la ruta canónica de una entidad que cuelga de otra; sin él vale `EntityDef.href(id)`. Para entidades hijas, `EntityDef.href` sigue la convención única `/<moduleId>/go/{entityType}/{entityId}` (ampliación A20).
- **`recordCost`** no lanza cuando el proveedor rechaza con `PolicyError` o `ForbiddenError` (RF-NUC-129).

`DashboardWidgetDef` ya no es un puerto de servidor: es la declaración de `descriptor.dashboard` definida en `02-arquitectura-modular.md` §3.1 (`id`, `order`, `size: "small" | "wide"`, `permission?`, `clients?`), sin componente; los componentes se registran por cliente (RF-NUC-64).

Contratos que esta especificación concreta:

```ts
export interface SearchProvider {
  // El enlace y el icono salen del descriptor (EntityDef.href, EntityDef.icon); el núcleo los añade al responder.
  search(ctx: HouseholdContext, query: string, limit: number): Promise<Array<{ ref: EntityRef; title: string; subtitle?: string }>>;
}

export interface HouseholdExporter {
  export(ctx: HouseholdContext, sink: ExportSink): Promise<void>;   // escribe su JSON y declara los adjuntos que usa
  summary?(ctx: HouseholdContext): Promise<{ hasMonetaryData: boolean }>;
  leaveWarnings?(ctx: HouseholdContext, memberId: string): Promise<Array<{ messageKey: string; params?: Record<string, string | number> }>>;
}
```

### 5.7 Código compartido del núcleo (`@fogarr/core`)

Lo que la web y la aplicación importan del núcleo, sin duplicarlo:

| Subruta | Contenido propio de esta especificación |
|---|---|
| `@fogarr/core/kernel` | `EntityRef`, `ModuleDescriptor`, roles, claves de permiso del núcleo, errores y la política de hogares (`household-policy.ts`, apartado 8.3) |
| `@fogarr/core/contract` | `base`, `commonErrors`, paginación, `openEnum` y `coreContract` con los procedimientos de los apartados 5.1 a 5.4 |
| `@fogarr/core/client` | `ApiProvider`, `useApiSlice`, `useServerSupports`, `useCan`, `useLiveTopic`, `useCostField` y los *hooks* del núcleo sin interfaz: hogares y miembros, recordatorios, agenda, notificaciones, actividad, búsqueda, adjuntos y preferencias |
| `@fogarr/core/i18n` | Mensajes `core`, `common` y `errors` en `es`, `gl` y `en` |
| `@fogarr/core/tokens` | *Tokens* de diseño de las dos carcasas |

Los componentes de interfaz del núcleo existen por duplicado, con el mismo nombre y las mismas propiedades: `apps/web/src/core/components` (web) y `apps/mobile/src/core/components` (aplicación). El núcleo de la web (`apps/web/src/core/`: `api.ts`, `auth`, `i18n`, `household`, `realtime`, `attachments`, `components`) aporta el cliente de API, las guardas de sesión y de módulo y la carcasa; el servidor no contiene React. El núcleo de la aplicación (`apps/mobile/src/core/`: `api`, `auth`, `compat`, `db`, `outbox`, `sync`, `push`, `attachments`, `household`) es el único que accede a capacidades nativas.

## 6. Pantallas y flujos principales

Web: diseño primero para móvil (360 px) y también escritorio, objetivos táctiles ≥ 44 px, diálogos como hoja inferior en móvil y centrados en escritorio, estados vacíos con llamada a la acción, flujos de alta a pantalla completa con flecha de volver (patrones que se conservan de killbill), con el sistema de diseño web (`apps/web/src/ui`, Radix + Tailwind) y rutas por ficheros en `apps/web/src/routes` (`_public` para `/login`, `/register`, `/setup` e `/i/{token}`; `_app`, con guarda de sesión en el cliente, para el resto). Aplicación: los mismos patrones con el sistema de diseño nativo (`apps/mobile/src/ui`) sobre los *tokens* compartidos.

La web es completa; la aplicación cubre el uso diario. Las rutas son **idénticas** en los dos clientes, y lo que la aplicación no tiene se abre con «Abrir en la web» (RF-NUC-159).

| Pantalla | Ruta | Clientes | Contenido |
|---|---|---|---|
| Asistente | `/setup` | solo web | 4 pasos con barra de progreso (RF-NUC-02) |
| Acceso | `/login`, `/register`, `/reset-password` | solo web | Formularios mínimos; «Entrar con SSO» si procede |
| Invitación | `/i/{token}` | solo web | Consentimiento (RF-NUC-47); entrada de invitado con nombre. La aplicación abre el enlace en el navegador del sistema |
| Vincular dispositivo | `/pair` | solo web | Consentimiento del emparejamiento iniciado desde el móvil (RF-NUC-153) |
| Conexión con el servidor | grupo `(connect)`: `server`, `scan`, `pair`, `incompatible` | solo app | Dirección o QR, confirmación de la instancia, destino de `fogarr://pair`, bloqueo por incompatibilidad de versiones (RF-NUC-152 a RF-NUC-158) |
| Selector | hoja desde la cabecera; `/households` | web + app | Lista de hogares, crear, «Tengo una invitación» |
| Crear hogar | `/households/new` | solo web | Tipo (tarjetas con explicación: «Casa», «Grupo», «Viaje»), nombre, zona, moneda |
| Panel | `/h/{id}` | web + app | Cabecera + widgets (RF-NUC-64) |
| Agenda | `/h/{id}/calendar` | web + app | Pestañas Agenda / Mes, filtros, «Nuevo recordatorio». La gestión de feeds ICS es `solo web` |
| Notificaciones | `/h/{id}/notifications` | web + app | Bandeja; acceso a preferencias |
| Actividad | `/h/{id}/activity` | web + app | Cronología con filtros |
| Búsqueda | superposición a pantalla completa en móvil | web + app | Campo + resultados agrupados |
| Documentos | `/h/{id}/documents` | web + app | Archivador (v1) |
| Ajustes del hogar | `/h/{id}/settings` y subrutas `members`, `invites`, `modules`, `modules/{moduleId}`, `calendar`, `export`, `danger` | solo web | Lista de secciones en móvil; dos columnas en escritorio |
| Cuenta | `/account` y subrutas `security`, `notifications`, `api-keys` | web + app (`security` y `api-keys`: solo web) | En la aplicación: perfil, idioma, preferencias de notificación, «Este dispositivo» (avisos, versión, servidor) y «Desvincular» |
| Dispositivos | `/account/devices` | solo web | Lista, «Añadir dispositivo» (QR y código), revocar, aviso de prueba (RF-NUC-154 y RF-NUC-156) |
| Pendientes | `/pending` | solo app | Cola de escrituras: reintentar, editar, descartar (RF-NUC-162) |
| Abrir en la web | ruta no encontrada (`+not-found`) | solo app | RF-NUC-159 |
| Administración | `/admin` y subrutas `users`, `households`, `settings`, `backups`, `status` | solo web | Solo administrador de instancia, con sesión web |

Diferencias entre la web y la aplicación:

| Aspecto | Web | Aplicación |
|---|---|---|
| Identificación | Usuario y contraseña (2FA, SSO), sesión en cookie del mismo origen; la guarda de sesión de la SPA es comodidad, la autorización está en la API | Sin contraseña: emparejamiento por navegador del sistema o QR; credencial de dispositivo revocable |
| Cámara | `<input capture>` del navegador y reescalado en `canvas` | Cámara nativa con vista previa y linterna, galería, y cola de subida sin conexión. También lee el QR de emparejamiento |
| Notificaciones | Bandeja y campana; correo opcional. Sin push de navegador | Bandeja y campana, más push nativo (contenido genérico por defecto); tocar un aviso abre su ruta de destino |
| Sin conexión | No funciona sin conexión | Lectura de lo último consultado con marca de antigüedad; se encolan subir adjuntos y completar recordatorios; contador «N cambios pendientes» y pantalla «Pendientes» |
| Widgets del panel | Componentes React DOM sobre los *hooks* compartidos; la ruta puede precargar las consultas en el cliente (`loader`), nunca en el servidor | Componentes nativos sobre los mismos *hooks*; solo los de módulos con pantallas nativas; sin conexión muestran la caché |
| Navegación | Barra inferior en móvil y lateral en escritorio | Pestañas inferiores; lo `solo web` y los módulos sin pantallas nativas se abren en el navegador |
| Tiempo real | SSE con `EventSource` | SSE solo en primer plano; en segundo plano, push |
| Versión | Siempre la del servidor | Puede ser más nueva o más antigua que el servidor (RF-NUC-158) |

Flujos:

1. **Primer arranque** (web): `docker compose up -d` → abrir `FOGARR_URL` → redirección a `/setup` → cuenta → hogar → módulos → resumen (cómo instalar y emparejar la aplicación; aviso sobre el servicio push) → panel con «Primeros pasos» → «Invitar» genera el enlace y abre la hoja nativa de compartir.
2. **Unirse** (web): abrir enlace → `/i/{token}` → «Crear cuenta» → vuelta a `/i/{token}` → «Unirme a Casa» → panel del hogar → «Primeros pasos» (instalar la aplicación y emparejarla, activar avisos).
3. **Añadir a un hijo sin cuenta** (web): Ajustes → Miembros → «Añadir persona sin cuenta» → nombre, avatar, color → aparece de inmediato en los selectores de miembro de todos los módulos, en la web y en la aplicación. Más adelante: «Invitar a usar su propia cuenta» crea un enlace con `claimMemberId`.
4. **Activar un módulo** (web): Ajustes → Módulos → interruptor de «Mascotas» → aparece la entrada en la navegación y su widget en el panel; la aplicación lo refleja al refrescar el hogar.
5. **Atender un aviso** (aplicación): llega el push «Recordatorio · Tienes un aviso nuevo» (o «Vacuna de Lúa: mañana» si la instancia usa `FOGARR_PUSH_CONTENT=full`) → al tocarlo, la aplicación obtiene la notificación real y abre la ficha de la entidad (o la agenda si es manual) → «Hecho» → si es recurrente se crea el siguiente y el módulo, que consume `core.reminder.completed`, registra lo que le corresponda. En la web el aviso se ve en la campana y, si procede, llega por correo.
6. **Conectar un agente** (web): Cuenta → Claves de API → «Nueva clave» → nombre, caducidad, hogar → se muestra una vez con botón de copiar y el fragmento de configuración → al cerrar el diálogo la clave se descarta del navegador.
7. **Cerrar un viaje** (aplazado con los hogares efímeros; el mismo flujo vale para un hogar `GROUP`): hogar efímero → Ajustes → «Cerrar y liquidar» (pasa a `SETTLING`; lo que ocurre con las deudas lo define Gastos) → cuando Gastos indica saldos a cero, «Archivar» → queda en «Archivados», de solo lectura; «Reabrir» lo devuelve a `ACTIVE`.
8. **Exportar** (web): Ajustes → Exportación → «Preparar exportación» → notificación «Tu exportación está lista» → descargar ZIP.
9. **Emparejar con QR**: web → Cuenta → Dispositivos → «Añadir dispositivo» (QR) → aplicación → «Escanear código QR» → «Vas a conectarte a *Casa* como *Ana*» → confirmar → permiso de notificaciones → selector de hogar.
10. **Emparejar desde el móvil**: aplicación → «Dirección de tu servidor» → se abre el navegador del sistema en `/pair` → inicio de sesión (con 2FA o SSO) → «Vincular "Pixel 9 de Ana"» → vuelta a la aplicación por `fogarr://pair` → selector de hogar.
11. **Móvil perdido**: web → Cuenta → Dispositivos → «Revocar» → la aplicación de ese móvil recibe `DEVICE_REVOKED` en su siguiente petición, borra sus datos locales y vuelve a la pantalla de conexión.
12. **Sin cobertura** (aplicación): panel en caché con «Sin conexión · actualizado hace 2 h» → «Hecho» en un recordatorio → queda «pendiente de enviar» y sube el contador → al recuperar la conexión se envía una sola vez y el contador vuelve a cero.

## 7. Permisos por rol

Dos niveles (instancia y hogar), según `03-tenancy-y-seguridad.md` §3. El rol se lee de la BD en cada petición. Un no miembro recibe siempre **404**.

| Acción | Permiso | OWNER | ADMIN | MEMBER | LIMITED | GUEST |
|---|---|---|---|---|---|---|
| Ver el hogar, sus miembros y módulos | `core.household.read` | sí | sí | sí | sí | sí |
| Editar ajustes del hogar | `core.household.update` | sí | sí | — | — | — |
| Activar/desactivar y configurar módulos | `core.household.manageModules` | sí | sí | — | — | — |
| Cambiar estado, tipo; borrar; transferir; exportar | `core.household.archive` · `.delete` · `.transferOwnership` · `.export` | sí | — | — | — | — |
| Crear y revocar invitaciones | `core.member.invite` | sí | sí (no para rol `ADMIN`) | — | — | — |
| Crear miembros sin cuenta | `core.member.createManaged` | sí | sí | — | — | — |
| Cambiar roles, acceso por módulo, expulsar | `core.member.manage` | sí | sí (solo sobre `MEMBER`/`LIMITED`/`GUEST`) | — | — | — |
| Editar mi ficha de miembro; salir del hogar | (propio) | sí* | sí | sí | sí | sí |
| Subir adjuntos | `core.attachment.upload` | sí | sí | sí | sí | sí** |
| Borrar adjuntos | `core.attachment.delete` | todos | todos | propios | propios | propios** |
| Crear recordatorios manuales; completar, omitir, posponer | `core.reminder.create` · `core.reminder.complete` | sí | sí | sí | sí | — |
| Editar y borrar recordatorios manuales | `core.reminder.update` · `core.reminder.delete` | todos | todos | propios o asignados | — | — |
| Ver agenda y crear feeds ICS propios | `core.calendar.read` | sí | sí | sí | sí | — |
| Ver actividad | `core.activity.read` | sí | sí | sí | sí (módulos con acceso) | — |
| Buscar | `core.search.use` | sí | sí | sí | sí | — |
| Ver y marcar mis notificaciones | `core.notification.read` | sí | sí | sí | sí | sí |
| Crear claves de API | `core.apiKey.manage` (nivel de usuario; exige sesión web) | sí | sí | sí | sí | — |
| Emparejar y revocar mis dispositivos | (nivel de usuario; emparejar exige sesión web) | sí | sí | sí | sí | — |

\* El último `OWNER` no puede salir. \*\* `GUEST` sube y borra sus propios adjuntos (`03-tenancy-y-seguridad.md` §3; ampliación A16, aprobada): es lo que permite a un invitado fotografiar un ticket, como hoy en killbill. Límite: 30 subidas por minuto y usuario y 50 al día por hogar para el conjunto de sus invitados.

Reglas transversales:

- En `ARCHIVED` solo pasan los permisos `*.read`, más salir, exportar, cambiar estado, borrar y listar y revocar invitaciones (RF-NUC-46).
- `LIMITED` y `MEMBER` están además sujetos a `core_member_module_access` para todo lo que venga de un módulo (widgets, agenda, búsqueda, actividad, adjuntos y recordatorios de sus entidades).
- Las claves de API actúan con los permisos del usuario, recortados por su ámbito de hogar y, si procede, por «solo lectura». Nunca dan acceso a `/api/v1/admin/*` ni a `/api/v1/me/api-keys`.
- Una **credencial de dispositivo** (la aplicación) da exactamente los permisos de la sesión web del usuario, salvo lo que exige sesión web: `/api/v1/admin/*`, las claves de API, la contraseña y el 2FA, y emparejar otros dispositivos (`03-tenancy-y-seguridad.md` §5.3). Identifica a un usuario, nunca a un hogar.
- Los permisos se evalúan siempre en el servidor. Los clientes reciben los permisos efectivos del miembro con `contract.core.households.get` y los usan solo para ocultar o desactivar controles (`useCan`).
- **Administrador de instancia**: gestiona usuarios, ajustes de instancia, copias y la lista de hogares (metadatos). No tiene ningún permiso dentro de hogares de los que no es miembro.

## 8. Integración con módulos y generalización de killbill

### 8.1 Qué ofrece el núcleo a cada módulo

| Servicio | Cómo lo usa un módulo | Qué no debe hacer el módulo |
|---|---|---|
| Hogar y miembros | `getMembers(ctx)` para selectores; columnas `...MemberId` | Guardar `userId`; asumir que un miembro tiene cuenta; asumir 2 miembros |
| Permisos | Declarar `permissions` en el descriptor; metadato `permission` en cada ruta de su contrato; `requirePermission` en los servicios | Comprobar roles a mano |
| Adjuntos | `<AttachmentUploader>` (web y aplicación) + `link()`; sus procedimientos reciben `attachmentIds`, nunca ficheros | Guardar rutas o URL; aceptar ficheros por su cuenta |
| Recordatorios | `upsert` con `dedupeKey`; `cancelFor` al borrar o archivar | Programar avisos propios; enviar push |
| Notificaciones | `notify()` con claves i18n; su especificación fija el texto del aviso push | Llamar a `expo-server-sdk` o `nodemailer` |
| Calendario | `providers.calendar` para lo que **no** sea recordatorio | Duplicar recordatorios como elementos |
| Actividad | `audit: true` en sus eventos | Insertar en `core_activity` |
| Costes | `recordCost` + `<CostField>` | Importar nada de `expenses` |
| Panel | `dashboard` en el descriptor + un componente por cliente, con datos de una ruta de su contrato | Pintar fuera de su widget; obtener los datos del widget por una vía distinta de su contrato |
| Búsqueda | `providers.search` | Devolver entidades que el miembro no puede ver |
| Exportación | `providers.export` | Omitir tablas propias |
| MCP | `providers.mcp`, herramientas `<moduleId>_<verbo>_<objeto>` con `householdId` | Llamar a la API por HTTP |
| Entidades | Un resolutor por tipo de entidad en el manifiesto de servidor; `href` en el descriptor | Componer rutas distintas para la web y la aplicación |
| Sin conexión y sincronización | Declarar `offline.level` en el descriptor; marcar `offline: true` los procedimientos que cumplan `05-clientes-y-api.md` §6.4; en nivel `replica`, `recordChange` en toda escritura y `providers.sync` | Crear colas o protocolos de sincronización propios |

En el servidor, estos servicios se importan de `@/core/<servicio>` (`apps/server/src/core/`); en los clientes, el módulo usa los *hooks* de `@fogarr/core/client` y los componentes del núcleo de cada cliente (`apps/web/src/core` y `apps/mobile/src/core`; apartado 5.7).

### 8.2 De «espacio» a «hogar»: qué pasa con cada modo de killbill

En killbill el espacio (`Couple`) es a la vez la unidad de pertenencia y el libro de gastos, con cuatro modos. En fogarr **cada espacio es un hogar** (`Household`) con un `type`, N miembros y un conjunto de módulos activos.

| Modo de killbill | Qué era | En fogarr | Qué cambia para el usuario |
|---|---|---|---|
| **Individual** (`INDIVIDUAL`) | Virtual: no había fila; gastos `PERSONAL` con `ownerId` y sin espacio; categorías, etiquetas, presupuestos y listas con el par «de grupo XOR personal» | Hogar **`PERSONAL`** real, de un solo miembro, creado con la cuenta | Aparece como «Personal» en el selector, igual que hoy. Lo personal deja de ser «ausencia de espacio»: es un hogar más, con Gastos y Listas. No se puede invitar a nadie. Todo dato lleva `householdId`, sin columnas XOR |
| **Pareja** (`COUPLE`, tope 2) | El caso de uso real actual | Hogar **`HOME`** | Desaparece el tope de 2: la misma «Casa» admite hijos, abuelos o un tercer adulto hasta `FOGARR_MAX_MEMBERS`. Es el único tipo con todos los módulos (Mascotas, Vehículos, Mantenimiento). Una pareja es simplemente un `HOME` de dos |
| **Grupo** (`GROUP`, tope 20) | Gastos compartidos entre varias personas | Hogar **`GROUP`** | Igual: Gastos y Listas, sin vida doméstica. Puede convertirse en `HOME` si acaba siéndolo (compañeros de piso que quieren llevar el mantenimiento) |
| **Efímero** (`EPHEMERAL`, tope 20, invitados) | Viaje o evento con fecha de fin e invitados sin cuenta, tras una bandera | Hogar **`EPHEMERAL`** | **Aplazado sin fecha** (`0008`, punto 4). Diseño previsto para cuando se retome: igual, tras `FOGARR_EPHEMERAL_ENABLED`; solo Gastos por defecto (Listas activable); único tipo con rol `GUEST`; `expiresAt` editable y con aviso. Mientras tanto no se pueden crear y los existentes en killbill se migran como `GROUP` archivados |

Qué se generaliza para N miembros:

1. **El tope lo fija la instancia, no el tipo.** Ninguna parte del núcleo ni de los módulos puede suponer «el otro miembro».
2. **Miembros sin cuenta** (NUEVO): la familia real incluye personas que no inician sesión. Son `Member` con `userId = NULL`.
3. **Roles completos**: `ADMIN` asignable, propiedad transferible, último propietario protegido, rol `LIMITED` (NUEVO) con acceso por módulo.
4. **Orden estable de miembros** (`joinedAt`, `id`): se conserva porque el reparto determinista de céntimos de Gastos depende de él. (En killbill el desempate era por `userId`; aquí por `Member.id`. Confirmado: la migración separa 1 ms los `joinedAt` empatados para conservar el orden de killbill, `07-migracion-desde-killbill.md` §4.3 y `02-gastos.md` RF-GAS-16.)
5. **Un solo mecanismo de invitación** en lugar de tres.
6. **Autorización siempre contra el hogar del recurso**, que va en la URL; la cookie (en la aplicación, una preferencia local) solo recuerda el último hogar, y una credencial de dispositivo identifica a un usuario, nunca a un hogar.
7. **Ciclo de vida**: se conserva en el hogar. `SETTLING` afecta solo a Gastos; `ARCHIVED` deja todo el hogar en solo lectura y es reabrible. Para un `HOME` de uso diario lo normal es que nunca salga de `ACTIVE`: «Cerrar y liquidar» solo se ofrece de forma destacada en `GROUP` y `EPHEMERAL`; en `HOME` vive en la zona de peligro (véase la pregunta abierta 3).
8. **Visibilidad personal/compartido**: deja de ser un atributo del dato y pasa a ser «en qué hogar está». Lo personal vive en el hogar `PERSONAL`.

Qué se descarta de killbill: el código clásico de 6 hex y las rutas `couple/*`; los códigos de registro del administrador como modelo aparte; el JWT sin estado y el token MCP válido como cookie; la cookie `active_group` como fuente de autorización; las dos rutas de salida; las reglas de política declaradas y no aplicadas (en fogarr toda regla de `household-policy.ts` tiene un test que demuestra que una ruta la aplica); el limitador de peticiones en memoria; devolver filas `User` completas.

### 8.3 Política por tipo de hogar

Fuente única: `packages/core/src/kernel/household-policy.ts` (funciones puras, portadas de `space-policy.ts`; las usa el servidor para decidir y los clientes para ocultar opciones), con la tabla de `03-tenancy-y-seguridad.md` §2. Funciones: `capFor(type, env)`, `allowedModules(type)`, `defaultModules(type)`, `allowsInvites(type)`, `allowsGuests(type)`, `allowsManagedMembers(type)`, `canTransition(from, to)`, `canChangeType(from, to)`, `isWritable(status, action)`, `evaluateInvite(invite, now)`.

### 8.4 Migración desde killbill (parte del núcleo)

| killbill | fogarr | Notas |
|---|---|---|
| `User` | `core_user` + `core_account` | Se conservan `id` y hash bcrypt (se re-hashea al iniciar sesión). `isAdmin` → `isInstanceAdmin`. Correo a minúsculas; si dos correos colisionan al normalizar, la importación se detiene y lo indica. `pin` se descarta. Avatar con imagen en `/uploads` → adjunto del hogar personal |
| (modo individual) | `core_household` `PERSONAL` + `core_member` `OWNER` por cada usuario no invitado | Zona, moneda e idioma por defecto de la instancia |
| `Couple` | `core_household` | Se conservan `id`, `name` (si es nulo, nombre por defecto del tipo), `status`, `archivedAt`, `expiresAt`, `createdAt`. `COUPLE` → `HOME`; `GROUP` → `GROUP`; `EPHEMERAL` → `GROUP` en estado `ARCHIVED` y sin `expiresAt` (`0008`, punto 4; detalle en `07-migracion-desde-killbill.md` §4.1). `code` no se migra |
| `Membership` | `core_member` | Todas las filas, incluidas `LEFT` y `REMOVED`, con `joinedAt` exacto. `displayName` = `User.name`; `guestTokenHash` no se migra (`07-migracion-desde-killbill.md` §4.3); un rol `GUEST` pasa a `LIMITED` |
| Espacios sin `OWNER` activo o sin miembros activos | — | Posibles en killbill. Con miembros activos: se asciende a `OWNER` al más antiguo. Sin ninguno: el hogar se migra como `ARCHIVED` y se lista en el informe |
| `GroupInvite`, `InviteCode` | — | No se migran: se emiten enlaces nuevos |
| Sesiones y tokens MCP | — | No se migran: todos inician sesión de nuevo y generan claves nuevas; después, cada persona empareja su móvil con el servidor de fogarr |
| Módulos activos | `core_household_module` | Según `defaultEnabled` del tipo; tras migrar, la «Casa» tiene todos los módulos activos |

## 9. Eventos

Nombres `<ownerId>.<entidad>.<verboEnPasado>`; se emiten **dentro de la transacción** de la escritura (si se deshace, no hay evento) y se entregan a los suscriptores después de confirmarla, al menos una vez y sin orden garantizado (`02-arquitectura-modular.md` §6.11); payload validado con zod, estricto en los eventos del núcleo: nunca lleva tokens, contraseñas ni correos. «Arq.» = ya listado en `02-arquitectura-modular.md`; «+» = añadido aquí (ampliación A10).

### 9.1 Emitidos por el núcleo

| Evento | Origen | Payload | Audita |
|---|---|---|---|
| `core.household.created` | Arq. | `{ householdId, type }` | sí |
| `core.household.updated` | + | `{ changes }` | sí |
| `core.household.statusChanged` | Arq. | `{ from, to }` | sí |
| `core.household.typeChanged` | + | `{ from, to }` | sí |
| `core.member.joined` | Arq. | `{ memberId, role, via: "setup" \| "invite" \| "managed" \| "claim" \| "guest" }` | sí |
| `core.member.updated` | + | `{ memberId, changes }` | no |
| `core.member.left` | Arq. | `{ memberId, reason: "LEFT" \| "REMOVED" \| "ACCOUNT_DELETED" }` | sí |
| `core.member.roleChanged` | Arq. | `{ memberId, from, to }` | sí |
| `core.member.accessChanged` | + | `{ memberId, moduleId, access }` | sí |
| `core.invite.created` · `core.invite.revoked` | + | `{ inviteId, kind, role }` | sí |
| `core.module.enabled` · `core.module.disabled` | Arq. | `{ moduleId }` | sí |
| `core.reminder.due` | Arq. | `{ reminderId, ref?, kind, leadMinutes }` | no |
| `core.reminder.completed` · `core.reminder.skipped` | Arq. | `{ reminderId, ref?, kind, dedupeKey?, completedOn?, completedByMemberId?, nextReminderId? }` (`ref` = `{ moduleId, entityType, entityId }`; `completedByMemberId` = quien completó u omitió) | sí |
| `core.attachment.deleted` | + | `{ attachmentId, refs[] }` | no |
| `core.cost.recorded` · `.updated` · `.removed` · `.detached` | Arq. | `{ costId, source, subject, amountCents }` | no (lo audita el módulo de origen) |
| `core.export.requested` · `core.export.completed` | + | `{ exportId }` | sí (solo `requested`) |

Estado: se emiten ya `core.household.created`, `.updated` y `.statusChanged`; `core.member.joined` (`setup`, `managed` e `invite`; crear un hogar por la API no lo emite para su creador: `via` no tiene un valor para ello), `.updated` (solo el nombre), `.left` (`LEFT` y `REMOVED`) y `.roleChanged`; `core.invite.created` y `.revoked`; `core.module.enabled` y `.disabled`; y `core.attachment.deleted`. El resto están declarados y no tienen todavía la escritura que los emita.

No existe `core.household.deleted`: al borrar un hogar ya no hay inquilino al que entregar eventos; la limpieza de ficheros la hace el núcleo. Emparejar o revocar un dispositivo tampoco emite eventos del bus: los dispositivos son del usuario, no de un hogar, y quedan en el historial de seguridad (RF-NUC-156).

### 9.2 Consumidos por el núcleo

| Evento | Reacción |
|---|---|
| Cualquier evento con `audit: true` (de cualquier propietario) | Inserta en `core_activity` (mecanismo genérico del bus, no una suscripción por nombre) |
| `core.member.left` | Quita asignaciones de recordatorios pendientes, borra preferencias y feeds del miembro en ese hogar, revoca claves acotadas (RF-NUC-39) |
| `core.member.accessChanged`, `core.module.disabled` | Invalida la caché de navegación y de módulos activos |
| `core.household.statusChanged` (a `ARCHIVED`) | Revoca sesiones de invitado |
| `core.reminder.due` | Genera las notificaciones (RF-NUC-81) |
| `core.export.completed` | Notifica al solicitante |

De esta tabla solo existe hoy la primera fila (la auditoría); las demás reacciones dependen de servicios sin construir. El aviso a `OWNER`/`ADMIN` cuando alguien se une (RF-NUC-48) no es una reacción a `core.member.joined`: se escribe con `notify()` en la misma transacción que la unión.

El núcleo **no** se suscribe por nombre a ningún evento de módulo (no puede conocerlos). Lo que los módulos deben consumir del núcleo: `core.member.left` (reasignar o cerrar lo pendiente de ese miembro), `core.reminder.completed`/`skipped` filtrando por `refModule`, `core.cost.updated`/`detached`, `core.module.enabled`/`disabled` si necesitan preparar o pausar algo, y `core.household.statusChanged` (Gastos).

### 9.3 Trabajos del núcleo

| Trabajo | Frecuencia | Qué hace |
|---|---|---|
| `core.reminders.scan` | cada 5 min | Emite `core.reminder.due` |
| `core.events.dispatch` | cada minuto | Entrega a los suscriptores los eventos que hayan quedado pendientes en `core_event_outbox` (cola parada, proceso caído tras confirmar) |
| `event.<evento>.<módulo>` | por evento | Ejecuta la suscripción de un módulo a un evento, con reintentos |
| `core.notifications.deliver` | por evento | Push (servicio de Expo, por lotes) y correo, con reintentos |
| `core.notifications.receipts` | cada 15 min | Consulta los recibos de entrega de Expo y borra los *tokens* que devuelven `DeviceNotRegistered` |
| `core.attachments.purge` | diario (04:30) | Huérfanos > 24 h, borrados > 30 días y restos del área temporal de subidas > 1 h |
| `core.backup.run` | `FOGARR_BACKUP_CRON` | Volcado y rotación |
| `core.households.expire` | diario | Aviso de efímeros vencidos |
| `core.activity.prune` | diario | Retención de actividad (RF-NUC-114, v1; el trabajo no existe todavía). La de notificaciones (90 días) la hace ya `core.maintenance.cleanup` |
| `core.maintenance.cleanup` | cada hora | Notificaciones de más de 90 días (RF-NUC-90). Ventanas de `core_rate_limit`, claves de idempotencia (30 días), exportaciones caducadas, sesiones y verificaciones vencidas, códigos de emparejamiento caducados, dispositivos sin uso en 90 días (revocación `EXPIRED`) |
| `core.sync.prune` | diario | Borra el registro de cambios (`core_sync_change`) de más de 90 días |
| `core.export.run` | por petición | Genera el ZIP |

## 10. Requisitos no funcionales

| ID | Requisito |
|---|---|
| RNF-NUC-01 **Aislamiento** | Las cuatro capas de `03-tenancy-y-seguridad.md` §4, incluida la regla de los datos en el dispositivo: la aplicación particiona lo local por servidor y lo borra al desvincular, al revocar y cuando el servidor responde 404 a un hogar. El núcleo tiene su propio test `expectTenantIsolation()` para todas las rutas de los apartados 5.2 y 5.3 (incluidas `sync` y `entities/resolve`), y un test que recorre el esquema de la base de datos (las migraciones SQL) |
| RNF-NUC-02 **Seguridad** | Sesiones web en BD revocables; credenciales de dispositivo opacas, con revocación inmediata, rotación del *token* de refresco y detección de reutilización; un único `resolveActor`; tokens al portador (invitaciones, claves, feeds, códigos de emparejamiento, *tokens* de dispositivo) guardados solo como sha256 y comparados en tiempo constante; verificación de `Origin` en las mutaciones con cookie; CORS sin habilitar en `/api/v1`; límite de peticiones persistente en inicio de sesión, registro, canje de invitaciones, restablecimiento, `/setup`, claves, canje de códigos de emparejamiento y renovación de *tokens*; cabeceras de seguridad en la web; en la aplicación, credenciales solo en `expo-secure-store` y HTTPS obligatorio salvo hacia redes locales; ningún secreto, *token* ni contenido de tickets en los registros; respuesta 404 (no 403) a no miembros |
| RNF-NUC-03 **Instalación** | Dos ficheros y un comando; en una Raspberry Pi 4 (4 GB) el primer arranque hasta `/setup` tarda menos de 2 minutos; consumo en reposo del contenedor `app` < 400 MB de memoria |
| RNF-NUC-04 **Rendimiento** | Panel del hogar: respuesta inicial (carcasa) p95 < 500 ms y cada widget p95 < 800 ms con 20 miembros y 10 000 gastos, en un mini-PC doméstico. `getHouseholdContext` hace como máximo 2 consultas por petición (con caché por petición). Agenda de 3 meses p95 < 1 s |
| RNF-NUC-05 **Robustez** | Un proveedor de módulo que falla (widget, calendario, búsqueda, exportación) nunca tumba la vista agregada. Los trabajos son idempotentes y seguros con varias réplicas. Un fallo de push (servicio de Expo) o de SMTP no afecta a la petición que originó la notificación ni a la bandeja. La cola de escrituras de la aplicación nunca descarta una operación pendiente por un error transitorio |
| RNF-NUC-06 **Privacidad** | Sin telemetría, ni en el servidor ni en la aplicación, y sin llamadas externas no configuradas, con una única excepción activa por defecto y desactivable: el servicio push de Expo, con contenido genérico salvo `FOGARR_PUSH_CONTENT=full`. La aplicación solo habla con el servidor emparejado y con los servicios push del sistema. Metadatos EXIF eliminados; el administrador de instancia no lee hogares ajenos; exportación completa por hogar; borrado de cuenta y de hogar efectivos |
| RNF-NUC-07 **Accesibilidad** | WCAG 2.1 AA en la carcasa web: navegación por teclado, foco visible, contraste en ambos temas, etiquetas en iconos, respeto de `prefers-reduced-motion`. En la carcasa de la aplicación: etiquetas de accesibilidad en los controles sin texto, tamaño de letra del sistema respetado, objetivos táctiles ≥ 44 pt y contraste en ambos temas |
| RNF-NUC-08 **Internacionalización** | Ningún texto en el código; los mensajes del núcleo se comparten entre la web y la aplicación (`packages/core/src/i18n`); `es` completo; notificaciones guardadas como clave + parámetros y **traducidas por el servidor** al entregarlas (API, push y correo), igual que los resúmenes de actividad, los títulos de entidad y el `message` de los errores; fechas e importes con `Intl` |
| RNF-NUC-09 **Móvil y sin conexión** | La web es adaptable (360 px) pero requiere conexión: no lleva *service worker*. El uso sin conexión es **solo de la aplicación**. El núcleo declara nivel `queue`: todo lo suyo ya consultado se lee desde la caché persistida (máximo 7 días, con marca de antigüedad) y solo se encolan subir adjuntos y completar un recordatorio (RF-NUC-162 y RF-NUC-163); el resto de sus escrituras exigen conexión. Cada módulo declara su propio nivel (Listas, `replica`). Reintentos seguros con `Idempotency-Key` |
| RNF-NUC-10 **Actualizaciones** | Migraciones automáticas, solo hacia delante, con copia previa; sin degradaciones; actualizar el servidor no cierra sesiones ni invalida claves de API ni credenciales de dispositivo, y **no rompe las aplicaciones ya instaladas** (solo cambios aditivos en `/api/v1`, verificados con `pnpm api:check`) |
| RNF-NUC-11 **Observabilidad** | Registro estructurado (`pino`) con identificador de petición; `/api/health`; `/api/v1/meta`; `/admin/status`; errores de trabajos visibles para el administrador |
| RNF-NUC-12 **Pruebas** | Unitarias de `household-policy.ts` (portando las de `space-policy` e `invite-token`); pruebas del contrato (metadatos obligatorios, compatibilidad con la instantánea anterior); integración de cada ruta, **a través del cliente tipado del contrato**, con un caso de rol insuficiente (403), no miembro (404) y hogar archivado (409); dispositivos: emparejamiento (código de un solo uso, caducidad, PKCE), rotación y reutilización del *token* de refresco y revocación inmediata; sin conexión: `reminders.complete` y la subida de adjuntos ejecutados dos veces con la misma `Idempotency-Key` producen un único efecto, y sobre un objetivo borrado devuelven 404; e2e web, en viewport móvil y de escritorio, de: asistente, invitación y unión, miembro sin cuenta, activar/desactivar módulo, recordatorio con aviso, alta de dispositivo por QR (lado web), copia y restauración; aplicación (`jest-expo`): carcasa, cola de escrituras, renovación de *tokens* y negociación de versiones; lista de comprobación manual en un Android y un iPhone reales (cámara, push, sin conexión, emparejamiento) |
| RNF-NUC-13 **Compatibilidad de clientes** | La aplicación soporta servidores publicados en los últimos 12 meses; el servidor acepta cualquier aplicación de la misma versión mayor de la API (`MIN_CLIENT_REVISION` solo sube por un fallo de seguridad); el contrato del núcleo solo cambia de forma aditiva dentro de `/api/v1` |

## 11. Preguntas abiertas para el usuario

1. **Hogar «Personal» visible para todos.** Cada cuenta tiene su hogar personal (así lo decide la arquitectura). En una instalación familiar, ¿quieres que una cuenta `LIMITED` (un menor) también vea «Personal» con Gastos y Listas, o que se pueda ocultar por usuario o desactivar para cuentas limitadas?
2. **Privacidad dentro de «Casa».** Hoy en killbill alternas entre «común» y «personal». En fogarr lo personal vive en otro hogar del selector. ¿Te basta, o necesitas gastos o listas privados **dentro** del hogar familiar (lo decidirían los módulos con una columna de visibilidad)?
3. **Cerrar y archivar un hogar `HOME`.** ¿Tiene sentido para ti «liquidar y archivar» la casa (p. ej. al mudarte o separarte), o ese ciclo debería existir solo para grupos y viajes? Si en `HOME` quieres «cerrar cuentas» sin dejar en solo lectura mascotas y vehículos, habría que mover el ciclo de liquidación a un «periodo» dentro de Gastos (lo recomendaba el análisis de killbill y la arquitectura no lo ha adoptado).
4. **Hogares efímeros e invitados.** *Resuelta (`0008`, punto 4):* aplazados a «futuro», sin fecha; los espacios efímeros de killbill se migran como hogares `GROUP` archivados.
5. **Acceso por defecto de un miembro `LIMITED`.** Propuesta: Listas y Mantenimiento con escritura, Mascotas y Vehículos en lectura, Gastos sin acceso. ¿Es lo que esperas para un adolescente o una persona cuidadora?
6. **Quién puede crear hogares y cuentas.** Por defecto cualquier usuario crea hogares y cualquier `ADMIN` de un hogar puede traer gente nueva a la instancia con una invitación (`FOGARR_REGISTRATION=invite`). ¿Te vale para tu instancia, o prefieres que solo tú des de alta cuentas?
7. **Módulos en hogares `GROUP`.** Un piso compartido es `GROUP` (solo Gastos y Listas) y tendría que convertirse en `HOME` para usar Mantenimiento. ¿Prefieres permitir Mantenimiento también en `GROUP`?
8. **Canales de aviso.** v1 ofrece la bandeja de notificaciones (web y aplicación), push nativo en Android e iOS a través del servicio de Expo y correo opcional; la web no tiene push de navegador. ¿Necesitas además algún canal externo (Telegram, ntfy, Home Assistant)? Se añadiría como canal futuro.
9. **Archivador de documentos del hogar** (RF-NUC-76): ¿quieres un lugar para documentos generales (escritura, contrato de alquiler, DNI, seguros de hogar) en el núcleo, o deben vivir siempre dentro de Mantenimiento?
10. **Agentes.** ¿Qué cliente MCP usas hoy con killbill (su interfaz menciona «Hermes Agent») y necesitas conectarlo desde asistentes en la nube? De ello depende adelantar OAuth para MCP (RF-NUC-150) frente a las claves de API.
11. **Copias fuera de la máquina.** fogarr deja el volcado diario en `/data/backups` y documenta cómo sacarlo con restic o rsync. ¿Quieres que el propio servidor suba las copias a un destino remoto (S3, WebDAV), aunque sea en una versión posterior?
12. **Borrado de hogar.** Propuesto como inmediato tras escribir el nombre. ¿Prefieres un periodo de gracia (p. ej. 7 días recuperable)?
13. **Reingreso de expulsados** y **anonimización**: ¿de acuerdo con que un expulsado solo vuelva con una invitación nueva y con que el nombre de quien sale se conserve en el historial salvo que se anonimice expresamente?
14. **Ampliaciones A1–A15 y A22** (apartado 4.6): requieren el visto bueno de arquitectura. Las A16 a A21 ya están recogidas en `docs/arquitectura/`; la más visible para ti es que un invitado (`GUEST`) puede subir la foto de un ticket, con un tope de 50 subidas al día por hogar (sin efecto mientras los invitados sigan aplazados).
15. **Push en tu instancia.** *Resuelta (`0008`, punto 7):* activos por defecto con contenido genérico («Recordatorio · Tienes un aviso nuevo»).
16. **Qué pantallas del núcleo lleva la aplicación.** Se propone que la aplicación tenga panel, agenda, notificaciones, actividad, búsqueda, documentos y una cuenta reducida, y que los ajustes del hogar (miembros, invitaciones, módulos), crear hogar, las claves de API y la administración sean solo web. ¿Echas en falta en el móvil invitar a alguien o gestionar miembros?
17. **Solo «completar recordatorio» y «subir adjunto» funcionan sin conexión en el núcleo.** Posponer, omitir o crear un recordatorio manual exigen conexión. ¿Es suficiente?
