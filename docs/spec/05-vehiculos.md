# 05 · Módulo de Vehículos (`vehicles`)

> Estado: **borrador para revisión**. Módulo **NUEVO**: killbill no tiene nada equivalente (allí un repostaje o una factura de taller es un gasto más de la categoría `transport`). Todo lo que aquí se describe es funcionalidad nueva salvo el enlace «gasto asociado», que se apoya en el módulo de Gastos a través del servicio `costs` del núcleo.
>
> Documentos normativos que esta especificación respeta (revisión 3: servidor Hono + web React/Vite + aplicación Expo; `docs/decisiones/0003-servidor-hono-y-web-vite.md`): `docs/arquitectura/01-stack.md`, `02-arquitectura-modular.md` (contrato de módulo en cuatro sitios, servicios del núcleo), `03-tenancy-y-seguridad.md` (hogar, roles, aislamiento, dispositivos), `04-convenciones.md` (nombres, importes, fechas, pruebas) y `05-clientes-y-api.md` (clientes, contrato de API, compatibilidad, push, uso sin conexión). Si algo de este documento contradice a aquellos, mandan aquellos.

Identificador del módulo: `vehicles` · paquete compartido `@fogarr/module-vehicles` · prefijo de tabla `vehicles_` · páginas y pantallas en `/h/{householdId}/vehicles` (misma jerarquía en la web y en la aplicación) · API en `/api/v1/households/{householdId}/vehicles` · icono `Car` · orden de navegación 40 · tipos de hogar permitidos: `HOME` (activo por defecto) · nivel sin conexión: `cache`.

Clientes: el módulo se usa desde la **web** (completa) y desde la **aplicación** de Android e iOS (uso diario; apartado 6). Las dos consumen la misma API, que es el único camino de lectura y de escritura.

---

## 1. Propósito y alcance

### 1.1 Propósito

Tener en un solo sitio todo lo que hoy se reparte entre la guantera, el correo, una app de repostajes y la memoria de alguien: qué vehículos tiene el hogar, cuántos kilómetros llevan, cuánto consumen, qué mantenimiento toca y cuándo, cuándo vencen la ITV, el seguro y el impuesto, qué averías y multas ha habido, dónde están los papeles y **cuánto cuesta de verdad cada vehículo**.

El módulo sirve para cualquier cosa con ruedas que el hogar mantenga: turismos, furgonetas, autocaravanas, motos, ciclomotores, bicicletas, bicicletas eléctricas, patinetes y remolques. Los campos y las secciones se adaptan al tipo (una bicicleta no tiene matrícula, ITV ni repostajes).

El contexto por defecto es el español (ITV, IVTM, distintivo ambiental de la DGT, formato de matrícula), pero está encapsulado en un **perfil de país** configurable por hogar; con el perfil `GENERIC` el módulo funciona con términos neutros y sin reglas nacionales.

### 1.2 Qué entra

- Ficha del vehículo: identificación, datos técnicos, compra y venta, foto, datos de consulta rápida (medida y presión de neumáticos, tipo de aceite).
- Histórico del cuentakilómetros.
- Repostajes y recargas eléctricas con cálculo de consumo y de coste por kilómetro.
- Plan de mantenimiento programado por kilómetros, por tiempo o por ambos (lo que ocurra antes), con plantillas por tipo de vehículo.
- Historial de intervenciones: mantenimientos, reparaciones, neumáticos, chapa.
- Averías (incidencias abiertas hasta que se reparan).
- ITV (o inspección técnica equivalente): historial, resultado y próxima fecha.
- Pólizas de seguro y su renovación.
- Impuesto de circulación (IVTM en España) año a año.
- Multas: importe, pronto pago, puntos, conductor, estado.
- Otros costes: aparcamiento, peajes, lavado, accesorios, financiación.
- Documentos del vehículo con fecha de caducidad opcional.
- Conductores habituales (miembros del hogar).
- Recordatorios de todo lo anterior a través del servicio de recordatorios del núcleo.
- Coste total de propiedad (TCO) y desglose de costes; cada coste puede convertirse en un gasto repartible del módulo de Gastos.

### 1.3 Qué no entra

| Fuera de alcance | Dónde se resuelve o por qué |
|---|---|
| Repartir un coste entre miembros, saldos y liquidaciones | Módulo de Gastos. Vehículos solo registra el coste y ofrece el enlace «Ajustar reparto» (`02-arquitectura-modular.md`, apartado 6.8) |
| Mantenimiento de la casa y de sus aparatos (caldera, electrodomésticos) | Módulo de Mantenimiento. El mantenimiento **de vehículos** vive aquí, no allí |
| Lectura automática de datos del coche (OBD-II, API del fabricante, telemetría) | No previsto: exige hardware o servicios externos, contrario a «auto-alojado sin depender de nadie» |
| Registro de trayectos, GPS, libro de ruta, kilometraje deducible | No previsto en esta pasada (véase pregunta abierta 11) |
| Consulta en línea a la DGT, a la sede del ayuntamiento, precios de carburantes o tasación | No previsto: sin llamadas a servicios externos no configurados |
| Reserva o calendario de uso del coche entre miembros | Futuro (RF-VEH-47) |
| Gestión de flotas, conductores externos, vehículos de empresa con facturación | Fuera del producto |
| Permiso de conducir de cada miembro (caducidad, puntos) | Futuro (RF-VEH-46) |
| OCR del ticket de la gasolinera para rellenar el repostaje | Futuro (RF-VEH-44): hoy el OCR pertenece a Gastos y un módulo no puede importar de otro |

---

## 2. Personas y casos de uso

| Persona | Descripción | Qué necesita del módulo |
|---|---|---|
| **Marta, la que lleva los papeles** (rol `OWNER` o `ADMIN`) | Se ocupa de seguros, ITV e impuestos de los dos coches de casa | Que nada venza sin aviso; encontrar la póliza o la ficha técnica en 10 segundos; saber cuánto cuesta cada coche al año |
| **Dani, el conductor habitual** (rol `MEMBER`) | Usa el coche a diario y es quien reposta | Apuntar un repostaje en la gasolinera en menos de 20 segundos con el móvil; ver el consumo; saber cuándo toca el aceite |
| **Lucía, hija con carné reciente** (rol `LIMITED` con acceso `WRITE` al módulo) | Usa el coche pequeño de vez en cuando | Apuntar repostajes y kilómetros, avisar de una avería con una foto; no tocar pólizas ni borrar nada |
| **Andrés, motero y ciclista** (rol `MEMBER`) | Tiene una moto y dos bicicletas | Mantenimiento por kilómetros de la moto (cadena, aceite) y por tiempo de las bicis; sin campos de coche que no aplican |
| **Persona que instala fogarr fuera de España** | Usa la instancia en otro país | Términos neutros, sin reglas de ITV españolas, mismas funciones |
| **Agente MCP** | Asistente conectado por `/api/mcp` | Apuntar un repostaje por voz, preguntar «¿cuándo pasa la ITV el León?» |

Casos de uso principales:

| # | Caso de uso | Actor | Requisitos |
|---|---|---|---|
| CU-01 | Dar de alta un vehículo en un minuto con lo imprescindible y completar el resto después | Marta | RF-VEH-01, 02, 03 |
| CU-02 | Apuntar un repostaje en la gasolinera y, con la misma acción, generar el gasto a repartir | Dani | RF-VEH-08, 09, 39 |
| CU-03 | Ver el consumo medio y el coste por kilómetro del último año | Dani | RF-VEH-10, 11 |
| CU-04 | Recibir el aviso «cambio de aceite en unos 800 km o antes del 15 de marzo» | Dani | RF-VEH-13, 14, 15, 36 |
| CU-05 | Registrar la factura del taller, marcar qué operaciones del plan se han hecho y reiniciar sus contadores | Marta | RF-VEH-16, 17 |
| CU-06 | Recibir aviso un mes antes de la ITV, registrar el resultado y que se calcule la siguiente | Marta | RF-VEH-20, 21, 22 |
| CU-07 | Recibir aviso 45 días antes de que venza el seguro para poder comparar y cambiar | Marta | RF-VEH-23, 24 |
| CU-08 | Apuntar una multa y que avise antes de que acabe el pronto pago | Marta | RF-VEH-27, 28 |
| CU-09 | Avisar de una avería con una foto y que el resto de la casa se entere | Lucía | RF-VEH-18, 19 |
| CU-10 | Enseñar la póliza o el permiso de circulación desde el móvil | Cualquiera | RF-VEH-30, 31 |
| CU-11 | Saber cuánto ha costado el coche desde que se compró y cuánto cuesta por kilómetro | Marta | RF-VEH-40, 41 |
| CU-12 | Vender el coche: archivarlo, conservar el historial y dejar de recibir avisos | Marta | RF-VEH-04 |
| CU-13 | Llevar el mantenimiento de una bicicleta sin cuentakilómetros | Andrés | RF-VEH-02, 13 |

---

## 3. Requisitos funcionales

Prioridades: **MVP** (primera versión utilizable del módulo), **v1** (versión 1.0 pública), **futuro** (identificado, sin fecha). Todos los requisitos son NUEVOS respecto a killbill.

Los requisitos describen comportamiento del servidor y de la API, y por tanto valen igual para la web y para la aplicación; donde un criterio habla de «el formulario» o de «la ficha», se refiere a los dos clientes salvo que el apartado 6 marque la pantalla como `solo web`. Vehículos se construye en la fase 6 del orden de `05-clientes-y-api.md` (apartado 8.1), cuando la carcasa de la aplicación ya existe: una prioridad (MVP o v1) no se da por terminada solo con la web, sino con contrato, servidor, web y las pantallas `web + app` que le correspondan.

Convenciones de los criterios de aceptación: «422 `CÓDIGO`» significa respuesta HTTP 422 con ese código en el formato de error de la API (`{ defined: true, code, status, message, data? }`, `05-clientes-y-api.md`, apartado 2.2); «el vehículo» es siempre uno del hogar de la URL; las rutas se citan sin el prefijo `/api/v1/households/{householdId}/vehicles`.

### 3.1 Ficha y garaje

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-01 | **Alta de vehículo.** Crear un vehículo con tipo y nombre como únicos campos obligatorios; el resto de la ficha (matrícula, marca, modelo, versión, año, bastidor, combustible, fecha de primera matriculación, color, cilindrada, potencia, potencia fiscal, capacidad de depósito o de batería) es opcional | MVP | (a) `contract.vehicles.vehicles.create` (`POST /vehicles`) con `{ type: "CAR", name: "León" }` devuelve 201 y el vehículo aparece en el garaje. (b) La matrícula se guarda normalizada (mayúsculas, sin espacios ni guiones). (c) Dos vehículos no archivados del mismo hogar no pueden compartir matrícula: 409 `VEHICLE_PLATE_TAKEN`. (d) Un bastidor de 17 caracteres con `I`, `O` o `Q` produce un aviso no bloqueante `VIN_SUSPICIOUS`; con otra longitud se acepta como número de serie. (e) Se emite `vehicles.vehicle.created` |
| RF-VEH-02 | **Tipos de vehículo y adaptación de la ficha.** Tipos: `CAR`, `VAN`, `MOTORHOME`, `MOTORCYCLE`, `MOPED`, `BICYCLE`, `EBIKE`, `KICK_SCOOTER`, `TRAILER`, `OTHER`. Cada tipo define qué secciones aplican (tabla 3.10) | MVP | (a) Una `BICYCLE` se crea sin matrícula ni combustible (`fuelType = NONE`), con `tracksOdometer = false`, y su ficha no muestra Repostajes, ITV, Seguro ni Impuesto. (b) Cualquier sección oculta puede activarse a mano en la edición del vehículo (p. ej. seguro de una bicicleta eléctrica). (c) Para `EBIKE` y `KICK_SCOOTER` el combustible por defecto es `ELECTRIC` |
| RF-VEH-03 | **Garaje.** Lista de vehículos del hogar con foto o icono, nombre, matrícula, kilómetros actuales y hasta tres indicadores de estado (vencido, próximo, avería abierta) | MVP | (a) Los vehículos archivados no aparecen salvo con el filtro «Archivados». (b) El orden es: primero los que tienen algo vencido, luego por nombre. (c) Con un solo vehículo, entrar al módulo lleva directamente a su ficha |
| RF-VEH-04 | **Archivar por venta o baja.** Archivar un vehículo indicando opcionalmente fecha, motivo (`SOLD`, `SCRAPPED`, `OTHER`), precio de venta y kilómetros finales. Reversible | MVP | (a) Al archivar se cancelan todos sus recordatorios pendientes (`reminders.cancelFor`) y sus planes dejan de recalcularse. (b) El historial, los costes y los documentos siguen consultables en solo lectura. (c) «Restaurar» lo devuelve al garaje y regenera los recordatorios en la siguiente sincronización. (d) El precio de venta entra en el cálculo del TCO (RF-VEH-40) |
| RF-VEH-05 | **Borrado definitivo.** Solo `ADMIN` o superior, con confirmación escribiendo el nombre del vehículo | v1 | (a) Se eliminan todas sus filas, se llama a `costs.removeCost` por cada coste (los gastos ya liquidados no se borran, quedan sin procedencia) y se desenlazan sus adjuntos. (b) Un `MEMBER` recibe 403 |
| RF-VEH-06 | **Foto y datos de consulta rápida.** Foto del vehículo y una tarjeta de «datos útiles»: medida de neumáticos, presiones, especificación y capacidad de aceite, texto libre | v1 | (a) La foto se sube con el servicio de adjuntos y se enlaza al vehículo con rol `avatar`. (b) Los datos útiles se ven en la pestaña Resumen sin entrar a editar |

### 3.2 Cuentakilómetros

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-07 | **Histórico de lecturas.** Cada lectura tiene fecha, kilómetros y origen (`MANUAL`, `REFUEL`, `SERVICE`, `INSPECTION`, `ISSUE`, `PURCHASE`, `SALE`). Registrar un repostaje, una intervención, una ITV o una avería con kilómetros crea la lectura automáticamente. Se mantiene en la ficha el valor actual (`currentOdometerKm`) | MVP | (a) Una lectura menor que otra de fecha anterior, o mayor que otra de fecha posterior, se rechaza con 422 `ODOMETER_INCONSISTENT` e incluye en `data` la lectura con la que choca. (b) Editar o borrar el registro de origen actualiza o borra su lectura. (c) Un salto superior a 2.000 km por día respecto a la lectura anterior devuelve el aviso no bloqueante `ODOMETER_JUMP`. (d) `currentOdometerKm` es siempre la lectura de fecha más reciente. (e) Tras cada alta se recalculan los planes del vehículo (RF-VEH-14) |
| RF-VEH-07b | **Estimación de uso.** El módulo estima los kilómetros diarios a partir de las lecturas de los últimos 365 días; si no hay datos suficientes usa los kilómetros anuales que declare el usuario (`estimatedAnnualKm`) | MVP | (a) Con al menos dos lecturas separadas 14 días o más dentro de la ventana, la estimación es `(km última − km primera) / días entre ambas`. (b) Sin datos suficientes y sin `estimatedAnnualKm`, la estimación es nula y los vencimientos por kilómetros se muestran solo como «faltan X km», sin fecha |
| RF-VEH-07c | **Aviso de lectura antigua.** Si un vehículo con planes por kilómetros lleva más de N días sin lectura (ajuste `odometerNudgeDays`, por defecto 60; 0 lo desactiva), se notifica al conductor principal para que la actualice | v1 | (a) Una notificación como máximo cada N días por vehículo (clave de deduplicación por vehículo y periodo). (b) La notificación abre directamente el formulario de lectura |

### 3.3 Repostajes y recargas

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-08 | **Registrar repostaje o recarga.** Campos: fecha, tipo de energía, cantidad, importe total, precio por unidad, kilómetros, depósito lleno (sí/no), «me faltó apuntar el anterior», estación (texto con sugerencias de valores previos), notas. La unidad depende de la energía: litros (gasolina, diésel, GLP), kilogramos (GNC, hidrógeno), kWh (electricidad) | MVP | (a) Introduciendo dos de los tres valores (cantidad, precio por unidad, total) el formulario calcula el tercero; el servidor valida que `cantidad × precio` y el total difieran como máximo 2 céntimos o un 1 %, y si no devuelve 422 `REFUEL_AMOUNTS_MISMATCH`. (b) El tipo de energía por defecto es el del vehículo y solo se ofrecen las energías compatibles con su `fuelType` (un híbrido enchufable ofrece combustible y electricidad). (c) Los kilómetros son opcionales, pero sin ellos el repostaje no cierra tramo de consumo. (d) El formulario se abre con la fecha de hoy, el vehículo usado por última vez por ese miembro y el foco en kilómetros. (e) La creación acepta `Idempotency-Key`; repetir la petición no duplica |
| RF-VEH-09 | **Coste del repostaje como gasto asociado.** El importe se registra como coste del núcleo y, si Gastos está activo y el usuario no desmarca la casilla, se crea el gasto | MVP | Véase RF-VEH-39. Además: (a) el ticket se puede fotografiar y adjuntar (rol `receipt`) y, si se crea gasto, el adjunto queda enlazado también al gasto |
| RF-VEH-10 | **Cálculo de consumo.** Método de depósito lleno a depósito lleno (apartado 3.11), por tipo de energía. Unidad según ajuste del hogar: L/100 km (o kWh/100 km, kg/100 km) o km/L | MVP | (a) Con llenos en 10.000 km (40 L) y 10.600 km (38,4 L), el consumo del segundo es 6,40 L/100 km. (b) Un repostaje parcial entre dos llenos suma su cantidad al tramo. (c) Un repostaje marcado «me faltó apuntar el anterior» invalida el tramo que cierra y, si es lleno, abre el siguiente. (d) El consumo medio de un periodo es la suma de cantidades entre la suma de distancias de los tramos válidos, no la media de medias. (e) Editar o borrar un repostaje recalcula los tramos afectados |
| RF-VEH-11 | **Estadísticas de consumo.** Por vehículo y rango de fechas: consumo medio, último, mejor y peor tramo; coste por kilómetro de energía; precio medio por unidad; gasto en energía por mes; gráfica de evolución | v1 | (a) Los rangos predefinidos son 3 meses, 12 meses, año natural y todo. (b) Para vehículos con dos energías se muestran las dos series y el coste por kilómetro combinado como cifra principal. (c) Sin ningún tramo válido se muestra un estado vacío que explica qué hace falta (dos llenos con kilómetros) |
| RF-VEH-12 | **Datos específicos de recarga.** Tipo de recarga (`HOME`, `PUBLIC_AC`, `PUBLIC_DC`) y posibilidad de importe cero o estimado con una tarifa doméstica por kWh configurada en el vehículo | v1 | (a) Si el vehículo tiene `homeElectricityPriceMillis` y la recarga es `HOME` sin importe, el formulario propone `kWh × tarifa`. (b) Las recargas `HOME` proponen la casilla «Añadir a Gastos» desmarcada (ya está en la factura de la luz) |

### 3.4 Mantenimiento programado e intervenciones

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-13 | **Planes de mantenimiento.** Cada plan es una operación periódica de un vehículo con intervalo en kilómetros, en meses o en ambos (vence lo que ocurra antes), y el punto de partida (fecha y kilómetros de la última vez) | MVP | (a) No se puede crear un plan sin ningún intervalo: 422. (b) Un plan solo por kilómetros en un vehículo con `tracksOdometer = false` se rechaza con 422 `PLAN_REQUIRES_ODOMETER`. (c) Si no se indica la última vez, se toma la fecha de alta del plan y los kilómetros actuales, y el plan lo muestra como «punto de partida estimado» |
| RF-VEH-14 | **Cálculo de vencimiento y estado.** Para cada plan: próximos kilómetros, próxima fecha, fecha estimada del vencimiento por kilómetros y estado `OK`, `DUE_SOON` u `OVERDUE` (apartado 3.12) | MVP | (a) Con intervalo 15.000 km / 12 meses, última vez 01-03-2026 a 60.000 km, vence a 75.000 km o el 01-03-2027. (b) Con 74.200 km actuales y umbral de 1.000 km el estado es `DUE_SOON`. (c) Con 75.001 km o fecha posterior al 01-03-2027 es `OVERDUE`. (d) El estado se recalcula al registrar una lectura, una intervención, al editar el plan y una vez al día |
| RF-VEH-15 | **Plantillas de plan.** Catálogo en código de operaciones habituales por tipo de vehículo y combustible (aceite, filtros, líquido de frenos, correa de distribución, neumáticos, bujías, batería, cadena…), con intervalos orientativos editables. Al dar de alta un vehículo se ofrece crear los planes sugeridos | v1 | (a) Un coche eléctrico no recibe sugerencias de aceite, bujías ni correa. (b) El usuario elige cuáles crear y puede cambiar los intervalos antes de guardar. (c) Siempre se puede crear un plan personalizado con título libre. (d) Los nombres de las plantillas se traducen con i18n mediante su clave estable |
| RF-VEH-16 | **Registrar intervención.** Tipos: `MAINTENANCE`, `REPAIR`, `TYRES`, `BODYWORK`, `OTHER`. Campos: fecha, kilómetros, título, taller (texto con sugerencias) o «hecho por mí», descripción, importe, garantía de la reparación (hasta fecha o hasta kilómetros), adjuntos (factura, fotos) | MVP | (a) La intervención aparece en el historial del vehículo ordenado por fecha. (b) Si se indican kilómetros se crea la lectura. (c) El importe genera un coste (RF-VEH-39) |
| RF-VEH-17 | **Cumplir planes desde una intervención.** En el formulario se marcan los planes que la intervención cubre (se preseleccionan los que están `DUE_SOON` u `OVERDUE`); al guardar, cada plan marcado toma esa fecha y esos kilómetros como última vez | MVP | (a) Tras guardar, los planes marcados pasan a `OK`, su recordatorio pendiente se completa y se crea el del ciclo siguiente. (b) Borrar la intervención devuelve cada plan a su «última vez» anterior (la de la intervención previa que lo cubría, o su punto de partida). (c) Completar el recordatorio de un plan desde la vista general de recordatorios crea una intervención mínima marcada «pendiente de completar» con la fecha indicada y los kilómetros actuales (idempotente por recordatorio) |
| RF-VEH-18 | **Averías.** Registrar una avería o incidencia: título, descripción, fecha, kilómetros, gravedad (`LOW`, `MEDIUM`, `HIGH`, `IMMOBILIZED`), fotos. Estados: `OPEN`, `IN_PROGRESS`, `RESOLVED`, `DISMISSED` | v1 | (a) Al crearla se notifica a los conductores del vehículo y a los `ADMIN` del hogar, salvo al autor. (b) Una avería abierta se ve como indicador en el garaje y en la ficha. (c) Un miembro `LIMITED` con acceso `WRITE` puede crearla |
| RF-VEH-19 | **Resolver avería con una reparación.** Desde la avería, «Registrar reparación» abre una intervención de tipo `REPAIR` enlazada; al guardarla la avería pasa a `RESOLVED` | v1 | (a) La avería muestra el enlace a la intervención y su coste. (b) Reabrir la avería no borra la intervención |

### 3.5 Obligaciones: ITV, seguro, impuesto, multas

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-20 | **Próxima ITV.** Cada vehículo tiene una fecha de próxima inspección: introducida a mano, tomada de la última inspección favorable o sugerida por el perfil de país a partir del tipo y la fecha de primera matriculación. Se puede marcar el vehículo como exento | MVP | (a) Con perfil `ES`, un `CAR` matriculado el 10-05-2023 sin inspecciones recibe la sugerencia 10-05-2027 (reglas del apartado 3.13), que el usuario confirma o corrige. (b) La fecha confirmada crea el recordatorio `vehicles.itv`. (c) Con perfil `GENERIC` o tipo exento no hay sugerencia; la fecha solo se introduce a mano |
| RF-VEH-21 | **Registrar inspección.** Fecha, resultado (`FAVORABLE`, `FAVORABLE_WITH_DEFECTS`, `UNFAVORABLE`, `NEGATIVE`), válida hasta, estación, kilómetros, defectos anotados, importe, informe adjunto | MVP | (a) Con resultado favorable, «válida hasta» pasa a ser la próxima ITV del vehículo, se completa el recordatorio anterior y se crea el nuevo. (b) El formulario propone «válida hasta» según el perfil de país. (c) El importe genera un coste. (d) Los kilómetros crean lectura |
| RF-VEH-22 | **ITV desfavorable o negativa.** Con resultado `UNFAVORABLE` o `NEGATIVE` se pide la fecha límite para volver a pasarla (por defecto, la fecha de inspección más el plazo del perfil: 2 meses en `ES`) y se crea un recordatorio `vehicles.itvRecheck` | v1 | (a) La ficha muestra un aviso destacado hasta que se registre una inspección favorable posterior. (b) Con `NEGATIVE` el aviso indica que el vehículo no puede circular. (c) La inspección favorable posterior completa el recordatorio de segunda inspección |
| RF-VEH-23 | **Pólizas de seguro.** Aseguradora, número de póliza, cobertura (`THIRD_PARTY`, `THIRD_PARTY_PLUS`, `COMPREHENSIVE_EXCESS`, `COMPREHENSIVE`, `OTHER`), franquicia, vigencia (inicio y fin), prima, forma de pago, renovación automática, tomador (miembro), teléfonos de asistencia y de siniestros, documentos | MVP | (a) La póliza vigente hoy se muestra en el Resumen con los teléfonos como enlaces `tel:`. (b) Se crea un recordatorio `vehicles.insurance` en la fecha de fin con antelaciones por defecto de 45, 30 y 7 días. (c) La prima genera un coste en la fecha de inicio. (d) Dos pólizas del mismo vehículo pueden solaparse (cambio de compañía), pero se avisa |
| RF-VEH-24 | **Renovar póliza.** Acción que crea la póliza del periodo siguiente copiando los datos, con nueva vigencia y prima editables | v1 | (a) La nueva póliza empieza el día siguiente al fin de la anterior y dura lo mismo. (b) El recordatorio de la póliza anterior se completa. (c) Se muestra la variación de la prima respecto al periodo anterior |
| RF-VEH-25 | **Impuesto de circulación.** Un registro por vehículo y año: importe, fin del periodo voluntario, fecha de pago, municipio, justificante. El vehículo puede marcarse como exento | v1 | (a) Un registro sin fecha de pago está pendiente y tiene un recordatorio `vehicles.tax` en el fin del periodo voluntario. (b) Al marcarlo como pagado se genera el coste, se completa el recordatorio y se crea el registro pendiente del año siguiente con la misma fecha más un año y el mismo importe como estimación (editable). (c) No puede haber dos registros del mismo vehículo, impuesto y año: 409 |
| RF-VEH-26 | **Perfil de país.** Ajuste del hogar `countryProfile`: `ES` o `GENERIC`. El perfil aporta: nombres (ITV, IVTM), reglas de sugerencia de inspección, catálogo de distintivos ambientales, patrón de matrícula y plazos por defecto | MVP (`ES` y `GENERIC`) | (a) Con `ES`, la ficha ofrece el distintivo ambiental DGT (`0`, `ECO`, `C`, `B`, sin distintivo) y la interfaz dice «ITV» e «IVTM». (b) Con `GENERIC` dice «Inspección técnica» e «Impuesto de circulación» y oculta el distintivo. (c) Una matrícula que no encaja con el patrón del perfil se acepta con aviso no bloqueante (matrículas extranjeras, históricas). (d) Añadir un país es añadir un fichero en `domain/country-profiles/` sin migración |
| RF-VEH-26b | **Sugerencia de distintivo ambiental (perfil `ES`).** A partir del combustible y la fecha de primera matriculación se propone el distintivo, siempre editable y marcado como orientativo | v1 | (a) Eléctrico → `0`; híbrido no enchufable, GLP o GNC → `ECO`; gasolina desde 2006 o diésel desde septiembre de 2015 → `C`; gasolina de 2001 a 2005 o diésel de 2006 a agosto de 2015 → `B`; anteriores → sin distintivo. (b) Para híbridos enchufables no se sugiere (depende de la autonomía eléctrica) |
| RF-VEH-27 | **Multas.** Fecha de la infracción, fecha de notificación, organismo, expediente, descripción, lugar, importe, importe reducido y fecha límite de pronto pago, puntos, conductor (miembro), estado (`PENDING`, `PAID`, `APPEALED`, `CANCELLED`), notificación adjunta | v1 | (a) Con fecha de notificación y perfil `ES`, el formulario propone el pronto pago a 20 días naturales con el 50 % del importe. (b) Una multa pendiente con fecha límite crea un recordatorio `vehicles.fine` asignado al conductor (o a todos si no hay). (c) Al pasar a `PAID` se pide importe y fecha de pago, se completa el recordatorio y se genera el coste |
| RF-VEH-28 | **Multas y Gastos.** La casilla «Añadir a Gastos» de una multa se propone **desmarcada** por defecto (normalmente la paga quien conducía) | v1 | (a) El valor por defecto es configurable en los ajustes del módulo. (b) Aunque no se cree gasto, la multa cuenta en el TCO dentro de la categoría `FINE`, que puede excluirse con un conmutador |

### 3.6 Otros costes, documentos y conductores

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-29 | **Otros costes.** Registro simple (fecha, tipo, descripción, importe, kilómetros opcionales) para lo que no es repostaje ni intervención: `PARKING`, `TOLL`, `WASH`, `ACCESSORY`, `FINANCING`, `RENTAL`, `ROADSIDE`, `OTHER` | v1 | (a) Genera coste y entra en el TCO con su categoría. (b) Se puede adjuntar el justificante |
| RF-VEH-30 | **Documentos del vehículo.** Cada documento tiene tipo (permiso de circulación, ficha técnica, póliza, recibo del seguro, informe de ITV, factura de compra, manual, garantía, otro), título, fecha de emisión, fecha de caducidad opcional y uno o varios ficheros | MVP | (a) Los ficheros se suben con el servicio de adjuntos (imagen o PDF) y se enlazan al documento con rol `document`. (b) Un documento con caducidad crea un recordatorio `vehicles.document`. (c) Borrar el documento desenlaza sus adjuntos y cancela su recordatorio |
| RF-VEH-31 | **Vista «Papeles».** Pestaña que reúne los documentos del vehículo y, agrupados por origen, los adjuntos de sus intervenciones, inspecciones, pólizas, impuestos y multas | v1 | (a) Cada fichero se abre a pantalla completa con un toque. (b) Los documentos de tipo permiso de circulación, ficha técnica y póliza vigente aparecen fijados arriba |
| RF-VEH-32 | **Conductores habituales.** Asignar miembros del hogar a un vehículo, con uno marcado como principal | MVP | (a) Solo se pueden asignar miembros activos del hogar (`assertMembersBelong`). (b) Los recordatorios del vehículo se asignan a sus conductores; sin conductores, a todos los miembros con acceso al módulo. (c) Cuando un miembro deja el hogar se le quita de los vehículos y, si era el principal, pasa a serlo el siguiente por antigüedad |
| RF-VEH-33 | **«Mis vehículos».** El garaje y el formulario rápido de repostaje ponen primero los vehículos de los que el miembro actual es conductor | v1 | (a) El filtro «Míos» del garaje muestra solo esos vehículos |

### 3.7 Recordatorios, panel y calendario

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-34 | **Recordatorios por fecha.** ITV, segunda inspección, fin de póliza, impuesto, pronto pago de multa y caducidad de documento se crean como recordatorios del núcleo con `reminders.upsert` y clave de deduplicación estable (apartado 8.2) | MVP (ITV, seguro, documentos) · v1 (resto) | (a) Cambiar la fecha en el módulo mueve el recordatorio, no crea otro. (b) Borrar o archivar la entidad cancela el recordatorio. (c) Las antelaciones por defecto de cada tipo son configurables en los ajustes del módulo |
| RF-VEH-35 | **Completar desde el recordatorio.** Un recordatorio de Vehículos abierto desde cualquier sitio lleva al formulario adecuado (registrar ITV, renovar póliza, marcar impuesto pagado, pagar multa, registrar intervención) | v1 | (a) Si se completa desde la vista general sin pasar por el formulario, el módulo notifica a quien lo completó para que registre los datos que faltan (ITV, seguro, impuesto) o crea la intervención mínima (planes, RF-VEH-17 (c)) |
| RF-VEH-36 | **Recordatorios por kilómetros.** Para planes con intervalo en kilómetros, el módulo traduce los kilómetros restantes a una fecha estimada con el uso diario y mantiene un único recordatorio `vehicles.service` por plan y ciclo con la fecha más temprana entre la estimada y la del intervalo por tiempo | MVP | (a) La fecha del recordatorio solo se mueve si la nueva estimación difiere 7 días o más de la guardada, o si el plan pasa a `OVERDUE` (entonces vence hoy). (b) El título incluye los kilómetros objetivo («Cambio de aceite · León · a los 75.000 km»). (c) Sin estimación de uso ni intervalo por tiempo no hay recordatorio y el plan muestra el aviso «añade lecturas para poder avisarte» |
| RF-VEH-37 | **Panel del hogar.** Widget «Vehículos»: hasta cinco próximos vencimientos (cualquier tipo) ordenados por fecha, averías abiertas y acceso rápido «Repostaje» | v1 | (a) Solo se pinta si el miembro tiene `vehicles.vehicle.read`. (b) Sin vehículos, el widget invita a crear el primero |
| RF-VEH-38 | **Calendario.** Los recordatorios aparecen solos en el calendario del hogar; el módulo aporta además, como proveedor, lo ya ocurrido: intervenciones e inspecciones realizadas | v1 | (a) Ningún elemento aparece duplicado (el proveedor nunca devuelve algo que ya es un recordatorio). (b) Cada elemento enlaza a su registro |

### 3.8 Costes y coste total de propiedad

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-VEH-39 | **Gasto asociado.** Todo registro con importe (repostaje, intervención, inspección, póliza, impuesto pagado, multa pagada, otro coste) llama a `costs.recordCost` con `source` = el registro y `subject` = el vehículo. Los formularios usan `<CostField />` y, tras guardar, `<CostBadge />` | MVP | (a) Con Gastos activo y la casilla marcada se crea un gasto con el reparto predeterminado del hogar y `categoryHint = "vehicle"`; el registro muestra «Ajustar reparto». (b) Con Gastos inactivo el coste queda `UNLINKED` y los totales funcionan igual. (c) Editar el importe en el registro actualiza el coste (y el gasto enlazado). (d) Editar el importe del gasto en Gastos actualiza el importe del registro (evento `core.cost.updated`). (e) Borrar el gasto en Gastos deja el registro con su importe y la insignia «Sin gasto» (`core.cost.detached`). (f) Borrar el registro llama a `removeCost` |
| RF-VEH-40 | **Coste total de propiedad.** Por vehículo: suma de todos los costes desde la compra, más la depreciación (precio de compra menos precio de venta o valor estimado actual), con coste por kilómetro y coste por mes (apartado 3.14) | v1 | (a) Sin precio de compra, el TCO se muestra como «costes de uso» y se indica que falta la compra. (b) El coste por kilómetro usa los kilómetros recorridos desde la compra (`currentOdometerKm − purchaseOdometerKm`); sin ambos datos no se muestra. (c) Las cifras coinciden al céntimo con la suma de los registros listados debajo |
| RF-VEH-41 | **Desglose de costes.** Por categoría (`FUEL`, `SERVICE`, `REPAIR`, `TYRES`, `INSPECTION`, `INSURANCE`, `TAX`, `FINE`, `OTHER`), por mes y por año, con rango de fechas | MVP (lista y totales por categoría) · v1 (gráficas) | (a) Cada categoría es navegable hasta sus registros. (b) El rango por defecto son los últimos 12 meses |
| RF-VEH-42 | **Comparar vehículos.** Tabla con el coste por kilómetro, coste anual y consumo medio de todos los vehículos del hogar | futuro | — |
| RF-VEH-43 | **Exportar.** Descargar en CSV los repostajes y los costes de un vehículo. El módulo implementa además `providers.export` para la exportación completa del hogar | v1 | (a) El CSV usa `;` como separador, coma decimal y UTF-8 con BOM, como la exportación de Gastos. (b) La exportación del hogar incluye un JSON con todas las tablas del módulo |

### 3.9 Requisitos identificados para más adelante

| ID | Requisito | Prioridad |
|---|---|---|
| RF-VEH-44 | Rellenar el repostaje fotografiando el ticket de la gasolinera (requiere que el OCR sea un servicio del núcleo; pregunta abierta 2) | futuro |
| RF-VEH-45 | Convertir en repostaje un gasto ya creado en Gastos («este gasto de gasolinera es del León»): requiere una operación del núcleo para adoptar un gasto existente como coste (pregunta abierta 3) | futuro |
| RF-VEH-46 | Permiso de conducir por miembro: clases, caducidad con recordatorio, saldo de puntos | futuro |
| RF-VEH-47 | Reserva del vehículo entre miembros («el sábado me llevo el coche») | futuro |
| RF-VEH-48 | Importar historial desde otras aplicaciones (CSV de Fuelio, Drivvo, Spritmonitor) | futuro |
| RF-VEH-49 | Juegos de neumáticos (verano/invierno), con kilómetros acumulados por juego | futuro |
| RF-VEH-50 | Sustitución del cuentakilómetros (desfase entre lectura mostrada y kilómetros reales) y unidades en millas | futuro |
| RF-VEH-51 | Prorrateo de la prima del seguro y del impuesto por meses en el TCO; pagos fraccionados del seguro como varios costes | futuro |
| RF-VEH-52 | Siniestros y partes al seguro | futuro |
| RF-VEH-53 | Añadir un recambio a una lista de la compra desde un plan (requiere un puerto del núcleo hacia Listas) | futuro |

### 3.10 Secciones por tipo de vehículo (valores por defecto, modificables por vehículo)

| Tipo | Matrícula | Cuentakilómetros | Repostajes | ITV | Seguro | Impuesto |
|---|---|---|---|---|---|---|
| `CAR`, `VAN`, `MOTORHOME`, `MOTORCYCLE`, `MOPED` | sí | sí | sí | sí | sí | sí |
| `TRAILER` | sí | no | no | sí | sí | sí |
| `EBIKE`, `KICK_SCOOTER` | no | opcional | no (recarga despreciable) | no | no | no |
| `BICYCLE` | no | opcional | no | no | no | no |
| `OTHER` | opcional | opcional | opcional | no | no | no |

En base de datos esto son los indicadores `tracksOdometer`, `tracksEnergy`, `hasInspection`, `hasInsurance`, `hasTax` de `vehicles_vehicle`, inicializados según el tipo.

### 3.11 Regla de negocio: cálculo de consumo (`domain/consumption.ts`)

Entrada: los repostajes de un vehículo **de un mismo tipo de energía**, ordenados por `(refuelDate, odometerKm, id)`.

1. Un **tramo** va de un repostaje lleno con kilómetros (apertura) al siguiente repostaje lleno con kilómetros (cierre).
2. Cantidad del tramo = suma de las cantidades de todos los repostajes posteriores a la apertura hasta el cierre incluido. Distancia = kilómetros del cierre menos kilómetros de la apertura.
3. El tramo es **válido** si la distancia es mayor que cero y ningún repostaje del tramo (cierre incluido) tiene `missedPrevious = true`.
4. Un repostaje con `missedPrevious = true` y lleno abre un tramo nuevo.
5. Consumo del tramo = `cantidad / distancia × 100`. Se expresa como entero en milésimas de unidad por 100 km (`consumptionMilliPer100Km`: 6,40 L/100 km → `6400`), redondeado al entero más próximo. Nunca se usa coma flotante en la API.
6. Coste de energía por kilómetro del tramo = suma de importes del tramo entre la distancia; si algún importe del tramo es nulo, no se calcula.
7. Media de un periodo = suma de cantidades de los tramos válidos cuyo cierre cae en el periodo, entre la suma de sus distancias.
8. Vehículos con dos energías (híbrido enchufable, bifuel): se calcula cada energía por separado sobre la distancia total recorrida, y la interfaz lo advierte; la cifra comparable es el coste por kilómetro combinado.
9. Recargas eléctricas: «lleno» significa «cargado hasta el nivel habitual» (el 80 % o el 100 %, siempre el mismo); la interfaz lo explica junto a la casilla.

El consumo **no se guarda**: se calcula al leer (unos cientos de filas por vehículo como mucho).

### 3.12 Regla de negocio: vencimiento de planes (`domain/service-intervals.ts`)

Entradas: plan (`intervalKm`, `intervalMonths`, `lastDoneDate`, `lastDoneOdometerKm`), `currentOdometerKm`, uso diario estimado, hoy (fecha civil en la zona del hogar, recibida por parámetro), umbrales `dueSoonKm` (1.000) y `dueSoonDays` (30).

- `nextDueOdometerKm = lastDoneOdometerKm + intervalKm` (si hay intervalo en kilómetros).
- `nextDueDate = addToPlainDate(lastDoneDate, { months: intervalMonths })` (si hay intervalo en meses).
- `estimatedKmDueDate = hoy + ceil((nextDueOdometerKm − currentOdometerKm) / usoDiario)` (si hay uso estimado y quedan kilómetros).
- `effectiveDueDate` = la más temprana de `nextDueDate` y `estimatedKmDueDate`.
- Estado: `OVERDUE` si `currentOdometerKm >= nextDueOdometerKm` o `hoy > nextDueDate`; si no, `DUE_SOON` si faltan `dueSoonKm` o menos, o `dueSoonDays` o menos hasta `effectiveDueDate`; si no, `OK`.

### 3.13 Regla de negocio: sugerencia de ITV del perfil `ES` (`domain/country-profiles/es.ts`)

Valores iniciales para uso particular, **a validar contra la normativa vigente antes de publicar** (pregunta abierta 6). Son solo sugerencias: la fecha que manda es la que confirma el usuario o la del informe de la inspección.

| Tipo | Primera inspección | Después |
|---|---|---|
| `CAR`, `MOTORHOME` | a los 4 años de la primera matriculación | cada 2 años hasta los 10; anual a partir de 10 |
| `MOTORCYCLE` | a los 4 años | cada 2 años |
| `MOPED` | a los 3 años | cada 2 años |
| `VAN` (hasta 3.500 kg) | a los 2 años | cada 2 años hasta los 6; anual de 6 a 10; semestral a partir de 10 |
| `TRAILER` (caravana o remolque de más de 750 kg) | a los 6 años | cada 2 años |
| `BICYCLE`, `EBIKE`, `KICK_SCOOTER`, `OTHER` | exento | — |

### 3.14 Regla de negocio: coste total de propiedad (`domain/tco.ts`)

- **Costes de uso** = suma de `amountCents` de repostajes, intervenciones, inspecciones, pólizas, impuestos pagados, multas pagadas y otros costes del vehículo en el rango, agrupados por categoría. Criterio de caja: cada coste cuenta en su fecha (la prima anual, en la fecha de inicio de la póliza).
- **Depreciación** = `purchasePriceCents − salePriceCents` si está vendido; `purchasePriceCents − estimatedValueCents` si hay valor estimado; no se calcula en otro caso.
- **TCO** = depreciación + costes de uso desde `purchaseDate`.
- **Coste por kilómetro** = TCO / (`currentOdometerKm − purchaseOdometerKm`). **Coste por mes** = TCO / meses completos de propiedad (mínimo 1).
- El precio de compra **no** se registra como coste del núcleo ni genera gasto (un gasto de 20.000 € distorsionaría saldos y presupuestos; pregunta abierta 4).
- Las divisiones redondean al céntimo más próximo; los totales son sumas exactas de enteros.

---

## 4. Modelo de datos

Migraciones SQL en `apps/server/migrations/vehicles/`. Todas las tablas llevan `householdId` NOT NULL con relación a `Household` (`onDelete: Cascade`) y un índice que empieza por `householdId`. Las hijas llevan además `vehicleId` con `onDelete: Cascade`. Importes en céntimos (`Int`, sufijo `Cents`); fechas civiles con `@db.Date`; instantes con `@db.Timestamptz(3)`. No hay claves ajenas a tablas de otros módulos. Las migraciones siguen `04-convenciones.md` (apartado 5) y `docs/decisiones/0005-capa-de-datos-kysely.md`. Los tipos de columna y los listados de este apartado conservan la notación de Prisma con la que se redactó la especificación (`String?`, `@db.Date`, `model … { }`, `onDelete`): se leen como descripción de las tablas, no como ficheros que existan. Donde dice «SQL manual» es SQL que va en la migración, junto a su tabla. Las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`.

Cada registro con coste guarda una **copia** del importe (`amountCents`) para poder calcular consumo y TCO sin consultar tablas del núcleo; la copia se mantiene sincronizada con `core_cost` (apartado 8.1).

### 4.1 Enumerados

```prisma
enum VehicleType { CAR VAN MOTORHOME MOTORCYCLE MOPED BICYCLE EBIKE KICK_SCOOTER TRAILER OTHER
  @@map("vehicles_vehicle_type") }
enum VehicleFuelType { GASOLINE DIESEL ELECTRIC HYBRID_GASOLINE HYBRID_DIESEL PLUGIN_HYBRID_GASOLINE
  PLUGIN_HYBRID_DIESEL LPG_BIFUEL CNG_BIFUEL HYDROGEN NONE OTHER
  @@map("vehicles_fuel_type") }
enum VehicleEnergyKind { GASOLINE DIESEL LPG CNG HYDROGEN ELECTRICITY
  @@map("vehicles_energy_kind") }
enum VehicleChargeKind { HOME PUBLIC_AC PUBLIC_DC
  @@map("vehicles_charge_kind") }
enum VehicleOwnershipKind { OWNED FINANCED LEASED COMPANY
  @@map("vehicles_ownership_kind") }
enum VehicleArchiveReason { SOLD SCRAPPED OTHER
  @@map("vehicles_archive_reason") }
enum VehicleOdometerSource { MANUAL REFUEL SERVICE INSPECTION ISSUE PURCHASE SALE
  @@map("vehicles_odometer_source") }
enum VehicleServiceKind { MAINTENANCE REPAIR TYRES BODYWORK OTHER
  @@map("vehicles_service_kind") }
enum VehicleIssueSeverity { LOW MEDIUM HIGH IMMOBILIZED
  @@map("vehicles_issue_severity") }
enum VehicleIssueStatus { OPEN IN_PROGRESS RESOLVED DISMISSED
  @@map("vehicles_issue_status") }
enum VehicleInspectionResult { FAVORABLE FAVORABLE_WITH_DEFECTS UNFAVORABLE NEGATIVE
  @@map("vehicles_inspection_result") }
enum VehicleInspectionDateSource { SUGGESTED FROM_INSPECTION MANUAL
  @@map("vehicles_inspection_date_source") }
enum VehicleInsuranceCoverage { THIRD_PARTY THIRD_PARTY_PLUS COMPREHENSIVE_EXCESS COMPREHENSIVE OTHER
  @@map("vehicles_insurance_coverage") }
enum VehiclePaymentFrequency { ANNUAL SEMIANNUAL QUARTERLY MONTHLY
  @@map("vehicles_payment_frequency") }
enum VehicleFineStatus { PENDING PAID APPEALED CANCELLED
  @@map("vehicles_fine_status") }
enum VehicleOtherCostKind { PARKING TOLL WASH ACCESSORY FINANCING RENTAL ROADSIDE OTHER
  @@map("vehicles_other_cost_kind") }
```

Unidad de la cantidad según `VehicleEnergyKind` (constante en `domain/energy.ts`): `GASOLINE`, `DIESEL`, `LPG` → litro; `CNG`, `HYDROGEN` → kilogramo; `ELECTRICITY` → kWh. Energías admitidas según `VehicleFuelType`: `GASOLINE` → gasolina; `DIESEL` → diésel; `ELECTRIC` → electricidad; `HYBRID_*` → su combustible; `PLUGIN_HYBRID_*` → su combustible y electricidad; `LPG_BIFUEL` → GLP y gasolina; `CNG_BIFUEL` → GNC y gasolina; `HYDROGEN` → hidrógeno; `NONE` → ninguna; `OTHER` → todas.

### 4.2 Modelos

```prisma
/// Ficha del vehículo. Índice único parcial (SQL manual):
///   UNIQUE (householdId, plate) WHERE plate IS NOT NULL AND archivedAt IS NULL
/// CHECK: importes y kilómetros >= 0.
model Vehicle {
  id                     String   @id @default(cuid())
  householdId            String
  type                   VehicleType
  name                   String   @db.VarChar(60)          // alias visible: «León», «Bici de Ana»
  make                   String?  @db.VarChar(60)
  model                  String?  @db.VarChar(60)
  trim                   String?  @db.VarChar(80)          // versión o acabado
  modelYear              Int?
  plate                  String?  @db.VarChar(16)          // normalizada: mayúsculas, sin separadores
  vin                    String?  @db.VarChar(32)          // bastidor o número de serie del cuadro
  fuelType               VehicleFuelType @default(NONE)
  firstRegistrationDate  DateTime? @db.Date
  registrationCountry    String?  @db.Char(2)              // ISO 3166-1 alfa-2
  environmentalLabel     String?  @db.VarChar(16)          // clave del perfil de país: "0" | "ECO" | "C" | "B" | "NONE"
  color                  String?  @db.VarChar(30)
  displacementCc         Int?
  powerKw                Int?
  fiscalHorsepower       Decimal? @db.Decimal(5, 2)        // potencia fiscal (CVF), base del IVTM
  tankCapacityMl         Int?
  batteryCapacityWh      Int?
  homeElectricityPriceMillis Int?                          // milésimas de moneda por kWh (0,152 €/kWh → 152)
  quickFacts             Json?                             // validado con zod: tyreSizeFront, tyreSizeRear, tyrePressureFront, tyrePressureRear, oilSpec, oilCapacityMl, notes

  tracksOdometer         Boolean  @default(true)
  tracksEnergy           Boolean  @default(true)
  hasInspection          Boolean  @default(true)
  hasInsurance           Boolean  @default(true)
  hasTax                 Boolean  @default(true)

  currentOdometerKm      Int?                              // desnormalizado: lectura de fecha más reciente
  currentOdometerDate    DateTime? @db.Date
  estimatedAnnualKm      Int?

  nextInspectionDate     DateTime? @db.Date
  nextInspectionSource   VehicleInspectionDateSource?
  isInspectionExempt     Boolean  @default(false)
  isTaxExempt            Boolean  @default(false)

  ownershipKind          VehicleOwnershipKind @default(OWNED)
  purchaseDate           DateTime? @db.Date
  purchasePriceCents     Int?
  purchaseOdometerKm     Int?
  estimatedValueCents    Int?
  estimatedValueDate     DateTime? @db.Date

  archivedAt             DateTime? @db.Timestamptz(3)
  archiveReason          VehicleArchiveReason?
  disposalDate           DateTime? @db.Date
  salePriceCents         Int?

  notes                  String?  @db.Text
  createdByMemberId      String?
  createdAt              DateTime @default(now()) @db.Timestamptz(3)
  updatedAt              DateTime @updatedAt @db.Timestamptz(3)

  household       Household @relation(fields: [householdId], references: [id], onDelete: Cascade)
  createdByMember Member?   @relation("VehicleCreatedBy", fields: [createdByMemberId], references: [id], onDelete: SetNull)

  @@index([householdId, archivedAt])
  @@index([createdByMemberId])
  @@map("vehicles_vehicle")
}

/// Conductor habitual. La fila ES la asignación, por eso el miembro borra en cascada.
/// Índice único parcial (SQL manual): UNIQUE (vehicleId) WHERE isPrimary
model VehicleDriver {
  id          String   @id @default(cuid())
  householdId String
  vehicleId   String
  memberId    String
  isPrimary   Boolean  @default(false)
  createdAt   DateTime @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @db.Timestamptz(3)

  household Household @relation(fields: [householdId], references: [id], onDelete: Cascade)
  vehicle   Vehicle   @relation(fields: [vehicleId], references: [id], onDelete: Cascade)
  member    Member    @relation(fields: [memberId], references: [id], onDelete: Cascade)

  @@unique([vehicleId, memberId])
  @@index([householdId, memberId])
  @@map("vehicles_driver")
}

/// Lectura del cuentakilómetros. Las lecturas derivadas apuntan a su registro de origen.
/// Índice único parcial (SQL manual): UNIQUE (householdId, sourceType, sourceId) WHERE sourceId IS NOT NULL
/// CHECK: odometerKm >= 0
model VehicleOdometerReading {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  readingDate       DateTime @db.Date
  odometerKm        Int
  source            VehicleOdometerSource @default(MANUAL)
  sourceType        String?  @db.VarChar(40)   // entityType del propio módulo: "refuel" | "serviceRecord" | "inspection" | "issue"
  sourceId          String?
  note              String?  @db.VarChar(200)
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@index([householdId, vehicleId, readingDate])
  @@index([vehicleId, odometerKm])
  @@index([createdByMemberId])
  @@map("vehicles_odometer_reading")
}

/// Repostaje o recarga. CHECK: quantityMilli > 0; amountCents >= 0; unitPriceMillis >= 0
model VehicleRefuel {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  refuelDate        DateTime @db.Date
  energyKind        VehicleEnergyKind
  quantityMilli     Int                         // milésimas de la unidad de energyKind (mL, g o Wh)
  amountCents       Int?                        // copia sincronizada con core_cost
  unitPriceMillis   Int?                        // milésimas de moneda por unidad (1,459 €/L → 1459). No es un importe: no se suma
  odometerKm        Int?
  isFullTank        Boolean  @default(true)
  missedPrevious    Boolean  @default(false)
  chargeKind        VehicleChargeKind?          // solo ELECTRICITY
  station           String?  @db.VarChar(120)
  notes             String?  @db.Text
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@index([householdId, vehicleId, refuelDate])
  @@index([vehicleId, energyKind, odometerKm])
  @@index([createdByMemberId])
  @@map("vehicles_refuel")
}

/// Plan de mantenimiento programado. CHECK: intervalKm IS NOT NULL OR intervalMonths IS NOT NULL;
/// intervalKm > 0; intervalMonths > 0
model VehicleServicePlan {
  id                 String   @id @default(cuid())
  householdId        String
  vehicleId          String
  templateKey        String?  @db.VarChar(40)   // clave del catálogo ("engineOil"); NULL si es personalizado
  title              String?  @db.VarChar(80)   // obligatorio si templateKey es NULL
  intervalKm         Int?
  intervalMonths     Int?
  lastDoneDate       DateTime @db.Date
  lastDoneOdometerKm Int?
  isBaselineEstimated Boolean @default(false)   // el punto de partida no viene de una intervención real
  cycleNumber        Int      @default(0)       // sube en cada cumplimiento; forma parte del dedupeKey del recordatorio
  reminderDueDate    DateTime? @db.Date         // última fecha enviada a core_reminder (para la regla de los 7 días)
  isActive           Boolean  @default(true)
  notes              String?  @db.Text
  createdByMemberId  String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@index([householdId, vehicleId, isActive])
  @@index([createdByMemberId])
  @@map("vehicles_service_plan")
}

/// Intervención realizada (mantenimiento, reparación, neumáticos…).
/// Índice único parcial (SQL manual): UNIQUE (householdId, sourceReminderId) WHERE sourceReminderId IS NOT NULL
model VehicleServiceRecord {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  kind              VehicleServiceKind @default(MAINTENANCE)
  serviceDate       DateTime @db.Date
  odometerKm        Int?
  title             String   @db.VarChar(120)
  workshop          String?  @db.VarChar(120)
  isSelfService     Boolean  @default(false)
  description       String?  @db.Text
  amountCents       Int?
  warrantyUntilDate DateTime? @db.Date
  warrantyUntilKm   Int?
  issueId           String?                     // avería que resuelve (mismo módulo)
  needsReview       Boolean  @default(false)    // creada al completar un recordatorio sin formulario
  sourceReminderId  String?                     // id de core_reminder (sin clave ajena), para idempotencia
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), issue (SetNull), createdByMember (SetNull)

  @@index([householdId, vehicleId, serviceDate])
  @@index([issueId])
  @@index([createdByMemberId])
  @@map("vehicles_service_record")
}

/// Qué planes cumple una intervención. Guarda el estado anterior del plan para poder deshacer.
model VehicleServiceRecordPlan {
  id                     String   @id @default(cuid())
  householdId            String
  serviceRecordId        String
  servicePlanId          String
  previousLastDoneDate   DateTime @db.Date
  previousLastDoneOdometerKm Int?
  createdAt              DateTime @default(now()) @db.Timestamptz(3)
  updatedAt              DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), serviceRecord (Cascade), servicePlan (Cascade)

  @@unique([serviceRecordId, servicePlanId])
  @@index([householdId, servicePlanId])
  @@map("vehicles_service_record_plan")
}

model VehicleIssue {
  id                 String   @id @default(cuid())
  householdId        String
  vehicleId          String
  title              String   @db.VarChar(120)
  description        String?  @db.Text
  occurredDate       DateTime @db.Date
  odometerKm         Int?
  severity           VehicleIssueSeverity @default(MEDIUM)
  status             VehicleIssueStatus   @default(OPEN)
  resolvedDate       DateTime? @db.Date
  reportedByMemberId String?
  createdByMemberId  String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), reportedByMember (SetNull), createdByMember (SetNull)

  @@index([householdId, vehicleId, status])
  @@index([reportedByMemberId])
  @@index([createdByMemberId])
  @@map("vehicles_issue")
}

model VehicleInspection {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  inspectionDate    DateTime @db.Date
  result            VehicleInspectionResult
  validUntilDate    DateTime? @db.Date          // favorable: próxima ITV
  recheckByDate     DateTime? @db.Date          // desfavorable o negativa: fecha límite de la segunda inspección
  station           String?  @db.VarChar(120)
  reportNumber      String?  @db.VarChar(60)
  odometerKm        Int?
  defects           String?  @db.Text
  amountCents       Int?
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@index([householdId, vehicleId, inspectionDate])
  @@index([createdByMemberId])
  @@map("vehicles_inspection")
}

/// CHECK: endDate > startDate; premiumCents >= 0; excessCents >= 0
model VehicleInsurancePolicy {
  id                   String   @id @default(cuid())
  householdId          String
  vehicleId            String
  insurer              String   @db.VarChar(80)
  policyNumber         String?  @db.VarChar(60)
  coverage             VehicleInsuranceCoverage @default(THIRD_PARTY)
  excessCents          Int?                      // franquicia
  startDate            DateTime @db.Date
  endDate              DateTime @db.Date         // último día de cobertura
  amountCents          Int?                      // prima total del periodo
  paymentFrequency     VehiclePaymentFrequency @default(ANNUAL)
  autoRenews           Boolean  @default(true)
  policyholderMemberId String?
  assistancePhone      String?  @db.VarChar(30)
  claimsPhone          String?  @db.VarChar(30)
  previousPolicyId     String?                   // póliza de la que es renovación
  notes                String?  @db.Text
  createdByMemberId    String?
  createdAt            DateTime @default(now()) @db.Timestamptz(3)
  updatedAt            DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), policyholderMember (SetNull),
  //             previousPolicy (SetNull), createdByMember (SetNull)

  @@index([householdId, vehicleId, endDate])
  @@index([policyholderMemberId])
  @@index([previousPolicyId])
  @@index([createdByMemberId])
  @@map("vehicles_insurance_policy")
}

/// Impuesto periódico (IVTM). Pendiente mientras paidOn sea NULL.
model VehicleTaxPayment {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  taxKey            String   @default("circulation") @db.VarChar(30)
  year              Int
  amountCents       Int?
  isAmountEstimated Boolean  @default(false)
  dueDate           DateTime? @db.Date          // fin del periodo voluntario
  paidOn            DateTime? @db.Date
  municipality      String?  @db.VarChar(80)
  notes             String?  @db.Text
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@unique([vehicleId, taxKey, year])
  @@index([householdId, vehicleId, year])
  @@index([createdByMemberId])
  @@map("vehicles_tax_payment")
}

/// CHECK: importes >= 0; pointsDeducted BETWEEN 0 AND 12
model VehicleFine {
  id                 String   @id @default(cuid())
  householdId        String
  vehicleId          String
  offenseDate        DateTime @db.Date
  notifiedOn         DateTime? @db.Date
  authority          String?  @db.VarChar(80)
  referenceNumber    String?  @db.VarChar(60)
  description        String   @db.VarChar(200)
  location           String?  @db.VarChar(120)
  fullAmountCents    Int                          // importe nominal de la sanción
  reducedAmountCents Int?
  reducedUntilDate   DateTime? @db.Date
  pointsDeducted     Int      @default(0)
  driverMemberId     String?
  status             VehicleFineStatus @default(PENDING)
  paidOn             DateTime? @db.Date
  amountCents        Int?                         // importe realmente pagado (copia de core_cost)
  notes              String?  @db.Text
  createdByMemberId  String?
  createdAt          DateTime @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), driverMember (SetNull), createdByMember (SetNull)

  @@index([householdId, vehicleId, offenseDate])
  @@index([householdId, status])
  @@index([driverMemberId])
  @@index([createdByMemberId])
  @@map("vehicles_fine")
}

model VehicleOtherCost {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  kind              VehicleOtherCostKind @default(OTHER)
  costDate          DateTime @db.Date
  description       String   @db.VarChar(200)
  amountCents       Int
  odometerKm        Int?
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@index([householdId, vehicleId, costDate])
  @@index([createdByMemberId])
  @@map("vehicles_other_cost")
}

/// Documento del vehículo. Los ficheros son adjuntos del núcleo enlazados a { vehicles, document, id }.
model VehicleDocument {
  id                String   @id @default(cuid())
  householdId       String
  vehicleId         String
  kindKey           String   @db.VarChar(40)    // "registrationCertificate" | "technicalSheet" | "insurancePolicy" | "insuranceReceipt"
                                                // | "inspectionReport" | "purchaseInvoice" | "manual" | "warranty" | "other"
  title             String   @db.VarChar(120)
  issuedOn          DateTime? @db.Date
  expiresOn         DateTime? @db.Date
  notes             String?  @db.Text
  createdByMemberId String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)
  updatedAt         DateTime @updatedAt @db.Timestamptz(3)
  // relaciones: household (Cascade), vehicle (Cascade), createdByMember (SetNull)

  @@index([householdId, vehicleId, kindKey])
  @@index([createdByMemberId])
  @@map("vehicles_document")
}
```

Notas:

- Los comentarios `// relaciones: …` abrevian las relaciones estándar; en la migración se escriben completas, como claves ajenas con `ON DELETE` explícito, como en `Vehicle` y `VehicleDriver`.
- `tables` del manifiesto de servidor: `vehicles_vehicle`, `vehicles_driver`, `vehicles_odometer_reading`, `vehicles_refuel`, `vehicles_service_plan`, `vehicles_service_record`, `vehicles_service_record_plan`, `vehicles_issue`, `vehicles_inspection`, `vehicles_insurance_policy`, `vehicles_tax_payment`, `vehicles_fine`, `vehicles_other_cost`, `vehicles_document`.
- **Sin tablas de catálogo**: las plantillas de plan, los tipos de documento y los perfiles de país son constantes en `domain/` con clave estable y traducción por i18n (`vehicles.serviceTemplate.<key>`, `vehicles.documentKind.<key>`). Así no hace falta la excepción de `householdId` anulable ni `seed.ts`. La API devuelve, junto a cada clave, el nombre ya traducido (`name`), para que una aplicación más antigua que el servidor pueda pintar plantillas o tipos que no conoce (`04-convenciones.md`, apartado 6).
- **Identificadores**: los genera siempre el servidor (`cuid`). Ninguna creación del módulo es `offline: true`, así que no se aceptan identificadores generados en el cliente (apartado 6, «Comportamiento sin conexión»).
- `unitPriceMillis` y `homeElectricityPriceMillis` son precios unitarios con tres decimales (lo habitual en surtidores); no son importes y no se suman, por lo que no contradicen la regla de céntimos de `04-convenciones.md`. El dinero que cuenta es siempre `amountCents`.
- Kilómetros siempre en `Int` (`odometerKm`). v1 trabaja solo en kilómetros (millas: RF-VEH-50).
- **Relación con el núcleo**: claves ajenas solo a `core_household` y `core_member`. Adjuntos, recordatorios y costes se relacionan por `EntityRef`, sin clave ajena. `sourceReminderId` es un identificador suelto.
- **Migración desde killbill**: no hay datos que migrar a este módulo. Los gastos históricos de la categoría `transport` se quedan como gastos normales; no se convierten en repostajes.

### 4.3 Ajustes del módulo por hogar (`core_household_module.settings`)

```ts
// domain/settings.ts
export const vehiclesSettingsSchema = z.object({
  countryProfile: z.enum(["ES", "GENERIC"]),
  consumptionFormat: z.enum(["PER_100_KM", "KM_PER_UNIT"]),
  dueSoonKm: z.number().int().min(0).max(10000),
  dueSoonDays: z.number().int().min(0).max(180),
  odometerNudgeDays: z.number().int().min(0).max(365),
  leadTimes: z.object({            // minutos antes, como core_reminder.leadTimes
    itv: z.array(z.number().int()), insurance: z.array(z.number().int()), tax: z.array(z.number().int()),
    service: z.array(z.number().int()), fine: z.array(z.number().int()), document: z.array(z.number().int()),
  }),
  createExpenseByDefault: z.object({
    refuel: z.boolean(), homeCharge: z.boolean(), serviceRecord: z.boolean(), inspection: z.boolean(),
    insurancePolicy: z.boolean(), taxPayment: z.boolean(), fine: z.boolean(), otherCost: z.boolean(),
  }),
});
```

Valores por defecto: `countryProfile` = `ES` si la zona horaria del hogar es española (`Europe/Madrid`, `Atlantic/Canary`, `Africa/Ceuta`), si no `GENERIC`; `consumptionFormat = PER_100_KM`; `dueSoonKm = 1000`; `dueSoonDays = 30`; `odometerNudgeDays = 60`; antelaciones: ITV 30, 7 y 1 días; seguro 45, 30 y 7; impuesto 14 y 3; mantenimiento 14 y 3; multa 5 y 1; documento 30 y 7; `createExpenseByDefault` todo `true` salvo `homeCharge` y `fine`.

### 4.4 Descriptor y manifiestos

El módulo se reparte en cuatro sitios (`02-arquitectura-modular.md`, apartados 3 y 7). En el resto del documento, las rutas relativas se leen así:

| Ruta relativa en este documento | Sitio real | Lo usan |
|---|---|---|
| `domain/…`, `contract/…`, `client/…`, `i18n/…`, `descriptor.ts` | `packages/modules/vehicles/src/` (paquete `@fogarr/module-vehicles`) | Servidor, web y aplicación |
| `server/…`, `api/router.ts`, `mcp/tools.ts`, `manifest.ts` (de servidor) | `apps/server/src/modules/vehicles/` | Solo el servidor |
| `pages/`, `components/`, `widgets/`, `manifest.ts` (de la web) | `apps/web/src/modules/vehicles/` (los ficheros finos de ruta, en `apps/web/src/routes/_app/h/$householdId/vehicles/`) | Solo la web |
| `screens/`, `components/`, `widgets/`, `manifest.ts` (de la aplicación) | `apps/mobile/src/modules/vehicles/` | Solo la aplicación |

**Descriptor** (`packages/modules/vehicles/src/descriptor.ts`, solo datos):

```ts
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
    { id: "vehicles.list", labelKey: "vehicles.nav.list", icon: "Car", href: "/vehicles",
      placement: "primary", order: 40, permission: "vehicles.vehicle.read" },
    { id: "vehicles.settings", labelKey: "vehicles.nav.settings", icon: "Settings", href: "/vehicles/settings",
      placement: "secondary", order: 41, permission: "vehicles.settings.manage", clients: ["web"] },
  ],
  permissions: [/* los 13 del apartado 7 */],
  entities: [/* tabla siguiente */],
  events: [/* los del apartado 9.1, con su esquema zod y `audit` */],
  dashboard: [{ id: "vehicles.upcoming", order: 40, size: "wide", permission: "vehicles.vehicle.read" }],
  settings: { schema: vehiclesSettingsSchema, defaults: vehiclesSettingsDefaults },   // apartado 4.3
  offline: { level: "cache" },
};
```

Entidades (`entities`). `costable` = puede ser `source` de un coste (apartado 8.1); el vehículo es siempre el `subject`:

| `type` | `attachable` | `remindable` | `costable` | `href(id)` (relativo a `/h/{householdId}`) |
|---|---|---|---|---|
| `vehicle` | sí | sí | no | `/vehicles/{id}` |
| `refuel` | sí | no | sí | `/vehicles/go/refuel/{id}` |
| `servicePlan` | no | sí | no | `/vehicles/go/servicePlan/{id}` |
| `serviceRecord` | sí | no | sí | `/vehicles/go/serviceRecord/{id}` |
| `issue` | sí | no | no | `/vehicles/go/issue/{id}` |
| `inspection` | sí | sí | sí | `/vehicles/go/inspection/{id}` |
| `insurancePolicy` | sí | sí | sí | `/vehicles/go/insurancePolicy/{id}` |
| `taxPayment` | sí | sí | sí | `/vehicles/go/taxPayment/{id}` |
| `fine` | sí | sí | sí | `/vehicles/go/fine/{id}` |
| `otherCost` | sí | no | sí | `/vehicles/go/otherCost/{id}` |
| `document` | sí | sí | no | `/vehicles/go/document/{id}` |

Por qué `/vehicles/go/…`: en el descriptor, `href` es una función pura del identificador de la entidad, y las pantallas de los registros hijos cuelgan de `/vehicles/{vehicleId}/…`, que no se puede componer sin conocer el vehículo. La ruta `/vehicles/go/{entityType}/{entityId}` existe en la web y en la aplicación, llama a `contract.vehicles.entities.locate` y redirige a la ruta canónica (apartado 6). Así los enlaces de notificaciones, recordatorios, calendario, búsqueda y de la procedencia de un gasto funcionan igual en los dos clientes (pregunta abierta 16). Es la convención única de `02-arquitectura-modular.md` §6.11; además, el resolutor de entidades del módulo devuelve el `href` canónico, de modo que lo que compone el servidor enlaza directamente sin pasar por la redirección (apartado 8.7, punto 7).

**Manifiesto de servidor** (`apps/server/src/modules/vehicles/manifest.ts`): `descriptor`; `tables` (apartado 4.2); `router` (`api/router.ts`, implementa todo el contrato del apartado 5); `resolvers`, uno por cada tipo de entidad de la tabla anterior (título ya traducido, p. ej. «Repostaje · León»); `consumes` (apartado 9.2); `jobs` (apartado 9.3); `providers`: `calendar`, `search`, `mcp` y `export` (apartado 8.5). No aporta `seed`, `providers.costs` ni `providers.sync`.

**Manifiesto de la web** (`apps/web/src/modules/vehicles/manifest.ts`) y **manifiesto de la aplicación** (`apps/mobile/src/modules/vehicles/manifest.ts`): registran el componente del widget `vehicles.upcoming` de cada cliente; el de la web declara además los cargadores de mensajes por idioma (`02-arquitectura-modular.md`, apartado 3.4). El manifiesto de la aplicación no declara `replica`. Mientras el módulo no esté en `apps/mobile/src/modules/registry.ts`, la aplicación lo lista en «Más» y lo abre en la web.

---

## 5. API

La API es el **contrato** que consumen la web y la aplicación. Se define en `packages/modules/vehicles/src/contract/index.ts` (`vehiclesContract`, procedimientos oRPC con esquemas zod de `domain/types.ts`) y se implementa en `apps/server/src/modules/vehicles/api/router.ts` con manejadores de una línea que llaman a los servicios. No hay `defineRoute` ni manejadores de ruta sueltos, y la web (una SPA sin renderizado en servidor) no tiene ninguna vía de datos propia: lee y escribe por la misma API que la aplicación.

Reglas comunes a todos los procedimientos de la tabla:

- **Nombre**: `contract.vehicles.<recurso>.<acción>` (prefijo `contract.vehicles.` omitido en la tabla), con las acciones estándar `list`, `get`, `create`, `update`, `remove` más las específicas. Es también el `operationId` de OpenAPI y la clave de consulta.
- **Ruta**: cuelga de `/api/v1/households/{householdId}/vehicles` (prefijo omitido). El recurso principal es `/vehicles`; los registros de un vehículo se anidan bajo `/vehicles/{vehicleId}/…` para que el servidor pueda comprobar la coherencia de `vehicleId` (RNF-VEH-04). Los recursos del módulo que no son de un vehículo (`/overview`, `/settings`, `/service-templates`, `/entities`) son hermanos de `/vehicles`, así que no chocan con `{vehicleId}`.
- **Metadatos**: `module: "vehicles"`, el permiso de la tabla, `since: 1` y `offline: false` en **todos** (nivel `cache`; apartado 6). Cualquier procedimiento o campo opcional que se añada después de publicar la primera versión llevará su `since` y se anotará en `packages/api/CHANGES.md`.
- **Entrada**: un único objeto zod con `householdId`, los parámetros de ruta, los de consulta y el cuerpo.
- **Salida**: el recurso **directamente**, sin envoltorio; las colecciones, `{ items, nextCursor }` (`pageOf(schema)`), paginadas por cursor con orden `(fecha DESC, id DESC)`; los borrados y las acciones sin resultado, 204. Importes en céntimos, fechas civiles `"YYYY-MM-DD"`.
- **Enumerados de salida abiertos**: `type`, `fuelType`, `energyKind`, `status`, `severity`, `result`, `coverage`, `kind`, `source` y los avisos se declaran con `openEnum([...])`; los clientes tratan un valor desconocido con una rama por defecto («no disponible en esta versión»).
- **Texto compuesto por el servidor**: los títulos de entidad, los elementos del historial unificado y los nombres de plantillas y de tipos de documento (`name`) viajan ya traducidos al idioma del usuario.
- **Errores**: formato de la API (`{ defined: true, code, status, message, data? }`). Cada procedimiento declara con `.errors()` los códigos propios que puede devolver; el cliente traduce por código y, si no lo conoce, muestra `message`.
- **Idempotencia**: los procedimientos marcados «`Idempotency-Key`» aceptan esa cabecera (la aplica `@/core/http`); sirve para reintentos por fallo de red, no para encolar sin conexión.
- **Autenticación**: la resuelve el núcleo (`resolveActor`): cookie de sesión en la web, credencial de dispositivo (`Authorization: Bearer fgd_a_…`) en la aplicación y clave de API en MCP y scripts. Los servicios del módulo reciben el mismo `HouseholdContext` en los tres casos y no distinguen el origen; el módulo no gestiona dispositivos ni emparejamiento.

Los cuerpos de los registros con coste incluyen un objeto opcional `cost: { paidByMemberId?: string, createExpense?: boolean }` (lo que recoge `<CostField />`); el importe viaja en el campo `amountCents` del propio registro. Las salidas de las escrituras pueden incluir, dentro del propio recurso, el campo opcional `warnings: string[]` con avisos no bloqueantes (`ODOMETER_JUMP`, `VIN_SUSPICIOUS`, `PLATE_FORMAT_UNUSUAL`, `POLICY_OVERLAP`).

| Procedimiento | Método y ruta | Permiso | Descripción |
|---|---|---|---|
| `vehicles.list` | `GET /vehicles` | `vehicles.vehicle.read` | Garaje. Filtros `?archived=true`, `?mine=true`. Cada elemento incluye `status` resumido (vencidos, próximos, averías abiertas) |
| `vehicles.create` | `POST /vehicles` | `vehicles.vehicle.create` | Alta (RF-VEH-01). Acepta `planTemplateKeys[]` para crear planes sugeridos |
| `overview.get` | `GET /overview` | `vehicles.vehicle.read` | Próximos vencimientos de todos los vehículos y averías abiertas (para el widget y la cabecera del garaje). Incluye `suggestedVehicleId`: el vehículo del último repostaje del miembro actual (RF-VEH-08 (d)), para que web y aplicación preseleccionen lo mismo |
| `serviceTemplates.list` | `GET /service-templates?type=&fuelType=` | `vehicles.vehicle.read` | Catálogo de plantillas aplicables, con `key` y `name` traducido |
| `settings.get` · `settings.update` | `GET /settings` · `PUT /settings` | `vehicles.vehicle.read` · `vehicles.settings.manage` | Ajustes del módulo |
| `entities.locate` | `GET /entities/{entityType}/{entityId}` | `vehicles.vehicle.read` | Devuelve `{ vehicleId, path }` con la ruta canónica de un registro hijo, para la redirección de `/vehicles/go/…` (apartado 4.4). 404 si no existe en el hogar |
| `vehicles.get` | `GET /vehicles/{vehicleId}` | `vehicles.vehicle.read` | Ficha completa: datos, conductores, póliza vigente, próxima ITV y su sugerencia, planes con estado, averías abiertas |
| `vehicles.update` | `PATCH /vehicles/{vehicleId}` | `vehicles.vehicle.update` | Edición de la ficha, datos útiles, compra, valor estimado, próxima ITV manual |
| `vehicles.archive` · `vehicles.restore` | `POST /vehicles/{vehicleId}/archive` · `POST /vehicles/{vehicleId}/restore` | `vehicles.vehicle.archive` | RF-VEH-04 |
| `vehicles.remove` | `DELETE /vehicles/{vehicleId}?confirmName=` | `vehicles.vehicle.delete` | RF-VEH-05. Entrada `confirmName` |
| `drivers.replace` | `PUT /vehicles/{vehicleId}/drivers` | `vehicles.vehicle.update` | Sustituye la lista: `{ drivers: [{ memberId, isPrimary }] }` |
| `odometerReadings.list` | `GET /vehicles/{vehicleId}/odometer-readings` | `vehicles.vehicle.read` | Histórico |
| `odometerReadings.create` | `POST /vehicles/{vehicleId}/odometer-readings` | `vehicles.log.create` | Lectura manual. `Idempotency-Key` |
| `odometerReadings.update` · `.remove` | `PATCH` · `DELETE /vehicles/{vehicleId}/odometer-readings/{readingId}` | `vehicles.log.manageOwn` (el servicio admite también `vehicles.log.manage`; apartado 7) | Solo lecturas `MANUAL`; las derivadas se cambian en su origen (409 `READING_IS_DERIVED`) |
| `refuels.list` | `GET /vehicles/{vehicleId}/refuels` | `vehicles.vehicle.read` | Lista con el consumo de cada tramo ya calculado |
| `refuels.create` | `POST /vehicles/{vehicleId}/refuels` | `vehicles.log.create` | RF-VEH-08. `Idempotency-Key` |
| `refuels.get` · `.update` · `.remove` | `GET` · `PATCH` · `DELETE /vehicles/{vehicleId}/refuels/{refuelId}` | `…read` · `vehicles.log.manageOwn` (o `vehicles.log.manage`) | |
| `consumption.get` | `GET /vehicles/{vehicleId}/consumption?from=&to=` | `vehicles.vehicle.read` | Estadísticas (RF-VEH-11): por energía, tramos, medias, coste por km, serie mensual |
| `servicePlans.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/service-plans` | `vehicles.vehicle.read` · `vehicles.record.create` | Planes con `nextDueOdometerKm`, `nextDueDate`, `estimatedKmDueDate`, `status` |
| `servicePlans.update` · `.remove` | `PATCH` · `DELETE /vehicles/{vehicleId}/service-plans/{servicePlanId}` | `vehicles.record.update` · `vehicles.record.delete` | |
| `serviceRecords.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/service-records` | `vehicles.vehicle.read` · `vehicles.record.create` | Intervenciones. `create` acepta `servicePlanIds[]` e `issueId`. `Idempotency-Key` |
| `serviceRecords.get` · `.update` · `.remove` | `GET` · `PATCH` · `DELETE /vehicles/{vehicleId}/service-records/{serviceRecordId}` | `…read` · `vehicles.record.update` · `vehicles.record.delete` | |
| `issues.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/issues` | `vehicles.vehicle.read` · `vehicles.log.create` | Averías. `Idempotency-Key` en `create` |
| `issues.get` · `.update` · `.remove` | `GET` · `PATCH` · `DELETE /vehicles/{vehicleId}/issues/{issueId}` | `…read` · `vehicles.log.manageOwn` (o `vehicles.log.manage`) | Cambio de estado incluido (como valor explícito de `status`, nunca como alternancia) |
| `inspections.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/inspections` | `…read` · `vehicles.record.create` | ITV |
| `inspections.update` · `.remove` | `PATCH` · `DELETE /vehicles/{vehicleId}/inspections/{inspectionId}` | `vehicles.record.update` · `vehicles.record.delete` | |
| `insurancePolicies.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/insurance-policies` | `…read` · `vehicles.record.create` | Pólizas |
| `insurancePolicies.get` · `.update` · `.remove` | `GET` · `PATCH` · `DELETE /vehicles/{vehicleId}/insurance-policies/{policyId}` | `…read` · `vehicles.record.update` · `vehicles.record.delete` | |
| `insurancePolicies.renew` | `POST /vehicles/{vehicleId}/insurance-policies/{policyId}/renew` | `vehicles.record.create` | RF-VEH-24 |
| `taxPayments.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/tax-payments` | `…read` · `vehicles.record.create` | Impuesto |
| `taxPayments.update` · `.remove` | `PATCH` · `DELETE /vehicles/{vehicleId}/tax-payments/{taxPaymentId}` | `vehicles.record.update` · `vehicles.record.delete` | |
| `taxPayments.pay` | `POST /vehicles/{vehicleId}/tax-payments/{taxPaymentId}/pay` | `vehicles.record.update` | Marca pagado y crea el del año siguiente |
| `fines.list` · `.create` | `GET` · `POST /vehicles/{vehicleId}/fines` | `…read` · `vehicles.record.create` | Multas |
| `fines.get` · `.update` · `.remove` | `GET` · `PATCH` · `DELETE /vehicles/{vehicleId}/fines/{fineId}` | `…read` · `vehicles.record.update` · `vehicles.record.delete` | |
| `fines.pay` | `POST /vehicles/{vehicleId}/fines/{fineId}/pay` | `vehicles.record.update` | `{ amountCents, paidOn, cost? }` |
| `otherCosts.list` · `.create` · `.update` · `.remove` | `GET` · `POST /vehicles/{vehicleId}/other-costs` · `PATCH` · `DELETE …/{otherCostId}` | como las intervenciones | Otros costes |
| `documents.list` · `.create` · `.update` · `.remove` | `GET` · `POST /vehicles/{vehicleId}/documents` · `PATCH` · `DELETE …/{documentId}` | `…read` · `vehicles.record.create` / `update` / `delete` | Documentos. `create` acepta `attachmentIds[]` ya subidos |
| `papers.get` | `GET /vehicles/{vehicleId}/papers` | `vehicles.vehicle.read` | Vista «Papeles» (RF-VEH-31): documentos y adjuntos agrupados por origen |
| `timeline.list` | `GET /vehicles/{vehicleId}/timeline?cursor=` | `vehicles.vehicle.read` | Historial unificado (repostajes, intervenciones, ITV, pólizas, impuestos, multas, averías, lecturas manuales). Cada elemento lleva `kind` (abierto), `title` ya traducido y `path` |
| `costs.get` | `GET /vehicles/{vehicleId}/costs?from=&to=&groupBy=category\|month\|year` | `vehicles.vehicle.read` | Desglose (RF-VEH-41) |
| `tco.get` | `GET /vehicles/{vehicleId}/tco` | `vehicles.vehicle.read` | RF-VEH-40 |
| `exports.download` | `GET /vehicles/{vehicleId}/export?kind=refuels\|costs` | `vehicles.data.export` | CSV (RF-VEH-43). Salida de tipo fichero (`text/csv`); solo la usa la web |

La subida de ficheros no pasa por estas rutas: siempre `POST /api/v1/households/{householdId}/attachments` del núcleo (desde la web, con `FormData`; desde la aplicación, con `uploadAttachment()` del núcleo de la aplicación) y después se envían los `attachmentIds`. Los procedimientos del módulo nunca reciben ficheros.

Códigos de error propios: `VEHICLE_PLATE_TAKEN` (409), `VEHICLE_ARCHIVED` (409, escritura sobre vehículo archivado), `ODOMETER_INCONSISTENT` (422), `READING_IS_DERIVED` (409), `REFUEL_AMOUNTS_MISMATCH` (422), `ENERGY_NOT_ALLOWED` (422), `PLAN_REQUIRES_ODOMETER` (422), `TAX_YEAR_EXISTS` (409), `SECTION_DISABLED` (409, p. ej. repostaje en un vehículo con `tracksEnergy = false`).

### 5.1 Servicios (`apps/server/src/modules/vehicles/server/`)

Firma `async function verboObjeto(ctx: HouseholdContext, input): Promise<…>` con `requirePermission` en la primera línea de cada escritura. La entrada y el resultado son tipos de `domain/types.ts` (los mismos del contrato): **un servicio nunca devuelve filas de la base de datos**, de modo que la API (que consumen la web y la aplicación) y MCP ven el mismo modelo. Ficheros: `vehicles.service.ts`, `odometer.service.ts`, `refuels.service.ts`, `service-plans.service.ts`, `service-records.service.ts`, `issues.service.ts`, `inspections.service.ts`, `insurance.service.ts`, `taxes.service.ts`, `fines.service.ts`, `other-costs.service.ts`, `documents.service.ts`, `costs-summary.service.ts`, `reminders-sync.ts` (única pieza que habla con `@/core/reminders`), `cost-link.ts` (única pieza que habla con `@/core/costs`), `resolvers.ts`, más sus `.repo.ts`.

Lógica pura en `domain/` (`packages/modules/vehicles/src/domain`, sin acceso a la base de datos, sin React y sin plataforma): `consumption.ts`, `service-intervals.ts`, `usage-estimate.ts`, `odometer-rules.ts`, `tco.ts`, `energy.ts`, `plate.ts`, `vin.ts`, `service-templates.ts`, `vehicle-type-defaults.ts`, `country-profiles/{index,es,generic}.ts`, `settings.ts`, `types.ts` (esquemas zod de entrada y de salida).

Reglas de `domain/` que se ejecutan **también en los clientes** (mismo código en web y aplicación, para previsualizar y validar antes de enviar): cálculo del tercer valor del repostaje y tolerancia de RF-VEH-08 (a) (`energy.ts`), energías compatibles con el `fuelType`, normalización y patrón de matrícula (`plate.ts`), aviso de bastidor (`vin.ts`), valores por defecto por tipo de vehículo, sugerencia de ITV y de distintivo del perfil de país, propuesta de pronto pago de una multa y formato de consumo. El consumo por tramo, el estado de los planes, el TCO y las reglas del cuentakilómetros los calcula **solo el servidor** y llegan ya resueltos en las salidas.

### 5.2 Herramientas MCP (`apps/server/src/modules/vehicles/mcp/tools.ts`)

Importes en euros con decimales, como fija `04-convenciones.md`. Llaman a los **servicios** con `actor.kind = "api"` (no a la API por HTTP) y reutilizan los esquemas zod de `@fogarr/module-vehicles`. MCP solo existe en el servidor: la aplicación no lo incluye.

| Herramienta | Prioridad | Hace |
|---|---|---|
| `vehicles_list_vehicles` | v1 | Vehículos con kilómetros actuales y estado |
| `vehicles_get_vehicle` | v1 | Ficha resumida: próximos vencimientos, póliza vigente, consumo medio |
| `vehicles_list_upcoming` | v1 | Vencimientos de los próximos N días |
| `vehicles_add_refuel` | v1 | Registra un repostaje (vehículo por nombre o matrícula) |
| `vehicles_add_odometer_reading` | v1 | Registra una lectura |
| `vehicles_add_service_record` | v1 | Registra una intervención y, opcionalmente, los planes que cumple |
| `vehicles_get_costs_summary` | v1 | Costes por categoría en un rango y TCO |

### 5.3 *Hooks* compartidos (`packages/modules/vehicles/src/client/`)

Consultas, mutaciones y lógica de formularios viven en el paquete compartido, sin JSX ni estilos; la web y la aplicación solo pintan lo que devuelven. Obtienen el cliente con `useVehiclesApi()` (`useApiSlice<typeof vehiclesContract>("vehicles")`) e invalidan la caché dentro del propio *hook*. Los que tienen lógica no trivial:

| *Hook* | Qué resuelve |
|---|---|
| `useRefuelForm` | Valores iniciales (hoy, `suggestedVehicleId`, energía por defecto), energías ofrecidas según `fuelType`, cálculo del tercer valor entre cantidad, precio por unidad y total, aviso previo de `REFUEL_AMOUNTS_MISMATCH`, propuesta de importe de la recarga `HOME`, valor inicial de «Añadir a Gastos» según los ajustes; `toInput()` |
| `useVehicleForm` | Secciones activas por tipo, normalización de matrícula, avisos de matrícula y bastidor, sugerencia de distintivo y de próxima ITV, planes sugeridos a partir de `serviceTemplates.list` |
| `useServiceRecordForm` | Planes preseleccionados (`DUE_SOON` y `OVERDUE`, o el plan desde el que se abre), enlace con la avería, garantía, `<CostField />` |
| `useInspectionForm` | Propuesta de «válida hasta» y de fecha límite de segunda inspección según el perfil de país |
| `useFineForm` | Propuesta de pronto pago (20 días, 50 %) y valor por defecto de «Añadir a Gastos» |
| `useVehiclesOverview` | Datos del widget del panel y de la cabecera del garaje (`overview.get`) |

El resto (`useVehicles`, `useVehicle`, `useRefuels`, `useServicePlans`, `useTimeline`, `useCosts`…) son consultas y mutaciones directas del contrato. Antes de usar algo añadido al contrato después de la primera versión, el *hook* lo comprueba con `useServerSupports(...)`.

---

## 6. Pantallas y flujos principales

Hay dos capas de vista sobre los mismos *hooks*: la **web** (`apps/web/src/modules/vehicles`, React DOM, componentes de `@/ui` sobre Radix y Tailwind; primero móvil a 360 px y también escritorio) y la **aplicación** de Android e iOS (`apps/mobile/src/modules/vehicles`, pantallas nativas con el sistema de diseño `@/ui` de la aplicación). En las dos: objetivos táctiles de 44 px o pt como mínimo y modo oscuro. Una única entrada principal de navegación, «Vehículos» (`/vehicles`, orden 40): en la web, en la barra inferior en móvil y en la navegación lateral en escritorio; en la aplicación, como pestaña del hogar.

En la web, las páginas viven en `pages/` y se montan con ficheros finos de ruta de TanStack Router (`apps/web/src/routes/_app/h/$householdId/vehicles/`, con la guarda de módulo en `route.tsx`); obtienen todos sus datos con los *hooks* compartidos, con precarga opcional en el `loader` de la ruta. Los listados, los formularios y las fichas de detalle sencillos (lecturas, ITV, seguro, impuesto, multas, otros costes, documentos) se montan con las piezas genéricas de `@/ui` (`DataTable`, `FormFields`, `DetailList`) configuradas con los esquemas zod de `domain/types.ts` y las claves i18n del módulo (`02-arquitectura-modular.md`, apartado 3.4); el garaje, la ficha con pestañas, el formulario rápido de repostaje y el plan de mantenimiento tienen componentes propios.

Las rutas son **idénticas en los dos clientes**. La columna «Cliente» indica dónde existe la pantalla; las marcadas `solo web` muestran en la aplicación la pantalla estándar «Abrir en la web».

| Ruta (bajo `/h/{householdId}`) | Pantalla | Cliente | Contenido |
|---|---|---|---|
| `/vehicles` | Garaje | web + app | Tarjetas de vehículo con indicadores; banda superior con los próximos vencimientos; botón flotante «Repostaje» y menú «+» (lectura, intervención, avería, vehículo) |
| `/vehicles/new` | Alta | web + app | Paso 1: tipo (rejilla de iconos) y nombre. Paso 2 opcional: matrícula, marca, modelo, combustible, primera matriculación, kilómetros actuales. Paso 3 opcional: planes sugeridos y próxima ITV sugerida |
| `/vehicles/{vehicleId}` | Ficha | web + app | Cabecera (foto, nombre, matrícula, kilómetros con botón de actualizar). Pestañas: **Resumen** · **Historial** · **Mantenimiento** · **Costes** · **Papeles** |
| `/vehicles/{vehicleId}/edit` | Edición | web + app | Ficha completa por secciones plegables, secciones activas, conductores, compra y venta. El borrado definitivo (RF-VEH-05) solo se ofrece en la web |
| `/vehicles/{vehicleId}/refuels` · `/refuels/new` · `/refuels/{id}` | Repostajes | web + app | Lista con consumo por tramo, gráfica y formulario rápido |
| `/vehicles/{vehicleId}/odometer` | Cuentakilómetros | web + app | Histórico, gráfica y uso estimado |
| `/vehicles/{vehicleId}/service-plans` · `/service-plans/new` | Plan de mantenimiento | web + app | Lista por urgencia con barra de progreso doble (kilómetros y tiempo) |
| `/vehicles/{vehicleId}/service-records` · `/new` · `/{id}` | Intervenciones | web + app | Lista, detalle con adjuntos y coste |
| `/vehicles/{vehicleId}/issues` · `/new` · `/{id}` | Averías | web + app | |
| `/vehicles/{vehicleId}/inspections` · `/new` | ITV | web + app | |
| `/vehicles/{vehicleId}/insurance` · `/new` · `/{id}` | Seguro | web + app | |
| `/vehicles/{vehicleId}/taxes` | Impuesto | web + app | |
| `/vehicles/{vehicleId}/fines` · `/new` · `/{id}` | Multas | web + app | |
| `/vehicles/{vehicleId}/documents` · `/new` | Documentos | web + app | |
| `/vehicles/{vehicleId}/costs` | Costes y TCO | web + app | En la web, además, la exportación a CSV (RF-VEH-43), que es `solo web` |
| `/vehicles/go/{entityType}/{entityId}` | Redirección | web + app | Sin interfaz propia: resuelve con `entities.locate` y sustituye la ruta por la canónica del registro (apartado 4.4). Si el registro ya no existe, vuelve al garaje con un aviso |
| `/vehicles/settings` | Ajustes del módulo | solo web | Perfil de país, formato de consumo, umbrales, antelaciones, valores por defecto de «Añadir a Gastos» |

Las entregas pueden escalonarse: mientras una pantalla `web + app` no exista todavía en la aplicación, esa ruta cae en «Abrir en la web» sin más trabajo. Dentro de la aplicación, el orden de construcción recomendado es garaje, ficha, repostaje, lectura, avería, intervención e ITV; después, el resto.

Contenido de las pestañas de la ficha:

- **Resumen**: tarjeta «Próximamente» (ITV, seguro, impuesto y los planes más urgentes, con color por estado), averías abiertas, póliza vigente con teléfonos, consumo medio de los últimos 12 meses, datos útiles, conductores.
- **Historial**: línea de tiempo unificada con filtro por tipo.
- **Mantenimiento**: planes con estado y botón «Hecho» en cada uno (abre el formulario de intervención con ese plan marcado), e intervenciones recientes.
- **Costes**: total del rango, desglose por categoría, gráfica mensual, TCO.
- **Papeles**: documentos fijados y resto de adjuntos por origen.

### Flujo A — Repostaje en la gasolinera (objetivo: menos de 20 segundos)

1. Desde el garaje o desde el widget «Vehículos» del panel del hogar (en la web y en la aplicación): «Repostaje». En la aplicación es el camino habitual: abrir fogarr, pestaña «Vehículos», botón flotante.
2. Si hay más de un vehículo, se elige con un toque (el último usado por el miembro viene preseleccionado).
3. Formulario de una sola pantalla con teclado numérico: **kilómetros** (con la última lectura como referencia), **litros**, **importe total**; el precio por litro se calcula solo (`useRefuelForm`). Conmutador «Depósito lleno» activado por defecto. `<CostField />` plegado con «Añadir a Gastos» según el ajuste.
4. Opcional: foto del ticket con `<AttachmentUploader role="receipt" capture />` (en la web, `<input capture>`; en la aplicación, la cámara nativa del núcleo, con linterna y galería como alternativa). La foto solo se adjunta: no se hace OCR (RF-VEH-44).
5. «Guardar»: vuelve a la lista mostrando el consumo del tramo recién cerrado («6,4 L/100 km») y `<CostBadge />` con «Ajustar reparto», que lleva a la pantalla de reparto de Gastos (misma ruta en los dos clientes).

Guardar exige conexión con el servidor en los dos clientes (véase «Comportamiento sin conexión»).

### Flujo B — Alta de vehículo

1. «+» → «Vehículo» → tipo y nombre → «Crear» (ya es utilizable).
2. Se ofrece «Completar ahora»: matrícula, combustible, primera matriculación y kilómetros.
3. Con esos datos, el perfil de país propone distintivo ambiental y próxima ITV, y las plantillas proponen planes; el usuario confirma lo que quiera.

### Flujo C — Aviso de mantenimiento y visita al taller

1. Llega la notificación «Cambio de aceite · León · a los 75.000 km o antes del 1 de marzo»: dentro de fogarr (web y aplicación), como aviso push en el móvil si hay un dispositivo emparejado (con el texto genérico o el real según `FOGARR_PUSH_CONTENT`; apartado 8.4) y, si hay SMTP, por correo.
2. Al tocarla se abre el plan (la misma ruta en la web y en la aplicación); «Hecho» abre el formulario de intervención con el plan marcado y los demás planes próximos sugeridos.
3. El usuario pone fecha, kilómetros, taller e importe, fotografía la factura y guarda.
4. Los planes marcados se reinician, el recordatorio se completa, se crea el del ciclo siguiente y el coste aparece en Gastos para repartir.

### Flujo D — ITV

1. Recordatorio a 30, 7 y 1 días.
2. Tras pasarla: «Registrar ITV» → resultado, «válida hasta» (propuesta), kilómetros, importe, foto del informe.
3. Si es favorable, se programa la siguiente. Si no, se pide la fecha límite y la ficha muestra el aviso hasta la inspección favorable.

### Flujo E — Avería

1. «+» → «Avería»: título, gravedad, foto. Guardar notifica al resto.
2. Más tarde, desde la avería: «Registrar reparación» → intervención `REPAIR` enlazada → avería resuelta.

### Flujo F — Multa

1. «Multas» → «Nueva»: fecha, importe, fecha de notificación (propone pronto pago), conductor, foto de la notificación.
2. Recordatorio antes de que acabe el pronto pago.
3. «Marcar pagada» → importe y fecha → coste registrado («Añadir a Gastos» desmarcado por defecto).

### Flujo G — Vender el vehículo

1. Edición → «Archivar» → motivo «Vendido», fecha, precio y kilómetros finales.
2. Se cancelan los recordatorios; la ficha queda en solo lectura con el TCO definitivo.

Estados vacíos: cada lista explica en una frase para qué sirve y ofrece la acción principal. Las secciones que no aplican al tipo de vehículo no se muestran.

### Diferencias entre la web y la aplicación

El comportamiento es el mismo (mismos *hooks*, mismas reglas, misma API). Cambia la presentación y lo que cada plataforma permite:

| Aspecto | Web | Aplicación (Android e iOS) |
|---|---|---|
| Alcance | Completa: todo el módulo | Uso diario: todo salvo ajustes del módulo, exportación a CSV y borrado definitivo, que abren la web |
| Fotos (ticket, factura, informe de ITV, avería, notificación de multa, foto del vehículo) | `<AttachmentUploader capture />` con `<input type="file" capture="environment">` y reescalado en `canvas` | El mismo componente del núcleo de la aplicación: cámara nativa (`expo-camera`) con linterna y repetición, o galería; reescalado a 2560 px en JPEG antes de subir. El permiso de cámara lo pide el núcleo |
| Documentos PDF (póliza, ficha técnica) | Se suben desde el selector de ficheros y se abren en el navegador | `<AttachmentUploader accept="document" />` elige el PDF con el selector de documentos del sistema y `<AttachmentGallery />` lo abre con el visor del sistema (apartado 8.7, punto 6). Subir un PDF exige conexión (no entra en la cola sin conexión en v1); las fotos de los documentos sí |
| Teclado del repostaje | `inputmode="decimal"` | Teclado numérico nativo (`keyboardType="decimal-pad"`) |
| Teléfonos de asistencia y de siniestros | Enlaces `tel:` | Abren el marcador del sistema |
| Gráficas (consumo, cuentakilómetros, costes) | `recharts`, con alternativa en tabla | Gráficas sencillas con `react-native-svg` (línea y barras), con las mismas cifras en lista. La comparación de series de vehículos con dos energías se muestra como dos listas |
| Avisos | Notificaciones dentro de fogarr y correo. No hay push de navegador | Notificaciones dentro de fogarr y **push nativo**; al tocarlo se abre la ruta de destino |
| Panel del hogar | Widget `vehicles.upcoming` (componente web) | El mismo widget como componente nativo, con los mismos datos (`useVehiclesOverview`) |
| Sin conexión | No funciona sin conexión | Nivel `cache`: consulta de lo ya visitado; sin escrituras (apartado siguiente) |
| Ficha en pantallas anchas | Pestañas con dos columnas en escritorio | Pestañas deslizables a una columna |
| Listas largas | Paginación por cursor con «Cargar más» | Carga incremental al desplazarse (`@shopify/flash-list`) |
| Tiempo real | No se usa | No se usa; los datos se refrescan al volver a primer plano y al recibir un push |

No forman parte de v1, en ningún cliente: widgets de la pantalla de inicio del sistema (Android o iOS), accesos rápidos desde el icono de la aplicación y lectura de matrículas o documentos con la cámara. El «acceso rápido a Repostaje» de RF-VEH-37 es el del widget del panel del hogar **dentro** de fogarr (pregunta abierta 17).

### Comportamiento sin conexión (solo la aplicación)

El módulo declara `offline: { level: "cache" }` (`05-clientes-y-api.md`, apartado 6.1). La web requiere conexión siempre.

- **Qué se ve sin conexión**: lo último consultado en ese dispositivo (garaje, fichas, historial, planes con su estado, costes, pólizas con sus teléfonos), con la marca «Sin conexión · actualizado hace…», durante un máximo de 7 días. Las imágenes ya vistas (miniaturas y fotos de documentos) salen de la caché en disco; un documento nunca abierto en ese dispositivo no está disponible. Para el caso «enseñar la póliza desde el móvil» (CU-10) esto significa que funciona sin cobertura solo si el documento se abrió antes.
- **Qué no se puede hacer**: ninguna escritura. Ningún procedimiento del módulo es `offline: true`, así que nada se encola: los botones de guardar se desactivan con el aviso «Necesitas conexión con tu servidor» y un formulario a medio rellenar conserva sus valores mientras la pantalla siga abierta. El estado de los planes y los vencimientos que se ven sin conexión son los calculados en la última consulta; no se recalculan en el dispositivo.
- **Conflictos**: no hay, porque no hay escrituras diferidas. Dos personas que editan el mismo registro con conexión se resuelven en el servidor (última escritura; las operaciones de ciclo de un plan, con la condición sobre `cycleNumber` de RNF-VEH-08).
- **Fotos**: la subida de adjuntos sí puede quedar en la cola del núcleo, pero como el registro al que se enlaza no puede crearse sin conexión, en este módulo la foto se toma en el mismo momento en que se guarda el registro.
- **Por qué no `queue` en v1**: el alta de repostaje y de lectura depende de datos del servidor (coherencia del cuentakilómetros, cierre del tramo de consumo, creación del gasto asociado), y un rechazo diferido obligaría a resolverlo después en «Pendientes». Subir a `queue` el repostaje, la lectura manual y la avería es una decisión de esta especificación, no de arquitectura, y queda como pregunta abierta 15. Lo que haría falta: `id` generado en el cliente en esas tres creaciones, `Idempotency-Key` (ya la aceptan) y aceptar que `ODOMETER_INCONSISTENT` llegue tarde.
- **Recordatorios**: los avisos de ITV, seguro o mantenimiento dependen del servidor y del push. Los recordatorios locales programados en el dispositivo son una evolución prevista del núcleo (`05-clientes-y-api.md`, apartado 5.5), no de este módulo.

---

## 7. Permisos por rol

Permisos declarados en el descriptor (`permissions`; roles mínimos según el contrato de módulo de `02-arquitectura-modular.md`). Se evalúan siempre en el servidor, venga la llamada de la web, de la aplicación o de MCP; los clientes reciben los permisos efectivos del miembro y los usan solo para ocultar o desactivar controles (`useCan("vehicles.record.create")`):

| Permiso | Rol mínimo | `ownOnly` | Cubre |
|---|---|---|---|
| `vehicles.vehicle.read` | `LIMITED` | — | Ver todo el módulo |
| `vehicles.vehicle.create` | `MEMBER` | — | Alta de vehículos |
| `vehicles.vehicle.update` | `MEMBER` | — | Editar ficha, conductores, próxima ITV |
| `vehicles.vehicle.archive` | `MEMBER` | — | Archivar y restaurar |
| `vehicles.vehicle.delete` | `ADMIN` | — | Borrado definitivo |
| `vehicles.log.create` | `LIMITED` | — | Crear lecturas, repostajes y averías |
| `vehicles.log.manageOwn` | `LIMITED` | sí | Editar y borrar lecturas, repostajes y averías **propias** |
| `vehicles.log.manage` | `MEMBER` | — | Editar y borrar lecturas, repostajes y averías de cualquiera |
| `vehicles.record.create` | `MEMBER` | — | Planes, intervenciones, ITV, pólizas, impuestos, multas, otros costes, documentos |
| `vehicles.record.update` | `MEMBER` | — | Editar los anteriores, marcar pagado, renovar |
| `vehicles.record.delete` | `MEMBER` | sí | Borrar los anteriores (por debajo de `ADMIN`, solo los creados por uno mismo) |
| `vehicles.data.export` | `MEMBER` | — | Exportar CSV |
| `vehicles.settings.manage` | `ADMIN` | — | Ajustes del módulo |

Las rutas de edición de «log» aceptan cualquiera de los dos permisos. Como el contrato admite un único `permission` por procedimiento, declaran el menos exigente (`vehicles.log.manageOwn`) y el servicio comprueba `ctx.can("vehicles.log.manage")` y, si no, `canOnResource(ctx, "vehicles.log.manageOwn", { createdByMemberId })`.

Matriz resultante:

| Acción | `OWNER` | `ADMIN` | `MEMBER` | `LIMITED` con acceso `WRITE` | `LIMITED` con acceso `READ` (por defecto) | `GUEST` |
|---|---|---|---|---|---|---|
| Ver garaje, fichas, costes y documentos | sí | sí | sí | sí | sí | no aplica |
| Apuntar repostaje, lectura o avería | sí | sí | sí | sí | no | — |
| Editar o borrar sus propios repostajes, lecturas y averías | sí | sí | sí | sí | no | — |
| Editar o borrar los de otros | sí | sí | sí | no | no | — |
| Crear y editar vehículos, planes, intervenciones, ITV, seguro, impuesto, multas, documentos | sí | sí | sí | no | no | — |
| Borrar registros creados por otro | sí | sí | no | no | no | — |
| Archivar o restaurar un vehículo | sí | sí | sí | no | no | — |
| Borrar un vehículo definitivamente | sí | sí | no | no | no | — |
| Cambiar ajustes del módulo | sí | sí | no | no | no | — |
| Completar un recordatorio del módulo | sí | sí | sí | sí | sí (`core.reminder.complete`) | — |

Notas:

- `GUEST` solo existe en hogares `EPHEMERAL`, donde el módulo no puede activarse (`allowedHouseholdTypes: ["HOME"]`).
- Un miembro con acceso `NONE` al módulo no lo ve en la navegación, y la API responde 403; con el módulo desactivado, 404.
- Hogar `ARCHIVED`: solo lectura para todos. Vehículo archivado: toda escritura salvo `restore` y `delete` responde 409 `VEHICLE_ARCHIVED`.
- Crear el gasto asociado no exige permisos de Gastos al usuario: lo crea el núcleo a través del proveedor de costes. Ajustar el reparto sí se rige por los permisos de Gastos.
- No hay privacidad por registro dentro del hogar: quien puede ver el módulo ve también multas y pólizas (pregunta abierta 7).

---

## 8. Integración con otros módulos y servicios del núcleo

Vehículos no importa de ningún otro módulo. Todo pasa por el núcleo.

### 8.1 Costes: el «gasto asociado» (`@/core/costs`)

| Registro (`source`) | `subject` | Fecha del coste | Descripción generada | «Añadir a Gastos» por defecto |
|---|---|---|---|---|
| `refuel` | `vehicle` | `refuelDate` | «Repostaje · León» / «Recarga · León» | sí (recarga `HOME`: no) |
| `serviceRecord` | `vehicle` | `serviceDate` | título de la intervención + vehículo | sí |
| `inspection` | `vehicle` | `inspectionDate` | «ITV · León» | sí |
| `insurancePolicy` | `vehicle` | `startDate` | «Seguro <aseguradora> · León» | sí |
| `taxPayment` | `vehicle` | `paidOn` | «IVTM 2027 · León» | sí |
| `fine` | `vehicle` | `paidOn` | «Multa · León» | no |
| `otherCost` | `vehicle` | `costDate` | descripción + vehículo | sí |

- `categoryHint` siempre `"vehicle"`; Gastos decide a qué categoría lo lleva (en una instancia migrada de killbill, la de sistema `transport`).
- `paidByMemberId` y `createExpense` salen de `<CostField />`; `attachmentIds` son los adjuntos del registro con rol `receipt` o `invoice`.
- La escritura del registro y `recordCost` ocurren en `cost-link.ts`. `recordCost` es idempotente por `source`, así que un reintento no duplica.
- **Sincronización inversa**: el manejador de `core.cost.updated` actualiza `amountCents` del registro de origen (y **no** su fecha: la fecha del repostaje es un dato del dominio, la del gasto puede diferir). El de `core.cost.detached` no cambia el importe; la insignia pasa a «Sin gasto» con la acción «Pasar a Gastos» del núcleo.
- Con Gastos desactivado todo funciona igual; los costes quedan `UNLINKED`.
- Borrar un registro llama a `removeCost(source)`; el núcleo decide qué pasa con un gasto ya liquidado.
- Los totales y el TCO se calculan con las copias `amountCents` del módulo; un test de integración verifica que coinciden con `costs.sumCostsBySubject` para el mismo vehículo.

### 8.2 Recordatorios (`@/core/reminders`)

Siempre `upsert` con `dedupeKey`; la referencia y la clave por tipo:

| `kind` | `ref` | `dedupeKey` | Fecha | Asignados |
|---|---|---|---|---|
| `vehicles.itv` | `vehicle` | `vehicles:itv:<vehicleId>:<nextInspectionDate>` | `nextInspectionDate` | conductores |
| `vehicles.itvRecheck` | `inspection` | `vehicles:itvRecheck:<inspectionId>` | `recheckByDate` | conductores |
| `vehicles.insurance` | `insurancePolicy` | `vehicles:insurance:<policyId>` | `endDate` | tomador, o conductores |
| `vehicles.tax` | `taxPayment` | `vehicles:tax:<taxPaymentId>` | `dueDate` | conductores |
| `vehicles.fine` | `fine` | `vehicles:fine:<fineId>` | `reducedUntilDate` | conductor de la multa, o conductores |
| `vehicles.document` | `document` | `vehicles:document:<documentId>` | `expiresOn` | conductores |
| `vehicles.service` | `servicePlan` | `vehicles:service:<planId>:<cycleNumber>` | `effectiveDueDate` (3.12) | conductores |

- Todos son de fecha civil (`dueDate`); el núcleo avisa a las 09:00 de la zona del hogar. No se usa la recurrencia del núcleo: el módulo crea el recordatorio siguiente cuando conoce la nueva fecha (la ITV depende del resultado; el plan, de los kilómetros).
- Incluir la fecha o el ciclo en la clave garantiza que un recordatorio ya completado no se «reabre»: el siguiente vencimiento es otro recordatorio.
- Al archivar o borrar: `cancelFor(ref)`.
- `leadTimes` según los ajustes del módulo.
- El trabajo diario `vehicles.reminders.sync` repasa todos los vehículos activos y repara cualquier recordatorio que falte o esté desfasado (autocuración tras restaurar una copia, reactivar el módulo o cambiar los ajustes).

### 8.3 Adjuntos (`@/core/attachments`)

| Entidad | Roles | Uso |
|---|---|---|
| `vehicle` | `avatar`, `photo` | Foto de la ficha |
| `document` | `document` | Ficheros del documento |
| `refuel`, `otherCost` | `receipt` | Ticket |
| `serviceRecord` | `invoice`, `photo` | Factura y fotos del trabajo |
| `inspection` | `document` | Informe |
| `insurancePolicy` | `document` | Póliza, recibos |
| `taxPayment` | `receipt` | Justificante |
| `fine` | `document` | Notificación |
| `issue` | `photo` | Fotos de la avería |

Se usan `<AttachmentUploader />` y `<AttachmentGallery />` del núcleo, que existen con el mismo nombre y las mismas propiedades en la web y en la aplicación (cámara nativa y cola de subida en esta última). El flujo es siempre de dos pasos: subir al punto de entrada del núcleo y enviar después los `attachmentIds` al procedimiento del módulo. El módulo no guarda rutas ni URL. La vista «Papeles» usa `attachments.listForMany` con las referencias del vehículo.

### 8.4 Notificaciones (`@/core/notifications`)

Además de las que genera el núcleo por los recordatorios:

| `type` | Destinatarios | Cuándo |
|---|---|---|
| `vehicles.issue.reported` | conductores y `ADMIN`, menos el autor | Alta de avería |
| `vehicles.odometer.stale` | conductor principal | RF-VEH-07c |
| `vehicles.reminder.needsDetails` | quien completó el recordatorio | RF-VEH-35 |
| `vehicles.servicePlan.overdue` | conductores | Un plan pasa a `OVERDUE` por kilómetros al registrar una lectura (una vez por ciclo) |

Canales: `IN_APP` (se ve en la web y en la aplicación), `PUSH` (notificación nativa en cada dispositivo emparejado del destinatario; no hay push de navegador) y `EMAIL` si hay SMTP. El módulo solo llama a `notify()`; nunca envía push por su cuenta. El servidor traduce título y cuerpo al idioma de cada destinatario.

Texto de cada aviso (claves en `packages/modules/vehicles/src/i18n`, espacio `vehicles.notification.*`) y destino al tocarlo, que es una ruta válida en los dos clientes:

| `type` | Título y cuerpo (dentro de fogarr, correo y push con `FOGARR_PUSH_CONTENT=full`) | Ruta de destino |
|---|---|---|
| `vehicles.issue.reported` | «Avería en {vehículo}» · «{autor} ha avisado: {título de la avería}» | `/vehicles/{vehicleId}/issues/{issueId}` |
| `vehicles.odometer.stale` | «Actualiza los kilómetros de {vehículo}» · «Hace más de {días} días que no hay lectura» | `/vehicles/{vehicleId}/odometer` con el formulario de lectura abierto |
| `vehicles.reminder.needsDetails` | «Faltan datos de {ITV, seguro o impuesto} de {vehículo}» · «Regístralos para calcular el próximo vencimiento» | El formulario correspondiente (RF-VEH-35) |
| `vehicles.servicePlan.overdue` | «Mantenimiento vencido · {vehículo}» · «{plan}: superados los {km} km» | `/vehicles/{vehicleId}/service-plans` con el plan destacado |
| Recordatorios (`vehicles.itv`, `.itvRecheck`, `.insurance`, `.tax`, `.fine`, `.document`, `.service`) | Los compone el núcleo con el título del recordatorio que fija el módulo, p. ej. «ITV · {vehículo}», «Seguro {aseguradora} · {vehículo}», «{plan} · {vehículo} · a los {km} km», y el cuerpo «Vence el {fecha}» o «Vence en {n} días» | El `href` de la entidad referenciada (apartado 4.4) |

Con `FOGARR_PUSH_CONTENT=generic` (valor por defecto) el aviso push de todos ellos lleva solo el título «Vehículos» (o «Recordatorio» para los recordatorios) y el cuerpo fijo «Tienes un aviso nuevo»; el texto real se obtiene del servidor al abrir la aplicación. En ningún modo el texto incluye matrícula, bastidor, número de póliza, expediente ni importes (RNF-VEH-11): el vehículo se nombra siempre por su alias. Con `FOGARR_PUSH=off` no hay push y el resto de canales sigue igual.

### 8.5 Calendario, panel, búsqueda, actividad y exportación

- **Calendario** (`providers.calendar`): intervenciones (`vehicles.service`) e inspecciones realizadas (`vehicles.inspection`) dentro del rango. Lo futuro ya llega como recordatorio.
- **Panel**: widget `vehicles.upcoming` declarado en `descriptor.dashboard` (tamaño `wide`, orden 40, permiso `vehicles.vehicle.read`), con un componente por cliente (`UpcomingWidget` en `apps/web/src/modules/vehicles/widgets` y en `apps/mobile/src/modules/vehicles/widgets`). Ninguno tiene datos propios fuera del contrato: los dos obtienen los datos de `contract.vehicles.overview.get` con `useVehiclesOverview`.
- **Búsqueda** (`providers.search`): vehículos por nombre, matrícula, marca y modelo; intervenciones por título y taller; documentos por título.
- **Actividad**: los eventos marcados con auditoría (apartado 9) alimentan `<ActivityTimeline ref />` en la ficha (web y aplicación); el resumen llega ya traducido del servidor.
- **Exportación** (`providers.export`): un JSON con todas las tablas del módulo y la lista de adjuntos por entidad.
- **Tiempo real**: no es necesario en v1.
- **Sincronización** (`@/core/sync`): no se usa. El módulo es de nivel `cache`, no llama a `recordChange` ni aporta `SyncProvider`.
- **Dispositivos** (`@/core/devices`): no se usa. El emparejamiento y las credenciales de la aplicación son del núcleo.

### 8.6 Relación con los demás módulos

| Módulo | Relación |
|---|---|
| Gastos | Solo a través de `costs`. Gastos muestra la procedencia («Viene de: Repostaje · León») con `resolveEntities` |
| Mantenimiento | Ninguna. Frontera clara: lo que tiene matrícula o ruedas va en Vehículos; la casa y sus aparatos, en Mantenimiento. El garaje como estancia o el cargador de pared pertenecen a Mantenimiento |
| Listas | Ninguna en v1 (RF-VEH-53) |
| Mascotas | Ninguna |

### 8.7 Lo que este módulo necesita del núcleo

Estado tras la revisión conjunta con el núcleo: los puntos 2, 6, 7 y 8 están **resueltos** en `docs/arquitectura/` y en `01-nucleo.md`; el resto sigue por confirmar con su especificación.

1. `core.cost.updated` y `core.cost.detached` deben incluir en el payload `source` (`EntityRef`) y, el primero, `amountCents`.
2. *Resuelto.* `core.reminder.completed` lleva `{ reminderId, ref?, kind, dedupeKey?, completedOn?, completedByMemberId?, nextReminderId? }` (`02-arquitectura-modular.md` §6.4; `01-nucleo.md` §9.1). `refModule`, `refType` y `refId` son `ref.moduleId`, `ref.entityType` y `ref.entityId`.
3. `reminders.upsert` sobre una clave cuyo recordatorio ya está `DONE` o `CANCELLED` no debe reabrirlo (este módulo evita depender de ello con claves por fecha o ciclo).
4. `<CostField />` (y su *hook* `useCostField`) debe admitir el valor inicial de «Añadir a Gastos» como propiedad, en la web y en la aplicación.
5. Conviene que `recordCost` pueda participar en la transacción del módulo (aceptar `tx`); si no, el módulo guarda el registro y llama después, apoyándose en la idempotencia por `source`.
6. *Resuelto.* En la aplicación, `<AttachmentUploader accept="document" />` elige ficheros que no son imágenes con `expo-document-picker` y `<AttachmentGallery />` abre los PDF con el visor del sistema (`01-stack.md` §2; `02-arquitectura-modular.md` §6.3; `01-nucleo.md` RF-NUC-73). CU-10 queda cubierto en el móvil también para PDF; lo único que no entra en v1 es subir un PDF desde la cola sin conexión.
7. *Resuelto.* El resolutor de entidades del módulo devuelve el `href` canónico de cada registro hijo (`/vehicles/{vehicleId}/…`), y es el que llevan notificaciones, agenda, búsqueda y procedencia de gastos. La ruta `/vehicles/go/{entityType}/{entityId}` se conserva como valor de `EntityDef.href`: es la **convención única** de respaldo de todos los módulos (`/<moduleId>/go/{entityType}/{entityId}`, `02-arquitectura-modular.md` §6.11) para cuando un cliente solo tiene la referencia.
8. *Resuelto.* `reminders.upsert` acepta `titleKey` + `titleParams` (`02-arquitectura-modular.md` §6.4; `01-nucleo.md` RF-NUC-80). Este módulo pasa siempre la clave (`vehicles.reminder.<kind>.title` con matrícula o alias y fecha como parámetros), nunca un texto ya traducido.

---

## 9. Eventos emitidos y consumidos

### 9.1 Emitidos

Todos llevan `vehicleId`. Se emiten dentro de la transacción de la escritura (`emit(ctx, …, { tx })`) y se entregan tras confirmarla (`02-arquitectura-modular.md` §6.11).

| Evento | Payload (además de `vehicleId`) | Auditoría |
|---|---|---|
| `vehicles.vehicle.created` | — | sí |
| `vehicles.vehicle.updated` | `changedFields: string[]` | sí (con `changes`) |
| `vehicles.vehicle.archived` | `reason`, `disposalDate?` | sí |
| `vehicles.vehicle.restored` | — | sí |
| `vehicles.vehicle.deleted` | `name` | sí |
| `vehicles.odometerReading.recorded` | `readingId`, `odometerKm`, `readingDate`, `source` | no |
| `vehicles.refuel.recorded` | `refuelId`, `energyKind`, `quantityMilli`, `amountCents?` | sí |
| `vehicles.refuel.updated` / `vehicles.refuel.deleted` | `refuelId` | sí |
| `vehicles.servicePlan.created` / `.updated` / `.deleted` | `servicePlanId` | sí |
| `vehicles.servicePlan.fulfilled` | `servicePlanId`, `serviceRecordId`, `cycleNumber` | no |
| `vehicles.servicePlan.becameOverdue` | `servicePlanId`, `reason: "KM" \| "DATE"` | no |
| `vehicles.serviceRecord.recorded` | `serviceRecordId`, `kind`, `servicePlanIds[]`, `amountCents?` | sí |
| `vehicles.serviceRecord.updated` / `.deleted` | `serviceRecordId` | sí |
| `vehicles.issue.reported` | `issueId`, `severity` | sí |
| `vehicles.issue.statusChanged` | `issueId`, `from`, `to` | sí |
| `vehicles.inspection.recorded` | `inspectionId`, `result`, `validUntilDate?` | sí |
| `vehicles.insurancePolicy.created` | `policyId`, `endDate` | sí |
| `vehicles.insurancePolicy.renewed` | `policyId`, `previousPolicyId` | sí |
| `vehicles.taxPayment.paid` | `taxPaymentId`, `year`, `amountCents` | sí |
| `vehicles.fine.recorded` | `fineId` | sí |
| `vehicles.fine.statusChanged` | `fineId`, `from`, `to` | sí |
| `vehicles.otherCost.recorded` | `otherCostId`, `kind` | sí |
| `vehicles.document.added` / `.deleted` | `documentId`, `kindKey` | sí |

Ningún otro módulo consume hoy estos eventos; existen para la actividad y para futuras integraciones. Los resúmenes de actividad no incluyen importes junto a nombres de persona.

### 9.2 Consumidos

| Evento | Manejador | Efecto (idempotente) |
|---|---|---|
| `core.cost.updated` | `server/on-cost-updated.ts` | Si `source.moduleId = "vehicles"`, copia `amountCents` al registro de origen |
| `core.cost.detached` | `server/on-cost-detached.ts` | Sin cambio de datos; invalida las vistas que muestran la insignia |
| `core.reminder.completed` | `server/on-reminder-completed.ts` | Si `refModule = "vehicles"`: para `vehicles.service`, si el plan sigue en el mismo ciclo, crea la intervención mínima (`needsReview`, única por `sourceReminderId`) y cumple el plan; para `vehicles.itv`, `vehicles.insurance` y `vehicles.tax`, si el dato no se ha actualizado ya, envía `vehicles.reminder.needsDetails` |
| `core.reminder.skipped` | `server/on-reminder-skipped.ts` | Para `vehicles.service`: no cumple el plan; el plan sigue vencido y visible en la ficha, sin nuevo aviso hasta el ciclo siguiente |
| `core.member.left` | `server/on-member-left.ts` | Quita al miembro de `vehicles_driver` y reasigna el principal |
| `core.module.enabled` | `server/on-module-enabled.ts` | Si `moduleId = "vehicles"`, lanza la sincronización de recordatorios del hogar |

### 9.3 Trabajos

| Trabajo | Cron | Hace |
|---|---|---|
| `vehicles.reminders.sync` | `30 4 * * *` | Por cada hogar con el módulo activo: recalcula el estado de los planes, aplica la regla de los 7 días, emite `becameOverdue` por fecha y repara recordatorios |
| `vehicles.odometer.nudge` | `0 9 * * 1` | RF-VEH-07c |

---

## 10. Requisitos no funcionales

| ID | Requisito |
|---|---|
| RNF-VEH-01 | **Rapidez de captura.** El formulario de repostaje se completa con tres campos numéricos y un toque; abre con el teclado numérico (`inputmode="decimal"` en la web, `keyboardType="decimal-pad"` en la aplicación) y acepta coma o punto decimal. El objetivo de 20 segundos del flujo A se mide en la aplicación, desde que se abre hasta que se guarda |
| RNF-VEH-02 | **Rendimiento.** Garaje y ficha responden en menos de 300 ms en servidor con 10 vehículos y 2.000 repostajes por vehículo. La ficha no hace consultas por elemento (sin N+1): estados de planes y consumo se calculan en memoria a partir de una lectura por tabla |
| RNF-VEH-03 | **Aislamiento.** Todas las consultas usan `ctx.db`. Test obligatorio con `expectTenantIsolation()` sobre todas las rutas del apartado 5, incluido el intento de usar un `vehicleId`, `memberId`, `servicePlanId` o `attachmentId` de otro hogar (404 o 422) |
| RNF-VEH-04 | **Coherencia de `vehicleId`.** Todo identificador hijo se comprueba contra el `vehicleId` de la URL (un `refuelId` de otro vehículo del mismo hogar devuelve 404) |
| RNF-VEH-05 | **Exactitud.** Importes en céntimos enteros; cantidades y consumos en milésimas enteras; ninguna operación con coma flotante persistida. Los totales por categoría suman exactamente el total |
| RNF-VEH-06 | **Fechas.** Todas las fechas del módulo son civiles. «Hoy» se calcula en la zona del hogar y entra por parámetro en `domain/`. Ninguna fecha civil se convierte a `Date` para comparar |
| RNF-VEH-07 | **Idempotencia.** Altas de repostaje, lectura, avería e intervención aceptan `Idempotency-Key`; los *hooks* compartidos la envían en esas mutaciones para que un reintento por mala cobertura no duplique. Manejadores de eventos y trabajos son idempotentes (claves de deduplicación, índice único por `sourceReminderId`) |
| RNF-VEH-08 | **Concurrencia.** El alta de lectura y la actualización de `currentOdometerKm` van en la misma transacción; cumplir un plan usa `updateMany` condicionado a `cycleNumber` para que dos cumplimientos simultáneos no avancen dos ciclos |
| RNF-VEH-09 | **Internacionalización.** Ningún texto en el código. Los términos dependientes del país (`ITV`, `IVTM`) se resuelven con claves por perfil (`vehicles.profile.ES.inspectionName`). Unidades y números con `Intl` |
| RNF-VEH-10 | **Accesibilidad.** Los estados (`OK`, próximo, vencido) no se comunican solo con color: llevan icono y texto. Objetivos táctiles de 44 px (web) o 44 pt (aplicación). Gráficas con alternativa en tabla o lista. En la aplicación, etiquetas de accesibilidad en los controles sin texto y respeto del tamaño de letra del sistema |
| RNF-VEH-11 | **Privacidad.** Matrícula, bastidor, número de póliza y expedientes de multas no se escriben en los registros (`pino`) ni en los resúmenes de actividad. Los adjuntos pierden los metadatos de ubicación al subirse (lo hace el núcleo) |
| RNF-VEH-12 | **Sin servicios externos.** El módulo no hace ninguna llamada de red |
| RNF-VEH-13 | **Degradación.** Con Gastos desactivado, sin push (`FOGARR_PUSH=off`, ningún dispositivo emparejado o permiso de notificaciones denegado) o sin SMTP, todas las funciones del módulo siguen operativas; los avisos quedan al menos dentro de fogarr |
| RNF-VEH-14 | **Límites.** Sin tope de vehículos por hogar; las listas se paginan a 50; el historial unificado, por cursor |
| RNF-VEH-15 | **Límites de módulo.** `pnpm lint:boundaries` sin excepciones: ninguna importación de otro módulo en ninguna de sus cuatro partes (paquete compartido, servidor, web y aplicación); `domain/` sin acceso a la base de datos, sin `fetch` y sin reloj implícito; `packages/modules/vehicles` sin dependencias de plataforma (ni Hono, ni Vite, ni React DOM, ni React Native, ni Expo); `client/` sin JSX ni estilos |
| RNF-VEH-16 | **Compatibilidad entre versiones.** El contrato del módulo solo cambia de forma aditiva dentro de `/api/v1` (`pnpm api:check`). Una aplicación más antigua que el servidor ignora campos nuevos y trata los valores desconocidos de los enumerados (tipo de vehículo, energía, estado, tipo de coste) con una rama por defecto; una aplicación más nueva oculta lo que el servidor aún no tiene (`useServerSupports`) |
| RNF-VEH-17 | **Una sola implementación de las reglas.** Ninguna pantalla, ni web ni nativa, contiene cálculos ni validaciones: salen de `domain/` y de los *hooks* de `client/`. La previsualización del repostaje da en los dos clientes exactamente el resultado que validará el servidor |
| RNF-VEH-18 | **Sin conexión.** En la aplicación, las pantallas ya visitadas se pueden consultar sin conexión (nivel `cache`) y ninguna pierde datos introducidos por un fallo de red al guardar: el formulario conserva los valores y permite reintentar |

Casos de prueba obligatorios:

1. **Unitarias (`domain/`)**: consumo (dos llenos; parcial intermedio; `missedPrevious`; repostaje sin kilómetros; dos energías; distancia cero; media ponderada), vencimiento de planes (solo kilómetros, solo meses, ambos, fin de mes 31 → 28, sin uso estimado), estimación de uso (ventana, mínimo de 14 días), reglas de cuentakilómetros (inserción en medio, misma fecha), sugerencia de ITV por tipo y antigüedad, sugerencia de distintivo, TCO (con y sin venta, sin compra), normalización de matrícula, compatibilidad energía/combustible.
2. **Integración**: aislamiento entre hogares; permisos (403 con rol insuficiente y 404 con módulo desactivado en cada escritura); `LIMITED` con `WRITE` crea repostaje y no puede editar el de otro; ciclo completo de plan (lectura → vencido → intervención → reinicio → borrado de la intervención → vuelta atrás); ciclo de coste con el doble de proveedor de `@/core/testing` (crear, editar desde el módulo, `core.cost.updated`, `core.cost.detached`, borrar); recordatorios (alta, cambio de fecha, archivado, restauración); totales del módulo iguales a `sumCostsBySubject`.
3. **Extremo a extremo web (`apps/web/e2e/vehicles/`, Playwright, contra el servidor compilado sirviendo la web compilada)**: alta de vehículo y repostaje en viewport móvil y de escritorio; registrar ITV favorable y ver la siguiente fecha; intervención que cumple dos planes; archivado por venta.
4. ***Hooks* compartidos (`packages/modules/vehicles/src/client/*.test.ts`, con cliente de API simulado)**: `useRefuelForm` (tercer valor en las tres combinaciones, coma y punto decimal, energías ofrecidas para un híbrido enchufable, aviso de descuadre, recarga `HOME` con tarifa), `useVehicleForm` (secciones por tipo, sugerencias del perfil `ES` y ausencia de ellas en `GENERIC`), `useServiceRecordForm` (planes preseleccionados), `useFineForm` (pronto pago). Estas reglas no se vuelven a probar en cada cliente.
5. **Aplicación (`apps/mobile/src/modules/vehicles/**/*.test.tsx`, `jest-expo`)**: el garaje, la ficha y el formulario de repostaje usan los *hooks* y pintan sus estados (cargando, vacío, error, sin conexión con guardado desactivado); un valor desconocido de un enumerado de salida no rompe la pantalla; `/vehicles/go/…` redirige a la ruta canónica; el registro de la aplicación tiene componente para el widget `vehicles.upcoming`.
6. **Contrato**: todos los procedimientos del apartado 5 declaran `module`, `permission` y `since`, y su permiso existe en el descriptor; las pruebas de integración de las rutas se hacen a través del cliente tipado del contrato.
7. **Comprobación manual en dispositivo** (un Android y un iPhone reales, antes de publicar): foto de ticket y de informe de ITV con la cámara, aviso push de una avería y de un recordatorio con apertura de la ruta de destino, consulta de una ficha ya visitada en modo avión.

---

## 11. Preguntas abiertas para el usuario

1. **Alcance del MVP.** La propuesta de MVP es: ficha, cuentakilómetros, repostajes con consumo, planes e intervenciones, ITV, seguro, documentos, conductores y gasto asociado. Impuesto, multas, averías, otros costes, TCO completo y plantillas quedan en v1. ¿Es el orden correcto o hay algo de v1 que uses a diario y deba adelantarse?
2. **Repostaje fotografiando el ticket.** Hoy el OCR es del módulo de Gastos y un módulo no puede usar código de otro. Para rellenar el repostaje desde la foto (litros, precio, total) habría que subir el OCR al núcleo como servicio compartido. ¿Lo quieres en v1 (implica cambiar la arquitectura de Gastos) o puede esperar?
3. **¿Por dónde entra un repostaje?** Dos caminos posibles: (a) se apunta en Vehículos y se genera el gasto (lo especificado); (b) se fotografía el ticket en Gastos como siempre y luego se asigna a un vehículo. El (b) exige una operación nueva del núcleo para «adoptar» un gasto existente. ¿Basta con (a)?
4. **Precio de compra.** Se propone guardarlo como dato de la ficha para el TCO y **no** crear un gasto. ¿O prefieres poder registrarlo también como gasto (entrada, cuotas de financiación)?
5. **Multas.** Por defecto no se añaden a Gastos y las ve todo el que tenga acceso al módulo. ¿Correcto para tu casa?
6. **Reglas de ITV.** La tabla del apartado 3.13 es orientativa y hay que validarla con la normativa vigente antes de publicar. ¿Te basta con que sea una sugerencia editable, o prefieres que no se sugiera nada y se introduzca siempre a mano?
7. **Privacidad dentro del hogar.** No hay vehículos ni registros privados: un vehículo es del hogar. Si alguien quiere llevar su moto sin que la vea el resto, hoy no puede (el hogar `PERSONAL` no admite este módulo según la arquitectura). ¿Hace falta permitir Vehículos en el hogar personal o un vehículo «solo visible para sus conductores»?
8. **Permisos de edición.** Un `MEMBER` puede editar cualquier registro pero solo borrar los que creó; borrar los ajenos es cosa de `ADMIN`. ¿Demasiado estricto para una pareja en la que ambos sois iguales?
9. **Seguro con pago fraccionado.** v1 registra la prima total como un único coste en la fecha de inicio. Si pagas por trimestres o meses, ¿necesitas que cada recibo sea un coste (y un gasto) aparte?
10. **Bicicletas y patinetes.** Se tratan como vehículos sin matrícula, ITV, seguro ni repostajes, con mantenimiento por tiempo (y por kilómetros si apuntas lecturas). ¿Es suficiente o esperas algo específico (componentes, sincronización con Strava o similar)?
11. **Trayectos.** No se registran viajes ni kilometraje por trayecto. ¿Lo necesitas (por ejemplo, para repartir el coste del coche según el uso de cada uno)?
12. **Otros países.** v1 trae los perfiles `ES` y `GENERIC`. ¿Algún otro país prioritario (Portugal, por la cercanía) para la primera versión pública?
13. **Importación.** ¿Tienes historial en otra aplicación (Fuelio, Drivvo, una hoja de cálculo) que quieras traer? Hoy la importación está en «futuro».
14. **Unidades.** v1 solo trabaja en kilómetros y en la moneda del hogar. ¿Aceptable para la primera versión pública?
15. **Apuntar sin cobertura.** En la aplicación, v1 permite consultar sin conexión pero no guardar (nivel `cache`). Si repostas o aparcas a menudo donde no hay cobertura (garajes subterráneos, gasolineras de carretera), se puede subir a `queue` el repostaje, la lectura de kilómetros y la avería: se guardarían en el móvil y se enviarían solos al recuperar la conexión, a cambio de que un error (por ejemplo, kilómetros incoherentes) aparezca más tarde en «Pendientes». ¿Lo necesitas en v1?
16. **Enlaces a registros.** Los enlaces de avisos, calendario y gastos hacia un repostaje, una multa o una póliza pasan por una redirección interna (`/vehicles/go/…`) porque la arquitectura construye el enlace solo con el identificador del registro. Es una decisión técnica para el arquitecto, sin efecto visible; la alternativa es que el núcleo deje al módulo calcular el enlace.
17. **Atajos en el móvil.** No hay widget de pantalla de inicio ni acceso rápido desde el icono de la aplicación para «Repostaje» (exigirían dependencias nativas que la arquitectura no incluye). El camino es abrir fogarr y pulsar el botón del garaje. ¿Te basta para el objetivo de 20 segundos o quieres el atajo en una versión posterior?
18. **Documentos PDF en el móvil.** Ver y subir PDF desde la aplicación depende de que el núcleo añada un visor y un selector de documentos. Mientras tanto, desde el móvil se fotografía el documento o se abre la web. ¿Es prioritario que la póliza en PDF se vea dentro de la aplicación?
