# 06 · Módulo de Mantenimiento del hogar (`maintenance`)

> Estado: **borrador para revisión**. Todo el módulo es **NUEVO**: killbill no tiene ninguna función de mantenimiento, inventario, garantías, incidencias, proveedores ni contratos, así que no hay paridad que conservar ni datos que migrar. Lo único heredado es indirecto: los costes de este módulo acaban como gastos repartibles en el módulo de Gastos a través del servicio `costs` del núcleo.
>
> Documentos normativos que esta especificación respeta: `docs/arquitectura/01-stack.md`, `02-arquitectura-modular.md`, `03-tenancy-y-seguridad.md`, `04-convenciones.md` y `05-clientes-y-api.md`. fogarr tiene **tres clientes** (web, Android e iOS; estos dos últimos son una sola aplicación nativa) sobre una misma API: aquí «web» es la interfaz de navegador (la aplicación React de `apps/web`, que el servidor sirve como ficheros estáticos) y «aplicación» es la aplicación nativa de `apps/mobile`. Donde esta especificación necesita algo que el núcleo aún no define, se marca como **supuesto sobre el núcleo** y se recoge en el apartado 11.

Datos de identidad del módulo:

| Dato | Valor |
|---|---|
| Identificador | `maintenance` |
| Prefijo de tabla | `maintenance_` |
| Prefijo de requisitos | `RF-MAN-nn` |
| Paquete compartido | `@fogarr/module-maintenance` (`packages/modules/maintenance`) |
| Ruta de páginas (web) y de pantallas (aplicación) | `/h/{householdId}/maintenance` (idéntica en ambos clientes) |
| Ruta de API | `/api/v1/households/{householdId}/maintenance` |
| Tipos de hogar permitidos | solo `HOME` (activo por defecto) |
| Icono | `Wrench` |
| Orden de navegación | 50 |
| Clientes | Web (completa) y aplicación de Android/iOS (uso diario; apartado 6.1) |
| Nivel sin conexión (aplicación) | `cache` (apartado 6.4) |

---

## 1. Propósito y alcance

### 1.1 Propósito

Que el hogar tenga en un solo sitio **qué hay en la casa, qué hay que hacerle, cuándo, quién lo hace, a quién se llama cuando se rompe y cuánto ha costado**. Hoy esa información vive repartida entre carpetas de facturas, correos de la compañía eléctrica, la memoria de una persona y pegatinas en la caldera.

El módulo responde a preguntas concretas:

- «¿Sigue en garantía el lavavajillas? ¿Dónde está la factura?»
- «¿Cuándo toca la revisión de la caldera y quién llama al técnico?»
- «¿Cuándo vence el seguro de hogar y con cuánto preaviso hay que cancelarlo?»
- «¿Cómo se llamaba el fontanero que vino el año pasado?»
- «¿Cuánto llevamos gastado en el aire acondicionado desde que lo instalamos?»
- «¿Qué hay pendiente en el piso de la playa antes de abrirlo en verano?»

### 1.2 Qué entra

1. **Viviendas** del hogar (vivienda habitual, segunda residencia, garaje o trastero), con sus **estancias**.
2. **Inventario de elementos**: electrodomésticos, instalaciones (caldera, aire acondicionado, descalcificador, cuadro eléctrico), electrónica, mobiliario y partes de la construcción (tejado, canalones, ventanas).
3. **Garantías, facturas y manuales** de cada elemento, con aviso antes de que venza la garantía.
4. **Tareas de mantenimiento** puntuales o periódicas, creadas a mano o desde **plantillas** (de sistema y propias del hogar), con lista de pasos, asignación a miembros y rotación.
5. **Incidencias y reparaciones**: algo se ha roto; se sigue hasta que queda resuelto.
6. **Intervenciones**: el registro de todo trabajo hecho (tarea completada, reparación, instalación, inspección). Es el **historial por elemento**.
7. **Proveedores y profesionales de confianza**: agenda del hogar con oficio, contacto, valoración y trabajos realizados.
8. **Contratos y suministros**: luz, gas, agua, internet, seguro de hogar, alarma, comunidad, contratos de mantenimiento; con renovación, vencimiento, preaviso y recibos.
9. **Recordatorios** (servicio del núcleo) para tareas, garantías, renovaciones y citas con profesionales.
10. **Costes** de intervenciones y recibos, enlazables a Gastos mediante el servicio `costs` del núcleo («gasto asociado»).

### 1.3 Qué no entra

| Fuera de alcance | Motivo o destino |
|---|---|
| Tareas domésticas cotidianas (fregar, poner lavadoras, sacar la basura) | No son mantenimiento de la vivienda. Encajan mejor en Listas o en un futuro módulo de tareas del hogar. Véase la pregunta P-01 |
| Reparto del coste entre miembros, saldos y liquidaciones | Es del módulo de Gastos. Aquí solo se registra el importe y se enlaza |
| Cargos recurrentes de suministros como gastos automáticos | Los gastos recurrentes son de Gastos. Aquí el contrato es la ficha (titular, vencimiento, documentos), no el generador de cargos |
| Vehículos (ITV, taller, seguro del coche) y mascotas | Tienen módulo propio |
| Inventario de contenido con fines de valoración (joyas, colecciones, ropa) | Futuro (RF-MAN-56). El inventario es de elementos que se mantienen, no de todo lo que hay en casa |
| Lectura automática de contadores, domótica, integración con Home Assistant | Futuro (RF-MAN-57) |
| Gestión de alquileres (inquilinos, cobros, fianzas) | Fuera del producto en esta pasada. Una vivienda alquilada a terceros puede registrarse, pero sin gestión de inquilinos |
| Comparador de tarifas de luz o gas | Fuera del producto: exigiría llamar a servicios externos |
| Obras y reformas como proyecto (fases, presupuesto global, hitos) | Futuro (RF-MAN-58). En v1 una reforma se registra como incidencias e intervenciones |

### 1.4 Principios de diseño

1. **Útil con muy poco dato.** Dar de alta un elemento exige solo un nombre. Marca, modelo, número de serie, factura y garantía son opcionales y se pueden añadir después con una foto.
2. **El historial se escribe solo.** Completar una tarea o resolver una incidencia genera la intervención; nadie tiene que «rellenar el historial» aparte.
3. **Una vivienda por defecto.** Quien tiene una sola casa no debe ver nunca un selector de vivienda.
4. **Nada duplicado con el núcleo.** Los avisos son recordatorios del núcleo, los documentos son adjuntos del núcleo y el dinero es un coste del núcleo. El módulo no implementa notificaciones, almacenamiento de ficheros ni repartos.

---

## 2. Personas y casos de uso

### 2.1 Personas

| Persona | Descripción | Qué necesita del módulo |
|---|---|---|
| **Dani, quien lleva la casa** (rol `OWNER` o `ADMIN`) | Organiza, da de alta el inventario, contrata los suministros | Ver de un vistazo qué vence, repartir tareas, tener los documentos a mano |
| **Su pareja** (rol `MEMBER`) | Comparte la carga; no quiere configurar nada | Que le avise de lo suyo, marcar «hecho» en dos toques, apuntar una avería con una foto |
| **Hijo adolescente** (rol `LIMITED`) | Tiene asignadas tareas sencillas (limpiar el filtro del aire) | Ver sus tareas y marcarlas; avisar de que algo se ha roto |
| **Abuela sin cuenta** (miembro sin cuenta) | Vive en casa o es titular de un contrato | Aparecer como asignada o como titular, sin iniciar sesión |
| **Familia con segunda residencia** | Piso de verano que se abre y se cierra por temporada | Separar inventario, tareas y contratos por vivienda |
| **Instalador de fogarr** (administrador de la instancia) | Otra persona que instala fogarr en su servidor | Que el módulo funcione sin configuración, sin servicios externos y con Gastos desactivado |
| **Agente de IA** (clave de API, MCP) | Asistente del usuario | Consultar tareas pendientes, apuntar una incidencia, buscar un proveedor |

### 2.2 Casos de uso principales

| N.º | Caso de uso | Actor |
|---|---|---|
| CU-01 | Dar de alta la caldera con su factura y programar la revisión anual desde una plantilla | Quien lleva la casa |
| CU-02 | Recibir el aviso «Limpiar filtros del aire acondicionado» y marcarlo como hecho desde la notificación | Cualquier miembro asignado |
| CU-03 | Fotografiar una gotera, apuntarla como incidencia urgente, llamar al fontanero guardado y registrar la reparación con su factura y su coste | Cualquier miembro |
| CU-04 | Consultar si el lavavajillas sigue en garantía y abrir la factura | Cualquier miembro |
| CU-05 | Recibir el aviso de que el seguro de hogar se renueva en 60 días, con el preaviso de cancelación | Quien lleva la casa |
| CU-06 | Ver todo lo que se le ha hecho al aire acondicionado y cuánto ha costado | Cualquier miembro |
| CU-07 | Repartir por turnos la limpieza de canalones entre dos adultos | Quien lleva la casa |
| CU-08 | Preparar la apertura del piso de la playa: ver solo las tareas e incidencias de esa vivienda | Familia con segunda residencia |
| CU-09 | Registrar el recibo de la luz con su consumo y enviarlo a Gastos para repartirlo | Quien lleva la casa |
| CU-10 | Sustituir un electrodoméstico: retirar el viejo conservando su historial y dar de alta el nuevo | Quien lleva la casa |
| CU-11 | Preguntar al asistente «¿qué mantenimiento toca este mes?» | Agente de IA |

---

## 3. Requisitos funcionales

Prioridades: **MVP** (primera versión utilizable; sin ello el módulo no sustituye a las notas sueltas), **v1** (primera versión pública completa), **futuro** (diseñado para no cerrarle la puerta, sin compromiso).

Todos los requisitos son NUEVOS respecto a killbill.

Encaje en la hoja de ruta (`05-clientes-y-api.md`, apartado 8.1): Mantenimiento se construye en la **fase 6**, cuando fogarr ya ha sustituido a killbill (el corte es al final de la fase 4) y la aplicación está publicada con Listas y Gastos. Por la definición de «terminado» de esa fase, cada prioridad se entrega **completa**: contrato de API + servidor + web + las pantallas de la aplicación marcadas `web + app` en el apartado 6.1 + textos en `es`. El MVP no se da por terminado solo con la web. Hasta que el módulo tenga pantallas nativas, la aplicación lo lista en «Más» y lo abre en la web del servidor. Orden de trabajo dentro del módulo: `domain/` con sus tests, esquemas y contrato, servicios e implementación de la API, *hooks* compartidos, pantallas web, pantallas de la aplicación y herramientas MCP.

### 3.1 Viviendas y estancias

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-01 | **Vivienda por defecto.** Al activar el módulo en un hogar se crea una vivienda con el nombre del hogar | MVP | (a) Tras activar el módulo existe exactamente una vivienda con `isDefault = true`. (b) Reactivar el módulo no crea otra. (c) Con una sola vivienda activa, ninguna pantalla muestra el selector de vivienda |
| RF-MAN-02 | **Varias viviendas.** Crear, editar y archivar viviendas (habitual, segunda residencia, alquilada a terceros, garaje o trastero, otra) | MVP | (a) Se puede crear una segunda vivienda con solo nombre y tipo. (b) Con dos o más viviendas activas aparece el selector y todas las listas admiten el filtro `propertyId`. (c) Siempre hay exactamente una vivienda por defecto entre las activas; archivar la vivienda por defecto exige elegir otra. (d) Una vivienda con datos no se puede borrar (409 `PROPERTY_NOT_EMPTY`), solo archivar. (e) Archivar una vivienda cancela sus recordatorios pendientes y la oculta de los selectores; desarchivarla los regenera |
| RF-MAN-03 | **Estancias.** Cada vivienda tiene estancias con nombre, tipo, planta y orden | MVP | (a) Al crear una vivienda se ofrece un conjunto sugerido de estancias (cocina, salón, baño, dormitorio, exterior) que se puede aceptar o saltar. (b) El nombre es único por vivienda sin distinguir mayúsculas. (c) Borrar una estancia con elementos deja esos elementos sin estancia, no los borra. (d) Las estancias se reordenan |
| RF-MAN-04 | **Datos de la vivienda.** Dirección, referencia catastral, año de construcción, superficie, régimen (propiedad, alquiler) y notas | v1 | (a) Todos los campos son opcionales. (b) La ficha de la vivienda admite documentos adjuntos (escrituras, certificado energético, planos, contrato de alquiler) |

### 3.2 Inventario de elementos

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-05 | **Alta rápida de elemento.** Crear un elemento con nombre, vivienda y, opcionalmente, estancia y categoría | MVP | (a) Se guarda con solo el nombre; la vivienda es la seleccionada o la de por defecto. (b) La categoría se elige de un catálogo cerrado traducible (caldera, aire acondicionado, descalcificador, lavadora…); si no se elige, queda en `other`. (c) El formulario cabe en una pantalla de 360 px sin desplazamiento con los campos mínimos |
| RF-MAN-06 | **Ficha completa.** Tipo, marca, modelo, número de serie, fecha y precio de compra, tienda, fecha de instalación, vida útil esperada, especificaciones libres (clave-valor, p. ej. «Tamaño de filtro: 60×20») y notas | MVP | (a) Todos los campos son opcionales y editables después. (b) El precio se guarda en céntimos. (c) Las especificaciones admiten hasta 30 pares |
| RF-MAN-07 | **Fotos y documentos del elemento.** Foto del aparato, foto de la placa de características, factura de compra, manual | MVP | (a) Se suben con la cámara del móvil o desde ficheros mediante el servicio de adjuntos. (b) La primera foto es la miniatura del elemento en las listas. (c) El manual puede ser un PDF adjunto o una URL externa. (d) La factura se distingue del resto de documentos (`role = "invoice"`) |
| RF-MAN-08 | **Estados del elemento.** En uso, guardado, averiado, retirado | MVP | (a) Retirar un elemento pide fecha y motivo, pausa sus tareas y cancela sus recordatorios, y conserva su historial y sus costes. (b) Los retirados no aparecen en las listas salvo con el filtro «Retirados». (c) Abrir una incidencia sobre un elemento ofrece marcarlo como averiado; resolverla lo devuelve a «en uso» |
| RF-MAN-09 | **Listado del inventario.** Agrupado por estancia o por categoría, con búsqueda por nombre, marca, modelo y número de serie | MVP | (a) El listado muestra por elemento: miniatura, nombre, estancia, estado de garantía y próxima tarea. (b) La búsqueda no distingue mayúsculas ni tildes. (c) Paginación por cursor |
| RF-MAN-10 | **Mover y duplicar.** Cambiar un elemento de estancia o de vivienda; duplicar un elemento | v1 | (a) Al mover de vivienda se mueven con él sus tareas, garantías e incidencias abiertas; las intervenciones pasadas conservan la vivienda en la que se hicieron. (b) Duplicar copia la ficha sin número de serie, adjuntos, garantías ni historial |
| RF-MAN-11 | **Sustitución.** Retirar un elemento y dar de alta su sustituto en un solo flujo | v1 | (a) El nuevo elemento hereda estancia, categoría y, si se confirma, las tareas periódicas activas del anterior. (b) Los dos elementos quedan enlazados («sustituye a» / «sustituido por») |
| RF-MAN-12 | **Borrado.** Borrar un elemento dado de alta por error | MVP | (a) Solo se permite si no tiene intervenciones (409 `ASSET_HAS_HISTORY`; la interfaz ofrece retirarlo). (b) Borrarlo elimina sus garantías y tareas, cancela sus recordatorios y desenlaza sus adjuntos |

### 3.3 Garantías y manuales

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-13 | **Garantías por elemento.** Registrar una o varias garantías (legal, del fabricante, ampliada, del instalador) con inicio, fin, cobertura y referencia | MVP | (a) Al indicar la fecha de compra se propone una garantía legal con la duración configurada en los ajustes del módulo (36 meses por defecto), que el usuario puede cambiar o descartar. (b) `endDate >= startDate`. (c) Cada garantía admite su propio documento adjunto |
| RF-MAN-14 | **Estado de garantía visible.** En la ficha y en los listados: «En garantía hasta el…», «Vence pronto» o «Fuera de garantía» | MVP | (a) El estado se calcula con la garantía activa que termine más tarde, usando «hoy» en la zona horaria del hogar. (b) «Vence pronto» significa dentro de los días configurados (30 por defecto). (c) Un elemento sin garantías no muestra insignia |
| RF-MAN-15 | **Aviso de fin de garantía** | MVP | (a) Cada garantía con fecha de fin futura tiene un recordatorio del núcleo con `kind = "maintenance.warranty"`. (b) Cambiar la fecha de fin actualiza el mismo recordatorio; borrar la garantía o retirar el elemento lo cancela. (c) El aviso llega a los miembros con acceso al módulo, o al asignado si se indica |
| RF-MAN-16 | **Incidencia en garantía.** Al abrir una incidencia sobre un elemento con garantía en vigor, la interfaz lo avisa y muestra la factura y el contacto del vendedor o del servicio técnico | v1 | (a) El aviso aparece solo si hay una garantía vigente en la fecha de la incidencia. (b) La incidencia queda marcada `isUnderWarranty = true`, editable |
| RF-MAN-17 | **Biblioteca de documentos.** Vista de todos los documentos del módulo (facturas, manuales, pólizas, contratos) filtrable por vivienda, tipo y elemento | v1 | (a) Lista cada adjunto con su título, la entidad a la que pertenece y la fecha. (b) Abre el fichero en visor o lo descarga |

### 3.4 Tareas de mantenimiento y plantillas

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-18 | **Tarea puntual o periódica.** Crear una tarea con título, vivienda, elemento o estancia opcionales, fecha prevista y, si es periódica, intervalo (cada N días, semanas, meses o años) | MVP | (a) Una tarea sin intervalo es puntual: al completarla pasa a `DONE` y no se reprograma. (b) El intervalo es un entero ≥ 1. (c) Toda tarea activa con fecha tiene exactamente un recordatorio pendiente en el núcleo |
| RF-MAN-19 | **Anclaje de la periodicidad.** Elegir si la siguiente fecha se calcula desde la fecha prevista (calendario fijo: «cada octubre») o desde la fecha real en que se hizo («cada 3 meses desde la última vez») | MVP | (a) Con anclaje `COMPLETION`, la siguiente fecha es la fecha de realización más el intervalo. (b) Con anclaje `DUE`, la siguiente fecha es la primera de la serie `prevista + k × intervalo` posterior a la fecha de realización: una tarea atrasada dos ciclos no genera dos ocurrencias seguidas. (c) Las sumas de meses recortan al último día del mes y conservan el día de anclaje original (regla 6 del apartado 8 de `04-convenciones.md`). (d) La lógica es pura y está probada en `domain/schedule.test.ts` |
| RF-MAN-20 | **Completar una tarea.** Marcar como hecha con fecha (por defecto hoy), quién la hizo, notas, resultado de la lista de pasos, fotos y coste opcionales | MVP | (a) Completar crea una intervención de tipo `TASK_COMPLETION` enlazada a la tarea y al elemento. (b) Se puede completar en dos toques desde la lista (sin abrir formulario) y también desde la notificación o el calendario del núcleo; en ambos casos el resultado es el mismo. (c) Completar dos veces la misma ocurrencia (doble toque, reintento sin cobertura) crea una sola intervención. (d) Se admite una fecha de realización pasada; no se admite futura |
| RF-MAN-21 | **Saltar, posponer y pausar.** Saltar una ocurrencia, posponer su fecha o pausar la tarea entera | MVP | (a) Saltar no crea intervención, registra actividad y programa la siguiente ocurrencia. (b) Posponer cambia la fecha de la ocurrencia actual sin alterar el anclaje `DUE` de las siguientes. (c) Pausar cancela el recordatorio; reanudar pide nueva fecha y lo recrea |
| RF-MAN-22 | **Lista de pasos.** Una tarea puede llevar pasos («cerrar llave de paso», «purgar», «comprobar presión») | v1 | (a) Hasta 30 pasos de 200 caracteres. (b) Al completar se guarda qué pasos se marcaron; los no marcados no impiden completar |
| RF-MAN-23 | **Plantillas de sistema.** Catálogo de tareas habituales con periodicidad orientativa, pasos y si requieren profesional (lista en el apartado 4.5) | MVP | (a) El catálogo se siembra de forma idempotente en cada arranque. (b) Los textos se traducen por clave i18n, no se guardan en la base de datos. (c) Crear una tarea desde plantilla copia sus valores a la tarea, que desde entonces es independiente. (d) La interfaz indica que la periodicidad es orientativa y que la obligatoria depende de la normativa local |
| RF-MAN-24 | **Sugerencias al dar de alta un elemento.** Tras crear un elemento con categoría, se proponen las plantillas aplicables | MVP | (a) Al crear una caldera se ofrecen «Revisión de caldera» y «Purgar radiadores» como casillas, ninguna marcada por defecto. (b) Aceptar crea las tareas enlazadas al elemento pidiendo solo la primera fecha |
| RF-MAN-25 | **Plantillas del hogar.** Crear, editar y borrar plantillas propias; guardar una tarea existente como plantilla | v1 | (a) Las plantillas del hogar solo son visibles en ese hogar. (b) Las de sistema no se pueden editar ni borrar (403), sí duplicar como propias |
| RF-MAN-26 | **Vistas de tareas.** Vencidas, esta semana, este mes, más adelante; filtros por vivienda, miembro asignado, elemento y estancia | MVP | (a) «Vencida» = fecha prevista anterior a hoy en la zona del hogar. (b) El filtro «Mías» muestra las asignadas al miembro actual y las que no tienen asignado. (c) Orden por fecha prevista ascendente |
| RF-MAN-27 | **Prioridad y duración estimada** | v1 | (a) Prioridad `LOW`, `NORMAL`, `HIGH`; las `HIGH` vencidas se destacan en el panel. (b) La duración estimada se muestra en la lista |
| RF-MAN-28 | **Disparadores por uso** (cada N lavados, cada N horas de funcionamiento) | futuro | Se traduciría a fecha estimada y se llamaría a `reminders.upsert` con la misma clave, como prevé el núcleo |

### 3.5 Asignación a miembros

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-29 | **Asignar tareas.** Sin asignar (cualquiera), a uno o varios miembros fijos | MVP | (a) Los asignados deben ser miembros activos del hogar (`assertMembersBelong`). (b) Se puede asignar a un miembro sin cuenta; no recibe notificaciones y la interfaz lo indica. (c) Los asignados de la tarea se copian al recordatorio del núcleo |
| RF-MAN-30 | **Rotación.** Repartir una tarea periódica por turnos entre varios miembros | v1 | (a) En modo `ROTATION` solo el miembro de turno figura como asignado del recordatorio. (b) Al completar o saltar, el turno pasa al siguiente de la lista ordenada; quien completa no altera el orden. (c) La lógica es pura y está probada en `domain/rotation.test.ts` |
| RF-MAN-31 | **Baja de un miembro.** Cuando un miembro deja el hogar, sus asignaciones se liberan | MVP | (a) Al recibir `core.member.left`, el miembro se quita de las tareas e incidencias abiertas. (b) Una tarea que se queda sin asignados pasa a «sin asignar» y se notifica a los administradores. (c) El historial conserva el nombre de quien hizo cada intervención |
| RF-MAN-32 | **Carga por miembro.** Resumen de tareas pendientes y completadas por miembro en un periodo | futuro | — |

### 3.6 Incidencias y reparaciones

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-33 | **Abrir una incidencia.** Título, vivienda, elemento o estancia opcionales, descripción, gravedad y fotos | MVP | (a) Se guarda con solo el título. (b) Desde el móvil se llega a «foto + título + guardar» en tres toques desde el botón de acción principal. (c) Gravedad `LOW`, `NORMAL`, `HIGH`, `URGENT`; una incidencia `URGENT` notifica al momento a todos los miembros con acceso al módulo |
| RF-MAN-34 | **Seguimiento.** Estados: abierta, en curso, en espera (de profesional o de recambio), resuelta, descartada; responsable; comentarios cronológicos | MVP | (a) Las transiciones válidas son las de la tabla del apartado 4.6. (b) Cada cambio de estado queda en la actividad. (c) Una incidencia resuelta o descartada se puede reabrir |
| RF-MAN-35 | **Cita con profesional.** Asociar un proveedor y una fecha y hora de visita | v1 | (a) La cita crea un recordatorio del núcleo de tipo instante (`dueAt`) con `kind = "maintenance.issue.appointment"`. (b) Cambiar o quitar la cita actualiza o cancela el recordatorio |
| RF-MAN-36 | **Resolver con intervención.** Resolver una incidencia registra una intervención de tipo `REPAIR` con fecha, quién la hizo (miembro o proveedor), notas, factura y coste | MVP | (a) La intervención queda enlazada a la incidencia y al elemento. (b) Una incidencia admite varias intervenciones (varias visitas). (c) Se puede resolver sin coste y sin proveedor |
| RF-MAN-37 | **Presupuestos de reparación.** Guardar los presupuestos recibidos como documentos e importe estimado | v1 | (a) La incidencia tiene `estimatedCostCents` opcional. (b) Los presupuestos son adjuntos con `role = "document"` |
| RF-MAN-38 | **Convertir en tarea.** Desde una incidencia resuelta, crear una tarea periódica para que no se repita | v1 | La tarea nueva hereda vivienda, elemento y título propuesto |

### 3.7 Intervenciones e historial

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-39 | **Intervención suelta.** Registrar un trabajo que no viene de una tarea ni de una incidencia (instalación, inspección, mejora) | MVP | (a) Requiere título, vivienda y fecha. (b) Admite elemento, proveedor, notas, adjuntos y coste |
| RF-MAN-40 | **Historial por elemento.** La ficha del elemento muestra en orden cronológico inverso todas sus intervenciones, incidencias y cambios relevantes | MVP | (a) Cada entrada muestra fecha, tipo, quién la hizo, coste y adjuntos. (b) El historial incluye el total gastado en el elemento y el desglose por año. (c) Existe el mismo historial a nivel de vivienda y de proveedor |
| RF-MAN-41 | **Coste de una intervención.** Importe, fecha, pagador y casilla «Añadir a Gastos» | MVP | (a) El coste se registra con `costs.recordCost` del núcleo; el módulo no crea gastos por su cuenta. (b) Con Gastos desactivado el coste se guarda igualmente y los totales funcionan. (c) Si el gasto enlazado se edita en Gastos, el importe mostrado aquí se actualiza. (d) Borrar la intervención llama a `removeCost`; un gasto ya liquidado no se borra |
| RF-MAN-42 | **Informe de costes.** Total por vivienda, por elemento, por categoría de elemento y por año | v1 | (a) Las cifras coinciden con la suma de `costCents` de las intervenciones y recibos del filtro. (b) Exportable a CSV |

### 3.8 Proveedores y profesionales

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-43 | **Agenda de proveedores.** Nombre, oficios (fontanería, electricidad, climatización, cerrajería, aseguradora, compañía suministradora…), persona de contacto, teléfonos, correo, web, dirección, NIF, notas, valoración de 1 a 5 y favorito | MVP | (a) Se guarda con solo el nombre. (b) Los oficios salen de un catálogo cerrado traducible y admiten varios por proveedor. (c) El teléfono se muestra como enlace `tel:` y el correo como `mailto:`. (d) Los proveedores son del hogar, no de una vivienda. (e) Archivar un proveedor lo oculta de los selectores sin perder su historial |
| RF-MAN-44 | **Historial del proveedor.** Intervenciones, incidencias y contratos asociados, con total pagado | v1 | La ficha del proveedor lista sus trabajos con fecha, elemento y coste |

### 3.9 Contratos y suministros

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-45 | **Ficha de contrato.** Tipo (luz, gas, agua, internet, seguro de hogar, alarma, comunidad, mantenimiento, impuestos, otro), compañía, número de contrato o póliza, titular, fecha de inicio, importe estimado y periodicidad de cobro, y documentos (póliza, contrato, condiciones) | MVP | (a) Requiere tipo, nombre y vivienda. (b) El titular es un miembro del hogar o un texto libre. (c) Campos propios por tipo en `details` validados con zod: CUPS, potencia contratada y tarifa para luz y gas; capital asegurado de continente y contenido y teléfono de asistencia para seguros. (d) Un contrato de mantenimiento puede enlazarse al elemento que cubre |
| RF-MAN-46 | **Renovaciones y vencimientos.** Fecha de renovación o de fin, renovación automática, días de preaviso y fin de permanencia | MVP | (a) Un contrato con fecha de renovación tiene un recordatorio `kind = "maintenance.contract.renewal"` cuya fecha es la de renovación menos los días de preaviso. (b) El título del aviso indica la fecha límite para cancelar o renegociar. (c) La acción «Renovar» adelanta la fecha de renovación un periodo, permite actualizar el importe y recrea el recordatorio. (d) Dar de baja un contrato pide fecha de fin y cancela sus recordatorios. (e) La lista de contratos ordena por próximo vencimiento y destaca los que vencen en los próximos 60 días |
| RF-MAN-47 | **Recibos.** Registrar un recibo de un contrato con periodo, importe, consumo opcional (kWh, m³) y factura adjunta; enviarlo a Gastos | v1 | (a) El recibo usa `costs.recordCost` con el contrato como sujeto. (b) La ficha del contrato muestra el coste por año y la evolución del consumo en una gráfica. (c) La casilla «Añadir a Gastos» viene **desmarcada** por defecto en recibos y la interfaz avisa de que puede existir ya un gasto recurrente para ese suministro (riesgo de duplicado) |
| RF-MAN-48 | **Histórico de condiciones.** Guardar los cambios de tarifa, importe y compañía a lo largo del tiempo | futuro | En v1 los cambios quedan en la actividad del contrato (`changes`) |

### 3.10 Transversales

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAN-49 | **Pantalla de inicio del módulo.** Resumen: tareas vencidas, próximas, incidencias abiertas, garantías y contratos que vencen pronto | MVP | (a) Cada bloque muestra como máximo 5 entradas y un enlace «Ver todo». (b) Con todo al día muestra un estado vacío positivo. (c) Respeta la vivienda seleccionada |
| RF-MAN-50 | **Widgets del panel del hogar.** «Mantenimiento pendiente» e «Incidencias abiertas» | MVP | Se declaran en `dashboard` del descriptor, con un componente en la web y otro en la aplicación (apartado 8.7), y solo se pintan si el miembro tiene `maintenance.task.read` / `maintenance.issue.read` |
| RF-MAN-51 | **Búsqueda global.** Elementos, proveedores, contratos e incidencias aparecen en la búsqueda del núcleo | v1 | El proveedor de búsqueda devuelve `{ ref, title, subtitle }` y solo datos del hogar del contexto |
| RF-MAN-52 | **Herramientas MCP** (lista en el apartado 5.4) | v1 | Las herramientas llaman a los servicios del módulo, aplican los mismos permisos y aceptan importes en euros con decimales |
| RF-MAN-53 | **Exportación del hogar.** El módulo aporta su JSON a la exportación ZIP del hogar | v1 | `providers.export` devuelve todas las tablas del módulo para el hogar; los adjuntos los aporta el núcleo |
| RF-MAN-54 | **Ajustes del módulo por hogar.** Antelaciones por defecto de tareas, garantías y contratos; duración de la garantía legal; vivienda por defecto | v1 | Esquema zod en el descriptor; valores por defecto en el apartado 4.7. La pantalla de ajustes es `solo web` |
| RF-MAN-55 | **Etiquetas QR por elemento** que abren su ficha al escanearlas | futuro | — |
| RF-MAN-56 | **Inventario de contenido para el seguro** (valor declarado, informe exportable) | futuro | — |
| RF-MAN-57 | **Lecturas de contador y domótica** (Home Assistant, lecturas periódicas) | futuro | — |
| RF-MAN-58 | **Proyectos de reforma** (agrupar incidencias, intervenciones y presupuesto) | futuro | — |
| RF-MAN-59 | **Añadir consumibles a la lista de la compra** desde una tarea (sal del descalcificador, filtros) | futuro | Requiere un mecanismo del núcleo entre módulos; véase P-07 |
| RF-MAN-60 | **Crear un elemento a partir de un gasto** (se compró una lavadora y ya está en Gastos con su ticket) | futuro | Requiere un punto de extensión del núcleo; véase P-08 |

---

## 4. Modelo de datos

### 4.1 Visión general

```
Household (core)
 └── MaintenanceProperty (vivienda)
      ├── MaintenanceRoom (estancia)
      ├── MaintenanceAsset (elemento) ──── MaintenanceWarranty (garantía)
      ├── MaintenanceTask (tarea) ──────── MaintenanceTaskAssignee
      ├── MaintenanceIssue (incidencia) ── MaintenanceIssueComment
      ├── MaintenanceIntervention (trabajo hecho: historial)
      └── MaintenanceContract (contrato) ─ MaintenanceContractBill (recibo)
 ├── MaintenanceProvider (proveedor; del hogar, no de una vivienda)
 └── MaintenanceTaskTemplate (plantilla; de sistema o del hogar)
```

Reglas comunes (de `02-arquitectura-modular.md`, apartado 5): toda tabla lleva `householdId` NOT NULL con `onDelete: Cascade` y un índice que empieza por esa columna, con la única excepción del catálogo de plantillas; identificadores `cuid`; marcas de tiempo `Timestamptz(3)`; fechas civiles `@db.Date`; importes en `Int` con sufijo `Cents`; referencias a miembros con `onDelete: SetNull` (ninguna es contable en este módulo). No hay claves ajenas a tablas de otros módulos ni del núcleo salvo a `core_household` y `core_member`. Las tablas se crean con migraciones SQL en `apps/server/migrations/maintenance/` (`04-convenciones.md`, apartado 5; `docs/decisiones/0005-capa-de-datos-kysely.md`). Los tipos de columna y los listados de este apartado conservan la notación de Prisma con la que se redactó la especificación (`String?`, `@db.Date`, `model … { }`, `onDelete`): se leen como descripción de las tablas, no como ficheros que existan. Donde dice «SQL manual» es SQL que va en la migración, junto a su tabla. Las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`.

Las relaciones entre tablas del propio módulo usan claves ajenas reales. El servicio valida con `ctx.db` que el padre pertenece al hogar antes de crear el hijo, de modo que `householdId` del hijo y del padre coinciden siempre.

### 4.2 Enumerados

```prisma
enum MaintenancePropertyKind   { MAIN_RESIDENCE SECOND_RESIDENCE RENTED_OUT ANNEX OTHER  @@map("maintenance_property_kind") }
enum MaintenancePropertyTenure { OWNED RENTED OTHER                                     @@map("maintenance_property_tenure") }
enum MaintenanceAssetKind      { APPLIANCE INSTALLATION ELECTRONICS FURNITURE STRUCTURE OTHER @@map("maintenance_asset_kind") }
enum MaintenanceAssetStatus    { IN_USE STORED BROKEN RETIRED                           @@map("maintenance_asset_status") }
enum MaintenanceWarrantyKind   { LEGAL MANUFACTURER EXTENDED INSTALLER                  @@map("maintenance_warranty_kind") }
enum MaintenanceRecurrenceUnit { DAY WEEK MONTH YEAR                                    @@map("maintenance_recurrence_unit") }
enum MaintenanceRecurrenceAnchor { DUE COMPLETION                                       @@map("maintenance_recurrence_anchor") }
enum MaintenanceTaskStatus     { ACTIVE PAUSED DONE ARCHIVED                            @@map("maintenance_task_status") }
enum MaintenanceAssigneeMode   { ANYONE FIXED ROTATION                                  @@map("maintenance_assignee_mode") }
enum MaintenancePriority       { LOW NORMAL HIGH                                        @@map("maintenance_priority") }
enum MaintenanceIssueSeverity  { LOW NORMAL HIGH URGENT                                 @@map("maintenance_issue_severity") }
enum MaintenanceIssueStatus    { OPEN IN_PROGRESS WAITING RESOLVED DISCARDED            @@map("maintenance_issue_status") }
enum MaintenanceInterventionKind { TASK_COMPLETION REPAIR INSPECTION INSTALLATION REPLACEMENT IMPROVEMENT OTHER @@map("maintenance_intervention_kind") }
enum MaintenanceContractKind   { ELECTRICITY GAS WATER INTERNET HOME_INSURANCE ALARM COMMUNITY_FEES SERVICE_CONTRACT TAX OTHER @@map("maintenance_contract_kind") }
enum MaintenanceContractStatus { ACTIVE ENDED                                           @@map("maintenance_contract_status") }
enum MaintenanceBillingPeriod  { MONTHLY BIMONTHLY QUARTERLY SEMIANNUAL YEARLY OTHER     @@map("maintenance_billing_period") }
```

Los valores nuevos se añaden siempre al final (`04-convenciones.md`, apartado 5, regla 8).

### 4.3 Viviendas, estancias y elementos

```prisma
model MaintenanceProperty {
  id                String   @id @default(cuid())
  householdId       String
  name              String                       // 1..80
  kind              MaintenancePropertyKind   @default(MAIN_RESIDENCE)
  tenure            MaintenancePropertyTenure @default(OWNED)
  /// Único parcial por hogar entre las no archivadas (SQL manual).
  isDefault         Boolean  @default(false)
  addressLine       String?
  postalCode        String?
  city              String?
  country           String?                      // ISO 3166-1 alfa-2
  cadastralRef      String?
  builtYear         Int?
  surfaceM2         Int?
  notes             String?
  sortOrder         Int      @default(0)
  archivedAt        DateTime? @db.Timestamptz(3)
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  household Household @relation(fields: [householdId], references: [id], onDelete: Cascade)
  createdBy Member?   @relation(fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, archivedAt, sortOrder])
  @@index([createdByMemberId])
  @@map("maintenance_property")
}

model MaintenanceRoom {
  id          String   @id @default(cuid())
  householdId String
  propertyId  String
  name        String                             // 1..60
  /// Clave del catálogo de tipos de estancia (kitchen, bathroom, …) o null.
  kindKey     String?
  floor       Int?                               // 0 = planta baja; negativos = sótano
  sortOrder   Int      @default(0)
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)

  household Household           @relation(fields: [householdId], references: [id], onDelete: Cascade)
  property  MaintenanceProperty @relation(fields: [propertyId], references: [id], onDelete: Restrict)

  @@index([householdId, propertyId, sortOrder])
  @@index([propertyId])
  @@map("maintenance_room")
}

model MaintenanceAsset {
  id                 String   @id @default(cuid())
  householdId        String
  propertyId         String
  roomId             String?
  kind               MaintenanceAssetKind   @default(OTHER)
  /// Clave del catálogo cerrado de categorías (boiler, airConditioner, waterSoftener…). Desconocida → "other".
  categoryKey        String   @default("other")
  name               String                      // 1..120
  brand              String?
  model              String?
  serialNumber       String?
  purchaseDate       DateTime? @db.Date
  purchasePriceCents Int?
  /// Tienda o instalador como texto libre; si es un proveedor de la agenda, además purchaseProviderId.
  purchasedFrom      String?
  purchaseProviderId String?
  installedOn        DateTime? @db.Date
  expectedLifeYears  Int?
  manualUrl          String?                     // solo http(s)
  /// Pares clave-valor libres: [{ "label": "Tamaño de filtro", "value": "60×20" }]. Máx. 30.
  specs              Json     @default("[]")
  status             MaintenanceAssetStatus @default(IN_USE)
  retiredOn          DateTime? @db.Date
  retiredReason      String?
  /// Elemento al que sustituye (RF-MAN-11).
  replacesAssetId    String?  @unique
  notes              String?
  createdByMemberId  String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)

  household        Household            @relation(fields: [householdId], references: [id], onDelete: Cascade)
  property         MaintenanceProperty  @relation(fields: [propertyId], references: [id], onDelete: Restrict)
  room             MaintenanceRoom?     @relation(fields: [roomId], references: [id], onDelete: SetNull)
  purchaseProvider MaintenanceProvider? @relation(fields: [purchaseProviderId], references: [id], onDelete: SetNull)
  replaces         MaintenanceAsset?    @relation("AssetReplacement", fields: [replacesAssetId], references: [id], onDelete: SetNull)
  replacedBy       MaintenanceAsset?    @relation("AssetReplacement")
  createdBy        Member?              @relation(fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, propertyId, status])
  @@index([householdId, categoryKey])
  @@index([roomId])
  @@index([purchaseProviderId])
  @@index([createdByMemberId])
  @@map("maintenance_asset")
}

model MaintenanceWarranty {
  id          String   @id @default(cuid())
  householdId String
  assetId     String
  kind        MaintenanceWarrantyKind @default(LEGAL)
  startDate   DateTime @db.Date
  endDate     DateTime @db.Date                  // CHECK endDate >= startDate
  providerId  String?                            // quién responde de la garantía
  reference   String?                            // n.º de póliza o de registro
  coverage    String?
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)

  household Household            @relation(fields: [householdId], references: [id], onDelete: Cascade)
  asset     MaintenanceAsset     @relation(fields: [assetId], references: [id], onDelete: Cascade)
  provider  MaintenanceProvider? @relation(fields: [providerId], references: [id], onDelete: SetNull)

  @@index([householdId, endDate])
  @@index([assetId])
  @@index([providerId])
  @@map("maintenance_warranty")
}
```

Catálogos cerrados en código (`packages/modules/maintenance/src/domain/catalogs.ts`, compartido por servidor, web y aplicación), traducidos con `maintenance.assetCategory.<key>`, `maintenance.roomKind.<key>` y `maintenance.trade.<key>`:

- **Categorías de elemento**: `boiler`, `waterHeater`, `airConditioner`, `heatPump`, `radiator`, `fireplace`, `waterSoftener`, `osmosis`, `washingMachine`, `dryer`, `dishwasher`, `fridge`, `freezer`, `oven`, `hob`, `extractorHood`, `microwave`, `smallAppliance`, `tv`, `router`, `alarm`, `smokeDetector`, `electricalPanel`, `plumbing`, `solarPanels`, `evCharger`, `septicTank`, `pool`, `irrigation`, `gutter`, `roof`, `window`, `blind`, `garageDoor`, `furniture`, `mattress`, `other`. Cada una declara su `kind` por defecto y su icono lucide.
- **Tipos de estancia**: `kitchen`, `livingRoom`, `bedroom`, `bathroom`, `hallway`, `office`, `laundry`, `garage`, `storage`, `terrace`, `garden`, `exterior`, `other`.
- **Oficios**: `plumbing`, `electricity`, `hvac`, `gas`, `applianceRepair`, `locksmith`, `carpentry`, `painting`, `masonry`, `roofing`, `gardening`, `cleaning`, `pestControl`, `chimney`, `telecom`, `insurer`, `utilityCompany`, `propertyManager`, `retailer`, `other`.

Son cadenas y no enumerados de base de datos para poder ampliar el catálogo sin migración. Una clave desconocida se pinta como `other`. Como una aplicación de la tienda puede ser más antigua que el servidor y no conocer una clave añadida después, la API devuelve junto a cada clave su nombre ya traducido (`categoryName`, `roomKindName`, `tradeNames`), que el cliente usa cuando no tiene la clave (`04-convenciones.md`, apartado 6).

### 4.4 Tareas

```prisma
model MaintenanceTask {
  id                 String   @id @default(cuid())
  householdId        String
  propertyId         String
  assetId            String?
  roomId             String?
  /// Clave de la plantilla de origen; solo informativa (la tarea es una copia independiente).
  templateKey        String?
  title              String                      // 1..120
  description        String?
  /// Pasos: [{ "id": "s1", "text": "Cerrar la llave de paso" }]. Máx. 30.
  checklist          Json     @default("[]")
  /// Periodicidad: las tres columnas a la vez o ninguna (CHECK). Sin ellas la tarea es puntual.
  recurrenceUnit     MaintenanceRecurrenceUnit?
  recurrenceEvery    Int?                        // CHECK >= 1
  recurrenceAnchor   MaintenanceRecurrenceAnchor?
  /// Fecha prevista de la ocurrencia actual. Null si PAUSED o DONE.
  nextDueDate        DateTime? @db.Date
  /// Fecha teórica de la serie con anclaje DUE (no cambia al posponer).
  anchorDate         DateTime? @db.Date
  lastCompletedOn    DateTime? @db.Date
  /// Número de la ocurrencia actual; forma parte de la clave del recordatorio. Sube al completar o saltar.
  occurrenceSeq      Int      @default(0)
  /// Antelaciones en minutos; vacío = las del ajuste del módulo.
  leadTimes          Int[]
  assigneeMode       MaintenanceAssigneeMode @default(ANYONE)
  /// Miembro de turno en modo ROTATION.
  currentAssigneeMemberId String?
  priority           MaintenancePriority @default(NORMAL)
  estimatedMinutes   Int?
  requiresProfessional Boolean @default(false)
  defaultProviderId  String?
  status             MaintenanceTaskStatus @default(ACTIVE)
  createdByMemberId  String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)

  household       Household            @relation(fields: [householdId], references: [id], onDelete: Cascade)
  property        MaintenanceProperty  @relation(fields: [propertyId], references: [id], onDelete: Restrict)
  asset           MaintenanceAsset?    @relation(fields: [assetId], references: [id], onDelete: Cascade)
  room            MaintenanceRoom?     @relation(fields: [roomId], references: [id], onDelete: SetNull)
  defaultProvider MaintenanceProvider? @relation(fields: [defaultProviderId], references: [id], onDelete: SetNull)
  currentAssignee Member?              @relation("TaskCurrentAssignee", fields: [currentAssigneeMemberId], references: [id], onDelete: SetNull)
  createdBy       Member?              @relation("TaskCreatedBy", fields: [createdByMemberId], references: [id], onDelete: SetNull)
  assignees       MaintenanceTaskAssignee[]

  @@index([householdId, status, nextDueDate])
  @@index([householdId, propertyId, status])
  @@index([assetId])
  @@index([roomId])
  @@index([defaultProviderId])
  @@index([currentAssigneeMemberId])
  @@index([createdByMemberId])
  @@map("maintenance_task")
}

model MaintenanceTaskAssignee {
  id          String   @id @default(cuid())
  householdId String
  taskId      String
  memberId    String
  position    Int      @default(0)               // orden de la rotación
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)

  household Household       @relation(fields: [householdId], references: [id], onDelete: Cascade)
  task      MaintenanceTask @relation(fields: [taskId], references: [id], onDelete: Cascade)
  member    Member          @relation(fields: [memberId], references: [id], onDelete: Cascade)

  @@unique([taskId, memberId])
  @@index([householdId, memberId])
  @@index([memberId])
  @@map("maintenance_task_assignee")
}
```

Nota sobre `MaintenanceTaskAssignee.member`: es una asignación, y la convención general para asignaciones es `SetNull`; aquí la fila no tiene sentido sin miembro, por lo que se usa `Cascade` sobre la fila de unión. En la práctica los miembros con historial no se borran (pasan a `LEFT` o `REMOVED`) y la limpieza la hace el manejador de `core.member.left` (RF-MAN-31).

### 4.5 Plantillas

```prisma
/// Catálogo: excepción permitida a householdId NOT NULL (02-arquitectura-modular.md, apartado 5).
model MaintenanceTaskTemplate {
  id                 String   @id @default(cuid())
  /// Null + isSystem = true para las de sistema.
  householdId        String?
  isSystem           Boolean  @default(false)
  /// Clave estable. Sistema: única global (índice parcial). Hogar: única por hogar (índice parcial).
  key                String
  /// Solo en plantillas del hogar; las de sistema se traducen con maintenance.systemTemplate.<key>.*
  title              String?
  description        String?
  checklist          Json     @default("[]")     // en sistema: [{ "id": "s1" }] y el texto sale de i18n
  /// Categorías de elemento a las que se sugiere (RF-MAN-24). Vacío = tarea de vivienda.
  assetCategoryKeys  String[]
  recurrenceUnit     MaintenanceRecurrenceUnit?
  recurrenceEvery    Int?
  recurrenceAnchor   MaintenanceRecurrenceAnchor?
  /// Mes sugerido para la primera fecha (1..12), p. ej. 10 para canalones.
  suggestedMonth     Int?
  estimatedMinutes   Int?
  requiresProfessional Boolean @default(false)
  icon               String?                     // nombre lucide
  sortOrder          Int      @default(0)
  createdByMemberId  String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)

  household Household? @relation(fields: [householdId], references: [id], onDelete: Cascade)
  createdBy Member?    @relation(fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, sortOrder])
  @@index([createdByMemberId])
  @@map("maintenance_task_template")
}
```

Como `ctx.db` filtra por `householdId`, la lectura del catálogo de sistema se hace con una función específica del repositorio (`listSystemTemplates()`), que es la única consulta del módulo sin filtro de hogar y solo lee filas con `isSystem = true`. Queda cubierta por el test de aislamiento.

Plantillas de sistema que siembra `apps/server/src/modules/maintenance/seed.ts` (periodicidades **orientativas**; la interfaz lo indica):

| Clave | Tarea | Periodicidad | Anclaje | Categorías | Profesional | Mes sugerido |
|---|---|---|---|---|---|---|
| `boilerService` | Revisión de caldera | 1 año | DUE | `boiler` | sí | 9 |
| `gasInspection` | Inspección periódica de la instalación de gas | 5 años | DUE | `boiler`, `hob` | sí | — |
| `radiatorBleed` | Purgar radiadores | 1 año | DUE | `radiator`, `boiler` | no | 10 |
| `acFilterClean` | Limpiar filtros del aire acondicionado | 3 meses | COMPLETION | `airConditioner`, `heatPump` | no | — |
| `acService` | Revisión del aire acondicionado | 1 año | DUE | `airConditioner`, `heatPump` | sí | 5 |
| `softenerSalt` | Reponer sal del descalcificador | 1 mes | COMPLETION | `waterSoftener` | no | — |
| `softenerService` | Revisión del descalcificador | 1 año | DUE | `waterSoftener` | sí | — |
| `osmosisFilters` | Cambiar filtros de ósmosis | 6 meses | COMPLETION | `osmosis` | no | — |
| `waterHeaterService` | Vaciar y revisar el termo (ánodo) | 1 año | DUE | `waterHeater` | no | — |
| `gutterCleaning` | Limpiar canalones | 1 año | DUE | `gutter`, `roof` | no | 10 |
| `roofInspection` | Revisar tejado e impermeabilización | 1 año | DUE | `roof` | no | 9 |
| `chimneySweep` | Deshollinar la chimenea | 1 año | DUE | `fireplace` | sí | 9 |
| `smokeDetectorTest` | Probar detectores de humo y cambiar pilas | 6 meses | DUE | `smokeDetector` | no | — |
| `rcdTest` | Probar el diferencial del cuadro eléctrico | 6 meses | DUE | `electricalPanel` | no | — |
| `extractorFilter` | Limpiar filtros de la campana | 3 meses | COMPLETION | `extractorHood` | no | — |
| `dishwasherFilter` | Limpiar filtro del lavavajillas | 1 mes | COMPLETION | `dishwasher` | no | — |
| `washingMachineClean` | Limpiar lavadora (goma, filtro y cajetín) | 3 meses | COMPLETION | `washingMachine` | no | — |
| `dryerLintDuct` | Limpiar conducto y condensador de la secadora | 6 meses | COMPLETION | `dryer` | no | — |
| `fridgeCoils` | Limpiar rejilla trasera y desagüe del frigorífico | 1 año | COMPLETION | `fridge`, `freezer` | no | — |
| `drainCleaning` | Limpiar sifones y desagües | 6 meses | COMPLETION | `plumbing` | no | — |
| `sealantCheck` | Revisar siliconas y juntas de baño y cocina | 1 año | DUE | — | no | — |
| `septicTankEmpty` | Vaciar la fosa séptica | 2 años | DUE | `septicTank` | sí | — |
| `solarPanelClean` | Limpiar placas solares | 1 año | DUE | `solarPanels` | no | 4 |
| `irrigationCheck` | Revisar el riego antes del verano | 1 año | DUE | `irrigation` | no | 4 |
| `poolWinterize` | Invernar la piscina | 1 año | DUE | `pool` | no | 10 |
| `pestControl` | Tratamiento preventivo de plagas | 1 año | DUE | — | sí | — |
| `mattressRotate` | Girar el colchón | 6 meses | COMPLETION | `mattress` | no | — |
| `seasonOpen` | Abrir la vivienda de temporada (agua, luz, ventilar) | 1 año | DUE | — | no | 6 |
| `seasonClose` | Cerrar la vivienda de temporada | 1 año | DUE | — | no | 9 |

Los textos de las plantillas de sistema se traducen por clave en los clientes; por la misma razón que los catálogos, la API devuelve además `title`, `description` y el texto de cada paso ya traducidos al idioma del usuario.

### 4.6 Incidencias, intervenciones y proveedores

```prisma
model MaintenanceIssue {
  id                 String   @id @default(cuid())
  householdId        String
  propertyId         String
  assetId            String?
  roomId             String?
  title              String                      // 1..120
  description        String?
  severity           MaintenanceIssueSeverity @default(NORMAL)
  status             MaintenanceIssueStatus   @default(OPEN)
  /// Motivo de la espera cuando status = WAITING (texto libre: "recambio pedido").
  waitingFor         String?
  reportedByMemberId String?
  assignedToMemberId String?
  providerId         String?
  /// Cita con el profesional (instante). Genera un recordatorio dueAt.
  appointmentAt      DateTime? @db.Timestamptz(3)
  isUnderWarranty    Boolean  @default(false)
  estimatedCostCents Int?                        // CHECK >= 0
  resolvedOn         DateTime? @db.Date
  resolution         String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)

  household  Household            @relation(fields: [householdId], references: [id], onDelete: Cascade)
  property   MaintenanceProperty  @relation(fields: [propertyId], references: [id], onDelete: Restrict)
  asset      MaintenanceAsset?    @relation(fields: [assetId], references: [id], onDelete: SetNull)
  room       MaintenanceRoom?     @relation(fields: [roomId], references: [id], onDelete: SetNull)
  provider   MaintenanceProvider? @relation(fields: [providerId], references: [id], onDelete: SetNull)
  reportedBy Member?              @relation("IssueReportedBy", fields: [reportedByMemberId], references: [id], onDelete: SetNull)
  assignedTo Member?              @relation("IssueAssignedTo", fields: [assignedToMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, status, severity])
  @@index([householdId, propertyId, status])
  @@index([assetId])
  @@index([roomId])
  @@index([providerId])
  @@index([reportedByMemberId])
  @@index([assignedToMemberId])
  @@map("maintenance_issue")
}

model MaintenanceIssueComment {
  id             String   @id @default(cuid())
  householdId    String
  issueId        String
  authorMemberId String?
  body           String                          // 1..2000
  createdAt      DateTime @default(now()) @db.Timestamptz(3)
  updatedAt      DateTime @updatedAt @db.Timestamptz(3)

  household Household        @relation(fields: [householdId], references: [id], onDelete: Cascade)
  issue     MaintenanceIssue @relation(fields: [issueId], references: [id], onDelete: Cascade)
  author    Member?          @relation(fields: [authorMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, issueId, createdAt])
  @@index([issueId])
  @@index([authorMemberId])
  @@map("maintenance_issue_comment")
}

model MaintenanceIntervention {
  id                  String   @id @default(cuid())
  householdId         String
  propertyId          String
  assetId             String?
  taskId              String?
  issueId             String?
  kind                MaintenanceInterventionKind
  title               String                     // 1..120
  performedOn         DateTime @db.Date
  performedByMemberId String?
  providerId          String?
  notes               String?
  /// Pasos marcados al completar: ["s1", "s3"].
  checklistDone       Json     @default("[]")
  durationMinutes     Int?
  /// Copia de trabajo del importe de core_cost para informes; la fuente de verdad es el núcleo.
  costCents           Int?                       // CHECK >= 0
  /// Ocurrencia de la tarea que originó la intervención. Único con taskId: garantiza idempotencia.
  taskOccurrenceSeq   Int?
  createdByMemberId   String?
  createdAt           DateTime @default(now()) @db.Timestamptz(3)
  updatedAt           DateTime @updatedAt @db.Timestamptz(3)

  household   Household            @relation(fields: [householdId], references: [id], onDelete: Cascade)
  property    MaintenanceProperty  @relation(fields: [propertyId], references: [id], onDelete: Restrict)
  asset       MaintenanceAsset?    @relation(fields: [assetId], references: [id], onDelete: Restrict)
  task        MaintenanceTask?     @relation(fields: [taskId], references: [id], onDelete: SetNull)
  issue       MaintenanceIssue?    @relation(fields: [issueId], references: [id], onDelete: SetNull)
  provider    MaintenanceProvider? @relation(fields: [providerId], references: [id], onDelete: SetNull)
  performedBy Member?              @relation("InterventionPerformedBy", fields: [performedByMemberId], references: [id], onDelete: SetNull)
  createdBy   Member?              @relation("InterventionCreatedBy", fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@unique([taskId, taskOccurrenceSeq])
  @@index([householdId, propertyId, performedOn])
  @@index([householdId, assetId, performedOn])
  @@index([householdId, providerId, performedOn])
  @@index([issueId])
  @@index([performedByMemberId])
  @@index([createdByMemberId])
  @@map("maintenance_intervention")
}

model MaintenanceProvider {
  id                String   @id @default(cuid())
  householdId       String
  name              String                       // 1..120
  /// Claves del catálogo de oficios.
  trades            String[]
  contactName       String?
  phone             String?
  phoneAlt          String?
  email             String?
  website           String?
  address           String?
  taxId             String?
  notes             String?
  rating            Int?                         // CHECK 1..5
  isFavorite        Boolean  @default(false)
  archivedAt        DateTime? @db.Timestamptz(3)
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  household Household @relation(fields: [householdId], references: [id], onDelete: Cascade)
  createdBy Member?   @relation(fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, archivedAt, name])
  @@index([createdByMemberId])
  @@map("maintenance_provider")
}
```

Transiciones de estado de una incidencia:

| Desde ↓ / a → | `OPEN` | `IN_PROGRESS` | `WAITING` | `RESOLVED` | `DISCARDED` |
|---|---|---|---|---|---|
| `OPEN` | — | sí | sí | sí | sí |
| `IN_PROGRESS` | sí | — | sí | sí | sí |
| `WAITING` | sí | sí | — | sí | sí |
| `RESOLVED` | sí (reabrir) | no | no | — | no |
| `DISCARDED` | sí (reabrir) | no | no | no | — |

`RESOLVED` exige `resolvedOn`. Reabrir limpia `resolvedOn` y `resolution` no (se conserva como contexto).

### 4.7 Contratos y recibos

```prisma
model MaintenanceContract {
  id                String   @id @default(cuid())
  householdId       String
  propertyId        String
  kind              MaintenanceContractKind
  name              String                       // 1..120, p. ej. "Luz · Piso"
  providerId        String?
  contractNumber    String?
  holderMemberId    String?
  holderName        String?                      // titular que no es miembro del hogar
  startDate         DateTime? @db.Date
  /// Próxima renovación o vencimiento.
  renewalDate       DateTime? @db.Date
  autoRenews        Boolean  @default(true)
  /// Meses que se suman al renovar (12 por defecto).
  termMonths        Int      @default(12)
  /// Días de preaviso para cancelar antes de la renovación.
  noticeDays        Int      @default(0)         // CHECK >= 0
  /// Fin de permanencia, si la hay.
  commitmentEndDate DateTime? @db.Date
  billingPeriod     MaintenanceBillingPeriod?
  /// Importe orientativo por periodo de cobro.
  amountCents       Int?                         // CHECK >= 0
  /// Elemento cubierto (contratos de mantenimiento).
  coveredAssetId    String?
  /// Campos por tipo, validados con zod: { cups, contractedPowerKw, tariff, insuredBuildingCents, insuredContentsCents, assistancePhone, ... }
  details           Json     @default("{}")
  status            MaintenanceContractStatus @default(ACTIVE)
  endedOn           DateTime? @db.Date
  notes             String?
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  household    Household            @relation(fields: [householdId], references: [id], onDelete: Cascade)
  property     MaintenanceProperty  @relation(fields: [propertyId], references: [id], onDelete: Restrict)
  provider     MaintenanceProvider? @relation(fields: [providerId], references: [id], onDelete: SetNull)
  coveredAsset MaintenanceAsset?    @relation(fields: [coveredAssetId], references: [id], onDelete: SetNull)
  holder       Member?              @relation("ContractHolder", fields: [holderMemberId], references: [id], onDelete: SetNull)
  createdBy    Member?              @relation("ContractCreatedBy", fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, status, renewalDate])
  @@index([householdId, propertyId, kind])
  @@index([providerId])
  @@index([coveredAssetId])
  @@index([holderMemberId])
  @@index([createdByMemberId])
  @@map("maintenance_contract")
}

model MaintenanceContractBill {
  id                String   @id @default(cuid())
  householdId       String
  contractId        String
  periodStart       DateTime? @db.Date
  periodEnd         DateTime? @db.Date           // CHECK periodEnd >= periodStart
  issuedOn          DateTime @db.Date
  /// Copia de trabajo del importe de core_cost.
  amountCents       Int                          // CHECK >= 0
  /// Consumo en milésimas de unidad para evitar decimales (12,345 kWh → 12345).
  consumptionMilli  Int?
  consumptionUnit   String?                      // "kWh" | "m3"
  notes             String?
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)

  household Household           @relation(fields: [householdId], references: [id], onDelete: Cascade)
  contract  MaintenanceContract @relation(fields: [contractId], references: [id], onDelete: Cascade)
  createdBy Member?             @relation(fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, contractId, issuedOn])
  @@index([contractId])
  @@index([createdByMemberId])
  @@map("maintenance_contract_bill")
}
```

Ajustes del módulo por hogar (`core_household_module.settings`, esquema zod `maintenanceSettingsSchema`):

| Clave | Tipo | Por defecto | Uso |
|---|---|---|---|
| `taskLeadTimes` | `number[]` (minutos) | `[10080, 1440]` | Antelación de avisos de tareas (7 días y 1 día) |
| `warrantyLeadTimes` | `number[]` | `[43200]` | Aviso de fin de garantía (30 días) |
| `contractLeadTimes` | `number[]` | `[43200, 10080]` | Avisos sobre la fecha límite de preaviso (30 y 7 días) |
| `legalWarrantyMonths` | `number` | `36` | Duración propuesta de la garantía legal |
| `warrantySoonDays` | `number` | `30` | Umbral de «vence pronto» |

### 4.8 SQL manual en las migraciones

Va en la migración (`apps/server/migrations/maintenance/`), junto a la tabla a la que afecta y con comentario en español:

```sql
-- Una sola vivienda por defecto entre las no archivadas de cada hogar.
CREATE UNIQUE INDEX maintenance_property_default_uq
  ON maintenance_property ("householdId") WHERE "isDefault" AND "archivedAt" IS NULL;

-- Nombre de estancia único por vivienda sin distinguir mayúsculas.
CREATE UNIQUE INDEX maintenance_room_name_uq ON maintenance_room ("propertyId", lower(name));

-- Claves de plantilla: únicas entre las de sistema y, aparte, dentro de cada hogar.
CREATE UNIQUE INDEX maintenance_task_template_system_key_uq
  ON maintenance_task_template (key) WHERE "householdId" IS NULL;
CREATE UNIQUE INDEX maintenance_task_template_household_key_uq
  ON maintenance_task_template ("householdId", key) WHERE "householdId" IS NOT NULL;
ALTER TABLE maintenance_task_template ADD CONSTRAINT maintenance_task_template_scope_ck
  CHECK (("isSystem" AND "householdId" IS NULL) OR (NOT "isSystem" AND "householdId" IS NOT NULL));

-- Periodicidad: las tres columnas a la vez o ninguna.
ALTER TABLE maintenance_task ADD CONSTRAINT maintenance_task_recurrence_ck CHECK (
  ("recurrenceUnit" IS NULL AND "recurrenceEvery" IS NULL AND "recurrenceAnchor" IS NULL)
  OR ("recurrenceUnit" IS NOT NULL AND "recurrenceEvery" >= 1 AND "recurrenceAnchor" IS NOT NULL));

ALTER TABLE maintenance_warranty ADD CONSTRAINT maintenance_warranty_dates_ck CHECK ("endDate" >= "startDate");
ALTER TABLE maintenance_provider ADD CONSTRAINT maintenance_provider_rating_ck CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);
ALTER TABLE maintenance_issue    ADD CONSTRAINT maintenance_issue_resolved_ck CHECK (status <> 'RESOLVED' OR "resolvedOn" IS NOT NULL);
-- Importes no negativos: purchasePriceCents, estimatedCostCents, costCents, amountCents (una CHECK por columna).
```

### 4.9 Relación con el núcleo

| Dato del núcleo | Uso en el módulo |
|---|---|
| `core_household` | Clave ajena `householdId` en todas las tablas (`Cascade`) |
| `core_member` | Autoría, asignados, responsable, titular, quién hizo la intervención (`SetNull`) |
| `core_attachment_link` | Fotos, facturas, manuales y pólizas mediante `EntityRef` (sin clave ajena) |
| `core_reminder` | Avisos de tareas, garantías, contratos y citas mediante `EntityRef` y `dedupeKey` |
| `core_cost` | Coste de intervenciones y recibos; `source` = la intervención o el recibo |
| `core_activity` | Historial de cambios, automático a partir de los eventos con `audit: true` |
| `core_household_module.settings` | Ajustes del apartado 4.7 |

### 4.10 Migración desde killbill

No aplica: killbill no tiene datos de este dominio. El importador `import-killbill` no toca tablas `maintenance_*`. Tras migrar, el hogar `HOME` resultante tendrá el módulo activo y vacío, con su vivienda por defecto.

---

## 5. API

La API es **el contrato** que consumen por igual la web y la aplicación (`05-clientes-y-api.md`, apartado 2). No hay manejadores de ruta sueltos ni ninguna vía de datos distinta de la API: **toda lectura y toda escritura**, también las de la web, pasan por la API REST con los *hooks* compartidos (apartado 5.5). Los servicios devuelven exactamente el tipo de salida del contrato.

- **Definición**: `maintenanceContract` en `packages/modules/maintenance/src/contract/index.ts`, con oRPC en modo *contract-first* y los esquemas zod de `domain/types.ts` del mismo paquete. `packages/api` lo compone en `contract.maintenance`.
- **Implementación**: `apps/server/src/modules/maintenance/api/router.ts`, con manejadores de una línea que llaman al servicio. `@/core/http` aplica la cadena común (actor por cookie, credencial de dispositivo o clave de API; versión de cliente; hogar; módulo activo; permiso; límite de peticiones; idempotencia; errores). Desaparece `defineRoute`.
- **Metadatos** de cada procedimiento: `module: "maintenance"`, `permission` (columna de la tabla), `since: 1` en todas las rutas de esta especificación y `offline` ausente: **ningún procedimiento del módulo es `offline: true` en v1** (apartado 6.4).
- **Entrada**: un solo objeto zod con parámetros de ruta, de consulta y cuerpo; todas incluyen `householdId`.
- **Salida**: el recurso **directamente**, sin envoltorio; las colecciones, `{ "items": [...], "nextCursor": "..." | null }` (`pageOf(schema)`); las acciones sin resultado, 204. Los enumerados de salida (`status`, `severity`, `kind`, `priority`…) se declaran con `openEnum([...])` y todo `switch` de los clientes sobre ellos tiene rama por defecto.
- Los importes viajan como enteros en céntimos, las fechas civiles como `"YYYY-MM-DD"` y los instantes en ISO 8601 UTC. Las creaciones aceptan la cabecera `Idempotency-Key`.
- **Evolución**: dentro de `/api/v1` solo cambios aditivos; cada ruta o campo añadido después lleva su `since`, sube `API_REVISION` y pasa `pnpm api:check`. La aplicación comprueba con `useServerSupports(...)` antes de usar algo posterior a la revisión 1 del módulo.

Las rutas cuelgan de `/api/v1/households/{householdId}/maintenance`. El nombre de procedimiento es `contract.maintenance.<recurso>.<acción>` (también `operationId` de OpenAPI y clave de consulta de TanStack Query).

### 5.1 Rutas

| Procedimiento (`contract.maintenance.`…) | Método y ruta (relativa a `.../maintenance`) | Permiso | Entrada | Salida |
|---|---|---|---|---|
| `overview.get` | `GET /overview?propertyId=` | `maintenance.task.read` | — | Resumen de la pantalla de inicio (bloques a los que el miembro tiene permiso), con el recuento de incidencias abiertas por gravedad |
| `properties.list` | `GET /properties` | `maintenance.property.read` | `includeArchived?` | Viviendas con recuentos |
| `properties.create` | `POST /properties` | `maintenance.property.create` | `createPropertySchema` | Vivienda |
| `properties.get` | `GET /properties/{propertyId}` | `maintenance.property.read` | — | Vivienda con estancias |
| `properties.update` | `PATCH /properties/{propertyId}` | `maintenance.property.update` | `updatePropertySchema` | Vivienda |
| `properties.archive` · `properties.unarchive` · `properties.setDefault` | `POST /properties/{propertyId}/archive` · `/unarchive` · `/set-default` | `maintenance.property.update` | `{ newDefaultPropertyId? }` | Vivienda |
| `properties.remove` | `DELETE /properties/{propertyId}` | `maintenance.property.delete` | — | 204 o 409 `PROPERTY_NOT_EMPTY` |
| `rooms.create` | `POST /properties/{propertyId}/rooms` | `maintenance.property.update` | `createRoomSchema` | Estancia |
| `rooms.update` · `rooms.remove` | `PATCH` · `DELETE /rooms/{roomId}` | `maintenance.property.update` | `updateRoomSchema` | Estancia / 204 |
| `rooms.reorder` | `PUT /properties/{propertyId}/rooms/order` | `maintenance.property.update` | `{ roomIds: string[] }` | 204 |
| `assets.list` | `GET /assets` | `maintenance.asset.read` | `propertyId?`, `roomId?`, `categoryKey?`, `status?`, `q?`, `cursor`, `limit` | Elementos con estado de garantía y próxima tarea |
| `assets.create` | `POST /assets` | `maintenance.asset.create` | `createAssetSchema` (admite `attachmentIds` y `templateKeys` con primera fecha) | Elemento |
| `assets.get` | `GET /assets/{assetId}` | `maintenance.asset.read` | — | Elemento con garantías, tareas, total de costes |
| `assets.update` | `PATCH /assets/{assetId}` | `maintenance.asset.update` | `updateAssetSchema` | Elemento |
| `assets.retire` | `POST /assets/{assetId}/retire` | `maintenance.asset.update` | `{ retiredOn, reason? }` | Elemento |
| `assets.replace` | `POST /assets/{assetId}/replace` | `maintenance.asset.create` | `{ retiredOn, reason?, newAsset: createAssetSchema, copyTasks: boolean }` | Elemento nuevo |
| `assets.duplicate` | `POST /assets/{assetId}/duplicate` | `maintenance.asset.create` | — | Elemento |
| `assets.remove` | `DELETE /assets/{assetId}` | `maintenance.asset.delete` | — | 204 o 409 `ASSET_HAS_HISTORY` |
| `assets.history` | `GET /assets/{assetId}/history` | `maintenance.asset.read` | `cursor`, `limit` | Intervenciones e incidencias en orden inverso, con costes |
| `warranties.create` | `POST /assets/{assetId}/warranties` | `maintenance.asset.update` | `createWarrantySchema` | Garantía |
| `warranties.get` | `GET /warranties/{warrantyId}` | `maintenance.asset.read` | — | Garantía con su `assetId` (la usa la ruta de redirección del apartado 8.1) |
| `warranties.update` · `warranties.remove` | `PATCH` · `DELETE /warranties/{warrantyId}` | `maintenance.asset.update` | `updateWarrantySchema` | Garantía / 204 |
| `tasks.list` | `GET /tasks` | `maintenance.task.read` | `propertyId?`, `assetId?`, `roomId?`, `assigneeMemberId?` (`me`), `status?`, `dueBefore?`, `cursor`, `limit` | Tareas |
| `tasks.create` | `POST /tasks` | `maintenance.task.create` | `createTaskSchema` (admite `templateKey`) | Tarea |
| `tasks.get` | `GET /tasks/{taskId}` | `maintenance.task.read` | — | Tarea con asignados y últimas intervenciones |
| `tasks.update` | `PATCH /tasks/{taskId}` | `maintenance.task.update` | `updateTaskSchema` | Tarea |
| `tasks.complete` | `POST /tasks/{taskId}/complete` | `maintenance.task.complete` | `completeTaskSchema`: `{ occurrenceSeq, performedOn?, performedByMemberId?, providerId?, notes?, checklistDone?, attachmentIds?, cost? }` | `{ intervention, task }` |
| `tasks.skip` | `POST /tasks/{taskId}/skip` | `maintenance.task.complete` | `{ occurrenceSeq, reason? }` | Tarea |
| `tasks.reschedule` | `POST /tasks/{taskId}/reschedule` | `maintenance.task.update` | `{ dueDate }` | Tarea |
| `tasks.pause` · `tasks.resume` | `POST /tasks/{taskId}/pause` · `/resume` | `maintenance.task.update` | `{ dueDate }` (solo `resume`) | Tarea |
| `tasks.remove` | `DELETE /tasks/{taskId}` | `maintenance.task.delete` | — | 204 |
| `templates.list` | `GET /templates` | `maintenance.task.read` | `assetCategoryKey?` | Plantillas de sistema y del hogar |
| `templates.create` | `POST /templates` | `maintenance.template.manage` | `createTemplateSchema` o `{ fromTaskId }` | Plantilla |
| `templates.update` · `templates.remove` | `PATCH` · `DELETE /templates/{templateId}` | `maintenance.template.manage` | `updateTemplateSchema` | Plantilla / 204 (403 si es de sistema) |
| `issues.list` | `GET /issues` | `maintenance.issue.read` | `propertyId?`, `assetId?`, `status?`, `severity?`, `assignedToMemberId?`, `cursor`, `limit` | Incidencias |
| `issues.create` | `POST /issues` | `maintenance.issue.create` | `createIssueSchema` (admite `attachmentIds`) | Incidencia |
| `issues.get` | `GET /issues/{issueId}` | `maintenance.issue.read` | — | Incidencia con comentarios e intervenciones |
| `issues.update` | `PATCH /issues/{issueId}` | `maintenance.issue.update` o `maintenance.issue.updateOwn` (el contrato declara `updateOwn`, el menos exigente; el servicio decide con `canOnResource`) | `updateIssueSchema` | Incidencia |
| `issues.setStatus` | `POST /issues/{issueId}/status` | `maintenance.issue.update` | `{ status, waitingFor? }` | Incidencia o 409 `INVALID_ISSUE_TRANSITION` |
| `issues.resolve` | `POST /issues/{issueId}/resolve` | `maintenance.issue.update` | `{ resolvedOn, resolution?, intervention?: createInterventionSchema }` | `{ issue, intervention? }` |
| `issues.addComment` | `POST /issues/{issueId}/comments` | `maintenance.issue.create` | `{ body }` | Comentario |
| `issues.remove` | `DELETE /issues/{issueId}` | `maintenance.issue.delete` | — | 204 |
| `interventions.list` | `GET /interventions` | `maintenance.intervention.read` | `propertyId?`, `assetId?`, `providerId?`, `kind?`, `from?`, `to?`, `cursor`, `limit` | Intervenciones |
| `interventions.create` | `POST /interventions` | `maintenance.intervention.create` | `createInterventionSchema` (admite `cost` y `attachmentIds`) | Intervención |
| `interventions.get` | `GET /interventions/{interventionId}` | `maintenance.intervention.read` | — | Intervención (destino del enlace de la entidad, apartado 8.1) |
| `interventions.update` | `PATCH /interventions/{interventionId}` | `maintenance.intervention.update` | `updateInterventionSchema` | Intervención |
| `interventions.remove` | `DELETE /interventions/{interventionId}` | `maintenance.intervention.delete` | `deleteExpense?` | 204 |
| `providers.list` | `GET /providers` | `maintenance.provider.read` | `trade?`, `q?`, `includeArchived?`, `cursor`, `limit` | Proveedores |
| `providers.create` | `POST /providers` | `maintenance.provider.create` | `createProviderSchema` | Proveedor |
| `providers.get` | `GET /providers/{providerId}` | `maintenance.provider.read` | — | Proveedor con historial y total |
| `providers.update` | `PATCH /providers/{providerId}` | `maintenance.provider.update` | `updateProviderSchema` (incluye archivar) | Proveedor |
| `providers.remove` | `DELETE /providers/{providerId}` | `maintenance.provider.delete` | — | 204 (las referencias quedan a `NULL`) |
| `contracts.list` | `GET /contracts` | `maintenance.contract.read` | `propertyId?`, `kind?`, `status?`, `cursor`, `limit` | Contratos ordenados por `renewalDate` |
| `contracts.create` | `POST /contracts` | `maintenance.contract.create` | `createContractSchema` | Contrato |
| `contracts.get` | `GET /contracts/{contractId}` | `maintenance.contract.read` | — | Contrato con recibos recientes y coste anual |
| `contracts.update` | `PATCH /contracts/{contractId}` | `maintenance.contract.update` | `updateContractSchema` | Contrato |
| `contracts.renew` | `POST /contracts/{contractId}/renew` | `maintenance.contract.update` | `{ newRenewalDate?, amountCents? }` | Contrato |
| `contracts.end` | `POST /contracts/{contractId}/end` | `maintenance.contract.update` | `{ endedOn }` | Contrato |
| `contracts.remove` | `DELETE /contracts/{contractId}` | `maintenance.contract.delete` | — | 204 |
| `bills.list` · `bills.create` | `GET` · `POST /contracts/{contractId}/bills` | `maintenance.contract.read` / `maintenance.contract.update` | `createBillSchema` (admite `cost` y `attachmentIds`) | Recibos / Recibo |
| `bills.get` | `GET /bills/{billId}` | `maintenance.contract.read` | — | Recibo con su `contractId` (la usa la ruta de redirección del apartado 8.1) |
| `bills.update` · `bills.remove` | `PATCH` · `DELETE /bills/{billId}` | `maintenance.contract.update` | `updateBillSchema` | Recibo / 204 |
| `reports.costs` | `GET /reports/costs` | `maintenance.intervention.read` | `propertyId?`, `groupBy=asset\|category\|year\|property`, `from?`, `to?`, `format=json\|csv` | Totales (`format=csv` devuelve `text/csv`; solo lo usa la web) |

El objeto `cost` de los cuerpos es `{ amountCents, date?, paidByMemberId?, createExpense? }`; el servicio lo pasa tal cual a `costs.recordCost`.

Los procedimientos nunca reciben ficheros: las fotos y documentos se suben antes por el punto de entrada único del núcleo (`POST /api/v1/households/{householdId}/attachments`) y aquí viajan solo sus `attachmentIds` (`05-clientes-y-api.md`, apartado 2.5).

Errores propios, en el formato de error de oRPC (`{ "defined": true, "code": "...", "status": 409, "message": "..." }`) y declarados con `.errors()` en cada procedimiento. El cliente traduce `errors.<CODE>`; si no conoce el código (aplicación más antigua que el servidor) muestra `message`, que el servidor devuelve ya en el idioma del usuario. Códigos: `PROPERTY_NOT_EMPTY`, `DEFAULT_PROPERTY_REQUIRED`, `ASSET_HAS_HISTORY`, `ASSET_RETIRED`, `TASK_NOT_ACTIVE`, `OCCURRENCE_ALREADY_CLOSED` (se devuelve 200 con la intervención existente cuando la repetición es idéntica; 409 solo si el contenido difiere), `INVALID_ISSUE_TRANSITION`, `SYSTEM_TEMPLATE_READ_ONLY`, `CONTRACT_ENDED`.

### 5.2 Servicios (firma en `apps/server/src/modules/maintenance/server/*.service.ts`)

Un servicio por agregado, con la firma `(ctx: HouseholdContext, input) => Promise<Resultado>` y `requirePermission` como primera línea de toda escritura. `Input` y `Resultado` son los tipos de `domain/types.ts` del paquete compartido (los mismos del contrato): un servicio **nunca devuelve filas de la base de datos**, de modo que la API, las páginas web y MCP ven el mismo modelo. Los servicios no saben si la llamada llegó desde la web, la aplicación o MCP.

| Fichero | Funciones públicas principales |
|---|---|
| `properties.service.ts` | `listProperties`, `getProperty`, `createProperty`, `updateProperty`, `archiveProperty`, `unarchiveProperty`, `setDefaultProperty`, `deleteProperty`, `createRoom`, `updateRoom`, `deleteRoom`, `reorderRooms`, `ensureDefaultProperty` |
| `assets.service.ts` | `listAssets`, `getAsset`, `createAsset`, `updateAsset`, `retireAsset`, `replaceAsset`, `duplicateAsset`, `deleteAsset`, `getAssetHistory`, `createWarranty`, `updateWarranty`, `deleteWarranty` |
| `tasks.service.ts` | `listTasks`, `getTask`, `createTask`, `updateTask`, `completeTask`, `skipTask`, `rescheduleTask`, `pauseTask`, `resumeTask`, `deleteTask`, `syncTaskReminder` |
| `templates.service.ts` | `listTemplates`, `createTemplate`, `updateTemplate`, `deleteTemplate`, `suggestTemplatesForCategory` |
| `issues.service.ts` | `listIssues`, `getIssue`, `createIssue`, `updateIssue`, `changeIssueStatus`, `resolveIssue`, `addIssueComment`, `deleteIssue` |
| `interventions.service.ts` | `listInterventions`, `createIntervention`, `updateIntervention`, `deleteIntervention` |
| `providers.service.ts` | `listProviders`, `getProvider`, `createProvider`, `updateProvider`, `deleteProvider` |
| `contracts.service.ts` | `listContracts`, `getContract`, `createContract`, `updateContract`, `renewContract`, `endContract`, `deleteContract`, `listBills`, `createBill`, `updateBill`, `deleteBill`, `syncContractReminder` |
| `overview.service.ts` | `getOverview`, `getCostReport` |

Lógica pura en `packages/modules/maintenance/src/domain/` (probada una sola vez, sin base de datos ni reloj real; la ejecutan igual el servidor, la web y la aplicación):

| Fichero | Contenido | Uso en los clientes (web y aplicación) |
|---|---|---|
| `types.ts` | Tipos y esquemas zod de entrada **y de salida** (los que usa el contrato) y de los payloads de eventos | Validación de formularios con los mismos esquemas |
| `catalogs.ts` | Categorías de elemento, tipos de estancia, oficios | Selectores, iconos y preselección de categoría al escribir |
| `schedule.ts` | `computeNextDueDate({ unit, every, anchor, anchorDate, dueDate, completedOn })`, `isOverdue(dueDate, today)` | Previsualización de las próximas fechas en el formulario de tarea; marca «vencida» |
| `rotation.ts` | `nextAssignee(assigneesOrdenados, actual)` | Previsualización de «siguiente turno» |
| `warranty.ts` | `warrantyStatus(garantías, today, soonDays)` → `NONE` \| `ACTIVE` \| `EXPIRING` \| `EXPIRED`; `proposeLegalWarranty(purchaseDate, months)` | Propuesta de garantía legal al indicar la fecha de compra |
| `contract.ts` | `noticeDeadline(renewalDate, noticeDays)`, `nextRenewalDate(renewalDate, termMonths)`, esquemas de `details` por tipo | Previsualización de la fecha límite de preaviso; campos por tipo de contrato |
| `issue-transitions.ts` | `canTransition(from, to)` | Qué acciones de estado se ofrecen |

La fecha de «hoy» entra siempre por parámetro (en los clientes, calculada en la zona horaria del hogar con `@fogarr/core/lib/dates`). El resultado que vale es siempre el del servidor: las previsualizaciones de los clientes son solo orientación.

### 5.3 Descriptor y manifiestos (resumen)

El antiguo manifiesto único se reparte en las tres partes de `02-arquitectura-modular.md` (apartado 3): **descriptor** compartido, **manifiesto de servidor** y, en los clientes, **manifiesto de la web** y **manifiesto de la aplicación**.

```ts
// packages/modules/maintenance/src/descriptor.ts (extracto) — lo importan servidor, web y aplicación
export const maintenanceDescriptor: ModuleDescriptor = {
  id: "maintenance",
  nameKey: "maintenance.module.name",
  descriptionKey: "maintenance.module.description",
  icon: "Wrench",
  version: 1,
  defaultEnabled: { HOME: true },
  allowedHouseholdTypes: ["HOME"],
  routes: { basePath: "/maintenance", apiBasePath: "/maintenance" },
  navigation: [
    { id: "maintenance.home",      labelKey: "maintenance.nav.home",      icon: "Wrench",        href: "/maintenance",           placement: "primary",   order: 50, permission: "maintenance.task.read" },
    { id: "maintenance.assets",    labelKey: "maintenance.nav.assets",    icon: "Package",       href: "/maintenance/assets",    placement: "secondary", order: 51, permission: "maintenance.asset.read" },
    { id: "maintenance.issues",    labelKey: "maintenance.nav.issues",    icon: "TriangleAlert", href: "/maintenance/issues",    placement: "secondary", order: 52, permission: "maintenance.issue.read" },
    { id: "maintenance.contracts", labelKey: "maintenance.nav.contracts", icon: "FileText",      href: "/maintenance/contracts", placement: "secondary", order: 53, permission: "maintenance.contract.read" },
    { id: "maintenance.providers", labelKey: "maintenance.nav.providers", icon: "Contact",       href: "/maintenance/providers", placement: "secondary", order: 54, permission: "maintenance.provider.read" },
  ],
  permissions: [/* apartado 7 */],
  entities: [/* apartado 8.1, cada una con su href */],
  events: [/* apartado 9.1: nombre + esquema zod del payload + audit */],
  dashboard: [
    { id: "maintenance.pending",    order: 50, size: "wide",  permission: "maintenance.task.read" },
    { id: "maintenance.openIssues", order: 51, size: "small", permission: "maintenance.issue.read" },
  ],
  settings: { schema: maintenanceSettingsSchema, defaults: MAINTENANCE_DEFAULT_SETTINGS },
  offline: { level: "cache" },
};
```

```ts
// apps/server/src/modules/maintenance/manifest.ts (extracto) — solo servidor
const manifest: ServerModuleManifest = {
  descriptor: maintenanceDescriptor,
  tables: [
    "maintenance_property", "maintenance_room", "maintenance_asset", "maintenance_warranty",
    "maintenance_task", "maintenance_task_assignee", "maintenance_task_template",
    "maintenance_issue", "maintenance_issue_comment", "maintenance_intervention",
    "maintenance_provider", "maintenance_contract", "maintenance_contract_bill",
  ],
  router: () => import("./api/router").then((m) => m.maintenanceRouter),
  resolvers: {/* uno por cada tipo de entidad del apartado 8.1, en server/resolvers.ts */},
  consumes: [/* apartado 9.2 */],
  jobs: [{ name: "maintenance.reminders.reconcile", cron: "30 3 * * *" }],
  providers: { calendar, search, mcp, export },   // sin `sync`: el módulo no es de nivel `replica`
  seed: () => import("./seed").then((m) => m.seedMaintenance),
  lifecycle: { onEnable: () => import("./server/lifecycle").then((m) => m.onEnable) },
};
export default manifest;
```

```ts
// apps/web/src/modules/maintenance/manifest.ts — web
export const maintenanceWebManifest: WebModuleManifest = {
  descriptor: maintenanceDescriptor,
  widgets: {
    "maintenance.pending":    () => import("./widgets/pending-widget").then((m) => m.PendingWidget),
    "maintenance.openIssues": () => import("./widgets/open-issues-widget").then((m) => m.OpenIssuesWidget),
  },
  messages: {
    es: () => import("@fogarr/module-maintenance/i18n/es.json"),
    gl: () => import("@fogarr/module-maintenance/i18n/gl.json"),
    en: () => import("@fogarr/module-maintenance/i18n/en.json"),
  },
};

// apps/mobile/src/modules/maintenance/manifest.ts — aplicación
const manifest: MobileModuleManifest = {
  descriptor: maintenanceDescriptor,
  widgets: {
    "maintenance.pending":    () => import("./widgets/pending-widget").then((m) => m.PendingWidget),
    "maintenance.openIssues": () => import("./widgets/open-issues-widget").then((m) => m.OpenIssuesWidget),
  },
};
export default manifest;
```

Reparto de carpetas del módulo (`02-arquitectura-modular.md`, apartado 7):

| Qué | Dónde |
|---|---|
| Descriptor, `domain/`, `contract/`, `client/` (*hooks*), `i18n/{es,gl,en}.json` | `packages/modules/maintenance/src/` (paquete `@fogarr/module-maintenance`, compartido) |
| Manifiesto de servidor, `server/` (servicios, repositorios, manejadores de eventos, trabajos, proveedores), `api/router.ts`, `mcp/tools.ts`, `seed.ts` | `apps/server/src/modules/maintenance/` |
| Manifiesto de la web, `pages/`, `components/`, `widgets/` | `apps/web/src/modules/maintenance/` |
| Ficheros finos de ruta web y `route.tsx` con la guarda de módulo | `apps/web/src/routes/_app/h/$householdId/maintenance/` |
| Manifiesto de la aplicación, `screens/`, `components/`, `widgets/` | `apps/mobile/src/modules/maintenance/` |
| Tablas (migraciones SQL) | `apps/server/migrations/maintenance/` |

Las rutas relativas que aparecen en el resto del documento se leen así: `domain/…` y `client/…` son del paquete compartido; `server/…` es de `apps/server/src/modules/maintenance/`; `pages/…`, `components/…` y `widgets/…` son de `apps/web/src/modules/maintenance/` en la web y de `apps/mobile/src/modules/maintenance/` en la aplicación.

Los órdenes 51 a 54 de las entradas secundarias suponen que el validador de «órdenes de navegación repetidos» admite el rango 50–59 para este módulo (véase N-07).

### 5.4 Herramientas MCP

Registradas con `providers.mcp` del manifiesto de servidor (`apps/server/src/modules/maintenance/mcp/tools.ts`); llaman a los **servicios** con `actor.kind = "api"`, no a la API por HTTP, y reutilizan los esquemas zod del paquete del módulo adaptados al borde MCP. Los importes se aceptan y devuelven en euros con decimales. MCP es un segundo adaptador del servidor: se autentica con claves de API personales, no participa en el versionado de `/api/v1` y la aplicación móvil no lo usa.

| Herramienta | Servicio | Permiso |
|---|---|---|
| `maintenance_list_tasks` (filtros: vivienda, vencidas, próximos N días, asignado) | `listTasks` | `maintenance.task.read` |
| `maintenance_complete_task` | `completeTask` | `maintenance.task.complete` |
| `maintenance_create_task` | `createTask` | `maintenance.task.create` |
| `maintenance_list_assets` / `maintenance_get_asset` (incluye garantía e historial resumido) | `listAssets`, `getAsset` | `maintenance.asset.read` |
| `maintenance_create_asset` | `createAsset` | `maintenance.asset.create` |
| `maintenance_report_issue` | `createIssue` | `maintenance.issue.create` |
| `maintenance_list_issues` | `listIssues` | `maintenance.issue.read` |
| `maintenance_record_intervention` | `createIntervention` | `maintenance.intervention.create` |
| `maintenance_find_provider` (por oficio o texto) | `listProviders` | `maintenance.provider.read` |
| `maintenance_list_contracts` (con próximos vencimientos) | `listContracts` | `maintenance.contract.read` |

### 5.5 *Hooks* compartidos (`packages/modules/maintenance/src/client`)

Consultas, mutaciones y lógica de formularios **sin interfaz**, comunes a la web y a la aplicación. Obtienen el cliente con `useMaintenanceApi()` (`useApiSlice<typeof maintenanceContract>("maintenance")`) e invalidan o actualizan la caché dentro del propio *hook*. Las pantallas solo pintan: si al escribir la segunda versión de una pantalla hay que copiar un cálculo o una validación, ese código va aquí o a `domain/`.

| *Hook* | Lógica no trivial |
|---|---|
| `useOverview`, `useTasks`, `useAssets`, `useIssues`, `useContracts`, `useProviders`, `useInterventions` | Consultas paginadas con los filtros de las rutas; todas aplican la vivienda seleccionada |
| `useSelectedProperty` | Vivienda seleccionada: parámetro `propertyId` de la ruta → última elegida → «Todas». La persistencia de «la última elegida» la inyecta cada cliente (apartado 6.1) |
| `useCompleteTask` | Completar en dos toques: actualización optimista de la fila, ventana de 5 segundos para «Deshacer» y «Añadir detalles», envío de `occurrenceSeq`; trata `OCCURRENCE_ALREADY_CLOSED` como éxito. Lo usan la lista, la pantalla de inicio y el widget del panel |
| `useTaskForm` | Elección «desde plantilla / en blanco», copia de valores de la plantilla, previsualización de las próximas fechas con `computeNextDueDate` y del turno con `nextAssignee` |
| `useAssetForm` | Alta rápida, preselección de categoría al escribir, propuesta de garantía legal y de plantillas aplicables con su primera fecha (mes sugerido) |
| `useIssueForm`, `useResolveIssue` | Alta con foto y gravedad; aviso de garantía en vigor (RF-MAN-16); resolución con intervención y coste (`useCostField` del núcleo) |
| `useContractForm` | Campos de `details` según el tipo; previsualización de la fecha límite de preaviso |
| `useReplaceAsset` | Flujo de sustitución (retirar + alta con valores heredados) |

Cada *hook* con lógica tiene su test en `client/*.test.ts` con un cliente de API simulado; las pruebas de pantalla (web y aplicación) solo comprueban que la pantalla usa el *hook* y pinta sus estados.

---

## 6. Pantallas y flujos principales

El módulo tiene dos capas de vista sobre los mismos *hooks* (apartado 5.5), con **rutas idénticas** en ambos clientes:

- **Web** (completa): diseño primero para móvil (360 px) y también escritorio, objetivos táctiles ≥ 44 px, modo oscuro, componentes de `@/ui` (Radix y Tailwind). Las páginas son componentes de React en `apps/web/src/modules/maintenance/pages/` (`*-page.tsx`, exportación con nombre) que montan los ficheros finos de ruta de TanStack Router en `apps/web/src/routes/_app/h/$householdId/maintenance/...`; el `route.tsx` de esa carpeta lleva la guarda de módulo (`requireModule`). Obtienen todos sus datos de la API con los *hooks* compartidos, con precarga opcional en el `loader` de la ruta. Los listados, formularios y fichas sencillos (viviendas, estancias, elementos, proveedores, contratos) usan las piezas genéricas de `@/ui` (`DataTable`, `FormFields`, `DetailList`) configuradas con los esquemas zod y las claves i18n del módulo (`02-arquitectura-modular.md`, apartado 3.4).
- **Aplicación** de Android e iOS (uso diario): pantallas nativas en `apps/mobile/src/modules/maintenance/screens/` (`*-screen.tsx`) reexportadas desde `apps/mobile/src/app/(app)/h/[householdId]/(tabs)/maintenance/...`, con el sistema de diseño nativo de `@/ui`, objetivos táctiles ≥ 44 pt, modo oscuro, tamaño de letra del sistema y listas largas con `@shopify/flash-list`.

### 6.1 Mapa de pantallas

Cada pantalla se marca `web + app` (existe en los dos clientes) o `solo web`. En las `solo web`, la aplicación muestra la pantalla estándar «Abrir en la web», que abre esa misma ruta del servidor en el navegador del sistema. El nombre de la tabla es el de la página web; la pantalla equivalente de la aplicación se llama igual con el sufijo `-screen`.

| Ruta (bajo `/h/{householdId}`) | Página (web) | Clientes | Contenido |
|---|---|---|---|
| `/maintenance` | `maintenance-home-page` | web + app | Selector de vivienda (solo si hay más de una), bloques «Vencidas», «Próximas», «Incidencias abiertas», «Vence pronto» (garantías y contratos), botón de acción principal |
| `/maintenance/tasks` | `task-list-page` | web + app | Pestañas Pendientes / Mías / Todas; grupos por plazo; casilla para completar en la propia fila |
| `/maintenance/tasks/new` | `task-form-page` | web + app | Primero «Desde plantilla» o «En blanco»; después el formulario |
| `/maintenance/tasks/{taskId}` | `task-detail-page` | web + app | Datos, pasos, asignados, próximas fechas, historial de realizaciones |
| `/maintenance/assets` | `asset-list-page` | web + app | Búsqueda, agrupación por estancia o categoría, insignias de garantía |
| `/maintenance/assets/new` | `asset-form-page` | web + app | Alta rápida y sección plegada «Más detalles» |
| `/maintenance/assets/{assetId}` | `asset-detail-page` | web + app | Pestañas Resumen, Historial, Tareas, Documentos |
| `/maintenance/issues` | `issue-list-page` | web + app | Abiertas por gravedad; filtro por estado |
| `/maintenance/issues/new` | `issue-form-page` | web + app | Foto, título, gravedad; resto plegado |
| `/maintenance/issues/{issueId}` | `issue-detail-page` | web + app | Estado, fotos, comentarios, cita, intervenciones, botón «Resolver» |
| `/maintenance/history` | `intervention-list-page` | web + app | Todas las intervenciones con filtros y total |
| `/maintenance/interventions/{interventionId}` | `intervention-detail-page` | web + app | Ficha de una intervención (fecha, quién, notas, adjuntos, coste) con edición; es el destino del enlace de la entidad `intervention` |
| `/maintenance/contracts` | `contract-list-page` | web + app | Contratos por vivienda ordenados por vencimiento |
| `/maintenance/contracts/{contractId}` | `contract-detail-page` | web + app | Ficha, vencimiento y preaviso, documentos, recibos, gráfica de coste y consumo |
| `/maintenance/providers` | `provider-list-page` | web + app | Favoritos primero, filtro por oficio, botón de llamada |
| `/maintenance/providers/{providerId}` | `provider-detail-page` | web + app | Contacto, valoración, historial de trabajos |
| `/maintenance/go/{entityType}/{entityId}` (`warranty`, `contractBill`) | (redirección) | web + app | Sin contenido propio: redirigen a la ficha del elemento o del contrato al que pertenecen (apartado 8.1) |
| `/maintenance/properties` | `property-list-page` | solo web | Viviendas y estancias |
| `/maintenance/properties/{propertyId}` | `property-detail-page` | solo web | Datos, estancias reordenables, documentos |
| `/maintenance/templates` | `template-list-page` | solo web | Plantillas de sistema y propias |
| `/maintenance/documents` | `document-library-page` | solo web | Biblioteca de documentos (v1) |
| `/maintenance/reports` | `cost-report-page` | solo web | Informe de costes (v1), con exportación a CSV |

Criterio del reparto: la aplicación cubre lo que se hace con el móvil en la mano (consultar, marcar como hecho, fotografiar una avería o una factura, llamar a un proveedor, dar de alta un elemento delante del aparato); la configuración estructural (viviendas y estancias, plantillas del hogar, ajustes del módulo) y las vistas de escritorio (biblioteca de documentos, informes, exportación) quedan en la web. En la aplicación, los documentos de cada elemento, incidencia y contrato se ven en su ficha, y las plantillas se **usan** al crear una tarea aunque se gestionen en la web. Véase la pregunta P-12.

Navegación: la entrada primaria «Mantenimiento» ocupa un hueco en la barra inferior de la web en móvil y una pestaña en la aplicación; dentro del módulo, una fila de pestañas desplazable horizontalmente (Inicio, Tareas, Inventario, Incidencias, Contratos, Proveedores). El botón de acción principal (abajo a la derecha, por encima de la barra) abre una hoja con: «Incidencia», «Tarea», «Elemento», «Trabajo realizado».

La vivienda seleccionada se guarda en el parámetro `propertyId` de la ruta (para que los enlaces sean compartibles y valgan en ambos clientes) y, como preferencia, en el almacenamiento local de cada cliente: `localStorage` en la web y el almacén clave-valor local (`kv`) en la aplicación. Sin parámetro se usa la última elegida y, si no la hay, «Todas».

### 6.2 Flujos

Los flujos son los mismos en la web y en la aplicación salvo donde se indica; las diferencias de presentación están en el apartado 6.3.

**F-01 · Dar de alta un elemento (CU-01).** Botón principal → «Elemento» → nombre («Caldera»), categoría (al escribir «cald» se preselecciona `boiler`), estancia → Guardar. Aparece una hoja «¿Quieres programar su mantenimiento?» con las plantillas aplicables como casillas y un selector de primera fecha por cada una (preajustado al mes sugerido). Después, la ficha invita a «Añadir factura» (cámara) y «Añadir garantía» (si se indicó fecha de compra, ya propuesta).

**F-02 · Completar una tarea (CU-02).** Desde la notificación (aviso push en la aplicación, que al tocarlo abre la tarea; bandeja de notificaciones o correo en la web) o desde la lista: tocar la casilla → la fila se marca al momento (actualización optimista) y aparece un aviso inferior durante 5 segundos con «Añadir detalles» y «Deshacer». «Añadir detalles» abre la hoja completa (fecha, quién, pasos, notas, foto, coste con `<CostField />`). «Deshacer» elimina la intervención recién creada y restaura la ocurrencia. Si la tarea tiene pasos o `requiresProfessional`, tocar la casilla abre directamente la hoja.

**F-03 · Avería (CU-03).** Botón principal → «Incidencia» → se abre la cámara → título → gravedad → Guardar. En la ficha: «Llamar a un profesional» muestra los proveedores cuyo oficio encaja con la categoría del elemento, favoritos primero, con botón de llamada; elegir uno lo asocia y propone fijar la cita. Tras la visita: «Resolver» → fecha, notas, foto de la factura, importe y casilla «Añadir a Gastos» → se crea la intervención y, con Gastos activo, el gasto; el `<CostBadge />` ofrece «Ajustar reparto».

**F-04 · Consultar garantía (CU-04).** Búsqueda global o Inventario → elemento. La cabecera de la ficha muestra la insignia de garantía y la miniatura de la factura; un toque la abre a pantalla completa.

**F-05 · Renovación de contrato (CU-05).** La notificación «El seguro de hogar se renueva el 14 de marzo. Para cancelarlo, avisa antes del 12 de febrero» abre la ficha. Acciones: «Renovar» (confirma fecha e importe nuevos), «Dar de baja», «Posponer aviso».

**F-06 · Segunda residencia (CU-08).** (La gestión de viviendas es `solo web`; el selector de vivienda funciona en ambos clientes.) Viviendas → «Añadir vivienda» → nombre y tipo → estancias sugeridas. A partir de ese momento aparece el selector de vivienda en la cabecera del módulo. Las plantillas `seasonOpen` y `seasonClose` se sugieren al crear una vivienda de tipo `SECOND_RESIDENCE`.

**F-07 · Sustituir un elemento (CU-10).** Ficha → «Sustituir» → fecha y motivo de retirada → formulario del nuevo, con estancia y categoría heredadas → casilla «Mantener las tareas periódicas».

Estados vacíos: cada lista explica en una frase para qué sirve y ofrece la acción principal. La pantalla de inicio sin datos propone tres pasos: «Añade tu primer elemento», «Programa una tarea», «Guarda un contrato».

### 6.3 Diferencias entre la web y la aplicación

| Aspecto | Web | Aplicación (Android e iOS) |
|---|---|---|
| Cámara (factura, placa de características, avería, trabajo hecho) | `<AttachmentUploader capture />` web: `<input type="file" capture="environment">`, reescalado en `canvas` | El mismo componente en su versión nativa: cámara propia (`expo-camera`) con vista previa, linterna y repetir, o galería; preparación con `expo-image-manipulator`. En F-03 la cámara se abre directamente al tocar «Incidencia» |
| Notificaciones | Bandeja dentro de la web (`IN_APP`) y correo si hay SMTP. **No hay push de navegador** | Además, **push nativo** en cada dispositivo emparejado. Tocar el aviso abre la ruta de la entidad (tarea, incidencia, contrato). Texto del aviso: apartado 8.4 |
| Completar desde el aviso (CU-02) | Desde la bandeja o el enlace del correo se llega a la tarea y se marca | El aviso abre la tarea o la lista de recordatorios y se marca con un toque. En v1 no hay botones de acción dentro de la propia notificación del sistema |
| Sin conexión | Requiere conexión; no hay *service worker* | Nivel `cache` (apartado 6.4) |
| Panel del hogar | Widgets `maintenance.pending` y `maintenance.openIssues` (componentes web) | Los mismos widgets con componentes nativos y los mismos *hooks*. **No hay widgets de pantalla de inicio del sistema operativo** en v1 |
| Llamar o escribir a un proveedor | Enlaces `tel:` y `mailto:` | Los mismos enlaces abiertos con el sistema (`expo-linking`) |
| Gráfica de coste y consumo del contrato | `recharts` | Gráfica sencilla con `react-native-svg`; las mismas cifras por año en lista |
| Listados y fichas | Tablas y varias columnas en escritorio | Listas de una columna; filtros en una hoja inferior |
| Reordenar estancias, plantillas, informes, CSV, biblioteca de documentos | Sí | «Abrir en la web» |
| Tiempo real (`maintenance.property.<propertyId>`) | `EventSource` mientras la página está abierta | `fetch` en modo *streaming*, solo en primer plano; al volver a primer plano se vuelve a consultar |
| Sesión | Cookie de sesión de la web | Credencial de dispositivo obtenida al emparejar (apartado 7, regla 6) |

Estados vacíos, textos y mensajes de error son los mismos (claves de `packages/modules/maintenance/src/i18n`); los textos exclusivos de un cliente van bajo `maintenance.web.*` o `maintenance.app.*`.

### 6.4 Comportamiento sin conexión (solo la aplicación)

La web requiere conexión. En la aplicación, el módulo declara `offline: { level: "cache" }`, el nivel que `05-clientes-y-api.md` (apartado 6.1) fija para Mantenimiento en v1:

| Qué | Comportamiento |
|---|---|
| **Qué se ve** | Lo último que se consultó con conexión (pantalla de inicio, listas, fichas de elemento, tarea, incidencia, contrato y proveedor), servido de la caché de consultas persistida en SQLite (máximo 7 días), con la marca «Sin conexión · actualizado hace…». Las imágenes ya vistas salen de la caché en disco; un documento que no se abrió antes no está disponible. Así se puede consultar en el trastero el modelo de un aparato o el teléfono del fontanero ya visitados |
| **Qué se puede escribir** | Nada desde las pantallas del módulo: los controles de escritura (casilla de completar, botón de acción principal, formularios) se desactivan con el aviso «Necesitas conexión». Ningún procedimiento de `contract.maintenance` es `offline: true`, de modo que el módulo no encola nada ni inventa una cola propia |
| **Lo que encola el núcleo** | «Completar un recordatorio» es una acción que el núcleo puede encolar (`05-clientes-y-api.md`, apartado 6.1). Si la especificación del núcleo la marca `offline: true`, una tarea se puede marcar como hecha sin cobertura **desde la lista de recordatorios de la aplicación**: al recuperar la conexión el núcleo completa el recordatorio y el módulo crea la intervención al consumir `core.reminder.completed` (apartado 8.3, regla 3), sin detalles (notas, fotos o coste se añaden después). Véase N-11 |
| **Conflictos** | El módulo no tiene escrituras propias sin conexión, así que no hay conflictos que resolver en él. La finalización encolada por el núcleo es idempotente: si otra persona completó esa ocurrencia entretanto, la restricción única `(taskId, taskOccurrenceSeq)` y el `updateMany` condicional hacen que el evento tardío no cree una segunda intervención ni cierre la ocurrencia siguiente |
| **Avisos** | Los recordatorios dependen del servidor y del servicio push. Los «recordatorios locales» programados en el dispositivo son una evolución prevista de la aplicación (`05-clientes-y-api.md`, apartado 5.5), no de v1 |
| **Al revocar el dispositivo** | La aplicación borra la caché local del módulo junto con el resto de datos locales |

Evolución prevista (no es v1; pregunta P-09): subir el módulo a nivel `queue` marcando `offline: true` dos procedimientos, `tasks.complete` y `issues.create`. Cumplen o pueden cumplir las condiciones de `05-clientes-y-api.md` (apartado 6.4): `tasks.complete` ya es una operación de intención e idempotente por `occurrenceSeq`; `issues.create` tendría que aceptar un `id` generado en el cliente, y su foto esperaría en la cola de subida de adjuntos del núcleo. Subir de nivel es un cambio aditivo del contrato (nuevo `since`), no de arquitectura.

---

## 7. Permisos por rol

El módulo solo existe en hogares `HOME`, donde no hay rol `GUEST`. Permisos declarados en el descriptor (`permissions`). La evaluación ocurre siempre en el servidor; la web y la aplicación reciben los permisos efectivos del miembro y los usan solo para ocultar o desactivar controles (`useCan("maintenance.task.complete")`):

| Permiso | Rol mínimo | `ownOnly` | Notas |
|---|---|---|---|
| `maintenance.property.read` | LIMITED | | |
| `maintenance.property.create` | ADMIN | | Crear una vivienda cambia la estructura del módulo para todos |
| `maintenance.property.update` | ADMIN | | Incluye estancias, archivar y vivienda por defecto |
| `maintenance.property.delete` | ADMIN | | Solo viviendas vacías |
| `maintenance.asset.read` | LIMITED | | |
| `maintenance.asset.create` | MEMBER | | |
| `maintenance.asset.update` | MEMBER | | Incluye garantías, retirar y sustituir |
| `maintenance.asset.delete` | ADMIN | | |
| `maintenance.task.read` | LIMITED | | |
| `maintenance.task.create` | MEMBER | | |
| `maintenance.task.update` | MEMBER | | Incluye asignar, posponer, pausar |
| `maintenance.task.complete` | LIMITED | | Completar y saltar. Permite a un menor marcar su tarea |
| `maintenance.task.delete` | ADMIN | | |
| `maintenance.template.manage` | ADMIN | | Plantillas del hogar |
| `maintenance.issue.read` | LIMITED | | |
| `maintenance.issue.create` | LIMITED | | Abrir incidencias y comentar: cualquiera puede avisar de una avería |
| `maintenance.issue.updateOwn` | LIMITED | sí | Editar o descartar una incidencia abierta por uno mismo |
| `maintenance.issue.update` | MEMBER | | Editar, cambiar estado, asignar, resolver cualquier incidencia |
| `maintenance.issue.delete` | ADMIN | | |
| `maintenance.intervention.read` | LIMITED | | El importe solo se incluye si además tiene `maintenance.intervention.readCosts` |
| `maintenance.intervention.readCosts` | MEMBER | | Ver importes de intervenciones, recibos e informes |
| `maintenance.intervention.create` | MEMBER | | Las creadas al completar una tarea se rigen por `maintenance.task.complete` |
| `maintenance.intervention.update` | MEMBER | | |
| `maintenance.intervention.delete` | ADMIN | | |
| `maintenance.provider.read` | LIMITED | | |
| `maintenance.provider.create` | MEMBER | | |
| `maintenance.provider.update` | MEMBER | | |
| `maintenance.provider.delete` | ADMIN | | |
| `maintenance.contract.read` | MEMBER | | Contiene titulares, números de contrato e importes |
| `maintenance.contract.create` | MEMBER | | |
| `maintenance.contract.update` | MEMBER | | Incluye renovar, dar de baja y recibos |
| `maintenance.contract.delete` | ADMIN | | |

Resumen por rol:

| Acción | OWNER | ADMIN | MEMBER | LIMITED |
|---|---|---|---|---|
| Ver inventario, tareas, incidencias, proveedores, historial (sin importes) | sí | sí | sí | sí |
| Completar o saltar tareas; abrir incidencias y comentar | sí | sí | sí | sí |
| Editar o descartar sus propias incidencias | sí | sí | sí | sí |
| Ver importes y contratos | sí | sí | sí | no |
| Crear y editar elementos, tareas, proveedores, contratos, intervenciones; resolver incidencias | sí | sí | sí | no |
| Crear, editar y archivar viviendas; plantillas del hogar; ajustes del módulo | sí | sí | no | no |
| Borrar (elementos, tareas, incidencias, intervenciones, proveedores, contratos) | sí | sí | no | no |

Reglas adicionales:

1. El acceso por miembro y módulo del núcleo (`core_member_module_access`) se aplica antes que el rol: con `NONE` el módulo no existe para ese miembro; con `READ` solo valen los permisos `*.read`, de modo que un `LIMITED` necesita `WRITE` para completar tareas y abrir incidencias.
2. Con el hogar `ARCHIVED` todo el módulo es de solo lectura (regla del núcleo). El estado `SETTLING` no afecta a este módulo.
3. Un coste registrado desde aquí se rige además por los permisos de Gastos al crear el gasto; si el miembro no puede crear gastos, el coste queda `UNLINKED` (supuesto sobre el núcleo: lo decide `costs.recordCost`).
4. Completar una tarea desde la pantalla de recordatorios del núcleo exige `core.reminder.complete` (LIMITED), coherente con `maintenance.task.complete`.
5. Las herramientas MCP aplican exactamente los mismos permisos.
6. **La vía de entrada no cambia nada.** La aplicación se identifica con la credencial de dispositivo obtenida al emparejar (`05-clientes-y-api.md`, apartado 4; `03-tenancy-y-seguridad.md`, apartado 5.2), la web con la cookie de sesión y MCP con una clave de API; `resolveActor` las reduce al mismo actor y un miembro tiene en la aplicación exactamente los mismos permisos del módulo que en la web. El módulo no define autenticación propia, no lee `actor.deviceId` y no tiene ninguna operación que exija sesión web. Revocar un dispositivo corta su acceso al módulo en la siguiente petición.

---

## 8. Integración con otros módulos y servicios del núcleo

El módulo **no importa de ningún otro módulo**. Todo lo que sigue pasa por servicios del núcleo.

### 8.1 Entidades declaradas (`EntityRef`)

| `entityType` | Modelo | `attachable` | `remindable` | `costable` | Uso |
|---|---|---|---|---|---|
| `property` | `MaintenanceProperty` | sí | no | sí (sujeto) | Documentos de la vivienda; sujeto de costes sin elemento |
| `asset` | `MaintenanceAsset` | sí | no | sí (sujeto) | Fotos, factura, manual; sujeto de costes |
| `warranty` | `MaintenanceWarranty` | sí | sí | no | Documento de garantía; aviso de vencimiento |
| `task` | `MaintenanceTask` | no | sí | no | Recordatorio de la ocurrencia actual |
| `issue` | `MaintenanceIssue` | sí | sí | no | Fotos y presupuestos; cita con profesional |
| `intervention` | `MaintenanceIntervention` | sí | no | sí (origen) | Factura y fotos del trabajo; origen del coste |
| `contract` | `MaintenanceContract` | sí | sí | sí (sujeto) | Póliza y contrato; aviso de renovación; sujeto de los recibos |
| `contractBill` | `MaintenanceContractBill` | sí | no | sí (origen) | Factura del recibo; origen del coste |
| `provider` | `MaintenanceProvider` | sí | no | no | Tarjeta o presupuesto general; resultados de búsqueda |

Cada entidad tiene su resolutor en `server/resolvers.ts` (título ya traducido al idioma del usuario, subtítulo e icono). El **enlace** ya no lo calcula el resolutor: sale de `href` en `entities` del descriptor, para que valga igual en la web y en la aplicación (notificaciones, búsqueda, actividad, procedencia de un gasto):

| `entityType` | `href(id)` (relativo a `/h/{householdId}`) |
|---|---|
| `property` | `/maintenance/properties/{id}` (`solo web`: la aplicación ofrece «Abrir en la web») |
| `asset` | `/maintenance/assets/{id}` |
| `task` | `/maintenance/tasks/{id}` |
| `issue` | `/maintenance/issues/{id}` |
| `intervention` | `/maintenance/interventions/{id}` |
| `contract` | `/maintenance/contracts/{id}` |
| `provider` | `/maintenance/providers/{id}` |
| `warranty` | `/maintenance/go/warranty/{id}` → redirige a `/maintenance/assets/{assetId}` |
| `contractBill` | `/maintenance/go/contractBill/{id}` → redirige a `/maintenance/contracts/{contractId}` |

Como `href` solo recibe el identificador de la entidad, las garantías y los recibos (que no tienen ficha propia) usan la convención única de redirección de `02-arquitectura-modular.md` §6.11, `/<moduleId>/go/{entityType}/{entityId}` (la misma que Vehículos): la ruta consulta `warranties.get` / `bills.get` y lleva a la ficha del padre. Además, el resolutor de entidades del módulo devuelve ya el `href` de la ficha del padre, así que notificaciones, agenda y búsqueda enlazan directamente. Véase N-10.

### 8.2 Adjuntos

Se usan únicamente los papeles ya definidos por el núcleo, sin añadir ninguno:

| Qué | Entidad | `role` |
|---|---|---|
| Foto del aparato, de la placa de características, de la avería, del trabajo hecho | `asset`, `issue`, `intervention` | `photo` |
| Factura de compra, factura de la reparación, factura del recibo | `asset`, `intervention`, `contractBill` | `invoice` |
| Manual, certificado de garantía, póliza, contrato, presupuesto, escrituras, certificado energético | `asset`, `warranty`, `contract`, `issue`, `property` | `document` (con `title`) |

El módulo no guarda rutas ni URL de ficheros. Los formularios usan `<AttachmentUploader ref role capture />` y las fichas `<AttachmentGallery ref />`, componentes del núcleo que existen con el mismo nombre y las mismas propiedades en la web (captura con `<input capture>`) y en la aplicación (cámara nativa o galería). La subida va siempre en dos pasos: primero el fichero al punto de entrada de adjuntos del núcleo y después el procedimiento del módulo con su `attachmentId`. En los formularios de alta el fichero se sube antes de que exista la entidad y el servicio lo enlaza al guardarla (`attachmentIds` en el cuerpo); si el alta se abandona, el núcleo purga el adjunto a las 24 horas.

Al completar una tarea o resolver una incidencia con coste, los mismos `attachmentIds` se pasan a `costs.recordCost` para que la factura quede también en el gasto.

### 8.3 Recordatorios

Decisión de diseño: **la periodicidad de las tareas la gobierna el módulo, no el recordatorio**. Cada ocurrencia de una tarea es un recordatorio del núcleo **sin** `recurrence`, y el módulo crea el siguiente al cerrar la ocurrencia. Motivos: (1) la rotación de asignados cambia a quién se avisa en cada ocurrencia; (2) cerrar una ocurrencia tiene efectos propios (crear la intervención, registrar el coste); (3) posponer una ocurrencia no debe desplazar la serie con anclaje `DUE`; (4) pausar y reanudar son estados de la tarea. Así hay una sola fuente de verdad para la fecha (`MaintenanceTask.nextDueDate`) y el recordatorio es su proyección.

| `kind` | Entidad | Fecha | `dedupeKey` | Antelaciones | Asignados |
|---|---|---|---|---|---|
| `maintenance.task` | `task` | `dueDate` = `nextDueDate` | `maintenance:task:<taskId>:<occurrenceSeq>` | `task.leadTimes` o ajuste `taskLeadTimes` | Según `assigneeMode`: nadie (todos), los fijos o el de turno |
| `maintenance.warranty` | `warranty` | `dueDate` = `endDate` | `maintenance:warranty:<warrantyId>` | `warrantyLeadTimes` | Todos |
| `maintenance.contract.renewal` | `contract` | `dueDate` = `renewalDate − noticeDays` | `maintenance:contract:<contractId>:renewal` | `contractLeadTimes` | El titular si es miembro con cuenta; si no, todos |
| `maintenance.contract.commitment` | `contract` | `dueDate` = `commitmentEndDate` | `maintenance:contract:<contractId>:commitment` | `[10080]` | Igual que el anterior |
| `maintenance.issue.appointment` | `issue` | `dueAt` = `appointmentAt` | `maintenance:issue:<issueId>:appointment` | `[1440, 120]` | El responsable de la incidencia; si no hay, todos |

Reglas:

1. Toda escritura que cambie una fecha, un estado o los asignados llama a `syncTaskReminder` / `syncContractReminder` / equivalente, que hace `reminders.upsert` (idempotente) o `reminders.cancelFor`. Se ejecuta tras confirmar la transacción.
2. **Completar desde el módulo**: en una transacción se cierra la ocurrencia con `updateMany` condicional (`WHERE id = ? AND occurrenceSeq = ? AND status = 'ACTIVE'`), se crea la intervención con `taskOccurrenceSeq`, se calcula la siguiente fecha y el siguiente turno, y se incrementa `occurrenceSeq`. Después: `reminders.complete` del recordatorio de la ocurrencia cerrada, `upsert` del de la nueva, `recordCost` si hay coste y emisión de eventos.
3. **Completar desde el núcleo** (notificación, calendario, lista de recordatorios): el módulo consume `core.reminder.completed` con `refModule = "maintenance"` y `kind = "maintenance.task"`, extrae `occurrenceSeq` del `dedupeKey` y ejecuta la misma lógica. Si la ocurrencia ya está cerrada (porque la completó el propio módulo), el manejador no hace nada. La restricción única `(taskId, taskOccurrenceSeq)` garantiza una sola intervención aunque el evento llegue dos veces.
4. `core.reminder.skipped` se trata igual que «Saltar».
5. Recordatorios de garantía y contrato completados desde el núcleo no cambian nada en el módulo (son informativos): el de contrato se regenera al usar «Renovar».
6. Archivar una vivienda, retirar un elemento, pausar una tarea, dar de baja un contrato o borrar cualquiera de ellos llama a `reminders.cancelFor(ref)`.
7. El trabajo diario `maintenance.reminders.reconcile` recorre los hogares con el módulo activo y repara desajustes (tarea activa sin recordatorio pendiente, recordatorio de una entidad archivada). Es idempotente.
8. Con el módulo desactivado el núcleo pausa los recordatorios; al reactivarlo, el trabajo de reconciliación los pone al día.

Supuestos sobre el núcleo: el evento `core.reminder.completed` incluye `reminderId`, `refModule`, `refType`, `refId`, `kind`, `dedupeKey`, `completedOn` y `completedByMemberId`; y `upsert` con un `dedupeKey` existente actualiza fecha, título y asignados del recordatorio pendiente.

### 8.4 Notificaciones

Los avisos con fecha los genera el núcleo a partir de los recordatorios. El módulo llama a `notify` solo para sucesos sin fecha:

| `type` | Cuándo | Destinatarios |
|---|---|---|
| `maintenance.issue.urgentReported` | Se abre una incidencia `URGENT` | Todos los miembros con acceso, salvo quien la abre |
| `maintenance.issue.assigned` | Se asigna una incidencia a otro miembro | El asignado |
| `maintenance.issue.resolved` | Se resuelve una incidencia | Quien la abrió, si no es quien la resuelve |
| `maintenance.issue.commented` | Comentario nuevo | Quien la abrió y el responsable, salvo el autor |
| `maintenance.task.assigned` | Se asigna una tarea a otro miembro | Los asignados nuevos |
| `maintenance.task.unassigned` | Una tarea se queda sin asignados por la baja de un miembro | Miembros `ADMIN` y `OWNER` |

Todas llevan `ref` para el destino y `dedupeKey` para no repetirse. El destino es una **ruta** (`/h/{householdId}/maintenance/...`, derivada de `ref` con el `href` del descriptor) válida en la web y en la aplicación.

Canales (los gestiona el núcleo; el módulo solo llama a `notify`): `IN_APP` siempre, visible en la web y en la aplicación; `PUSH` nativo de Android e iOS a cada dispositivo emparejado del destinatario; `EMAIL` si hay SMTP. **No hay Web Push**: en la web los avisos se ven en la bandeja y, en su caso, por correo. Los miembros sin cuenta no reciben nada.

Los textos se guardan como claves i18n (`maintenance.notification.<suceso>.title` / `.body` con parámetros) y **el servidor los entrega ya traducidos** al idioma de cada destinatario, tanto por la API como por push, porque una aplicación antigua puede no conocer claves nuevas. Texto de cada aviso (en `es`):

| `type` | Título | Cuerpo |
|---|---|---|
| `maintenance.issue.urgentReported` | «Incidencia urgente: {título}» | «{quien avisa} ha avisado de una avería en {vivienda}» |
| `maintenance.issue.assigned` | «Te han asignado una incidencia» | «{título}» |
| `maintenance.issue.resolved` | «Incidencia resuelta» | «{título}» |
| `maintenance.issue.commented` | «Nuevo comentario en {título}» | «{autor}: {primeros 80 caracteres}» |
| `maintenance.task.assigned` | «Te han asignado una tarea» | «{título} · {fecha prevista}» |
| `maintenance.task.unassigned` | «Tarea sin responsable» | «{título} se ha quedado sin nadie asignado» |

Para los avisos con fecha, el título es el del recordatorio que el módulo pasa a `reminders.upsert`: el título de la tarea; «Fin de garantía: {elemento}»; «{contrato} se renueva el {fecha}. Para cancelarlo, avisa antes del {fecha límite}» (RF-MAN-46); «Visita de {proveedor}: {incidencia}». El cuerpo (cuánto falta) lo compone el núcleo.

**Qué viaja en el aviso push** lo decide la instancia, no el módulo (`05-clientes-y-api.md`, apartado 5.4):

| `FOGARR_PUSH_CONTENT` | Aviso del sistema | Ejemplo |
|---|---|---|
| `generic` (por defecto) | Título = nombre del módulo o «Recordatorio»; cuerpo fijo. Sin títulos de tareas, nombres de proveedores, compañías ni importes. El texto real se obtiene del servidor al abrir el aviso | «Mantenimiento» · «Tienes un aviso nuevo» |
| `full` | Título y cuerpo reales de la tabla anterior | «Incidencia urgente: Gotera en el baño» |

Con `FOGARR_PUSH=off` no hay push: los avisos siguen en la bandeja (web y aplicación) y por correo. El módulo nunca llama al servicio push directamente.

### 8.5 Costes («gasto asociado»)

| Origen (`source`) | Sujeto (`subject`) | `categoryHint` | `createExpense` por defecto |
|---|---|---|---|
| `intervention` | `asset` si la intervención tiene elemento; si no, `property` | `home` | El del núcleo (sí, si Gastos está activo) |
| `contractBill` | `contract` | `utilities` | **No** (RF-MAN-47: riesgo de duplicar un gasto recurrente) |

Reglas:

1. Los formularios usan `<CostField />` del núcleo y las fichas `<CostBadge />` con «Ajustar reparto» (ambos existen en la web y en la aplicación; su lógica está en `useCostField` de `@fogarr/core/client`). El enlace «Ajustar reparto» es una ruta de Gastos válida en los dos clientes. El módulo no pinta nada del reparto.
2. `MaintenanceIntervention.costCents` y `MaintenanceContractBill.amountCents` son **copias de trabajo** para informes y listados. La fuente de verdad es `core_cost` y, si hay gasto enlazado, el gasto. El módulo consume `core.cost.updated` (actualiza la copia) y `core.cost.detached` (conserva la copia; el coste sigue contando aunque el gasto se haya borrado).
3. Los totales por elemento, vivienda y año se calculan con consultas propias sobre esas copias (un solo `GROUP BY`), no con una llamada a `sumCostsBySubject` por elemento. Un test de integración verifica que ambos caminos dan el mismo total.
4. Borrar una intervención o un recibo llama a `removeCost`; el parámetro `deleteExpense` lo decide el usuario en el diálogo de confirmación y el núcleo no borra gastos liquidados.
5. El precio de compra de un elemento (`purchasePriceCents`) es un dato de la ficha y **no** genera coste ni gasto: la compra normalmente ya está en Gastos. Queda fuera de los totales de mantenimiento y se muestra aparte como «Coste de adquisición».
6. Con Gastos desactivado todo funciona igual; los costes quedan `UNLINKED` y el núcleo ofrece «Pasar a Gastos» si se activa después.

### 8.6 Calendario

Las tareas, garantías, renovaciones y citas ya aparecen en el calendario como recordatorios. El proveedor de calendario del módulo aporta **solo lo que no es recordatorio**:

| `kind` | Qué | `id` |
|---|---|---|
| `maintenance.intervention` | Intervenciones realizadas en el rango (historial visible en el calendario) | `maintenance:intervention:<id>` |
| `maintenance.contract.start` | Fecha de inicio de un contrato | `maintenance:contract:<id>:start` |

### 8.7 Panel, búsqueda, actividad y exportación

- **Panel del hogar** (`dashboard` del descriptor): widget `maintenance.pending` (tareas vencidas y de los próximos 7 días, máximo 5, con casilla para completar) y widget `maintenance.openIssues` (recuento por gravedad). Órdenes 50 y 51. Los widgets no tienen datos propios: cada uno tiene un componente web (`widgets/` de `apps/web/src/modules/maintenance`, registrado en su `manifest.ts`) y otro nativo (`widgets/` de la aplicación) que obtienen los datos por rutas normales del contrato con los *hooks* compartidos (`tasks.list` con `dueBefore` y `limit=5` más `useCompleteTask`; `overview.get` para el recuento por gravedad). No hay «datos de widget» fuera del contrato.
- **Búsqueda** (`providers.search`): elementos (nombre, marca, modelo, número de serie), proveedores (nombre, oficio), contratos (nombre, compañía, número) e incidencias abiertas (título). Los contratos solo se devuelven si el miembro tiene `maintenance.contract.read`.
- **Actividad**: los eventos con `audit: true` (apartado 9.1) alimentan `core_activity`. Las fichas de elemento, incidencia y contrato muestran `<ActivityTimeline ref />` (web y aplicación); el resumen de cada entrada llega ya traducido del servidor.
- **Sincronización**: el módulo no es de nivel `replica`, así que no aporta `providers.sync` ni llama a `recordChange`.
- **Exportación** (`providers.export`; la pantalla de exportación del hogar es `solo web`): un JSON con todas las tablas del módulo para el hogar, con las referencias a miembros como `memberId` y `displayName`.

### 8.8 Relación con los demás módulos

| Módulo | Relación | Mecanismo |
|---|---|---|
| Gastos | Los costes de intervenciones y recibos se convierten en gastos repartibles | Servicio `costs` del núcleo (8.5) |
| Gastos | Los cargos recurrentes de suministros siguen siendo de Gastos | Ninguno en v1; aviso de posible duplicado en la interfaz (RF-MAN-47) |
| Listas | Comprar consumibles de una tarea | Futuro (RF-MAN-59, P-07) |
| Vehículos y Mascotas | Ambos tendrán proveedores propios (taller, veterinario) | Ninguno en v1: cada módulo tiene su agenda. Véase P-06 |

---

## 9. Eventos emitidos y consumidos

### 9.1 Emitidos

Nombre `maintenance.<entidad>.<verboEnPasado>`; el esquema zod de cada payload vive en `domain/types.ts` del paquete compartido y se declara en `events` del descriptor. Todos llevan `householdId` implícito en el contexto.

| Evento | Payload | `audit` | Cuándo |
|---|---|---|---|
| `maintenance.property.created` | `{ propertyId }` | sí | Alta de vivienda (también la de por defecto) |
| `maintenance.property.updated` | `{ propertyId }` | sí | Edición, con `changes` |
| `maintenance.property.archived` | `{ propertyId }` | sí | Archivado |
| `maintenance.asset.created` | `{ assetId, propertyId, categoryKey }` | sí | Alta de elemento |
| `maintenance.asset.updated` | `{ assetId }` | sí | Edición, con `changes` |
| `maintenance.asset.retired` | `{ assetId, retiredOn, replacedByAssetId? }` | sí | Retirada o sustitución |
| `maintenance.asset.deleted` | `{ assetId }` | sí | Borrado |
| `maintenance.warranty.recorded` | `{ warrantyId, assetId, endDate }` | sí | Alta o edición de garantía |
| `maintenance.task.created` | `{ taskId, assetId?, nextDueDate? }` | sí | Alta de tarea |
| `maintenance.task.updated` | `{ taskId }` | sí | Edición, posponer, pausar, reanudar, asignar (con `changes`) |
| `maintenance.task.completed` | `{ taskId, interventionId, performedOn, performedByMemberId?, nextDueDate? }` | sí | Ocurrencia completada |
| `maintenance.task.skipped` | `{ taskId, occurrenceSeq, nextDueDate? }` | sí | Ocurrencia saltada |
| `maintenance.task.deleted` | `{ taskId }` | sí | Borrado |
| `maintenance.issue.reported` | `{ issueId, propertyId, assetId?, severity }` | sí | Incidencia abierta |
| `maintenance.issue.updated` | `{ issueId, status }` | sí | Edición o cambio de estado, con `changes` |
| `maintenance.issue.resolved` | `{ issueId, resolvedOn, interventionId? }` | sí | Incidencia resuelta |
| `maintenance.issue.reopened` | `{ issueId }` | sí | Reapertura |
| `maintenance.issue.commented` | `{ issueId, commentId }` | no | Comentario nuevo |
| `maintenance.intervention.recorded` | `{ interventionId, kind, assetId?, taskId?, issueId?, providerId?, performedOn }` | sí | Intervención creada por cualquier vía |
| `maintenance.intervention.updated` | `{ interventionId }` | sí | Edición |
| `maintenance.intervention.deleted` | `{ interventionId }` | sí | Borrado |
| `maintenance.provider.created` | `{ providerId }` | sí | Alta de proveedor |
| `maintenance.provider.updated` | `{ providerId }` | no | Edición |
| `maintenance.contract.created` | `{ contractId, kind, renewalDate? }` | sí | Alta de contrato |
| `maintenance.contract.updated` | `{ contractId }` | sí | Edición, con `changes` (sirve de histórico de condiciones en v1) |
| `maintenance.contract.renewed` | `{ contractId, previousRenewalDate, renewalDate }` | sí | Renovación |
| `maintenance.contract.ended` | `{ contractId, endedOn }` | sí | Baja |
| `maintenance.contractBill.recorded` | `{ billId, contractId, issuedOn }` | sí | Recibo registrado |

Además, tras cada escritura se publica en tiempo real (`realtime.publish`) en el tema `maintenance.property.<propertyId>` un mensaje `{ entityType, entityId, action }` para refrescar listas abiertas en otros dispositivos. Los clientes lo reciben con `useLiveTopic` de `@fogarr/core/client` dentro de los *hooks* del módulo (la web, con `EventSource`; la aplicación, solo en primer plano) e invalidan las consultas afectadas.

### 9.2 Consumidos

| Evento | Manejador | Efecto | Idempotencia |
|---|---|---|---|
| `core.reminder.completed` | `server/on-reminder-completed.ts` | Si `kind = "maintenance.task"`: cierra la ocurrencia, crea la intervención y programa la siguiente (8.3, regla 3). Otros `kind`: nada | Restricción única `(taskId, taskOccurrenceSeq)` y `updateMany` condicional |
| `core.reminder.skipped` | `server/on-reminder-skipped.ts` | Si `kind = "maintenance.task"`: salta la ocurrencia | `updateMany` condicional por `occurrenceSeq` |
| `core.cost.updated` | `server/on-cost-updated.ts` | Actualiza `costCents` / `amountCents` de la intervención o el recibo de origen | Escritura del valor recibido (repetible) |
| `core.cost.detached` | `server/on-cost-detached.ts` | Conserva el importe; emite actividad informativa | Sin efecto si ya se procesó |
| `core.member.left` | `server/on-member-left.ts` | Quita al miembro de asignaciones de tareas e incidencias abiertas, avanza el turno de rotación si era el suyo, resincroniza recordatorios y notifica si una tarea queda sin asignados | Borrados y actualizaciones repetibles |
| `core.module.enabled` | `lifecycle.onEnable` (no por suscripción) | Crea la vivienda por defecto si no existe | `ensureDefaultProperty` comprueba antes de crear |

Todos se ejecutan como trabajos pg-boss (modo por defecto del bus), construyen su contexto con `systemContext(householdId)` y no asumen orden ni entrega única.

### 9.3 Trabajos

| Trabajo | Cron | Qué hace |
|---|---|---|
| `maintenance.reminders.reconcile` | `30 3 * * *` | Por cada hogar con el módulo activo: asegura que cada tarea activa, garantía vigente y contrato activo con fecha tiene su recordatorio, y cancela los de entidades archivadas, retiradas o dadas de baja |

---

## 10. Requisitos no funcionales

| ID | Requisito | Verificación |
|---|---|---|
| RNF-MAN-01 | **Aislamiento entre hogares.** Ninguna lectura ni escritura cruza de hogar; identificadores ajenos devuelven 404 | Test de integración con `expectTenantIsolation()` sobre todas las rutas del apartado 5.1. Caso específico: el catálogo de plantillas de sistema se lee sin filtro de hogar pero nunca devuelve plantillas de otro hogar |
| RNF-MAN-02 | **Permisos.** Cada ruta de escritura rechaza un rol insuficiente (403) y un módulo desactivado (404) | Un caso por ruta, generado a partir de la tabla de rutas |
| RNF-MAN-03 | **Idempotencia.** Completar una tarea dos veces, recibir dos veces un evento o reintentar una creación con la misma `Idempotency-Key` no duplica nada | Tests de integración de `completeTask` concurrente (dos peticiones simultáneas → una intervención) y de los manejadores de eventos ejecutados dos veces |
| RNF-MAN-04 | **Corrección de fechas.** «Hoy», «vencida» y las siguientes fechas se calculan en la zona del hogar con fechas civiles; nunca se convierte una fecha civil a `Date` para comparar | Tests unitarios de `schedule.ts` con casos de fin de mes, año bisiesto, cambio de hora y hogares en zonas distintas de UTC |
| RNF-MAN-05 | **Rendimiento.** Pantalla de inicio y listados en menos de 300 ms de servidor (p95) con 5 viviendas, 500 elementos, 300 tareas, 5.000 intervenciones y 100 contratos, en un equipo modesto (Raspberry Pi 4) | Test de integración con datos generados; ninguna consulta N+1 (adjuntos con `listForMany`, entidades con `resolveEntities` por lotes) |
| RNF-MAN-06 | **Paginación** por cursor en todos los listados, máximo 100, orden estable | Tests de las rutas `GET` |
| RNF-MAN-07 | **Uso en móvil.** Flujos F-01 a F-03 completos en la web en un viewport de 360 px, con objetivos táctiles ≥ 44 px y sin desplazamiento horizontal, y completos también en la aplicación de Android e iOS | Web: Playwright en viewport móvil y de escritorio, `apps/web/e2e/maintenance/asset-and-task.spec.ts`, `complete-task.spec.ts`, `issue-to-repair.spec.ts`. Aplicación: pruebas de pantalla con `jest-expo` y cliente de API simulado, más la lista de comprobación manual en un Android y un iPhone reales (cámara, aviso push que abre la tarea, consulta sin conexión) |
| RNF-MAN-08 | **Accesibilidad.** Navegable con teclado y lector de pantalla; el estado de garantía y la gravedad no se comunican solo con color. En la aplicación: etiquetas de accesibilidad en controles sin texto y respeto del tamaño de letra del sistema | Revisión con axe en las pruebas e2e de la web; revisión manual con TalkBack y VoiceOver en la aplicación |
| RNF-MAN-09 | **Internacionalización.** Ningún texto en el código; catálogos y plantillas de sistema traducidos por clave; `es.json` completo, `gl.json` y `en.json` con la misma estructura, en `packages/modules/maintenance/src/i18n` (una sola vez para web y aplicación). Notificaciones, actividad y títulos de entidad los traduce el servidor | `pnpm i18n:check` |
| RNF-MAN-10 | **Sin dependencias externas.** El módulo no llama a ningún servicio de terceros y funciona sin SMTP, sin push (`FOGARR_PUSH=off`) y sin OCR. El único tercero posible, el servicio push, lo gestiona el núcleo | Revisión; las pruebas no hacen red |
| RNF-MAN-11 | **Funciona sin Gastos.** Con `expenses` desactivado se registran costes y los totales son correctos | Test de integración con el módulo de Gastos desactivado en el hogar de prueba |
| RNF-MAN-12 | **Límites del módulo.** No importa de otros módulos en ninguna de sus partes (paquete, servidor, web, aplicación); `domain/` es puro; el paquete `@fogarr/module-maintenance` no depende de ninguna plataforma (ni Hono, ni React DOM, ni React Native, ni Kysely, ni `pg`) | `pnpm lint:boundaries` |
| RNF-MAN-13 | **Privacidad.** No se registran en el log números de serie, números de contrato, direcciones ni importes. Las fotos pierden sus metadatos de ubicación (lo hace el núcleo al normalizar) | Revisión de las llamadas a `logger` |
| RNF-MAN-14 | **Validación.** Toda entrada pasa por zod; `details` de contrato y `specs` de elemento tienen esquema y tope de tamaño (8 KB); `manualUrl` y `website` solo admiten `http` y `https` | Tests unitarios de los esquemas |
| RNF-MAN-15 | **Integridad al desactivar.** Desactivar el módulo no borra nada; reactivarlo recupera datos y recordatorios | Test de integración: desactivar, reactivar y ejecutar la reconciliación |
| RNF-MAN-16 | **Cobertura de la lógica pura.** `schedule`, `rotation`, `warranty`, `contract` e `issue-transitions` con pruebas exhaustivas, incluidos datos generados para la invariante «la siguiente fecha es siempre posterior a la de realización» | Vitest |
| RNF-MAN-17 | **Compatibilidad de la API.** El contrato del módulo solo cambia de forma aditiva dentro de `/api/v1`; toda ruta declara `module`, `permission` y `since`; los enumerados de salida son abiertos. Una aplicación más antigua que el servidor sigue funcionando (ignora campos y valores nuevos) y una más nueva oculta lo que el servidor no tiene | `pnpm api:check` y tests del contrato en `packages/api`; `useServerSupports` en la aplicación para todo lo posterior a la revisión inicial |
| RNF-MAN-18 | **Paridad entre clientes.** La web hace todo; la aplicación tiene todas las pantallas `web + app` del apartado 6.1 y abre el resto en la web. Ninguna regla, validación ni cálculo se escribe dos veces: viven en `domain/` y `client/` del paquete | Las rutas se prueban a través del cliente tipado del contrato; `apps/web/src/modules/registry.test.ts` y `apps/mobile/src/modules/registry.test.ts`; revisión: las pantallas no contienen lógica |
| RNF-MAN-19 | **Sin conexión en la aplicación.** Nivel `cache`: lo ya consultado se ve sin conexión con su marca de antigüedad; ninguna escritura del módulo se intenta ni se pierde en silencio | Prueba de pantalla con la red simulada como caída: datos de la caché visibles y controles de escritura desactivados |

Casos de prueba obligatorios adicionales (resumen para el plan de implementación):

1. Tarea trimestral con anclaje `COMPLETION` completada con 10 días de retraso: la siguiente fecha es la de realización más 3 meses.
2. Tarea anual con anclaje `DUE` completada con 14 meses de retraso: la siguiente fecha es la del ciclo siguiente a la realización, no dos ocurrencias seguidas.
3. Tarea mensual anclada al día 31: febrero cae en el último día y marzo vuelve al 31.
4. Rotación entre tres miembros con una ocurrencia saltada y una baja de miembro en medio.
5. Completar desde el módulo y recibir después `core.reminder.completed` de la misma ocurrencia: una sola intervención.
6. Editar en Gastos el importe de un gasto enlazado a una intervención: el informe de costes refleja el nuevo importe.
7. Archivar una vivienda con tareas activas: no queda ningún recordatorio pendiente; al desarchivar reaparecen.
8. Mover un elemento de vivienda: sus tareas y garantías van con él; las intervenciones pasadas conservan la vivienda original.
9. Miembro `LIMITED` con acceso `WRITE`: completa una tarea y abre una incidencia; no ve importes ni contratos; recibe 403 al crear un elemento.
10. La misma tarea completada desde la aplicación (credencial de dispositivo) y desde la web (cookie) produce el mismo resultado y los mismos permisos; con el dispositivo revocado la llamada recibe 401 `DEVICE_REVOKED`.
11. Una respuesta con un valor de enumerado desconocido (por ejemplo, un `kind` de intervención añadido en una revisión posterior) no rompe los *hooks* ni las pantallas: se pinta con la rama por defecto.

---

## 11. Preguntas abiertas para el usuario

### 11.1 Decisiones de producto

| N.º | Pregunta | Propuesta de esta especificación |
|---|---|---|
| P-01 | ¿Las **tareas domésticas cotidianas** (limpieza semanal, basura, lavadoras) deben entrar en este módulo? | No: aquí solo el mantenimiento de la vivienda y sus equipos. Si las quieres, el motor de tareas (periodicidad, rotación) ya sirve y bastaría una vista «Tareas de casa»; conviene decidirlo antes de implementar para no rehacer la navegación |
| P-02 | ¿Hace falta **privacidad dentro del hogar** en este módulo (contratos o documentos que solo vean los adultos)? | Se resuelve por rol: `LIMITED` no ve contratos ni importes. No hay registros privados entre adultos |
| P-03 | **Recibos de suministros**: ¿los quieres registrar aquí (con consumo) o te basta con el gasto recurrente en Gastos? | Aquí en v1, con la casilla «Añadir a Gastos» desmarcada para no duplicar. Si no vas a apuntar consumos, se puede dejar para más adelante y aligerar el módulo |
| P-04 | **Garantía legal por defecto**: se proponen 36 meses (lo vigente en España para compras desde 2022), configurable por hogar. Al ser un proyecto para terceros de otros países, ¿prefieres que no se proponga nada por defecto? | Proponer 36 meses, editable y desactivable en ajustes |
| P-05 | **Plantillas con periodicidad legal** (revisión de caldera, inspección de gas): las periodicidades obligatorias cambian por país y comunidad autónoma. ¿Vale mostrarlas como orientativas, sin afirmar obligación legal? | Sí: orientativas, con una nota fija en la interfaz |
| P-06 | **Agenda de proveedores**: Vehículos (taller) y Mascotas (veterinario) también necesitan contactos. ¿Una agenda única del hogar en el núcleo o una por módulo? | En esta pasada, una por módulo (no hay servicio de contactos en el núcleo). Si prefieres agenda única, hay que añadir un servicio `contacts` al núcleo y esta tabla desaparecería |
| P-07 | **Consumibles a la lista de la compra** (sal, filtros) desde una tarea: ¿es prioritario? | Futuro. Requiere que el núcleo defina cómo un módulo pide añadir un elemento a una lista sin importar de Listas |
| P-08 | **Crear un elemento desde un gasto** ya registrado (la compra de un electrodoméstico con su ticket): ¿es prioritario? | Futuro. Requiere un punto de extensión del núcleo en la ficha del gasto |
| P-09 | **Uso sin cobertura** (trastero, sótano, segunda residencia sin wifi): ¿necesitas completar tareas o apuntar incidencias sin conexión? | v1 con nivel `cache` en la aplicación: lo ya consultado se ve sin conexión y no se escribe desde el módulo (la web no funciona sin conexión). Si es importante, el módulo sube a nivel `queue` y la aplicación encola «completar tarea» y «abrir incidencia» en la cola de escrituras del núcleo (apartado 6.4) |
| P-10 | **Vivienda alquilada a terceros**: ¿quieres algo más que registrarla (inquilinos, rentas, fianza)? | No en esta pasada |
| P-11 | ¿Qué **datos reales** quieres cargar primero? Si ya tienes una hoja de cálculo con electrodomésticos o contratos, se puede priorizar una importación CSV | Sin importación en v1; alta manual y MCP |
| P-12 | **Qué pantallas lleva la aplicación**: ¿te vale que viviendas y estancias, plantillas, biblioteca de documentos e informes de costes sean `solo web`? | Sí: la aplicación cubre consultar, completar, avisar de averías, dar de alta elementos y contratos y llamar a proveedores (apartado 6.1). Si quieres la biblioteca de documentos en el móvil, se marca `web + app` |
| P-13 | **Texto de los avisos push**: por defecto el aviso del sistema es genérico («Mantenimiento · Tienes un aviso nuevo») y no muestra «Limpiar filtros del aire» hasta abrirlo. ¿Prefieres el texto completo en tu instancia? | **Resuelta** (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 7): activos con contenido genérico por defecto. Sigue siendo un ajuste de instancia (`FOGARR_PUSH_CONTENT`); este módulo es de los que más ganan con `full` |

### 11.2 Puntos que deben confirmarse con el núcleo y con otros módulos

| N.º | Punto | Supuesto usado aquí |
|---|---|---|
| N-01 | **Formato del documento**: la ubicación ya coincide con `02-arquitectura-modular.md` (apartado 8: `docs/spec/`), pero su lista de comprobación tiene doce puntos en otro orden; esta especificación conserva el formato de once apartados para no renumerar | Se cubren los doce puntos: objetivo (1), modelo (4), descriptor y manifiesto de servidor (5.3, 7, 8.1, 9), reglas de `domain/` y cuáles se ejecutan en los clientes (5.2), contrato de API (5.1), *hooks* compartidos (5.5), pantallas `web + app` / `solo web` (6.1 a 6.3), sin conexión (6.4), servicios del núcleo con el texto del aviso push (8), MCP (5.4), pruebas (10) y migración (4.10) |
| N-02 | **Quién gobierna la periodicidad**: el núcleo ofrece recordatorios recurrentes; este módulo usa recordatorios sin recurrencia, uno por ocurrencia (apartado 8.3) | Válido con el contrato actual. Si la especificación del núcleo prefiere que la recurrencia viva en el recordatorio, habría que mover allí la rotación de asignados |
| N-03 | **Payload de `core.reminder.completed` y `core.reminder.skipped`** — *resuelto* | `{ reminderId, ref?, kind, dedupeKey?, completedOn?, completedByMemberId?, nextReminderId? }` (`02-arquitectura-modular.md` §6.4; `01-nucleo.md` §9.1); `refModule`, `refType` y `refId` van dentro de `ref` |
| N-04 | **Semántica de `reminders.upsert`** con un `dedupeKey` existente | Actualiza fecha, título, antelaciones y asignados del recordatorio pendiente |
| N-05 | **`categoryHint`** de los costes | `home` para intervenciones y `utilities` para recibos; el módulo de Gastos debe mapearlas a sus categorías de sistema |
| N-06 | **Permisos al crear el gasto** desde `recordCost` cuando el miembro no puede crear gastos o el hogar no admite escrituras — *resuelto* | El núcleo deja el coste `UNLINKED`, devuelve el aviso `COST_NOT_LINKED` y la intervención se guarda (`02-arquitectura-modular.md` §6.8, regla 7; `01-nucleo.md` RF-NUC-129). La pantalla muestra «No se ha podido añadir a Gastos» |
| N-07 | **Órdenes de navegación** secundarios (51–54) y de widgets (50–51), y cómo pinta la aplicación las entradas `secondary` | El validador del registro admite un rango de diez por módulo; la aplicación muestra las entradas secundarias como pestañas dentro del módulo |
| N-08 | **Papeles de adjunto**: se distinguen manuales, pólizas y certificados solo por `title` y por la entidad a la que se enlazan | Suficiente para v1. Un papel `manual` propio en el núcleo simplificaría la biblioteca de documentos |
| N-09 | **Preferencia de vivienda seleccionada** por usuario | Se guarda en cada cliente (`localStorage` en la web, almacén `kv` en la aplicación) y no se sincroniza entre dispositivos; no hay preferencias de usuario por módulo en el núcleo |
| N-10 | **Enlace de entidades sin ficha propia**: `EntityDef.href` del descriptor solo recibe el identificador, y las garantías y los recibos se ven dentro de la ficha de su elemento o contrato | *Resuelto*: el resolutor de entidades devuelve el `href` de la ficha del padre y, como respaldo, se usa la convención única `/maintenance/go/{entityType}/{entityId}` en ambos clientes (`02-arquitectura-modular.md` §6.11), con los procedimientos `warranties.get` y `bills.get`. |
| N-11 | **Completar un recordatorio sin conexión**: `05-clientes-y-api.md` (apartado 6.1) cuenta «completar un recordatorio» entre las acciones que el núcleo encola | Si la especificación del núcleo marca esa ruta `offline: true`, completar una tarea sin cobertura funciona desde la lista de recordatorios sin cambios en este módulo (apartado 6.4). Si no, no hay ninguna escritura de Mantenimiento sin conexión en v1 |
| N-12 | **Botones de acción en la notificación del sistema** («Hecho» sin abrir la aplicación) | No forman parte de v1: el aviso abre la tarea. Sería una capacidad del núcleo de la aplicación, no de este módulo |
