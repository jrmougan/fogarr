# 00 · Visión y alcance

> Documento de producto. Describe para qué existe fogarr, a quién sirve, qué entra en cada fase y cómo se sabrá que ha funcionado. No sigue el formato de especificación de módulo.
>
> Los documentos de `docs/arquitectura/` son normativos: si algo de aquí los contradice, mandan ellos. El comportamiento actual de killbill está descrito en `docs/killbill/`. Todo lo que no existe hoy en killbill se marca como **NUEVO**.
>
> **Revisión 2 (web + Android + iOS).** fogarr deja de ser «solo PWA»: tiene una web y aplicaciones nativas para Android e iOS (`01-stack.md` y `05-clientes-y-api.md`). En este documento, **servidor** es la instalación de cada usuario (API, trabajos y MCP, más los ficheros de la web), **web** es la interfaz de navegador que entrega ese servidor y **aplicación móvil** (o «la app») es la aplicación nativa de Android e iOS. «Aplicación» a secas se refiere al producto en conjunto.
>
> **Revisión 3 (servidor Hono + web Vite).** Cambia cómo se construye, no qué hace: el servidor es un proceso Node con Hono (`apps/server`: API, trabajos, CLI y MCP, sin interfaz) y la web es una aplicación aparte (`apps/web`: SPA con React y Vite) que ese mismo servidor entrega como ficheros estáticos desde la misma imagen Docker. Hay dos interfaces, web y aplicación móvil, sobre paquetes compartidos (`docs/decisiones/0003-servidor-hono-y-web-vite.md`). Requisitos, fases y criterios de éxito no cambian.
>
> **Revisión 4 (decisiones de alcance, 2026-12-08).** El mantenedor ha cerrado ocho preguntas abiertas (`docs/decisiones/0008-decisiones-de-alcance.md`). Lo que cambia aquí: **killbill no se apaga al terminar la web (fase 2), sino al final de la fase 4**, cuando la aplicación móvil tiene Listas y Gastos; el servidor MCP, «pasar a compartido» y «cerrar para liquidar» bajan del MVP a v1; los hogares efímeros con invitados quedan aplazados sin fecha; y las liquidaciones de 0 € se descartan. La numeración de fases no cambia.

## 1. Visión

**fogarr es el ERP de hogar único: una sola aplicación, auto-alojada y de código abierto, donde una unidad familiar lleva todo lo que tiene que ver con su casa.**

Gastos compartidos, listas, mascotas, vehículos y mantenimiento del hogar viven en el mismo sitio, con las mismas personas, los mismos permisos, un único calendario y un único sistema de avisos. Cada hogar activa solo los módulos que usa.

Se usa de tres formas, todas de primera clase: **en la web**, **en Android** y **en iOS**. La web la sirve el propio servidor del hogar; la aplicación móvil es una única aplicación nativa que publica el proyecto en App Store y Google Play y que cada persona conecta a su servidor. Una PWA instalada no cuenta como aplicación móvil.

En una frase para quien llega al repositorio: *«Instálalo en tu servidor con Docker, descarga la app y deja de repartir la vida doméstica entre seis aplicaciones.»*

## 2. Problema

La gestión de un hogar está hoy fragmentada:

| Qué | Dónde suele estar | Consecuencia |
|---|---|---|
| Gastos compartidos | Una aplicación de reparto (en el caso de partida, killbill) | Solo cubre el dinero; no sabe de dónde viene cada gasto |
| Lista de la compra | Otra aplicación, notas o mensajería | Duplicados, nadie sabe cuál es la buena |
| Vacunas y veterinario | Cartilla en papel, fotos sueltas | Se pasan las fechas |
| ITV, seguro, revisiones | Calendario personal de una sola persona, pegatina del parabrisas | La información la tiene un único miembro |
| Caldera, filtros, garantías, manuales | Cajón, correo, memoria | No se sabe cuándo se hizo por última vez ni cuánto costó |
| Avisos | Repartidos entre calendarios y alarmas personales | Nadie ve el conjunto |

Los efectos concretos:

1. **La misma familia se da de alta varias veces**, con permisos y datos distintos en cada herramienta.
2. **Los costes no se cruzan.** La factura del taller está en la aplicación de gastos, pero no en el historial del coche; no se puede responder «¿cuánto nos cuesta el perro al año?».
3. **Los vencimientos dependen de una persona.** Si quien lleva la ITV en su calendario se olvida, se olvida todo el hogar.
4. **Los datos están en servicios de terceros**, con modelos de negocio y de privacidad ajenos.
5. **Las aplicaciones de reparto están pensadas para parejas o para grupos de amigos**, no para una familia con menores, personas sin ingresos o miembros sin móvil.

Punto de partida real: killbill resuelve bien el reparto de gastos de una pareja, y en particular **dividir un gasto fotografiando el ticket**. fogarr conserva eso, lo generaliza a hogares de más de dos personas y construye alrededor el resto de la vida doméstica. **fogarr sustituye a killbill**: no conviven.

## 3. Principios de producto

Ordenados por prioridad. Cuando dos chocan, gana el que está antes.

1. **Los datos son del hogar.** Auto-alojado, sin telemetría ni en el servidor ni en la aplicación móvil, sin llamadas a servicios externos que el administrador no haya configurado. Única excepción, declarada y desactivable: la entrega de notificaciones push a los móviles pasa por el servicio push de Expo (y de ahí por Google y Apple); por defecto el aviso viaja con **contenido genérico**, sin nombres, importes ni textos del usuario (`FOGARR_PUSH_CONTENT=generic`), y `FOGARR_PUSH=off` la elimina. Los datos que la app guarda en el móvil para funcionar sin conexión se borran al desvincular el dispositivo. Exportación completa por hogar y copias de seguridad sencillas.
2. **Ni un céntimo perdido.** Importes en céntimos enteros, repartos que suman exactamente el total, saldos de cada hogar que suman cero. La migración desde killbill se verifica al céntimo o se revierte.
3. **Un hogar, no una pareja.** Todo se diseña para N miembros, incluidos miembros sin cuenta (menores, personas mayores). Nada en el vocabulario ni en la lógica presupone dos personas.
4. **Primero el móvil.** El uso real ocurre en la caja del supermercado, en el taller y en la consulta del veterinario. Por eso hay aplicación nativa para Android e iOS: cámara propia para los tickets, avisos push, y la lista de la compra y la captura de tickets también sin cobertura. La web es completa, se piensa primero para 360 px y una mano y sigue siendo usable desde el navegador del móvil, pero requiere conexión y no envía avisos push.
5. **Modular de verdad.** Cada módulo se activa por hogar, funciona sin los demás y no importa código de otro módulo. Desactivar un módulo nunca borra datos.
6. **Captura en segundos.** Registrar algo debe costar menos que apuntarlo en un papel: una foto, dos toques, valores por defecto razonables. El ticket fotografiado es el patrón de referencia.
7. **Instalar en cinco minutos.** Dos ficheros y un comando (`docker compose up -d`), configuración por variables de entorno, migraciones automáticas al actualizar. La aplicación móvil no se instala con el servidor: se descarga de la tienda y se vincula escaneando un código QR desde la web, sin teclear dirección ni contraseña.
8. **Degradar con elegancia.** Sin clave de OCR, el alta manual funciona entera. Sin SMTP, hay avisos en la aplicación y por push. Sin push (`FOGARR_PUSH=off`), los avisos siguen dentro de la web y de la app, y por correo. Sin cobertura, la app deja ver lo último consultado, usar las listas y guardar el ticket para enviarlo después. Con un servidor más antiguo que la app, la app oculta lo que ese servidor aún no tiene; lo que la app no tiene se abre en la web. Sin Gastos activo, Mascotas y Vehículos siguen totalizando costes.
9. **Una cosa, en un solo sitio.** Un recordatorio, un adjunto o un coste existen una vez (en el núcleo) y se ven desde donde haga falta. No se duplican datos entre módulos.
10. **Lo puede mantener una persona.** Un lenguaje, un repositorio, una sola imagen Docker (el servidor, con la web dentro) y un solo código de aplicación móvil para Android e iOS. Las reglas de negocio, las validaciones, el contrato de API y las consultas se escriben una vez y los comparten servidor, web y app; solo se duplica la capa de pantallas, y ese coste está asumido (`05-clientes-y-api.md`, apartado 1.2). Se prefiere quitar una función a añadir una pieza de infraestructura.

### Lo que fogarr no es

- No es un servicio en la nube ni tiene plan de serlo: quien lo quiera, lo instala. La aplicación de la tienda no trae servidor: sin un servidor de fogarr al que conectarse no hace nada (salvo probar con la instancia de demostración del proyecto).
- No es contabilidad personal completa: no hay cuentas bancarias, saldos de banco, inversiones ni declaración de impuestos. La importación de CSV bancario existe solo como vía de alta de gastos, igual que en killbill.
- No es domótica ni sustituye a Home Assistant. No controla dispositivos.
- No es una PWA ni una web empaquetada en una carcasa: la aplicación móvil es nativa (React Native con Expo) y la web no lleva *service worker* ni Web Push.
- No es una aplicación móvil que cada usuario tenga que compilar: hay una única aplicación «fogarr» publicada por el proyecto, que se apunta al servidor de cada cual. Compilarla por cuenta propia queda como opción avanzada documentada.
- No es una plataforma de plugins de terceros en v1: los módulos se compilan con el servidor y con la aplicación móvil.

## 4. Personas

Son arquetipos de uso, no personas reales. Cada especificación de módulo los referencia por su nombre.

| Persona | Quién es | Qué necesita | Rol habitual |
|---|---|---|---|
| **Quien instala** | Aficionado al auto-alojamiento con un NAS, mini-PC o VPS. Puede ser o no miembro del hogar | Instalar con Docker sin leer veinte páginas, actualizar sin miedo (también cuando la app de los móviles va por delante o por detrás del servidor), copias de seguridad claras, SSO opcional, que el servidor sea alcanzable desde los móviles (HTTPS público o VPN), decidir si hay push y con qué contenido, revocar dispositivos | Administrador de la instancia |
| **Quien organiza** | El miembro que lleva las cuentas y los papeles de casa. Hoy usa killbill a diario | Que todo esté en un sitio, que los demás participen sin fricción, no ser el único que sabe cuándo toca la ITV. Usa la web para lo denso (informes, importaciones, ajustes) y la app para el día a día | `OWNER` o `ADMIN` |
| **Quien participa** | Pareja o adulto del hogar que usa la aplicación porque se lo han pedido | Instalar la app desde la tienda y vincularla con un QR; apuntar un gasto con una foto, marcar la compra aunque no haya cobertura, confirmar un pago, recibir el aviso justo. Nada de configuración | `MEMBER` |
| **Menor o persona dependiente** | Hijo adolescente con móvil, o familiar que solo consulta | Ver la lista de la compra, marcar una tarea, no tocar el dinero. Con cuenta propia puede usar la app como cualquier miembro | `LIMITED` |
| **Miembro sin cuenta** | Un niño pequeño, una persona mayor sin móvil | No usa la aplicación, pero figura en repartos, asignaciones y como dueño de cosas | Miembro sin `userId` |
| **Compañero de piso o de viaje** | Alguien con quien se comparten gastos, pero no una casa | Solo Gastos y Listas, entrar por un enlace, saldar y olvidarse. El viaje con invitados sin cuenta (hogar `EPHEMERAL`, rol `GUEST`) está **aplazado sin fecha** (apartado 7.2): hasta entonces, un viaje es un hogar `GROUP` con cuentas normales | `MEMBER` en hogar `GROUP` |
| **Agente de IA** | Un asistente conectado por MCP en nombre de un usuario | Herramientas claras para crear gastos, consultar saldos y gestionar listas con los permisos de ese usuario. Habla con el servidor, no con la app. El servidor MCP llega en **v1**, no en el MVP | Clave de API personal |

Composiciones de hogar que el diseño debe soportar sin casos especiales:

- Una persona sola (hogar `PERSONAL`).
- Una pareja (el caso actual de killbill).
- Una familia de 3 a 6 miembros con menores, algunos sin cuenta.
- Un piso compartido de 3 a 5 adultos (hogar `GROUP`: solo Gastos y Listas).
- Un usuario que pertenece a varios hogares a la vez (su casa y la de sus padres).

## 5. Mapa de módulos

### 5.1 Vista general

```
     Web (navegador)        App Android        App iOS        Agentes MCP
            │                    └───────┬────────┘                │
            └──────── API /api/v1 ───────┘                         │
                          │                                        │
┌─────────────────── fogarr (servidor de cada hogar) ────────────────────┐
│                                                                        │
│   Gastos        Listas       Mascotas      Vehículos    Mantenimiento  │
│  (expenses)    (lists)        (pets)       (vehicles)   (maintenance)  │
│      ▲            ▲             │              │              │        │
│      │            │             └──────┬───────┴──────┬───────┘        │
│      │ proveedor  │                    │ costes       │ recordatorios, │
│      │ de costes  │                    ▼              ▼ adjuntos       │
│  ┌───┴────────────┴────────────────────────────────────────────────┐   │
│  │                         NÚCLEO (core)                           │   │
│  │  hogar · miembros · permisos · activación de módulos            │   │
│  │  adjuntos · recordatorios · notificaciones · calendario         │   │
│  │  actividad · costes («gasto asociado») · eventos · trabajos     │   │
│  │  tiempo real · búsqueda · MCP · i18n · copias y exportación     │   │
│  │  dispositivos y emparejamiento · sincronización                 │   │
│  └─────────────────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────────────┘
```

Regla de oro (de `02-arquitectura-modular.md`): **un módulo nunca importa de otro módulo.** Toda relación entre módulos pasa por el núcleo.

Cada módulo aporta pantallas a la web y a la aplicación móvil sin duplicar reglas: dominio, validaciones, contrato de API, consultas y textos viven en un paquete compartido (`packages/modules/<id>`); solo las pantallas se escriben una vez por cliente (`apps/web/src/modules/<id>` para la web, `apps/mobile/src/modules/<id>` para la app). El acceso a datos, los trabajos y las herramientas MCP del módulo viven solo en el servidor (`apps/server/src/modules/<id>`), que no contiene pantallas. El detalle de qué hace cada cliente está en el apartado 5.5.

### 5.2 Qué hace cada pieza

| Pieza | Identificador | Para qué sirve | Origen |
|---|---|---|---|
| **Núcleo** | `core` | Hogares, miembros, roles, invitaciones, activación de módulos y los servicios compartidos (adjuntos, recordatorios, notificaciones, calendario, actividad, costes, dispositivos, sincronización). Siempre activo | Hogares, pertenencia e invitaciones se portan de killbill. Recordatorios, calendario, actividad, costes, notificaciones push, miembros sin cuenta, emparejamiento de dispositivos móviles y sincronización sin conexión son **NUEVO** |
| **Gastos** | `expenses` | Registrar gastos, repartirlos (a partes iguales, a medida, exclusivo, por líneas de ticket), OCR de tickets, saldos, libro mayor, liquidaciones, categorías, etiquetas, presupuestos, recurrentes, importación y exportación CSV, analítica | Paridad con killbill, generalizado a N miembros |
| **Listas** | `lists` | Listas de la compra con pasillos, marcado en tiempo casi real y captura rápida; generalizable a otras listas del hogar | La lista de la compra se porta de killbill. Otros tipos de lista son **NUEVO** |
| **Mantenimiento** | `maintenance` | Elementos de la casa (caldera, electrodomésticos, instalaciones), tareas periódicas, intervenciones, garantías y manuales | **NUEVO** |
| **Vehículos** | `vehicles` | Ficha de cada vehículo, kilometraje, repostajes, revisiones, ITV, seguro, impuestos | **NUEVO** |
| **Mascotas** | `pets` | Ficha de cada mascota, vacunas, desparasitaciones, visitas al veterinario, medicación, peso | **NUEVO** |

### 5.3 Cómo se relacionan

| Relación | Mecanismo del núcleo | Ejemplo |
|---|---|---|
| Un módulo registra un coste que puede acabar como gasto repartible | Servicio `costs` + Gastos como proveedor | La factura del taller se apunta en Vehículos, marca «Añadir a Gastos» y aparece en Gastos con su procedencia; el reparto fino se ajusta en Gastos |
| Cualquier entidad tiene fecha de vencimiento | Servicio `reminders` | ITV, vacuna anual, cambio de filtro, renovación del seguro |
| Cualquier entidad tiene papeles o fotos | Servicio `attachments` | Ticket de un gasto, cartilla de la mascota, póliza del coche, manual de la caldera |
| Todas las fechas se ven juntas | Servicio `calendar` (vista agregada, sin tabla propia) + suscripción ICS | Un calendario del hogar con vencimientos de todos los módulos activos |
| Un módulo reacciona a algo que pasa en otro | Bus de eventos | Mantenimiento registra la intervención cuando se completa su recordatorio |
| Un registro apunta a uno de otro módulo | `EntityRef` (`moduleId`, `entityType`, `entityId`) | El gasto muestra «Viene de: Revisión anual · Seat León» sin saber qué es un vehículo |
| Resumen del hogar | Widgets de panel por módulo (declarados una vez; un componente en la web y otro en la app, con los mismos datos de la API) | El panel muestra saldo, próximos vencimientos y listas abiertas |
| Quién hizo qué | Servicio `activity` | Historial único por hogar y por ficha |

Dependencias funcionales (ninguna es de código):

- Mascotas, Vehículos y Mantenimiento **funcionan sin Gastos**: los costes quedan sin enlazar y siguen sumando por mascota, vehículo o elemento.
- Gastos y Listas **no dependen de ningún otro módulo**. En killbill las listas de la compra no generan gastos (el gasto lo crea el ticket) y eso se mantiene.
- El tipo de hogar limita los módulos: `HOME` admite todos; `PERSONAL`, `GROUP` y `EPHEMERAL` solo Gastos y Listas. (`EPHEMERAL` está aplazado sin fecha: apartado 7.2.)

### 5.4 De killbill a fogarr

| En killbill | En fogarr |
|---|---|
| Espacio (`Couple`) con tipos `COUPLE`, `GROUP`, `EPHEMERAL` | Hogar (`Household`) con tipos `HOME` y `GROUP`. `EPHEMERAL` queda aplazado sin fecha: los espacios efímeros de killbill se migran como hogares `GROUP` archivados |
| Modo individual virtual (gastos personales sin espacio) | Hogar `PERSONAL` real de un solo miembro, creado al registrarse |
| Referencias a `userId` | Referencias a `memberId` (permite miembros sin cuenta) |
| Asignación de líneas del ticket solo con 2 miembros | Asignación de cada línea a cualquier subconjunto de miembros |
| Tickets como URL públicas en `public/uploads` | Adjuntos privados servidos con comprobación de pertenencia |
| Recurrentes materializados al abrir el panel; purga sin planificador | Trabajos programados dentro del servidor (pg-boss) |
| MySQL/MariaDB externo | PostgreSQL en el propio `docker-compose.yml` |
| Tema único, español e inglés a medias | Modo oscuro; `es`, `gl`, `en` con claves i18n |
| Un solo cliente: web instalable como PWA mínima (manifiesto sin *service worker*) | Web + aplicación nativa para Android e iOS, publicada en las tiendas |
| Ticket capturado con `<input capture>` del navegador | Web: igual. App: pantalla de cámara propia (enfoque, linterna, guía de encuadre) y galería |
| Sin avisos fuera de la aplicación | Push nativo en Android e iOS; correo si hay SMTP |
| No funciona sin conexión; la lista se refresca por sondeo cada 6 s | App: lista de la compra completa sin cobertura y ticket en cola; tiempo real por SSE. La web sigue necesitando conexión |
| Sesión con JWT propio; un único cliente que evoluciona junto al servidor | Web: sesión por cookie. App: dispositivo emparejado con credencial revocable. API `/api/v1` como contrato estable entre versiones distintas de app y servidor |

### 5.5 Clientes: web y aplicación móvil

Normativo en `05-clientes-y-api.md`; aquí solo lo que condiciona el producto.

**Reparto de papeles.** La **web es completa**: todo lo que fogarr hace se puede hacer en ella. La **app cubre el uso diario** de cada módulo (capturar, marcar, consultar, avisar). Cada especificación de módulo marca cada pantalla como `web + app` o `solo web`. Son `solo web`, salvo que una especificación diga otra cosa: administración de la instancia, asistente `/setup`, importación de CSV bancario, exportación del hogar, ajustes avanzados de módulo e informes de escritorio. Para todo lo que la app no tiene, muestra **«Abrir en la web»**, que abre esa misma ruta en el navegador: web y app comparten la jerarquía de rutas (`/h/{householdId}/<moduleId>/...`), de modo que un enlace o una notificación valen para las dos.

| Aspecto | Web | Aplicación móvil (Android e iOS) |
|---|---|---|
| Cómo se obtiene | La sirve el servidor; nada que instalar | App Store, Google Play o APK firmado en GitHub Releases. Una sola app del proyecto para todos los servidores |
| Versión | Siempre la del servidor | Se actualiza por la tienda, con independencia del servidor (véase «Compatibilidad») |
| Acceso | Correo y contraseña, 2FA u OIDC; sesión por cookie | Sin pantalla de usuario y contraseña: el dispositivo se **empareja** con el servidor |
| Cámara para tickets | Selector del navegador (`<input capture>`), como killbill | Pantalla de cámara propia con vista previa, enfoque, linterna, guía de encuadre y repetir; alternativa desde la galería |
| OCR, revisión y reparto | En el servidor; pantallas web | El mismo OCR en el servidor (no hay OCR en el dispositivo en v1); pantallas nativas sobre la misma lógica compartida |
| Notificaciones | Dentro de la web (campana) y por correo. Sin Web Push | Dentro de la app y **push nativo**; al tocar el aviso se abre la pantalla correspondiente |
| Sin conexión | No: requiere conexión | Sí, por niveles: consultar lo último visto (todos los módulos), encolar acciones concretas (Gastos: capturar un ticket, crear un gasto rápido; núcleo: subir adjuntos, completar un recordatorio) y trabajar con normalidad sobre una copia local (Listas) |
| Tiempo real | SSE | SSE con la app en primer plano; push en segundo plano |
| Panel y widgets | Widgets del panel del hogar | Los mismos widgets, con componente nativo. Widgets de la pantalla de inicio del sistema operativo: fuera de alcance (apartado 7.2) |
| Alcance funcional | Todo | Uso diario; el resto, «Abrir en la web» |
| Invitados de hogares efímeros | Aplazados sin fecha (apartado 7.2) | Aplazados sin fecha |

**La API es el contrato.** La API REST `/api/v1` es la única vía por la que la web y la app leen y escriben, con las mismas consultas compartidas: la web es una aplicación de navegador que no recibe datos por ningún otro camino, y no hay un segundo modelo de datos para ella. El contrato se define una vez y de él salen la validación del servidor, el cliente tipado de web y app y el documento OpenAPI (`GET /api/v1/openapi.json`), que también sirve a terceros. El servidor MCP no es un cliente de esa API, sino un segundo adaptador sobre los mismos servicios, con los mismos permisos.

**Compatibilidad entre versiones.** La app de la tienda se actualiza sola y cada servidor cuando su dueño quiere. Compromisos de producto: dentro de `/api/v1` solo hay cambios aditivos; la app funciona con servidores publicados en los últimos 12 meses y oculta lo que un servidor más antiguo no ofrece («Actualiza tu servidor de fogarr para usar esto»); un servidor acepta cualquier app de la misma versión mayor de la API; fuera de esos márgenes, una pantalla bloqueante explica qué hay que actualizar, sin borrar nada local. Servidor y app tienen numeración de versión independiente.

**Emparejamiento de dispositivos.** La contraseña nunca pasa por la app. Dos caminos con el mismo resultado: (a) desde la web, `/account/devices` → «Añadir dispositivo» muestra un código QR que la app escanea; (b) desde el móvil, la app pide la dirección del servidor y abre el navegador del sistema, donde se inicia sesión de la forma habitual (contraseña, 2FA, SSO) y se confirma la vinculación. El dispositivo recibe una credencial propia, revocable desde la web al instante; al desvincular o revocar, la app borra sus datos locales. Se exige HTTPS, salvo hacia direcciones de red local y tras un aviso. En v1, una instalación de la app se vincula a un único servidor.

**Notificaciones push y privacidad.** Como la app es una sola y la publica el proyecto, el push pasa por un intermediario (el servicio push de Expo), un tercero sin acuerdo de nivel de servicio: si falla, el aviso sigue dentro de la web y de la app, y por correo. Por defecto el aviso es genérico («Vehículos · Tienes un aviso nuevo») y el texto real se obtiene del servidor al abrir; el administrador puede elegir contenido completo o desactivar el push (principio 1).

**Sin conexión, en la práctica.** Deben funcionar en v1: la lista de la compra en el súper sin cobertura (abrir, marcar, desmarcar, añadir y renombrar; al recuperar la conexión se sincroniza sola); el ticket fotografiado sin cobertura (queda como «Ticket pendiente», se sube al volver la conexión y avisa para revisarlo); y la consulta del último saldo, los últimos gastos o una ficha ya visitada. Lo que tiene efectos que el usuario debe ver al momento (liquidar, confirmar un pago) exige conexión. Un contador «N cambios pendientes» y la pantalla «Pendientes» muestran lo que falta por enviar.

## 6. Glosario

Términos de producto. Los identificadores son los del glosario fijo de `04-convenciones.md`; no se usan sinónimos.

| Término | Identificador | Definición |
|---|---|---|
| Instancia / servidor | — | Una instalación de fogarr (API + trabajos + MCP, y los ficheros de la web). Aloja varios hogares y usuarios |
| Web | — | La interfaz de navegador: una aplicación de una sola página que el propio servidor entrega como ficheros estáticos y que habla con él por la API |
| Aplicación móvil (app) | — | La aplicación nativa de Android e iOS, un solo código para ambas, que se conecta al servidor de cada usuario |
| Dispositivo | `device` | Una instalación de la app emparejada con un servidor y un usuario. Se puede revocar |
| Emparejamiento | `pairing` | Vinculación de la app con un servidor mediante código QR o el navegador del sistema, sin teclear la contraseña en la app |
| Contrato de API | — | Definición tipada y versionada de `/api/v1` que comparten servidor, web y app |
| Sin conexión | `offline` | Capacidad de la app, por módulo: `cache` (ver lo último), `queue` (encolar acciones concretas) o `replica` (copia local completa) |
| Usuario | `user` | Identidad con la que alguien inicia sesión. Global en la instancia |
| Hogar | `household` | Unidad de aislamiento: todo dato de negocio pertenece a exactamente un hogar. Tipos: `PERSONAL`, `HOME`, `GROUP` y, aplazado sin fecha, `EPHEMERAL` |
| Miembro | `member` | Pertenencia de una persona a un hogar, con rol. Puede no tener cuenta |
| Miembro sin cuenta | — | Miembro sin usuario asociado (un niño, una persona mayor). Participa en repartos y asignaciones, pero no inicia sesión |
| Invitado | `guest` | Participante temporal de un hogar `EPHEMERAL`, sin correo ni contraseña. Aplazado sin fecha (apartado 7.2) |
| Rol | `role` | `OWNER`, `ADMIN`, `MEMBER`, `LIMITED`, `GUEST`, de mayor a menor (`GUEST`, aplazado con los hogares efímeros) |
| Administrador de la instancia | `isInstanceAdmin` | Gestiona usuarios y ajustes de la instalación. No lee datos de hogares ajenos |
| Módulo | `module` | Unidad de negocio activable por hogar: `expenses`, `lists`, `pets`, `vehicles`, `maintenance` |
| Núcleo | `core` | Código y servicios transversales, siempre activos |
| Gasto | `expense` | Importe pagado por un miembro en una fecha, con categoría y reparto |
| Reparto / parte | `split` | Cuánto le corresponde a cada miembro de un gasto. Las partes suman exactamente el importe |
| Estrategia de reparto | `splitStrategy` | Cómo se calculan las partes: a partes iguales, a medida, exclusivo o por líneas del ticket |
| Ticket | `receipt` | Imagen del justificante de compra, adjunta a un gasto |
| Línea de ticket | `receiptLineItem` | Cada producto leído del ticket, asignable a uno o varios miembros |
| OCR | — | Lectura automática del ticket con un modelo de visión configurable |
| Saldo | `balance` | Neto de un miembro en un hogar: lo adelantado menos lo que le toca, corregido por liquidaciones confirmadas |
| Libro mayor | `ledger` | Registro contable de partida doble del que se leen los saldos |
| Liquidación | `settlement` | Pago de un miembro a otro para saldar deuda. Cuenta cuando el receptor la confirma |
| Presupuesto | `budget` | Límite de gasto por categoría y periodo |
| Gasto recurrente | `recurringSeries` | Plantilla que genera gastos periódicos |
| Categoría / etiqueta | `category` / `tag` | Clasificación de gastos |
| Lista / elemento | `list` / `listItem` | Lista compartida y cada una de sus entradas |
| Mascota | `pet` | Animal del hogar con su historial |
| Vehículo | `vehicle` | Coche, moto u otro vehículo del hogar con su historial |
| Mantenimiento / tarea | `maintenance` / `task` | Trabajo puntual o periódico sobre un elemento de la casa |
| Adjunto | `attachment` | Fichero (imagen o PDF) enlazado a cualquier entidad. Un «documento» es un adjunto con título |
| Recordatorio | `reminder` | Algo con fecha que alguien tiene que hacer o saber. Puede repetirse |
| Coste | `cost` | Importe originado en Mascotas, Vehículos o Mantenimiento. Puede enlazarse a un gasto («gasto asociado») |
| Actividad | `activity` | Historial de quién hizo qué en el hogar |
| Referencia de entidad | `EntityRef` | Forma en que el núcleo apunta a un dato de un módulo sin conocerlo |

## 7. Alcance

### 7.1 Definición del MVP

**El MVP es la versión web que alcanza la paridad funcional con killbill.** Equivale a las fases 0 a 2 de la hoja de ruta (apartado 8): núcleo, módulo de Gastos con paridad funcional, la lista de la compra tal como existe hoy y la migración de datos verificada en ensayos.

**El MVP ya no es el momento de apagar killbill** (decisión `0008`, punto 6). killbill sigue en producción hasta el final de la fase 4, cuando la aplicación móvil tiene Listas y Gastos; la migración de datos definitiva y el corte se hacen entonces. Antes puede haber migraciones de ensayo, que no sustituyen a killbill.

**El MVP se entrega en la web.** killbill es hoy una web, así que la paridad se alcanza con la web de fogarr, incluido el ticket fotografiado desde el navegador del móvil; este primer hito no depende de la revisión de las tiendas, y tampoco el corte: al final de la fase 4 la aplicación se instala por TestFlight y por la prueba interna de Google Play. La aplicación móvil llega en las fases siguientes (3 a 5), pero el MVP ya deja preparado lo que necesita: el servidor expone la API `/api/v1` completa y el emparejamiento de dispositivos, y el repositorio contiene desde la fase 0 el esqueleto de la app.

Entra en el MVP:

| Área | Contenido |
|---|---|
| Instalación | Imagen Docker multi-arquitectura (el servidor con la web dentro; la aplicación móvil no va en ella), `docker-compose.yml` con servidor y base de datos, `.env` de tres variables, asistente `/setup`, migraciones automáticas, copia programada, `GET /api/health` |
| Núcleo | Usuarios y sesiones, hogares `PERSONAL`, `HOME` y `GROUP` (los efímeros con invitados están aplazados, apartado 7.2), miembros con y sin cuenta, roles, invitaciones por enlace, activación de módulos por hogar, adjuntos, notificaciones en la aplicación, actividad, web adaptable al móvil (sin *service worker*), `es` completo |
| API | `/api/v1` como contrato único de web y app, documento OpenAPI publicado, `GET /api/v1/meta` para reconocer el servidor y negociar versiones, verificación automática de compatibilidad en CI, dispositivos y emparejamiento (`/pair`, `/account/devices`) |
| Gastos: paridad con killbill | Alta, edición y borrado de gastos; las seis estrategias de reparto de `02-gastos.md` (a partes iguales, importes, exclusivo y por líneas, que ya tiene killbill, más porcentajes y pesos); **OCR del ticket con asignación de líneas**; saldos y libro mayor; liquidaciones con confirmación; categorías; etiquetas; presupuestos mensuales; recurrentes; importación y exportación CSV; analítica (con el alcance de killbill); gastos personales. «Pasar a compartido» y «cerrar para liquidar» existen en killbill pero bajan a **v1** (decisión `0008`, punto 3). El detalle y la prioridad de cada requisito están en `02-gastos.md`, que usa este mismo corte |
| Gastos: generalización a N | Participantes elegibles por gasto, líneas del ticket asignables a cualquier subconjunto de miembros, reparto determinista del céntimo sobrante, miembros sin cuenta en repartos |
| Listas | Lista de la compra con paridad con killbill (pasillos, marcado, vaciar comprados, refresco en vivo) |
| Migración | `fogarr import-killbill` con modo de prueba y verificación de saldos al céntimo, ejercitado en migraciones de ensayo sobre una copia de producción. La migración definitiva se ejecuta en el corte, al final de la fase 4 |

Queda fuera del MVP (y dentro de v1): **la aplicación móvil para Android e iOS y su publicación en las tiendas** (fases 3 a 5, inmediatamente después del MVP), **el servidor MCP para agentes, «pasar a compartido» y «cerrar para liquidar»** (bajados del MVP por la decisión `0008`), el uso sin conexión, Mantenimiento, Vehículos, Mascotas, recordatorios, calendario y agenda, servicio de costes («gasto asociado», incluido el proveedor de costes de Gastos), notificaciones push y por correo, listas que no sean de la compra, traducciones completas a `gl` y `en`, 2FA y SSO por OIDC.

Sobre la paridad: «paridad» significa que **ningún flujo que hoy se usa en killbill deja de poder hacerse**. No significa copiar sus rarezas. Lo que `docs/killbill/` recomienda descartar (liquidaciones de 0 € como archivado, doble motor de saldos, nombres heredados) se descarta; cada caso se decide en la especificación de Gastos. Excepciones a la paridad decididas por el usuario (`0008`): el servidor MCP, «pasar a compartido» y «cerrar para liquidar» llegan en v1; los espacios efímeros con invitados quedan aplazados sin fecha; y las liquidaciones de 0 € con «Archivar historial» no existen en fogarr (confirmado).

### 7.2 Fuera de alcance (sin fecha)

- Web instalable como PWA, *service worker*, Web Push y uso sin conexión en la web.
- Publicación en F-Droid y push sin servicios de Google (UnifiedPush); cifrado de extremo a extremo del contenido de los avisos push; relé push propio del proyecto. Son la evolución prevista en `05-clientes-y-api.md`, apartado 5.5, sin fecha.
- Actualizaciones de la app fuera de las tiendas (OTA), OCR en el propio dispositivo, detección de bordes y recorte automático del ticket.
- **Hogares efímeros con invitados** (tipo `EPHEMERAL`, rol `GUEST`, entrada sin cuenta por enlace): aplazados sin fecha por la decisión `0008`, punto 4. Los requisitos correspondientes pasan a prioridad «futuro» en `01-nucleo.md`; el tipo, el rol y la variable `FOGARR_EPHEMERAL_ENABLED` quedan reservados y sin efecto. Los espacios efímeros que existan en killbill se migran como hogares `GROUP` archivados (`07-migracion-desde-killbill.md`).
- Varios servidores vinculados a una misma instalación de la app.
- Widgets de la pantalla de inicio del sistema operativo, aplicación para reloj y diseño específico para tableta. (Los widgets del panel del hogar sí existen, en web y en app.)
- Varias monedas dentro de un mismo hogar y conversión de divisas.
- Conexión directa con bancos (PSD2, agregadores).
- Plugins o módulos de terceros cargados en tiempo de ejecución.
- Almacenamiento de adjuntos en S3 (la interfaz queda preparada; solo se implementa disco local).
- Matriz de permisos editable por hogar.
- En la app, escritura sin conexión más allá de lo que declare cada módulo (v1: réplica completa solo en Listas; cola de acciones concretas en Gastos y núcleo; Mascotas, Vehículos y Mantenimiento solo consulta) y envío de la cola con la app cerrada.
- Funciones «sociales» entre instancias (federación, compartir entre servidores).

## 8. Hoja de ruta por fases

Cada fase termina con una versión utilizable y con criterios de salida comprobables. No se fijan fechas: el orden es firme, la duración no.

| Fase | Versión | Contenido | Se puede dar por terminada cuando |
|---|---|---|---|
| **0 · Esqueleto del monorepo** | 0.1 | Monorepo con el servidor (`apps/server`: API, trabajos, CLI y MCP), la web (`apps/web`), la aplicación móvil (`apps/mobile`, casi vacía) y los paquetes compartidos; stack, contrato de módulo y registro, límites de importación, imagen Docker, CI | `pnpm check`, `test:int`, `test:e2e` e `image:check` en verde; la web (servida por el servidor desde la imagen) y la app muestran el mismo dato obtenido con la misma lógica compartida; pasan las pruebas de límites entre módulos y paquetes; tamaño de la imagen y memoria en reposo medidos y anotados |
| **1 · Servidor: núcleo y API** | 0.2 | Autenticación web, hogares y miembros, invitaciones, permisos, activación de módulos, adjuntos, bus de eventos, trabajos, `meta`, dispositivos y emparejamiento, notificaciones dentro de la aplicación, contrato `/api/v1` con OpenAPI y verificación de compatibilidad | Una instalación limpia arranca con un comando; se crea un hogar, se invita a un miembro y un módulo se activa y desactiva; pasan las pruebas de integración del núcleo y de aislamiento; `openapi.json` publicado |
| **2 · Web + Gastos + Listas + migración (MVP)** | 0.5 → 1.0 | Módulo de Gastos con paridad en la web, OCR de tickets para N miembros, lista de la compra, `import-killbill` con migraciones de ensayo; medición de consumo en una Raspberry Pi 4 o un NAS | Se cumplen CE-03 a CE-06 y CE-08; CE-01 y CE-02 se cumplen en una migración de ensayo sobre una copia de producción. **killbill sigue en producción** |
| **3 · Aplicación: carcasa** | Servidor 1.1 · app en pruebas | Conexión con el servidor, emparejamiento, selector de hogar, navegación por módulos, notificaciones push, subida de adjuntos, cola de escrituras, «Abrir en la web». Aquí se abren las cuentas de desarrollador | App instalable por TestFlight y por la prueba interna de Google Play; CE-17 |
| **4 · Aplicación: Listas y Gastos** | app en pruebas | Listas con copia local sin conexión; Gastos con cámara nativa, revisión, reparto, saldos y liquidaciones. **Migración definitiva desde killbill y corte** | CE-18 y CE-19 en un dispositivo real; migración definitiva con CE-01 y CE-02; **killbill se apaga** y empieza a contar CE-07 |
| **5 · Publicación en tiendas** | app 1.0 | Instancia de demostración, fichas, política de privacidad, revisión; publicación en App Store y Google Play, más APK en GitHub Releases | CE-20 y CE-21 |
| **6 · Resto de módulos** | 1.2 → 1.5 | Cada módulo se entrega completo (web y app), en este orden: **6a** generalización de Listas más allá de la compra, con recordatorios y calendario del núcleo; **6b** Mantenimiento (elementos, tareas periódicas, intervenciones, garantías), con el servicio de costes y el «gasto asociado»; **6c** Vehículos (fichas, kilometraje, repostajes, revisiones, ITV, seguro); **6d** Mascotas (fichas, vacunas, desparasitaciones, veterinario, medicación) | 6a: un hogar gestiona al menos dos tipos de lista en la web y en la app, y el aviso push de un recordatorio llega a un Android y a un iPhone. 6b: una tarea periódica genera su recordatorio, se completa y deja intervención y coste enlazado a un gasto. 6c: ITV y seguro avisan con antelación y el coste anual por vehículo cuadra con los gastos enlazados. 6d: el calendario de vacunas avisa y el historial clínico es exportable |
| **7 · Consolidación** | 2.0 | Traducciones completas, 2FA y OIDC, exportación por hogar, documentación de instalación, primera versión anunciada públicamente | Criterios CE-09 a CE-16 |
| **Después · Módulos futuros** | — | Véase 8.2 | — |

**La numeración de fases es la de `docs/arquitectura/05-clientes-y-api.md`, apartado 8.1**, que es la única del proyecto: «fase 2» o «fase 4» significan lo mismo en este documento, en la arquitectura y en las especificaciones de módulo. Esa tabla termina en la fase 6; aquí solo se añaden el desglose 6a a 6d (el orden entre módulos, que la arquitectura no fija) y la fase 7 de consolidación.

Notas sobre el orden:

- **Primero la web, después la app, después el resto de módulos.** La web alcanza la paridad con killbill en la fase 2, pero **no lo sustituye**: killbill sigue en producción hasta que la app tiene Listas y Gastos (final de la fase 4), y entonces se hacen la migración definitiva y el corte (decisión `0008`, punto 6). El corte no espera a las tiendas (fase 5). Hasta entonces la API y la web se prueban con datos reales mediante migraciones de ensayo. Las cuentas de desarrollador se abren al empezar la fase 3, porque Google exige a las cuentas personales nuevas una prueba cerrada con 12 probadores durante 14 días antes de publicar.
- **A partir de la fase 4, un módulo no se da por terminado solo con la web** (misma regla que `05-clientes-y-api.md`, apartado 8.1): terminado significa contrato de API, servidor, web, pantallas de la app marcadas `web + app` en su especificación y textos en `es`.
- **Servidor y app se versionan por separado.** La columna «Versión» indica la del servidor salvo donde se dice otra cosa; lo que los relaciona es la revisión de la API, no el número de versión.
- **Los servicios del núcleo se construyen cuando un módulo los estrena**, no antes: push con la fase 3, recordatorios y calendario con la fase 6a, costes con la fase 6b. Las fases 0 a 2 solo incluyen lo que Gastos, la lista de la compra y el emparejamiento de la app necesitan.
- **Mantenimiento va antes que Vehículos y Mascotas** porque es el que más ejercita recordatorios recurrentes y costes; los otros dos reutilizan el patrón.
- El orden de 6b a 6d puede cambiarse sin coste técnico, porque los módulos no dependen entre sí (véase la duda 2 del apartado 10).

### 8.1 Qué aporta cada fase al usuario

- **Tras la fase 2**: la web de fogarr hace lo mismo que killbill, para toda la familia y con tickets privados, y se ha probado con una copia de los datos reales. El hogar sigue usando killbill.
- **Tras la fase 4**: killbill apagado. El hogar usa solo fogarr: la web y la aplicación (instalada por TestFlight o por la prueba interna de Google Play), con el ticket con la cámara y la compra sin cobertura.
- **Tras la fase 5**: fogarr en el móvil como aplicación de la tienda, con los avisos push.
- **Tras la fase 6a**: todas las listas del hogar y los recordatorios en el móvil.
- **Tras las fases 6b a 6d**: nadie depende de la memoria de una sola persona para la caldera, la ITV o la vacuna, y cada factura queda en el historial de lo que la originó.
- **Tras la fase 7**: cualquiera puede instalarlo siguiendo la documentación.

### 8.2 Esbozos de módulos futuros

Todos son **NUEVO** y ninguno está comprometido. Se listan para comprobar que el núcleo los admite sin cambios de arquitectura.

| Módulo | Idea | Se apoya en | Riesgo o duda |
|---|---|---|---|
| **Documentos** (`documents`) | Archivo del hogar: pólizas, contratos, escrituras, facturas, con caducidades y búsqueda | Adjuntos, recordatorios, búsqueda | Solaparse con los adjuntos que ya cuelgan de cada entidad; debe ser una vista y un clasificador, no un segundo almacén |
| **Despensa e inventario** (`pantry`) | Qué hay en casa, caducidades, mínimos; pasar lo que falta a la lista de la compra y alimentarse de las líneas de ticket | Listas (por eventos), líneas de ticket de Gastos (por eventos), recordatorios | Coste de mantener el inventario al día; solo vale la pena si la entrada es casi automática |
| **Tareas domésticas** (`chores`) | Reparto rotatorio de tareas (basura, limpieza), con turnos y equilibrio entre miembros | Recordatorios, notificaciones, miembros `LIMITED` | Frontera con Mantenimiento (tareas sobre elementos de la casa) y con Listas |
| **Calendario familiar** (`calendar`) | Eventos propios del hogar (citas, colegio, viajes), no solo vencimientos | Servicio de calendario del núcleo, ICS | Hoy el calendario es una vista sin tabla propia; este módulo añadiría eventos creados por el usuario y, quizá, importación de calendarios externos |
| **Suministros** (`utilities`) | Contratos de luz, agua, gas, internet; lecturas de contador, facturas periódicas, comparación entre periodos | Costes, recurrentes de Gastos, adjuntos | Frontera con los gastos recurrentes; la importación automática de facturas queda fuera |

Otras ideas anotadas sin desarrollar: planificación de menús, suscripciones, plantas y jardín, garantías como vista transversal.

## 9. Criterios de éxito

Los umbrales son una propuesta inicial; se ajustan al cerrar cada fase.

### 9.1 MVP (fin de la fase 2) y corte con killbill (fin de la fase 4)

CE-03 a CE-06 y CE-08 se exigen al final de la fase 2. CE-01 y CE-02 se exigen dos veces: en la fase 2 sobre una migración de ensayo y en la fase 4 sobre la migración definitiva. CE-07 solo puede medirse tras el corte (decisión `0008`, punto 6).

| Código | Criterio | Cómo se mide | Objetivo |
|---|---|---|---|
| CE-01 | Migración sin pérdida | `import-killbill` sobre una copia de producción: saldo por miembro y por hogar antes y después | Diferencia de 0 céntimos en todos los miembros; suma de saldos por hogar igual a 0 |
| CE-02 | Migración completa | Recuento de gastos, partes, liquidaciones, líneas de ticket, categorías, presupuestos, listas e imágenes de ticket | 100 % de las filas migradas o listadas en el informe con su motivo |
| CE-03 | Paridad funcional | Lista de comprobación de flujos de killbill derivada de `docs/killbill/`, ejecutada como pruebas e2e. No entran en la lista los flujos aplazados o descartados por `0008`: herramientas MCP, «pasar a compartido», «cerrar para liquidar», espacios efímeros con invitados y liquidaciones de 0 € | 100 % de los flujos marcados «en uso» pasan |
| CE-04 | Ticket fotografiado | Prueba e2e de la web en viewport móvil: desde «nuevo gasto» hasta gasto guardado con líneas asignadas, con OCR simulado, sobre el alta de una sola página (`02-gastos.md` §6.1; `apps/web/e2e/expenses/receipt-taps.spec.ts`). El mismo límite se exige a la app en CE-18 | 8 toques como máximo y menos de 60 s en un ticket de 10 líneas |
| CE-05 | Hogares de más de dos | Pruebas de dominio y e2e con 3, 4 y 5 miembros, incluido uno sin cuenta | Las partes suman el importe en el 100 % de los casos generados; asignación de líneas disponible con cualquier número de miembros |
| CE-06 | Lógica financiera portada | Los tests de killbill que enumera `02-gastos.md` §10.2, punto 1, que es la **única lista** (hoy: `finance`, `splits`, `splits-lines`, `splits.check-constraints`, `ledger`, `recurring`, `receipt`, `receipt-ocr-ai`, `bank-csv`, `csv`, `category-crud`, `category-read`, y `currency` portado a `@fogarr/core`). `ocr_parser` queda fuera: es código muerto en killbill. Qué prueba o vector de fogarr cubre cada caso, en [`docs/killbill/correspondencia-pruebas.md`](../killbill/correspondencia-pruebas.md) | 100 % de esa lista portados y en verde |
| CE-07 | Sustitución efectiva | Uso real del hogar de partida, a partir del corte (fin de la fase 4) | 30 días seguidos usando solo fogarr (web y aplicación), con killbill apagado y sin volver a él. No bloquea el inicio de la fase 5 |
| CE-08 | Aislamiento entre hogares | Test de integración de aislamiento por módulo | 0 fugas; bloquea el CI |

### 9.2 Versión 2.0 (fin de la fase 7)

| Código | Criterio | Cómo se mide | Objetivo |
|---|---|---|---|
| CE-09 | Instalación sencilla | Una persona ajena al proyecto sigue el `README` en una máquina limpia con Docker | Menos de 10 minutos hasta crear el primer hogar, con 3 variables de entorno |
| CE-10 | Actualización segura | Prueba de CI: versión anterior con datos → `pull` y `up -d` | Migraciones aplicadas sin intervención y volcado previo generado |
| CE-11 | Copia y restauración | Prueba e2e de CI: copia → borrado → restauración | Datos y adjuntos idénticos |
| CE-12 | Fragmentación resuelta | Inventario de herramientas que usa el hogar de partida para gastos, listas, mascotas, vehículos y mantenimiento | De N herramientas a 1 |
| CE-13 | Vencimientos a tiempo | Recordatorios de ITV, seguro, vacunas y tareas periódicas en 6 meses de uso | 0 vencimientos pasados sin haber recibido aviso |
| CE-14 | Costes cruzados | Consulta «coste anual» por vehículo, mascota y elemento del hogar | Disponible en los tres módulos y coincidente con los gastos enlazados |
| CE-15 | Modularidad verificable | `lint:boundaries` y tests de los registros (servidor y app) | 0 importaciones entre módulos; ninguna regla de negocio duplicada en las pantallas; cada módulo se activa y desactiva sin pérdida de datos |
| CE-16 | Uso en móvil | Web: Lighthouse en viewport móvil sobre las pantallas principales. App: lista de comprobación manual de cada versión en un Android y un iPhone reales (cámara, push, sin conexión, emparejamiento) | Accesibilidad web de 90 o más; lista de comprobación completa en ambas plataformas; los cinco módulos con sus pantallas `web + app` disponibles en la app |

### 9.3 Aplicación móvil (fases 3 a 5)

No hay pruebas de extremo a extremo automatizadas en dispositivo en v1: lo que no cubren las pruebas de la app (`jest-expo`) y las de integración del servidor se mide con la lista de comprobación manual en un Android y un iPhone reales.

| Código | Criterio | Cómo se mide | Objetivo |
|---|---|---|---|
| CE-17 | Emparejamiento sin fricción | Persona ajena al proyecto, con la app recién instalada y una sesión web abierta | Menos de 1 minuto con el código QR, sin teclear dirección ni contraseña; revocar el dispositivo desde la web lo deja sin acceso en su siguiente petición y la app borra sus datos locales |
| CE-18 | Ticket con la cámara de la app | Lista de comprobación en dispositivo real: desde «nuevo gasto» hasta gasto guardado con líneas asignadas | Mismo límite que CE-04 (8 toques, 60 s, ticket de 10 líneas) en Android y en iOS |
| CE-19 | Sin cobertura | Modo avión en dispositivo real: marcar, añadir y renombrar en la lista de la compra; fotografiar un ticket | Al recuperar la conexión todo se sincroniza sin intervención, sin duplicados ni pérdidas; el ticket llega a revisión |
| CE-20 | Compatibilidad entre versiones | Pruebas de la app en CI contra el servidor actual y contra el más antiguo soportado; `pnpm api:check` | En verde; 0 cambios incompatibles en `/api/v1`; la app actual funciona con servidores de los últimos 12 meses |
| CE-21 | Disponible en las tiendas | Publicación | App pública en App Store y Google Play, y APK firmado en GitHub Releases; avisos push recibidos en Android y en iOS con contenido genérico |

### 9.4 Señales de proyecto abierto (orientativas, sin umbral)

- Al menos una instalación de una persona ajena al entorno del autor, con la app de la tienda vinculada a su servidor.
- Primera contribución externa fusionada.
- Incidencias de instalación resueltas con documentación y no con cambios de código.

## 10. Dudas abiertas para el usuario

1. **¿La lista de la compra entra en la fase 2 (MVP)?** Se ha supuesto que sí, con paridad estricta, porque apagar killbill sin ella dejaría sin sitio las listas actuales. La generalización del módulo queda para la fase 6a. Si las listas de killbill no se usan de verdad, la fase 2 puede limitarse a Gastos.
2. **Orden dentro de la fase 6 (6b a 6d).** Se propone Mantenimiento → Vehículos → Mascotas, como en el encargo. Si hay un vencimiento cercano que duela más (una ITV, una vacuna), el orden puede cambiarse sin coste.
3. **¿El servidor MCP es imprescindible en el MVP?** *Resuelta (`0008`, punto 3):* no; baja a v1.
4. **Uso sin conexión en el supermercado.** *Resuelta por la arquitectura (revisión 2).* Entra en v1, solo en la aplicación móvil: Listas trabaja sobre una copia local y se sincroniza al recuperar la conexión (`05-clientes-y-api.md`, apartado 6). La web sigue necesitando conexión. Queda por confirmar que ese reparto (sin conexión solo en la app) es suficiente.
5. **Hogares efímeros e invitados** (viajes con amigos). *Resuelta (`0008`, punto 4):* aplazados sin fecha, fuera del MVP y de v1 (apartado 7.2); los que existan en killbill se migran como hogares `GROUP` archivados.
6. **Umbrales de los criterios de éxito.** En particular CE-04 (8 toques y 60 s) y CE-07 (30 días): son propuestas y conviene que las confirme quien usa killbill a diario.
7. **Licencia.** *Resuelta (`0008`, punto 8):* AGPL-3.0-or-later con el permiso adicional para tiendas de aplicaciones. La revisión legal del permiso queda como tarea antes de aceptar contribuciones externas.
8. **Ubicación de las especificaciones.** *Resuelta:* `02-arquitectura-modular.md` (apartado 8) fija `docs/spec/`, igual que este documento y la decisión `0001`.
9. **Orden entre la app y el resto de módulos.** Se ha seguido el orden de la arquitectura: MVP en la web (fase 2), aplicación móvil (fases 3 a 5) y después Listas, Mantenimiento, Vehículos y Mascotas (fase 6). *Resuelta en parte (`0008`, punto 6):* killbill no se apaga hasta que la app tiene Listas y Gastos (final de la fase 4), así que no hay un periodo de «solo web en el móvil» y CE-07 se mide a partir de ese corte. Sigue abierto únicamente el orden entre la app y los módulos de la fase 6.
10. **Nombre e identificador en las tiendas.** Se asume «fogarr» y `app.fogarr.mobile`; hay que comprobar que el nombre está libre en ambas tiendas antes de la fase 3.
11. **Cuentas de desarrollador.** A nombre personal (más simple; el nombre legal aparece como vendedor en la App Store; 99 USD al año en Apple y 25 USD de pago único en Google) o de una organización (exige D-U-N-S).
12. **Notificaciones push por el servicio de Expo.** *Resuelta (`0008`, punto 7):* activas por defecto con contenido genérico. Es la única llamada saliente que el administrador no configura (principio 1) y supone aceptar en v1 la dependencia de un tercero sin acuerdo de nivel de servicio (`05-clientes-y-api.md`, apartado 5.4); `FOGARR_PUSH=off` y `FOGARR_PUSH_CONTENT=full` siguen disponibles para quien administra cada instancia.
13. **Instancia pública de demostración.** La revisión de Apple necesita un servidor que funcione; implica mantener un VPS pequeño con datos de ejemplo.
14. **Qué queda `solo web`.** Se asume que administración de la instancia, importaciones, exportación e informes de escritorio no están en la app. Si alguno debe estar, lo dirá la especificación del módulo.
15. **Widgets de la pantalla de inicio del móvil** (lista de la compra, próximos vencimientos). La arquitectura no los contempla y aquí se han dejado fuera de alcance; si se quieren, hay que pedirlo al arquitecto.
