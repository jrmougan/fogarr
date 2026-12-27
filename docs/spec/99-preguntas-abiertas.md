# 99 · Preguntas abiertas para el usuario

Este documento reúne en un solo sitio las preguntas que **solo puede responder el usuario**
(decisiones de producto, de uso real o de despliegue). Recoge los apartados «Preguntas
abiertas» de cada especificación (`00` a `07`) y las dudas surgidas en las revisiones.

Cómo leerlo:

- El 2026-12-20 el usuario revisó toda la especificación. Quedan abiertas **once
  preguntas**, las de los grupos 1 a 8; todo lo demás está en el grupo 12, «Resueltas». Los
  grupos conservan su número aunque se hayan quedado sin preguntas.
- Cada pregunta lleva su urgencia: **A** = condiciona la migración definitiva y el **corte
  con killbill**; **B** = condiciona un módulo de la fase 6 y hay que responderla antes de
  empezarlo; **C** = puede esperar.
- **El corte con killbill ya no es el final de ninguna fase**: es un hito propio, sin fecha,
  con condiciones mínimas y el visto bueno del usuario
  ([`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md)). Las tiendas (fase 5) van
  después de los módulos (fase 6).
- Cada pregunta indica entre paréntesis su origen (documento y número) y, en cursiva, **lo
  que se hará si nadie contesta**. Ninguna bloquea el trabajo ya empezado.
- La fuente sigue siendo la especificación de cada módulo. Al responder una pregunta se
  actualiza allí, se borra de la lista de abiertas y se anota en el grupo 12.
- No están aquí las cuestiones técnicas que resuelve arquitectura (siguen en el apartado 11
  de cada especificación). Las acciones pendientes del usuario, que no son preguntas, están
  en el grupo 10.

## 0. Las que más urgen

Rehecha el 2026-12-20. Son seis y no diez: de las abiertas, solo estas condicionan el corte con killbill o el comienzo de la fase 6; las demás pueden esperar sin coste.

| N.º | Pregunta | Por defecto |
|---|---|---|
| 1 | **Cuentas de desarrollador de Apple y Google**: ¿personales o de una organización? Sin ellas no hay TestFlight ni prueba interna para instalar la aplicación. (V-8) | Personal |
| 2 | **¿La cámara propia de la aplicación es condición del corte**, o basta la del sistema? (corte-camara) | Sin decidir; hoy se usa la del sistema |
| 3 | **Dominio**: ¿fogarr hereda el de killbill o estrena uno? Cada aplicación emparejada guarda la dirección del servidor. (M-4) | Por decidir; no bloquea la implementación |
| 4 | **¿Todos habéis usado killbill desde la zona horaria de Madrid?** Si no, la fecha de algunos gastos puede moverse un día al migrar. (M-5) | Se supone que sí |
| 5 | **Orden de los módulos en la fase 6**. (V-13) | Mantenimiento → Vehículos → Mascotas |
| 6 | **¿Qué animales hay hoy en tu hogar?** (MS-1) | Sin valor por defecto |

## 1. Visión, alcance y hoja de ruta (`00-vision-y-alcance.md` §10)

- **V-8** · **A** (00 n.º 11) Cuentas de desarrollador: a nombre personal (tu nombre legal aparece como vendedor) o de una organización (exige D-U-N-S). Google exige a las cuentas personales nuevas 14 días de prueba cerrada antes de publicar. *Personal.*
- **corte-camara** · **A** (00 §5.5, §8 y CE-18) ¿La cámara propia de la aplicación (linterna, guía de encuadre) es condición del corte con killbill, o basta la cámara del sistema? *Sin decidir. Hoy se usa la del sistema o la galería; en Gastos la propia es una mejora posterior (v1), no un requisito del MVP.*
- **V-13** · **B** (00 n.º 2) Orden dentro de la fase 6, terminada la 6a: Mantenimiento → Vehículos → Mascotas. *Ese orden.*

## 2. Núcleo (`01-nucleo.md` §11)

- **cola-camara-del-sistema** · **C** (`docs/cambios/2026-12-10-app-adjuntos-y-cola.md`, n.º 7; RF-NUC-73) ¿El componente de adjuntos de la aplicación se queda con la cámara del sistema, o lleva la pantalla propia con `expo-camera` que pedía RF-NUC-73? Es la misma duda que corte-camara, vista desde el componente compartido. *Se sigue con la del sistema.*

## 3. Gastos (`02-gastos.md` §11)

- **gas-vista-mis-gastos** · **C** (02, anexo B) ¿Hace falta una vista «Mis gastos» que junte lo personal y lo compartido de varios hogares, como las lentes «Todo / Común / Personal» de killbill? *No: cada hogar se mira por separado.*

## 4. Listas (`03-listas.md` §11)

- **widget-listas-contenido** · **C** (`docs/cambios/2026-12-10-app-listas.md`, n.º 6; RF-LIS-30 CA1) ¿El widget «Listas» enseña las 5 primeras listas, como en la aplicación, o hasta 3 con pendientes y el contador «Asignado a mí», como dice el requisito? *En la web, lo segundo, confirmado el 2026-12-25 (`2026-12-24-listas-organizar.md`); falta decidir si la aplicación se iguala.*

## 5. Migración desde killbill (`07-migracion-desde-killbill.md` §11)

- **M-4** · **A** (07 n.º 5) ¿fogarr hereda el dominio de killbill o estrena uno? Cambiarlo después obliga a emparejar otra vez cada dispositivo. *Por decidir; no bloquea la implementación.*
- **M-5** · **A** (07 n.º 6) ¿Todos habéis usado killbill desde la zona horaria de Madrid? *Se supone que sí.*

## 6. Mantenimiento (`06-mantenimiento.md` §11.1) · fase 6b

Ninguna abierta: MA-1 y MA-6 se resolvieron el 2026-12-21 (grupo 12).

## 7. Vehículos (`05-vehiculos.md` §11) · fase 6c

Ninguna abierta: VE-9 (importación) se resolvió el 2026-12-21 (grupo 12).

## 8. Mascotas (`04-mascotas.md` §11) · fase 6d

- **MS-1** · **B** (n.º 11) ¿Qué animales hay hoy en tu hogar? Prioriza plantillas, iconos y tipos de rutina. *Sin valor por defecto.*
- **VE-2** (mascotas) · **C** (n.º 2) ¿Se podrá imputar a una mascota un gasto ya creado en Gastos, como el ticket fotografiado de la tienda de animales? Para Vehículos ya está respondida: no. *Resuelta (2026-12-21): sí; «Imputar a», desde el detalle del gasto, una mascota, un vehículo, una vivienda o un elemento suyo, con un mecanismo común (RF-NUC-174).*

## 9. Arquitectura y pila (`05-clientes-y-api.md` §9; `01-stack.md` §6 y §7)

Sin preguntas abiertas: AR-1 a AR-5 están en el grupo 12.

## 10. Pendientes que no son preguntas de producto

Para que no se pierdan, cosas que necesitan una **acción** y no una decisión. Lo que hay que hacer ya está decidido.

**Ahora**

- **Primer `--dry-run` real** de la migración sobre una copia de killbill (M-3): da el volumen (espacios, usuarios, gastos y megabytes de `uploads`) y descubre los casos G-4.
- **Retirar las excepciones a la antigüedad mínima de publicación** de `pnpm-workspace.yaml`, en un cambio propio. Pasado el 2027-01-08 `pnpm check` falla (`01-stack.md`, apartado 7.1).
- **Probar `server-release`** con una etiqueta `v0.x` de prueba. `server-release` y `mobile-release` no se han ejecutado nunca; `ci` sí.
- **Auditoría de la convención de trabajo** (FT-1): revisar unos 10 PR y contar cuántos cambian comportamiento sin tocar `docs/spec`. Con más de dos o tres casos, se revisa `0007`.

**Antes del corte con killbill**

- **Pruebas con Maestro** de las pantallas de Listas y Gastos de la aplicación (AR-3): ninguna se ha abierto todavía en un simulador.
- **Cuenta de EAS y `eas.projectId`**, cuentas de desarrollador de Apple y de Google, y el secreto `EXPO_TOKEN` del repositorio: sin ellos no funciona el flujo `mobile-release` (V-8).

**Antes de la primera versión pública**

- **Medir la memoria** del servidor en una Raspberry Pi 4 o un NAS (`01-stack.md`, apartado 6). Las lecturas que hay no son del equipo de referencia: 108 MiB en reposo en arm64 y 130 MiB en amd64 (123 y 142 MiB tras procesar una imagen).

**Antes de aceptar contribuciones externas** (FT-3: el repositorio es público, pero todavía no se aceptan)

- **Revisión legal** del permiso adicional de [`LICENSE-APP-STORE.md`](../../LICENSE-APP-STORE.md). La licencia ya está confirmada (AGPL-3.0-or-later con ese permiso; grupo 12).
- **Volver al DCO** (`Signed-off-by`) con comprobación en el CI. Hoy `CONTRIBUTING.md` no lo exige.
- **Política de uso de IA** en contribuciones, formularios de incidencias y protección de `main`.

## 11. Flujo de trabajo (`docs/decisiones/0007-convencion-de-trabajo.md`)

Sin preguntas abiertas: FT-1 a FT-5 están en el grupo 12, y las acciones que dejan, en el 10.

Resueltas por `0007` (no hace falta responderlas): si el porqué de cada cambio grande queda en el repositorio (sí, en `docs/cambios`); si se mantiene un script y unas skills propias en lugar de una herramienta de terceros (sí); deltas formales y archivado (no: se revisa el `git diff` de `docs/spec`); dos worktrees sobre el mismo documento de `docs/spec` (no se lanzan a la vez); dónde vive el estado «implementado» (se deriva de las pruebas que citan el requisito); y el piloto de OpenSpec de `0001` (sustituido).

## 12. Resueltas

Respuestas del usuario, con su fecha. El detalle y las consecuencias de cada una están en el registro de decisiones que se cita; las especificaciones ya las recogen. Que algo esté decidido no significa que esté construido.

### 2026-12-20 · Revisión completa ([`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md))

**(cambia)** señala las respuestas que modifican lo que decía la especificación; las demás confirman el valor por defecto. **(antes)** señala las que ya tenían respuesta anterior y seguían aquí por error: la fecha es la de esa respuesta.

**Visión, hoja de ruta y migración (`00`, `07`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| V-1 | ¿La lista de la compra entra en la fase 2? | Sí, con paridad estricta (ya hecho) |
| V-5 | Umbrales de CE-04 y CE-07 | 8 toques, 60 s y 30 días |
| V-6 | Orden entre la aplicación, las tiendas y los módulos | **(cambia)** Las tiendas (fase 5) van después de la fase 6 (`00` §8) |
| V-7 | Nombre e identificador en las tiendas | «fogarr» y `app.fogarr.mobile` |
| V-10 | Instancia pública de demostración para Apple | Sí, al llegar a la fase 5 |
| V-11 | ¿Basta el uso sin conexión en la aplicación, y sin réplica? | **(cambia)** Solo en la aplicación, con réplica completa de Listas (RF-NUC-161, RF-LIS-17), que desde el 2026-12-25 ya no es condición del corte |
| V-12 | Qué queda solo en la web | Administración, importaciones, exportación e informes |
| V-14 | Widgets de pantalla de inicio y atajos del icono | Fuera de alcance, también para el repostaje |
| rollback-export | Marcha atrás de las primeras 48 h sin exportación por hogar | **(cambia)** RF-NUC-134 se adelanta a antes del corte (`07` §9.6) |
| M-2 | ¿Se migran los espacios archivados? | Todos |
| M-3 | ¿Cuándo el primer `--dry-run`? | Ya (acción, grupo 10) |
| M-6 | Imágenes originales de los tickets | Basta la copia de killbill |
| M-7 | Observación y ventana de marcha atrás | 30 días y 48 h |
| M-S3 | Usuarios migrados | Correo verificado; los 10 caracteres, solo al cambiar la contraseña |
| M-S6 | Imagen `importer` | Publicada con etiqueta `<versión>-importer` |

**Núcleo (`01`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| N-1 | Recordatorios, calendario, costes y push | Quedan en v1 |
| N-2 | Privacidad dentro del hogar familiar | **(cambia)** Sí, solo en Listas, como ya está |
| N-3 | Cerrar un hogar `HOME` | Se cierra el hogar entero |
| N-4 | Quién crea hogares y cuentas | Registro por invitación |
| N-6 | Borrado de un hogar | Se cierra en el acto y se borra a los 7 días; mientras, se puede recuperar |
| N-7 | Expulsados y nombres en el historial | Invitación nueva; el nombre se conserva salvo anonimización expresa |
| N-8 | Copias a un destino remoto | No: se documenta restic o rsync |
| N-9 | Conexión de agentes MCP | Bastan las claves de API |
| N-10 | Invitar o gestionar miembros desde el móvil | Solo web |
| N-11 | El núcleo sin conexión | Suficiente: completar recordatorio y subir adjunto |
| N-12 | Telegram, ntfy o Home Assistant | No en v1. *Cambiada (2026-12-26):* Telegram, solo a través de Hermes (`0015`) |
| N-13 | Hogar «Personal» de un `LIMITED` | Visible |
| N-14 | Acceso por defecto de un `LIMITED` | Escritura en Listas y Mantenimiento; lectura en Mascotas y Vehículos; Gastos, sin acceso |
| N-15 | Mantenimiento en hogares `GROUP` | No: solo `HOME` |
| N-16 | Archivador de documentos | **(cambia)** En el núcleo (RF-NUC-75, RF-NUC-76, RF-NUC-167) |
| N-17 | Agenda de contactos | **(cambia)** Única y en el núcleo (RF-NUC-165, RF-NUC-166) |
| plan-mcp | ¿Cuándo el servidor MCP? | **(cambia)** En la fase 6a, con las herramientas de Gastos y Listas; cada módulo nuevo nace con las suyas (RF-NUC-143 a 148, RF-GAS-58, RF-LIS-31) |
| plan-2fa · plan-sso | ¿Cuándo 2FA y SSO? | **(cambia)** En la fase 6a (RF-NUC-15, RF-NUC-16) |
| disp-aviso-reutilizacion | Aviso al detectar un token de refresco reutilizado | **(cambia)** En la bandeja y, con SMTP, por correo (RF-NUC-172) |
| A1 a A15, A22 a A24 | Ampliaciones del núcleo sobre arquitectura | Aceptadas todas (`01` §4.6) |

**Gastos (`02`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| G-3 | Presupuestos migrados | Así. **(antes: 2026-12-18)** |
| G-4 | Partes negativas en datos antiguos | Bloquean; se corrigen en killbill. **(antes: 2026-12-18)** |
| G-5 | Quién toca gastos ajenos | Cualquier `MEMBER`, con rastro en la actividad. **(antes: 2026-12-09)** |
| G-6 | Categorías y presupuestos | Categorías, `ADMIN`; presupuestos y etiquetas, `MEMBER`. **(antes: 2026-12-10)** |
| G-7 | Menores y miembros sin cuenta | Fuera del reparto por defecto. **(antes: 2026-12-09)** Los tutores (RF-GAS-19) siguen en v1 |
| G-8 | Diferencia entre líneas e importe | En proporción. **(antes: 2026-12-09)** |
| G-9 | Salir con saldo pendiente | Se permite. **(antes: 2026-12-09)** |
| G-10 · G-12 | OCR síncrono y sus límites | Síncrono; 100 al día por hogar y 10 cada 5 minutos por usuario. **(antes: 2026-12-10)** |
| G-11 | Categorías `pets`, `vehicle` y `home` | En todos los hogares. **(antes: 2026-12-18)** |
| G-13 | Métodos de pago | Los cuatro. **(antes: 2026-12-10)** |
| G-14 · G-15 · G-16 | Pantallas del móvil, uso sin cobertura y purga a las 24 h | Las que hay; suficiente; se mantiene. **(antes: 2026-12-18)** |
| gas-camara-propia-app | Cámara propia en RF-GAS-21 | **(cambia)** Mejora posterior (v1). Si condiciona el corte sigue abierto (corte-camara) |
| gas-aviso-serie-fallida | Aviso «Gasto recurrente sin crear» | **(cambia)** Se adelanta al MVP, dentro de fogarr y a los `ADMIN` (RF-GAS-51, RF-GAS-60) |
| gas-libro-solo-insercion | Libro mayor de solo inserción | **(cambia)** Futuro, sin fecha (RF-GAS-34) |
| gas-ticket-en-cola-sin-gasto | Ticket en cola sin gasto y «Editar» en «Pendientes» | Se retira el primero (§6.6); «Editar», en v1 (RF-GAS-75) |
| gas-cerrar-para-liquidar-forma | Pagos que crea «cerrar para liquidar» | Nacen `PENDING` (RF-GAS-42) |

**Listas (`03`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| L-1 | Tipos de lista en el MVP | Los cinco. **(antes: 2026-12-10)** |
| L-2 | Listas personales de killbill | Al hogar «Personal», si las hubiera. **(antes: 2026-12-10)** |
| L-4 | Listas privadas | No las ve nadie más **(antes: 2026-12-10)**; la exportación las excluye siempre (RF-LIS-34) |
| L-5 | ¿Un `LIMITED` edita o borra lo suyo? | No: solo añade y marca. **(antes: 2026-12-10)** |
| L-6 | Frontera con Mantenimiento y recordatorios | Se mantiene |
| L-7 | Sugerir marcados a partir del ticket | Futuro (RF-LIS-35) |
| L-8 | Que otros módulos añadan a la compra | **(cambia)** v1, por el puerto `listTarget` y siempre con confirmación (RF-NUC-170, RF-NUC-171, RF-LIS-36, RF-MAS-93, RF-MAN-59) |
| L-10 | Pasillos y listas recurrentes | 9 pasillos con orden por hogar en v1; a las 06:00, fijo |
| lista-predeterminada-hogar-nuevo | ¿Un hogar nuevo nace con su lista «Compra»? | **(cambia)** Sí (RF-LIS-06) |
| rf-lis-16-alcance-mvp | ¿SSE es condición del MVP? | No: sondeo en el MVP (15 s en la aplicación, 10 s en la web) y SSE en v1 |
| app-listas (n.º 2 a 4) | Precarga, cola y gestos en la aplicación | 30 listas; siempre por la cola; gestos y háptica, en la siguiente compilación nativa |
| 0013-6 (= palabras-clave-pasillos) | Palabras clave de los pasillos | Tal cual killbill |

**Mascotas (`04`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| MS-2 | Corte del MVP del módulo | El propuesto |
| MS-3 | Plantillas de pautas | Ninguna hasta que alguien las revise |
| MS-4 | Marcar tomas y rutinas sin conexión | **(cambia)** Sí, en cola (`04` §6.2) |
| MS-5 | Rutinas diarias | **(cambia)** Usan los recordatorios y turnos del núcleo, ocultas del calendario salvo que se pida (RF-NUC-168, RF-NUC-169, RF-MAS-104) |
| pets-toma-sin-marcar | ¿Qué pasa con una toma que nadie marca? | **(cambia)** No se omite sola: queda sin confirmar, con un único aviso, hasta que alguien la marca. Una rutina sí se omite sola (RF-NUC-169, RF-MAS-46) |
| MS-6 | Costes compartidos y `LIMITED` | Sin prorrateo; costes y seguros ocultos |
| MS-7 | Ficha para cuidadores y qué queda solo en la web | Futuro; solo web lo propuesto |
| pets-tipos-de-hogar | ¿En qué hogares se puede activar? | **(cambia)** También en `PERSONAL` y `GROUP`, desactivado por defecto (RF-NUC-60) |
| pets-hogar-saldando | Mascotas con el hogar `SETTLING` | Se escribe; los costes quedan sin enlazar a Gastos |

**Vehículos (`05`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| VE-1 | Corte del MVP del módulo | El propuesto |
| VE-2 (vehículos) | Ticket de gasolinera o gasto ya creado | OCR, no en v1; el repostaje solo entra por Vehículos. Imputar a un vehículo un gasto ya creado, sí (RF-NUC-174, 2026-12-21) |
| VE-3 | Apuntar sin cobertura | **(cambia)** Repostaje, lectura y avería, en cola (`05` §6) |
| VE-4 | Próxima ITV | Sugerencia editable |
| VE-5 | Vehículos en el hogar personal o solo para conductores | No |
| VE-6 | Qué edita y borra un `MEMBER` | Edita todo y borra lo suyo |
| VE-7 | Precio de compra, multas y seguro fraccionado | Dato de la ficha; fuera de Gastos por defecto; prima única |
| VE-8 | PDF dentro de la aplicación | **(cambia)** Se adelanta al núcleo de la aplicación (RF-NUC-173) |
| VE-9 (resto) | Bicicletas, trayectos, países y unidades | Sin matrícula; sin trayectos; `ES` y `GENERIC`; solo kilómetros |
| VE-9 (importación) | Historial en otra aplicación | No hay: sin importador; alta a mano o por MCP (2026-12-21) |

**Mantenimiento (`06`)**

| Código | Pregunta | Respuesta |
|---|---|---|
| MA-1 | ¿Entran las tareas domésticas cotidianas? | **(cambia)** Sí, como «Tareas del hogar» sobre el motor del núcleo (`06` §3.11; 2026-12-21) |
| MA-2 | Recibos de suministros | Aquí, en v1, con consumo |
| MA-3 | Completar tareas y abrir incidencias sin cobertura | **(cambia)** Sí, en cola (`06` §6.4) |
| MA-4 | Garantía de 36 meses y periodicidades | Por defecto y editable; orientativas, con nota fija |
| MA-5 | Privacidad entre adultos | Solo por rol |
| MA-6 | Importar desde CSV | No en la primera versión: a mano o por MCP (2026-12-21) |
| MA-7 | Qué queda solo en la web | Lo propuesto |
| MA-8 | Elemento desde un gasto; vivienda alquilada | Futuro; solo registrarla |
| mvp-mantenimiento-tras-nucleo-v1 | ¿Empezar sin recordatorios ni costes? | No: espera a tenerlos en el núcleo |

**Arquitectura, publicación y flujo de trabajo**

| Código | Pregunta | Respuesta |
|---|---|---|
| AR-2 | Interfaz única con Expo universal | Solo tras la fase 4 y con un prototipo |
| AR-3 | Propuestas del debate no adoptadas | **(cambia)** Se adoptan las pruebas con Maestro, antes del corte; el resto, no |
| AR-4 | Tamaño de la imagen | Resuelta con [`0005`](../decisiones/0005-capa-de-datos-kysely.md). Medida actual: 279 MB (arm64) y 289 MB (amd64), con Better Auth, `sharp` y pg-boss; objetivo 350 MB y límite 450 MB |
| primer-ci | Flujos de publicación sin ejecutar | **(cambia)** Probar `server-release` con una etiqueta `v0.x` (grupo 10) |
| excepciones-pnpm | Excepciones de antigüedad mínima | Retirarlas ya, en un cambio propio (grupo 10) |
| medicion-rpi | Memoria en una Raspberry Pi 4 | Antes de la primera versión pública (grupo 10) |
| FT-1 | Medir el coste de la convención | Auditoría ahora (grupo 10) |
| FT-3 | Repositorio público y colaboradores | **(cambia)** Público ya, sin aceptar contribuciones todavía |
| DCO | Origen de las contribuciones externas | Volver al DCO con comprobación en el CI |
| FT-4 · FT-5 | Formato de los requisitos; repartir `AGENTS.md` | Se mantienen los tres formatos; no se reparte |

**Decisiones técnicas confirmadas en bloque.** Se confirman tal como están escritas en su registro; la única que cambia es el aviso de reutilización (RF-NUC-172), recogido arriba.

| Registro | Qué se confirma |
|---|---|
| [`0009`](../decisiones/0009-trabajos-y-copias.md), apartado 3 | Cola que no arranca, `pgboss` fuera de las copias, copias manuales sin rotación, confirmación de `restore` y zona horaria de los cron |
| [`0010`](../decisiones/0010-bus-de-eventos.md), apartado 3 | Las ocho: `emit` en la transacción, `core_event_outbox`, `EventDelivery`, módulo inactivo, actividad sin nombres, solo inserción, creador sin `core.member.joined` y entregas fallidas sin aviso |
| [`0011`](../decisiones/0011-claves-de-api-propias.md), apartado 3 | Las diez; `@better-auth/api-key` se queda en el catálogo sin instalar |
| [`0012`](../decisiones/0012-trabajos-de-hogar.md), apartado 3 | Las cuatro ya estaban confirmadas el 2026-12-18 |
| `docs/cambios/2026-12-09-notificaciones-en-la-web.md` | Las cuatro: `unreadCount`, campana como enlace con sondeo, nombres resueltos al leer y retención de 90 días |
| `docs/cambios/2026-12-09-dispositivos-y-emparejamiento.md` | Contraseña y dispositivos, códigos, PKCE, renovación, límites y usuario desactivado |
| `docs/cambios/2026-12-09-idempotencia-y-sincronizacion.md` | Las tres: solo `offline`, 409 por clave reutilizada y respuesta guardada tras la transacción |
| `docs/cambios/2026-12-10-app-notificaciones-y-push.md` | Las nueve; `expo-server-sdk` se queda en el catálogo sin usarse |
| `docs/cambios/2026-12-10-app-conexion-y-emparejamiento.md` | Las siete, con `MIN_SERVER_REVISION` en 7 |
| `docs/cambios/2026-12-10-app-adjuntos-y-cola.md` | Nueve de diez: la n.º 7 (cámara del sistema) sigue abierta |
| `docs/cambios/2026-12-09-adjuntos.md`, `2026-12-09-panel-y-navegacion-web.md` y `2026-12-09-cuenta-y-contrasena.md` | En bloque: 8, 8 y 6 |

### 2026-12-08 · [`0008-decisiones-de-alcance.md`](../decisiones/0008-decisiones-de-alcance.md)

| Código | Pregunta | Respuesta |
|---|---|---|
| **AR-5** | ¿RLS de PostgreSQL como segunda barrera antes de la primera versión? | **Políticas escritas, sin exigirlas.** Las políticas se escriben en las migraciones desde ya; el servidor sigue con un único rol de base de datos y no las activa como barrera. Activarlas más adelante debe ser un cambio pequeño (`03-tenancy-y-seguridad.md`, apartado 4) |
| **AR-1** | ¿Rama 5 de Hono (5.0.0, recién publicada) o empezar en la 4.13.24? | **Se queda la 5.0.0** |
| **G-1** | Corte del MVP de Gastos: ¿alguna función de paridad puede bajar a v1? | Bajan a v1 **«pasar a compartido»** (RF-GAS-08) y **«cerrar para liquidar»** (RF-GAS-42). Se quedan en el MVP la importación CSV, la exportación y la analítica |
| **V-2** | ¿El servidor MCP es imprescindible en el MVP? | **No: baja a v1** (RF-NUC-143, RF-NUC-144, RF-NUC-145, RF-NUC-147, RF-GAS-58 y RF-LIS-31). El 2026-12-20 se adelantó a la fase 6a ([`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md)) y se respondió N-9 |
| **V-3** | Hogares efímeros e invitados: ¿se usan o se aplazan? | **Aplazados**, fuera del MVP y sin fecha (RF-NUC-27 y RF-NUC-50 a RF-NUC-53 pasan a «futuro»). Los espacios efímeros de killbill se migran como hogares normales (`GROUP`) archivados |
| **M-2** (parte) | ¿Se migran los espacios efímeros? | Sí, como hogares `GROUP` archivados. El resto de la pregunta se respondió el 2026-12-20 |
| **G-2** | Liquidaciones de 0 € y «Archivar historial»: ¿las usas? | **Se descartan**: no se migran ni existen en fogarr; el importador las lista en su informe (`A-SETTLEMENT-ZERO`) |
| **M-1** | ¿Se apaga killbill en la fase 2, antes de que exista la aplicación? | **No.** killbill se apaga **cuando exista la aplicación móvil con Listas y Gastos** (final de la fase 4). La migración definitiva se hace entonces; antes puede haber migraciones de ensayo. *El momento cambió el 2026-12-20: hito propio, sin fecha* ([`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md)) |
| **V-9** | Avisos push: ¿genéricos, con texto completo o desactivados por defecto? | **Activos con contenido genérico** por defecto |
| **V-4** | Licencia: ¿AGPL con permiso adicional para tiendas, o permisiva para la aplicación y los paquetes? | **AGPL-3.0-or-later con el permiso adicional para tiendas**, confirmada. La revisión legal del permiso queda como tarea antes de aceptar contribuciones externas (grupo 10) |
| **FT-2** | DCO: ¿se comprueba en el CI o se relaja la exigencia? | **Se retira la exigencia** de `Signed-off-by` de `CONTRIBUTING.md` hasta que haya colaboradores externos |

Sin objeto tras esas decisiones (no se han respondido; vuelven si cambia lo decidido):

- **L-3** (03 n.º 2) Hacer la compra con la web, con cobertura, entre la fase 2 y la 4: ya no hay ese periodo, porque killbill sigue en uso hasta que la aplicación tiene Listas.
- **N-5** (01 n.º 14), **G-17** (02 n.º 19) y **L-9** (03 n.º 10) Qué pueden hacer los invitados (`GUEST`) de un hogar efímero: quedan aplazadas con los hogares efímeros.

