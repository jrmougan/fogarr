# Registro de cambios

Todos los cambios relevantes del **servidor** se anotan aquí. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y el proyecto usa
[versionado semántico](https://semver.org/lang/es/). Las etiquetas del servidor son
`vX.Y.Z`; la aplicación móvil se versiona aparte (`mobile-vX.Y.Z`).

Cuando una versión requiera atención de quien administra la instalación, llevará una
sección **Migración**.

## [Sin publicar]

## [0.1.8] - 2027-01-01

### Añadido

- Pagar un solo gasto: desde su detalle, «Pagar mi parte» o «Me han pagado» registran el pago enlazado, y el gasto dice
  cuánto se ha pagado de cada parte. El saldo se calcula igual.

### Cambiado

- «Saldos» avisa si se registra un pago mayor que la deuda.

### Migración

- Añade una columna a los pagos. Se aplica sola al arrancar, con su volcado previo; para volver a la 0.1.7 hay que
  restaurarlo.

## [0.1.7] - 2027-01-01

### Añadido

- Aviso cuando fogarr apunta un gasto recurrente, a quien lo paga o tiene parte en él, con lo que le toca. Sale a las
  09:00 y se apaga en la fila «Gastos nuevos» de las preferencias.

## [0.1.6] - 2026-12-31

### Cambiado

- En un móvil, la cabecera del hogar ocupa una fila en vez de dos, la pestaña abierta queda siempre a la vista y los
  enlaces del panel, de Gastos y de Listas son más fáciles de pulsar.

### Corregido

- Un texto con un carácter que no se puede guardar, un año 0 o borrar una categoría mientras otra persona apunta un gasto
  en ella dicen ahora qué pasa, en vez de «error del servidor».
- Buscar solo un signo en Gastos ya no devuelve todos los gastos.

## [0.1.5] - 2026-12-31

### Añadido

- Aviso cuando otra persona apunta un gasto que pagas o en el que tienes parte. Cada persona lo apaga, sin perder los
  avisos de pagos, en *Mi cuenta → Avisos*, fila «Gastos nuevos».

## [0.1.4] - 2026-12-31

### Añadido

- Un gasto puede guardar el comercio, su dirección, su NIF, el número de ticket y la hora, en la web y por MCP. El
  filtro y la búsqueda los encuentran, salvo el NIF y la hora, y el CSV gana cinco columnas al final.
- Aviso, sin bloquear, cuando un gasto parece un ticket ya apuntado: mismo NIF, número, fecha e importe.

### Migración

- `expenses/0017` añade columnas vacías a los gastos. No cambia ninguno.

## [0.1.3] - 2026-12-30

### Corregido

- El aviso de una vacuna, una desparasitación o una cita del veterinario ya no se puede omitir, ni en la web ni por MCP:
  seguía pendiente y nadie volvía a avisar. Se pospone, o se cambia en su ficha.

### Seguridad

- Dependencias al día. Hono pasa a 5.0.6, que corrige varios fallos de seguridad (rutas, validación y respuestas en
  flujo a peticiones `HEAD`).

## [0.1.2] - 2026-12-29

### Añadido

- Herramientas MCP para el día a día:
  - Recordatorios: posponer, omitir y editar (`core_snooze_reminder`, `core_skip_reminder`, `core_update_reminder`).
  - Mantenimiento: ver, seguir y resolver una incidencia, y saltar una tarea (`maintenance_get_issue`,
    `maintenance_update_issue`, `maintenance_resolve_issue`, `maintenance_skip_task`).
  - Mascotas: deshacer una toma marcada por error (`pets_undo_dose`).
- `core_list_reminders` encuentra el recordatorio de un aviso por el identificador de su enlace (`refId`) y da la hora
  en la zona del hogar. `pets_list_upcoming_care` incluye las tomas y rutinas de hoy.

### Corregido

- Por MCP, una cita del veterinario ya programada se da por hecha sin duplicarla (`pets_record_vet_visit` con `visitId`).
- Con Hermes 1.1 o posterior, un aviso podía llegar dos veces a Telegram si se cortaba la conexión al enviarlo.

## [0.1.1] - 2026-12-27

### Añadido

- Imagen `ghcr.io/jrmougan/fogarr:0.1.1-importer`: la normal más lo necesario para `fogarr import-killbill`.

## [0.1.0] - 2026-12-27

Primera versión publicada. Imagen: `ghcr.io/jrmougan/fogarr:0.1.0`.

### Añadido

- Avisos en Telegram a través de tu propio Hermes Agent (`docs/hermes.md`): quien administra asigna a cada cuenta su
  perfil y puede enviar un aviso de prueba, y cada persona elige qué le avisa por ahí. Sin `FOGARR_HERMES_URL` no
  existe. Requiere la API revisión 58.
- Con el correo configurado, cada persona puede verificar y cambiar el correo de su cuenta en «Seguridad». El cambio
  vale al abrir, con la sesión iniciada, el enlace que llega al nuevo, y se avisa al anterior. El enlace que da
  cuenta a alguien que ya figura en el hogar también se puede enviar por correo. Requiere la API revisión 57.
- Si la copia automática falla, quien administra la instalación recibe un aviso, uno por racha de fallos.
- `fogarr user set-email <correo> <nuevo>` cambia desde el servidor el correo de una cuenta y corta todos sus accesos: sirve
  para devolvérsela a quien se lo han cambiado.
- Dos cambios de contraseña a la vez ya no se pisan: vale uno.
- Listas: se asigna un elemento a alguien en dos toques desde su fila, sin abrir la edición.
- Gastos: los filtros van plegados tras un botón que dice cuántos hay puestos, y cada uno se quita con un toque.
- El menú lateral enseña solo los apartados del módulo abierto. En el móvil, «Más» los enseña todos, agrupados por módulo.
- Listas, para organizarse: plantillas; listas que se repiten solas cada cierto tiempo; tareas con fecha, que avisan
  y salen en la agenda; listas compartidas solo con algunas personas, y un aviso cuando alguien te asigna algo. Los
  artículos que ya no se sugieren se pueden recuperar. Lo de una lista privada o compartida con algunas personas no
  le llega a nadie más, tampoco en recordatorios, agenda ni avisos. Requiere la API revisión 56.
- Personalizar el panel: cada persona elige qué bloques ve, en qué orden y qué tres módulos lleva en la barra inferior del
  móvil, sin cambiar el panel de los demás. «Volver al panel original» lo deshace, y salir
  con cambios sin guardar pregunta antes. Requiere la API revisión 54.
- Botón «+» en todas las pantallas del hogar: nuevo gasto, escanear ticket, añadir a la lista, nuevo repostaje y nueva tarea.
- «Módulos» enlaza a los ajustes de cada módulo.
- Mantenimiento: lo urgente vencido sale lo primero en el panel, y la duración estimada se lee en horas y minutos.
- MCP: el recurso `fogarr://households`, el resumen de presupuestos y tres plantillas (informe del mes, saldar cuentas y
  preparar la compra).
- Listas, para comprar mejor: modo compra a pantalla completa, con filas grandes y la pantalla encendida;
  sugerencias de lo que se compra siempre; pasillos en el orden de tu supermercado, con los tuyos propios;
  secciones en las listas de tareas y de equipaje; foto en un elemento, y enlace y precio estimado en los
  deseos. Lo de una lista privada no se sugiere a nadie más, y su foto solo la ve quien ve la lista. Requiere
  la API revisión 53.
- Gastos recurrentes: se pueden editar, pausar, reanudar y poner fecha de fin sin tocar los gastos ya creados, y los
  próximos salen en la agenda. Los asistentes de IA pueden pausarlos y reanudarlos. Requiere la API revisión 52.
- Presupuestos: cada uno dice quién ha gastado cuánto, y avisa al llegar al 80 % y al 100 %. La primera vez tras
  actualizar avisa también de los que ya estaban por encima.
- La analítica de Gastos deja elegir el periodo y la persona.
- Si el servicio que lee los tickets falla cinco veces seguidas, avisa a quien administra el hogar. Las respuestas
  originales de las lecturas se borran cada noche a los 30 días.
- Buscador en la cabecera del hogar (`Ctrl/⌘+K`): encuentra gastos (también por una línea del ticket),
  listas, vehículos, mascotas, cosas de Mantenimiento, contactos, documentos y recordatorios, sin fijarse en
  tildes ni mayúsculas, y solo lo que esa persona puede abrir. El texto de la lista de Gastos busca
  ahora igual. También por MCP. Requiere la API revisión 46.
- Página «Actividad» con filtros por módulo y miembro, e «Historial de cambios» en cada ficha, con el
  antes y el después. Las entradas de más de `FOGARR_ACTIVITY_RETENTION_DAYS` días (730 por defecto) se borran
  ahora cada noche.
- Guía de instalación (`docs/instalacion.md`): instalar, HTTPS, copias, actualizar, volver atrás,
  restaurar y problemas frecuentes. `docker-compose.https.yml` añade Caddy con certificado automático.
- Código de instalación: en un servidor con una dirección pública, el asistente pide un código que solo
  ve quien lo instala (`docker compose logs app`), para que nadie cree antes la cuenta administradora.
  Con una dirección de casa no lo pide. `FOGARR_SETUP_TOKEN` permite elegirlo. Requiere la API revisión 45.
- Si abres fogarr en una dirección que no es la suya, al entrar o guardar te dice cuál es la correcta.
- «Primeros pasos» en el panel tras instalar o unirse a un hogar por invitación: invitar y emparejar
  el móvil. Se marcan solos y la tarjeta se puede quitar para siempre.
- Los errores de configuración al arrancar salen todos en español, con la variable y lo que admite.
- «Imputar a…» en el detalle de un gasto: un gasto que ya existe (el ticket de una pieza, por
  ejemplo) se asocia a una vivienda, a un elemento de Mantenimiento o a un vehículo, sale en su ficha y suma en el
  informe de costes. Se puede cambiar o quitar sin borrar el gasto; si se borra el gasto, desaparece
  también de allí. El ticket no lo ve quien solo ve Mantenimiento. También por MCP. Requiere la API
  revisión 38.
- Módulo Vehículos: garaje y ficha de cada vehículo con sus conductores, cuentakilómetros,
  repostajes y recargas con su consumo, plan de mantenimiento por kilómetros y por tiempo, trabajos
  de taller, ITV y seguro con avisos antes de que venzan, y lo que cuesta cada vehículo por
  categoría. Los importes se añaden a Gastos salvo que se desmarque. Los asistentes de IA pueden
  apuntar repostajes, lecturas y trabajos. Requiere la API revisión 39.
- Vehículos: averías con fotos y su reparación, impuesto de circulación, multas con aviso antes de que
  acabe el pronto pago y otros costes (peajes, aparcamiento…); lo que cuesta de verdad cada vehículo,
  por kilómetro y por mes, con gráficas y descarga en CSV; historial y papeles en un solo sitio;
  mantenimientos habituales al dar de alta un vehículo, y borrado definitivo, que conserva
  sus gastos salvo que se pida lo contrario. El seguro se añade a
  Gastos en la fecha en que se paga, aunque empiece después. Requiere la API revisión 40.
- Al imputar un gasto, la web avisa si el destino ya tiene un registro con el mismo importe y una fecha
  cercana, por si se está contando dos veces. Deja seguir igualmente.
- Agenda de contactos del hogar («Más» → «Contactos»): el veterinario, el taller o el fontanero,
  con sus teléfonos, correo, web y horario, para todo el hogar; se buscan sin preocuparse de
  tildes, se filtran por tipo y se archivan. La ficha dice dónde se usa cada contacto, y borrarlo
  deja vacías esas referencias sin romper nada. Los asistentes de IA pueden buscarlos
  (`core_find_contact`). Requiere la API revisión 32.
- Archivador de documentos del hogar («Más» → «Documentos»): contratos, pólizas, escrituras o
  el DNI, con sus ficheros (fotos o PDF), número, emisor y fechas; con fecha de caducidad avisa
  30 y 7 días antes, solo a quien puede ver el documento. Reúne también las facturas y documentos
  de las fichas de los módulos. Requiere la API revisión 32.
- El servidor ya sabe decir qué ha cambiado en las listas de un hogar desde la última vez
  (`GET …/sync`), para que la aplicación guarde una copia completa y las abra todas sin conexión.
  Quien deja de ver una lista la pierde también en su copia, y de una lista privada ajena no llega
  nada. Restaurar una copia de seguridad obliga a los dispositivos a descargar sus listas de nuevo.
  La aplicación todavía no lo usa. Requiere la API revisión 31.
- Exportación de un hogar: un propietario la pide en «Ajustes → Exportación» y recibe un aviso
  cuando el ZIP está listo, con los datos del hogar y de cada módulo en JSON y los adjuntos. Solo
  lo descarga quien lo pidió, durante 7 días; las listas privadas de otras personas no salen.
  Formato en `docs/formato-exportacion.md`. Requiere la API revisión 30.
- Servidor MCP para asistentes de IA en `/api/mcp`: con una clave de API, un asistente puede
  consultar tus hogares, apuntar y corregir gastos, leer tickets, ver saldos y presupuestos,
  declarar y confirmar pagos, llevar las listas y crear y completar recordatorios, siempre con tus mismos permisos. Al crear la
  clave en «Mi cuenta» → «Claves de API», la web te da la configuración lista para pegar en tu
  cliente MCP. Las altas llevan una clave de reintento: repetir una petición no duplica nada.
- Cada clave de API admite 120 peticiones por minuto, entre la API y MCP; si las supera, recibe
  un 429 con la espera en `Retry-After`.
- Base para que Mascotas, Vehículos y Mantenimiento apunten sus costes: cuando esos módulos
  lleguen, un coste podrá crear su gasto en Gastos, los dos mantendrán el mismo importe, fecha
  y pagador, y seguirá habiendo totales aunque Gastos esté desactivado. El detalle de un gasto
  dirá de dónde viene y el inicio de Gastos se podrá filtrar por origen. Hoy ningún módulo
  registra costes todavía. API revisión 29.
- Verificación en dos pasos (opcional) con una aplicación de autenticación: se activa en
  «Cuenta → Seguridad», con diez códigos de recuperación de un solo uso. Si alguien pierde las
  dos cosas, `fogarr user disable-2fa <correo>` la quita desde el servidor.
- Si al iniciar sesión en tu cuenta se acumulan códigos de verificación incorrectos (10 en 30
  días), fogarr te avisa en la bandeja de tu hogar personal y te recomienda cambiar la contraseña.
- Inicio de sesión con un proveedor OpenID Connect (opcional): `FOGARR_OIDC_ISSUER`,
  `FOGARR_OIDC_CLIENT_ID`, `FOGARR_OIDC_CLIENT_SECRET` y `FOGARR_OIDC_AUTO_REGISTER`. Sin ellas
  nada cambia. Requiere un servidor con la API revisión 28.
- Recordatorios del hogar: apunta «revisar la caldera» para un día o para un día y hora, una vez
  o cada N días, semanas, meses o años (en fechas fijas o contando desde que se hace), con las
  antelaciones que quieras y para todos o para algunos miembros. fogarr avisa en la bandeja y en
  el móvil, en la hora del hogar, y una vez más a los 3 días si sigue pendiente. Desde
  «Recordatorios» o desde el widget «Próximamente» del panel los marcas como hechos (también otro
  día), los omites o los pospones. Requiere la API revisión 27.

- `fogarr import-killbill` copia ya las fotos de los tickets: cada una pasa por la misma
  normalización que una subida (WebP, sin metadatos y con miniatura) y queda unida a su
  gasto; las instancias de una serie comparten la foto. Relanzar no duplica nada y completa
  lo que faltase; si una copia falla por un error de disco, la orden termina con el código 4
  y basta con relanzarla. Antes de escribir comprueba que en `FOGARR_DATA_DIR` hay al menos
  1,5 veces el tamaño de los tickets (`B-DISK-SPACE`).

- El ticket fotografiado sin cobertura (o cuando el servidor no responde aunque el móvil diga
  que hay red) se lee solo al volver la conexión: si el servidor
  tiene la lectura de tickets configurada, la lee en segundo plano y te avisa con «Ticket
  listo para revisar» (también en el móvil). Al tocar el aviso, o «Ticket leído: revisar» en
  el detalle del gasto (en la aplicación y en la web), ves lo leído y eliges «Usar estos
  datos» o «Descartar», sin volver a leerlo. Si no se puede leer, te avisa una vez y puedes
  leerlo a mano o seguir sin lectura. Cuenta en el mismo límite de lecturas que «Leer
  ticket». Requiere un servidor con la API revisión 20.

- El ticket de un gasto en la aplicación móvil: haz la foto con la cámara o elígela de la
  galería al apuntar el gasto o después, desde su detalle. Sin cobertura también: la foto
  espera con su gasto, llega detrás de él una sola vez y queda unida a él; mientras tanto la
  ves en el detalle como «Ticket pendiente de enviar». Con conexión, «Leer ticket» rellena
  importe, fecha y comercio, y puedes revisar las líneas, asignar cada producto a quien lo
  consumió y repartir «Por líneas»; los gastos por líneas ya se editan en la aplicación. El
  detalle enseña la miniatura del ticket (tócala para verlo entero y ampliarlo) y su
  desglose. Requiere un servidor con la API revisión 19 (nueva ruta para poner o cambiar el
  ticket de un gasto ya apuntado, `PUT …/expenses/{id}/receipt`).

- Gastos en la aplicación móvil, ya sin «Abrir en la web»: tu saldo, los pagos que te toca
  confirmar y la cronología de gastos, con el detalle de cada uno (quién pagó y la parte de
  cada persona). Puedes apuntar un gasto con su reparto (a partes iguales, por importes, por
  porcentajes, por pesos o entero para una persona) viendo en vivo cuánto le toca a cada uno
  y cuánto falta para cuadrar; sin cobertura también: se ve al momento como «Pendiente de
  enviar» y llega una sola vez cuando vuelve la red. Con conexión puedes editar y borrar
  gastos (si otra persona lo cambió mientras tanto, te lo dice y te deja volver a cargarlo),
  ver los saldos y el plan «quién paga a quién», declarar que has pagado, registrar lo que te
  han pagado y confirmar, rechazar o cancelar pagos. El panel estrena los widgets «Saldo»,
  «Pagos por confirmar», «Resumen del mes» y «Últimos gastos».

- Listas en la aplicación móvil, ya sin «Abrir en la web»: tus listas (las privadas de otros
  no aparecen), cada una agrupada por pasillos, con el campo para añadir siempre encima del
  teclado, marcar y desmarcar de un toque, editar en una hoja, borrar con «Deshacer», y
  crear, renombrar, archivar o restaurar listas. En el supermercado sin cobertura puedes
  seguir añadiendo, marcando, editando y borrando: se ve al momento con «pendiente de
  enviar» y se envía solo, una sola vez, cuando vuelve la red. Las listas que ya has visto
  en el móvil (y hasta 30 más que se descargan al abrir Listas) se pueden abrir sin
  conexión, con «Sin conexión · actualizado hace…». El panel de la aplicación estrena el
  widget «Listas».

- Aplicación móvil: lo que haces sin conexión ya no se pierde. Cada cambio que se puede
  hacer sin red queda en una cola en el móvil y se envía solo, en orden, cuando vuelve la
  conexión o abres la aplicación, sin duplicarse aunque se reintente. «N cambios pendientes»
  avisa de lo que falta por enviar y la pantalla «Pendientes» enseña por qué falló algo y
  deja reintentarlo o descartarlo. Si revocas el dispositivo, la cola se borra con él.
  Desde la cuenta puedes poner tu imagen de perfil con una foto de la cámara o de la
  galería, que se reduce antes de subirla y se envía cuando hay conexión.

- Avisos push en la aplicación móvil: al vincularla pide permiso para avisarte y, cuando
  alguien se une a tu hogar (y en adelante, con cada aviso de un módulo), te llega un aviso
  genérico («Hogar · Tienes un aviso nuevo») que al tocarlo abre su destino en la aplicación.
  «Avisos en este dispositivo», en la cuenta, los activa o desactiva y envía un aviso de
  prueba. La aplicación estrena la bandeja de notificaciones (campana con contador en cada
  hogar, «Marcar todo como leído») y el punto de «sin leer» en el selector de hogares. Los
  avisos salen por el servicio push de Expo con contenido genérico (`FOGARR_PUSH_CONTENT=full`
  envía el texto real) y nunca desde la petición; `FOGARR_PUSH=off` los apaga sin ninguna
  llamada externa. Mientras la aplicación no esté publicada con su proyecto de Expo, ningún
  móvil recibe avisos todavía.

- Aplicación móvil (primer corte): se conecta a tu servidor (HTTPS; `http://` solo en la
  red local y con aviso), comprueba que las versiones son compatibles y, si no, lo dice en
  una pantalla bloqueante; se vincula iniciando sesión en el navegador, escaneando el QR de
  «Dispositivos» o tecleando su código; guarda la credencial en el almacén seguro del
  sistema y la renueva sola; si revocas el dispositivo desde la web, borra lo que tenía y
  vuelve a la pantalla de conexión. Enseña tus hogares, las pestañas de los módulos
  activos y un panel mínimo; lo que aún no tiene pantalla se abre en la web. El hogar de
  muestra desaparece.

- Listas: listas de la compra, de tareas, de equipaje, de deseos y genéricas, compartidas
  con el hogar o privadas (una lista privada no la ve nadie más, tampoco quien administra el
  hogar, y no deja rastro en la actividad). Se añade escribiendo y pulsando Intro, con la
  cantidad delante o detrás («2 leche», «1,5 kg tomates»); en la compra, cada cosa cae sola
  en su pasillo. Marcar es instantáneo y se ve quién lo marcó; se puede editar, asignar a
  alguien del hogar, filtrar «Lo mío», reordenar, borrar con «Deshacer», vaciar los marcados,
  desmarcar todo, archivar y restaurar. La lista abierta se refresca sola cada 10 segundos y
  al volver a la pestaña. Al activar el módulo en un hogar sin listas se crea «Compra». El
  panel estrena el widget «Listas».

- `fogarr import-killbill`: migra una copia de killbill (usuarios con su misma contraseña,
  espacios, miembros, gastos con partes, tickets y líneas, liquidaciones, categorías,
  etiquetas, presupuestos, gastos recurrentes y listas de la compra) con control previo,
  simulación (`--dry-run`), verificación de saldos al céntimo dentro de la transacción,
  reimportación sin duplicados, sellado (`--finalize`) e informe sin datos sensibles. Las
  imágenes de los tickets solo se analizan: copiarlas queda pendiente (con `--uploads`, la
  importación real termina con el código 4). Guía del ensayo en
  `docs/ensayo-migracion-killbill.md`.

### Cambiado

- Repetir la importación de killbill ya no pisa la contraseña que alguien haya cambiado, restablecido o
  puesto por primera vez en fogarr, y el informe dice de quién se ha conservado. Quien entrara en fogarr
  con una versión anterior conserva también la suya: ya no se puede saber si la cambió.
- Repetir la importación de killbill ya no devuelve el acceso a quien expulsaste en fogarr ni deshace los
  papeles, el nombre, el emoji, la imagen o el idioma cambiados aquí. Lo que nadie ha tocado sigue
  llegando de killbill, y el informe dice qué se conserva.
- Repetir la importación de killbill ya no vuelve a enseñar al hogar una lista que hiciste privada en fogarr, ni
  recupera las listas y los artículos que borraste, ni deshace los cambios en listas, en categorías o en el
  nombre y el estado del hogar. Añadir artículos en fogarr a una lista importada ya no detiene la importación.
- Repetir la importación de killbill ya no devuelve lo borrado en fogarr: cuentas, hogares y etiquetas. Los gastos
  compartidos de quien borró su cuenta se siguen importando a nombre de su ficha. Tampoco devuelve al hogar personal
  un gasto que ya pasaste a uno compartido. Y admite las versiones de killbill hasta noviembre de 2026, con
  cantidades decimales en las listas.
- Repetir la importación de killbill ya no pisa los gastos recurrentes que cambiaste, pausaste o terminaste en fogarr. Si
  fogarr y killbill han creado el mismo gasto, queda uno; si no son iguales, se detiene y dice cuál es, en vez de fallar
  con un error interno.
- Los gastos recurrentes que vinieron de killbill los crea solo killbill hasta el cambio definitivo, y llegan con cada importación.
  `fogarr import-killbill --finalize` ya no solo sella: importa por última vez, activa esos gastos en fogarr y sella.
  **Migración**: al actualizar, las series importadas pasan a esperar solas. `--finalize` necesita ahora `--source` y `--uploads`.
  Si ya apagaste killbill y nunca lo lanzaste, tus gastos recurrentes importados no se crean hasta que ejecutes
  `fogarr import-killbill --finalize --skip-import`.
- Compartir en killbill un gasto que ya se había importado no rompe las importaciones siguientes: el gasto pasa al otro hogar.
- `FOGARR_BIND` elige en qué dirección se abre el puerto de `docker-compose.yml`; por defecto, como hasta
  ahora, en toda la red. **Migración**: no hay que cambiar nada. Si tienes un proxy inverso en la misma
  máquina, conviene añadir `FOGARR_BIND=127.0.0.1` a `.env` para que no se pueda entrar sin pasar por él.
- El servidor no arranca con una `FOGARR_URL` con ruta, una moneda por defecto que no sean tres letras
  mayúsculas, una zona horaria por defecto que no exista o una contraseña de PostgreSQL que parta su
  dirección. **Migración**: si no arranca tras actualizar, el registro dice qué variable corregir.
- La aplicación exige un servidor con la revisión 7 de la API o posterior (la del
  emparejamiento de dispositivos).
- Gastos: la paleta de colores de categoría es ahora la de killbill y el registro de iconos
  incluye todos los suyos; `pets`, `vehicle` y `home` cambian de color.
- Gastos: la huella de la importación de CSV se calcula con el concepto sin colapsar sus
  espacios internos, como killbill, para que reimportar un extracto ya importado allí no
  duplique. Un extracto con espacios dobles importado en fogarr antes de este cambio podría
  duplicarse una vez al reimportarlo.
- Listas: las palabras clave de los pasillos son las de killbill («té» va a despensa,
  «atún en lata» a carne y pescado; «empanada» vuelve a panadería; «panceta», «perejil» o
  «gelatina» ya no se asignan solas).

### Corregido

- Aplicación: las horas (creación y próximo intento en «Pendientes», avisos) se muestran en
  la zona horaria del dispositivo; antes salían en UTC. La galería ya no pide acceso a toda
  la fototeca (el selector del sistema no lo necesita) y el contenido de «Pendientes» ya no
  queda debajo de la cabecera.
- Aplicación: los textos con plural («3 miembros») ya no salen como su clave
  (`core.household.memberCount`) con un error en rojo. El motor JavaScript de la aplicación
  (Hermes) no trae `Intl.PluralRules`; ahora lo pone `@formatjs/intl-pluralrules`, con los
  datos de español, gallego e inglés.
- Aplicación: la campana de la cabecera del hogar abre la bandeja de notificaciones. La
  bandeja era una pestaña oculta y la navegación volvía al instante a «Inicio»; ahora es una
  pantalla encima de las pestañas, con «Atrás». Abrir la ruta de un módulo (un enlace o un
  aviso tocado) mientras se carga el hogar ya no lleva al panel.
- Aplicación: el panel y las pantallas de los módulos ya no enseñan textos de desarrollo
  (identificadores de widgets, «Especificación: docs/spec/…», nivel sin conexión); cada
  widget pendiente dice «Disponible en la web» y enlaza al módulo en la web.
- Web: si el inicio de sesión es correcto pero el navegador no guarda la cookie de sesión
  (Safari o el simulador de iOS con `http://localhost`), la pantalla lo explica y vuelve a
  habilitar el botón, en lugar de quedarse en «Entrando…». Lo mismo al crear una cuenta.
  El aviso de arranque del servidor con una `FOGARR_URL` `http://localhost` dice ahora que
  Safari y el simulador de iOS necesitan `FOGARR_INSECURE_COOKIES=true`.
