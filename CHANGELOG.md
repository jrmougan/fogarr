# Registro de cambios

Todos los cambios relevantes del **servidor** se anotan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto usa
[versionado semántico](https://semver.org/lang/es/). Las etiquetas del servidor son
`vX.Y.Z`; la aplicación móvil se versiona aparte (`mobile-vX.Y.Z`).

Cuando una versión requiera atención de quien administra la instalación, llevará una
sección **Migración**.

## [Sin publicar]

### Añadido

- Gastos, importar, exportar y analítica: «Importar» lee el CSV que se descarga del banco
  (separado por punto y coma, coma o tabulador; UTF-8 o Windows-1252; hasta 2 MB), reconoce
  las columnas, enseña una vista previa para desmarcar filas y elegir la categoría de cada
  una y crea los gastos con el reparto predeterminado del hogar. El fichero se lee en el
  navegador: al servidor solo llegan fecha, importe y concepto. Volver a importar el mismo
  extracto no duplica nada. «Exportar» descarga los gastos en CSV, con filtro de fechas y,
  si se quiere, las liquidaciones y la marca para Excel; las celdas que una hoja de cálculo
  tomaría por fórmulas van neutralizadas con un apóstrofo. «Analítica» enseña el gasto de
  los últimos seis meses (total y la parte de cada uno), el desglose por categoría, la
  evolución del saldo, los cinco gastos más grandes y los productos más comprados según los
  tickets. El panel estrena el widget «Resumen del mes».

  **Migración**: `expenses/0007` es automática.

- Gastos, presupuestos y gastos recurrentes: cada categoría puede tener un límite mensual
  («Presupuestos»), con lo gastado, el porcentaje y un semáforo (ámbar desde el 80 %, rojo al
  pasarse). El presupuesto se fija una vez y sigue valiendo los meses siguientes; cambiarlo
  o quitarlo no altera los meses anteriores, que se pueden consultar con las flechas. Un
  gasto puede repetirse cada semana, mes o año («Repetir», en «Más opciones»): fogarr crea
  el gasto solo en cada fecha, aunque nadie abra la aplicación, y recupera los atrasados si
  el servidor estuvo parado. «Recurrentes» lista las series, con su próxima fecha, y permite
  terminarlas. Si quien paga una serie ya no está en el hogar, el gasto no se crea y la
  lista lo dice.

  **Migración**: `expenses/0006` es automática. Los gastos recurrentes los crea un trabajo
  cada hora (`expenses.recurring.materialize`): necesita la cola en marcha
  (`FOGARR_WORKER=inline`, el valor por defecto, o un proceso `fogarr worker`).

- Gastos, ticket y reparto por líneas: al apuntar o editar un gasto se puede fotografiar el
  ticket («Escanear ticket»). Si el servidor tiene configurada la lectura por IA, propone
  comercio, fecha, importe, categoría y productos, y nada se rellena hasta pulsar «Usar
  estos datos». Las líneas se corrigen, se añaden (también descuentos, en negativo) y se
  asignan a una o varias personas; el reparto «Por líneas» calcula la parte de cada uno y
  prorratea la diferencia con el importe (impuestos, propina). El detalle enseña la foto y
  el desglose «Común / Solo X», y el listado gana el filtro «Con ticket». Sin lectura por
  IA (`FOGARR_OCR_PROVIDER=none`, el valor por defecto) el botón es «Adjuntar foto del
  ticket» y el desglose se teclea a mano.

  **Migración**: `expenses/0005` es automática. La lectura por IA es opcional y envía la
  foto del ticket al proveedor que elijas (`gemini`, `openrouter` o un servidor compatible
  con OpenAI, por ejemplo uno local): mira `.env.example`. Variables nuevas:
  `FOGARR_OCR_TIMEOUT_MS`, `FOGARR_OCR_USER_LIMIT` y `FOGARR_OCR_HOUSEHOLD_LIMIT`. Si
  nombras un proveedor en `FOGARR_OCR_PROVIDER` sin su clave (o sin URL base y modelo), el
  servidor no arranca y dice qué variable falta.
- Gastos, liquidaciones: desde «Saldos» se registra un pago («Pagar» o «Me han pagado»,
  con el importe que propone el plan, fecha, método y nota). Un pago declarado por quien
  debe queda pendiente hasta que quien cobra lo confirma o lo rechaza (con motivo); uno
  registrado por quien cobra queda confirmado. Los pendientes se ven junto a cada saldo y
  el plan ya los descuenta. Un pago pendiente se puede cambiar o cancelar y uno confirmado,
  anular (la deuda vuelve). Hay historial de pagos con su detalle, avisos dentro de fogarr
  al declarar, confirmar y rechazar, el widget «Pagos por confirmar» y los pagos aparecen
  en la cronología de gastos. Un administrador puede registrar y confirmar pagos en nombre
  de quien no tiene cuenta o ya salió del hogar. En «Ajustes de Gastos» se eligen los
  métodos de pago. Además: el listado gana el filtro de periodo, el alta deja elegir el
  hogar, el detalle enseña la actividad y editar un gasto que otra persona acaba de
  cambiar avisa en vez de pisar su cambio.

  **Migración**: `expenses/0004` es automática.
- Gastos (primer corte): cada hogar puede apuntar gastos y repartirlos a partes iguales,
  por importes, por porcentajes, por pesos o cargarlos a una sola persona; el reparto
  cuadra siempre al céntimo. Hay listado con búsqueda y filtros (categoría, etiqueta,
  pagador, fechas), detalle, edición y borrado; saldos de cada miembro con el plan de
  pagos mínimo («Ana paga 15,00 € a Nico»); categorías propias del hogar además de las once de fogarr; etiquetas de color;
  y, en «Ajustes de Gastos», el reparto predeterminado y quién entra en él. El panel de
  inicio gana los widgets «Saldo» y «Últimos gastos». Todavía sin ticket,
  presupuestos, gastos recurrentes, importación, exportación ni analítica.

  **Migración**: `expenses/0003` es automática. Las categorías de fogarr las crea
  `fogarr seed` (la imagen lo ejecuta al arrancar); en una instalación a mano hay que
  ejecutarlo tras `fogarr migrate`, o no se podrá apuntar ningún gasto.
- Navegación y panel de la web: en el móvil, cada hogar tiene una barra inferior con
  «Inicio», hasta tres módulos y «Más» (el resto y «Ajustes»); en pantallas de 1024 px o
  más, una barra lateral con todo. Las dos salen de los módulos activos y de los permisos
  de cada miembro. El panel de inicio añade «Actividad reciente» (las cinco últimas
  entradas, con enlace a lo que se refieren) y aguanta los fallos: si un widget no carga,
  lo dice y ofrece reintentar sin tumbar el resto. Sin módulos activos, lo explica y
  enlaza a «Módulos».
- Tema claro y oscuro: la web sigue al sistema y se puede fijar a mano («Según el
  sistema», «Claro», «Oscuro») en `/login` y en «Mi cuenta». La elección se guarda en el
  navegador, no en la cuenta.

- Claves de API personales: en «Mi cuenta → Claves de API» se crea una clave (`fgr_…`)
  para que un script use la API con `Authorization: Bearer`, con los mismos permisos que
  su usuario. Se elige el nombre, la caducidad (30, 90 o 365 días) y, si se quiere, un
  único hogar al que queda limitada. La clave se enseña una sola vez y el servidor guarda
  solo su huella; la lista muestra su prefijo, su último uso y su caducidad, y revocarla
  tiene efecto inmediato. Una clave no puede gestionar claves ni dispositivos ni cambiar
  la contraseña. **Cambiar o restablecer la contraseña revoca todas las claves de la
  cuenta.** Migración automática `core/0007` (tabla nueva `core_api_key`); no requiere
  atención.
- La API puede resolver una lista de referencias a entidades (título, icono y ruta) en
  una sola llamada; la usa «Actividad reciente» del panel.

- Reintentos seguros para la aplicación móvil (que aún no existe): las operaciones que la
  aplicación podrá enviar sin conexión aceptan la cabecera `Idempotency-Key`. Reenviar la
  misma operación con la misma clave devuelve la misma respuesta sin repetir el efecto
  (durante 30 días), también si llegan varias a la vez. Hoy solo la subida de ficheros es
  una de esas operaciones. Migración automática `core/0006` (dos columnas nuevas en
  `core_idempotency_key`); no requiere atención.

- Notificaciones dentro de la web: la cabecera de cada hogar lleva una campana con el
  número de avisos sin leer y la bandeja está en `/h/{id}/notifications` (marcar una o
  todas como leídas); el selector de hogares señala los que tienen avisos pendientes. Por
  ahora solo hay un aviso: quien administra un hogar se entera cuando alguien se une con
  una invitación. Los avisos se conservan 90 días. No hay todavía push ni correo, y el
  contador se actualiza cada minuto (no en tiempo real). No requiere migración.
- Registro de actividad: el servidor apunta ya quién hizo qué en cada hogar (alta del hogar
  y cambios de sus ajustes y de su estado; altas, bajas, expulsiones y cambios de rol;
  invitaciones creadas y revocadas; módulos activados y desactivados). Todavía no hay
  pantalla: se consulta por la API (`GET /api/v1/households/{id}/activity`). Las entradas
  no se pueden editar ni borrar, y no guardan tokens, contraseñas ni correos.
- Eventos internos: cada una de esas escrituras emite un evento al que los módulos podrán
  reaccionar. La entrega usa la cola de trabajos y, si la cola está parada, espera sin
  perderse. Hay un trabajo nuevo cada minuto (`core.events.dispatch`) y una tabla nueva
  (`core_event_outbox`), normalmente vacía.
- Dispositivos: el servidor ya puede emparejar la aplicación móvil (que aún no existe). En
  «Mi cuenta → Dispositivos» se genera un código QR de un solo uso (caduca a los 5
  minutos), se ven los dispositivos vinculados y se desvincula cada uno; un dispositivo
  desvinculado deja de funcionar en su siguiente petición. La página `/pair` aprueba un
  emparejamiento iniciado desde el móvil. `FOGARR_DEVICE_PAIRING=off` lo desactiva.
- Contraseña y dispositivos: al cambiar la contraseña se desvinculan todos los dispositivos
  salvo que se desmarque la casilla; al restablecerla con un enlace se desvinculan siempre.
  Un dispositivo sin uso durante 90 días se desvincula solo.
- Copias de seguridad: cada noche a las 03:00 el servidor vuelca la base de datos en
  `/data/backups/fogarr-<versión>-<fecha>.sql.gz` y conserva las 7 últimas
  (`FOGARR_BACKUP_CRON`, `FOGARR_BACKUP_KEEP`; `FOGARR_BACKUP_CRON=off` la desactiva). La
  hora es la de la zona horaria del contenedor (`TZ`; UTC si no se define). La copia
  automática no incluye los adjuntos y queda en la misma máquina: hay que sacarla de ahí.
  Si falla, no borra las anteriores y hoy solo se ve en los registros del contenedor.
- `fogarr backup [--with-attachments]` hace una copia a mano (con adjuntos, un `.tar`); las
  manuales no se borran solas. `fogarr restore <fichero>` restaura una copia con el
  servidor parado: dice qué va a hacer, pide confirmación, no admite copias de una versión
  posterior y, si falla, deja la base de datos como estaba (instrucciones en `README.md`).
- Del volcado previo a una actualización (`pre-migrate-…`) se conservan los 3 últimos.
- Limpieza automática: los adjuntos borrados hace más de 30 días y los que llevan más de
  24 horas sin usarse se eliminan del disco cada noche; cada hora se borran las sesiones
  caducadas, los enlaces de restablecimiento vencidos y otros registros temporales.
- Trabajos en segundo plano dentro del servidor (pg-boss, en la misma base de datos, en un
  esquema propio `pgboss`). Con `FOGARR_WORKER=off` se ejecutan en otro contenedor de la
  misma imagen con la orden `fogarr worker`.
- Adjuntos: el servidor ya guarda ficheros. Admite JPEG, PNG, WebP y PDF, y decide el tipo
  por el contenido, no por el nombre ni por lo que diga el navegador. Las imágenes se
  recodifican a WebP (giradas según su orientación, sin metadatos ni ubicación, a 2560 px
  como mucho) con una miniatura de 400 px. Se guardan en el volumen de datos
  (`/data/attachments/<hogar>/…`), nunca en una carpeta pública, y solo se descargan con
  sesión y siendo miembro del hogar. Límites: `FOGARR_MAX_UPLOAD_MB` (15 MB), 30 subidas
  por minuto y persona, y 50 megapíxeles por imagen. Todavía NO hay cuota por hogar.
- Imagen de perfil: en «Mi cuenta» se puede subir una imagen en vez del emoji. Es el
  primer uso de los adjuntos; los módulos aún no adjuntan nada.
- API (revisión 6): adjuntos e imagen de perfil (`packages/api/CHANGES.md`).
- Cuenta (`/account`): cada persona cambia su nombre, su avatar (un emoji) y su idioma; el
  idioma cambia la interfaz al momento y también se puede elegir en la pantalla de inicio
  de sesión. El gallego y el inglés siguen a medias: lo que falta se muestra en español.
- Cambio de contraseña (`/account/security`): pide la contraseña actual y cierra la sesión
  en el resto de navegadores.
- Contraseña olvidada: `docker compose exec app fogarr user reset-password <correo>` genera
  un enlace de un solo uso, válido una hora, con el que esa persona fija una contraseña
  nueva; al usarlo se cierran todas sus sesiones. El servidor no envía correo: el enlace se
  entrega a mano. Es también la forma de recuperar la cuenta del administrador.
- API (revisión 5): perfil, cambio de contraseña y restablecimiento (`packages/api/CHANGES.md`).
- Invitaciones: desde los ajustes del hogar se crea un enlace (rol, caducidad de hasta 30
  días y número de usos) que se copia y se envía a mano; se listan y se revocan. Quien abre
  el enlace (`/i/…`) crea su cuenta, que nace ya dentro del hogar y gasta un uso del
  enlace, o inicia sesión con la que tiene y confirma la unión con un botón. El
  servidor solo guarda el sha256 del enlace: no se puede volver a ver.
- Registro según `FOGARR_REGISTRATION`: `invite` (por defecto, solo con un enlace de
  invitación válido), `open` (además `/register`) o `closed` (nadie crea cuentas). Cada
  cuenta nueva nace con su hogar personal.
- API (revisión 4): invitaciones y registro (`packages/api/CHANGES.md`).
- Hogares reales: selector de hogares (`/households`), crear hogar (casa o grupo), ajustes
  del hogar (nombre, zona horaria, idioma e icono), archivar y reabrir, y salir del hogar.
  `/` abre el último hogar usado en ese navegador.
- Miembros: lista, cambio de rol (propietario, administrador, miembro, limitado), miembros
  sin cuenta, expulsión. Un hogar nunca se queda sin propietario.
- Módulos por hogar: se activan y desactivan desde los ajustes sin perder datos; un módulo
  inactivo no tiene navegación ni API en ese hogar.
- API (revisión 3): rutas de hogares, miembros y módulos (`packages/api/CHANGES.md`).
- Autenticación de la web: asistente de instalación en `/setup` (crea la cuenta
  administradora, su hogar personal y el primer hogar), inicio de sesión con correo y
  contraseña en `/login` y cierre de sesión. Las sesiones se guardan en la base de datos
  (30 días deslizantes) y la cookie es `HttpOnly`, `SameSite=Lax` y `Secure`. El inicio de
  sesión y el asistente tienen un límite de 10 intentos por IP cada 5 minutos.
- API (revisión 2): `GET /api/v1/setup`, `POST /api/v1/setup` y `GET /api/v1/me`.
- Políticas de seguridad a nivel de fila (RLS) de PostgreSQL para todas las tablas de
  hogar, escritas pero sin activar: no cambian ningún comportamiento.

### Migración

- Si se accede por `http://` (red local sin HTTPS) hay que definir
  `FOGARR_INSECURE_COOKIES=true`: sin ello el navegador descarta la cookie de sesión y no
  se puede entrar. El servidor lo avisa en el registro al arrancar.
- El servidor crea en la base de datos un esquema propio para sus colas (`pgboss`) la
  primera vez que arranca. Con el `docker-compose.yml` de ejemplo no hay que hacer nada; si
  usas un usuario de PostgreSQL con permisos recortados, necesita poder crear esquemas en
  su base de datos (si no, el servidor funciona pero no hace copias ni limpiezas, y lo
  dice en el registro).
- Si usas un `docker-compose.yml` propio, añade `stop_grace_period: 40s` al servicio de la
  aplicación: al parar espera a los trabajos en curso.
- Las copias automáticas ocupan disco en el volumen de datos (`/data/backups`): siete
  volcados comprimidos de la base de datos.

- Esqueleto del proyecto: monorepo, esquema inicial de la base de datos, contrato de la
  API, registro de módulos, imagen Docker y pantallas provisionales de la web y de la
  aplicación.

### Cambiado

- La web ya no ofrece «instalar» desde el navegador del móvil: se retira
  `manifest.webmanifest`, como pide la especificación (la aplicación nativa es la vía para
  el móvil). Quien la tuviera instalada como acceso directo puede seguir abriéndola; deja
  de ofrecerse la instalación.
- Subida de ficheros: reutilizar una `Idempotency-Key` con OTRO fichero responde ahora
  409 en vez de devolver el primer adjunto. Las respuestas repetidas llevan la cabecera
  `Idempotent-Replayed: true`.
- Desaparece el hogar de muestra de la web (`/h/preview`): con sesión se trabaja siempre
  en hogares reales.
- `FOGARR_EPHEMERAL_ENABLED` no tiene efecto: los hogares efímeros están aplazados y crear
  uno responde 403.
- El servidor deja Next.js: ahora es una API con Hono (un proceso de Node, sin interfaz) y
  la web es una aplicación de React + Vite que el propio servidor sirve como ficheros
  estáticos (`docs/decisiones/0003-servidor-hono-y-web-vite.md`). Para quien instala no
  cambia nada: sigue siendo un contenedor y un puerto.
- La imagen Docker lleva un único árbol de dependencias de producción, sin pnpm ni código
  fuente: pasa de 1,16 GB a unos 420 MB sin comprimir.
- Variables nuevas, las dos opcionales: `FOGARR_WEB_DIR` (carpeta de la web compilada; la
  imagen ya la define) y `FOGARR_MEM_LIMIT` (memoria del contenedor en
  `docker-compose.yml`, 512 MB por defecto).
- Las etiquetas de versión del servidor pasan a ser `vX.Y.Z`.
- La capa de datos deja Prisma: las consultas se escriben con Kysely sobre `pg` y las
  migraciones son SQL plano, una carpeta por propietario, aplicadas por la orden propia
  `fogarr migrate` (`docs/decisiones/0005-capa-de-datos-kysely.md`). El esquema es el
  mismo (mismas tablas y columnas); las referencias entre tablas de un hogar pasan a ser
  claves foráneas compuestas con `householdId`, de modo que la base de datos rechaza una
  fila que apunte a datos de otro hogar. Para quien instala no cambia nada: el contenedor
  sigue aplicando las migraciones al arrancar, con volcado previo si hay datos.
- La imagen Docker ya no lleva la CLI de Prisma ni sus dependencias: pasa de unos 420 MB
  a 229 MB (`linux/amd64`) y 248 MB (`linux/arm64`) sin comprimir.
- Órdenes de desarrollo: `pnpm db:migrate` aplica las migraciones pendientes (ya no crea
  migraciones: se escriben a mano); nuevas `pnpm db:status`, `pnpm db:types` y
  `pnpm db:types:check`; desaparecen `pnpm db:deploy`, `pnpm db:generate` y
  `pnpm db:studio`.
