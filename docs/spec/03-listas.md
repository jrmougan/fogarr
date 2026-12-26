# 03 · Módulo de Listas (`lists`)

> Especificación de producto y técnica. Identificador de módulo: `lists`. Prefijo de tabla: `lists_`. Prefijo de requisitos: `RF-LIS`.
>
> Documentos normativos que esta especificación respeta: `docs/arquitectura/01-stack.md`, `02-arquitectura-modular.md`, `03-tenancy-y-seguridad.md`, `04-convenciones.md` y `05-clientes-y-api.md` (revisión 3: servidor Hono + web React/Vite + aplicación Expo; decisión en `docs/decisiones/0003-servidor-hono-y-web-vite.md`). Fuente del comportamiento actual: `docs/killbill/06-listas-mcp-ux-despliegue.md` (apartado 2) y `docs/killbill/01-modelo-de-datos.md` (apartado 4.15).
>
> Clientes: fogarr tiene **web** (`apps/web`, una SPA de React + Vite que el servidor entrega como ficheros estáticos; requiere conexión) y **aplicación** nativa para Android e iOS (`apps/mobile`, un solo código). Cuando un requisito se comporta distinto en cada cliente, se indica con «Web:» y «Aplicación:»; si no se indica nada, vale para los dos. El uso sin conexión existe **solo en la aplicación** (apartado 6.6).
>
> Marcas usadas: **[KB]** = existe hoy en killbill y se conserva; **[KB+]** = existe en killbill y se corrige o amplía; **NUEVO** = no existe en killbill.

## 1. Propósito y alcance

### 1.1 Propósito

Dar al hogar un único sitio para todas sus listas compartidas: la compra, las tareas pendientes, el equipaje de un viaje, los deseos y cualquier lista genérica. Parte de las listas de la compra de killbill (captura rápida, pasillos, marcado idempotente, «vaciar comprados», comunes o personales) y las generaliza para hogares de más de dos personas, con asignación a miembros, plantillas, recurrencia, sincronización casi en tiempo real y uso sin conexión.

### 1.2 Principio que no cambia

**Una lista nunca genera un gasto** [KB, RN-02]. La lista es planificación; el gasto lo materializa el módulo de Gastos a partir del ticket (OCR). En consecuencia:

- Ninguna entidad de este módulo es `costable` y el módulo no llama a `@/core/costs`.
- No hay precios reales, totales de compra ni «pasar por caja». El único importe del módulo es el precio **estimado e informativo** de un deseo (RF-LIS-25).
- Marcar un artículo como comprado no crea, propone ni modifica gastos.

### 1.3 Qué entra

| Bloque | Resumen |
|---|---|
| Listas tipadas | `SHOPPING` (compra), `TODO` (tareas pendientes), `PACKING` (equipaje), `WISHLIST` (deseos), `GENERIC` (genérica) |
| Elementos | Nombre, cantidad decimal, unidad, nota, pasillo, asignación, marcado con autoría |
| Visibilidad | Todo el hogar, privada y (v1) restringida a algunos miembros |
| Colaboración | Refresco por sondeo en web y aplicación (MVP) y tiempo casi real por SSE (v1); uso sin conexión en la aplicación móvil (caché, precarga y cola de escrituras; réplica local en v1) |
| Productividad | Artículos frecuentes, plantillas, listas recurrentes |
| Integración | Recordatorios y adjuntos del núcleo, propuestas de otros módulos a la compra (v1), panel, búsqueda, herramientas MCP (v1), exportación, migración desde killbill |

### 1.4 Qué no entra

- Precios, totales, comparación de supermercados, pedidos en línea.
- Creación de gastos desde una lista (ni automática ni con botón).
- Gestión de proyectos: subtareas, dependencias, tableros, estimaciones.
- Tareas de mantenimiento con intervalos (son del módulo `maintenance`) y recordatorios sueltos sin lista (son del núcleo, `@/core/reminders`).
- Inventario de despensa, recetas y planificación de menús (posible módulo futuro).
- Compartir una lista con personas ajenas al hogar mediante enlace público.

### 1.5 Capacidades por tipo de lista

La lógica vive en `domain/list-types.ts` como tabla pura `LIST_TYPE_CAPABILITIES`; la interfaz y la validación la consultan (no hay `if (type === ...)` repartidos).

| Capacidad | `SHOPPING` | `TODO` | `PACKING` | `WISHLIST` | `GENERIC` |
|---|---|---|---|---|---|
| Cantidad y unidad | sí | no | sí (solo cantidad) | sí (solo cantidad) | sí |
| Pasillos (autoasignación y agrupación) | sí | no | no | no | no |
| Secciones definidas por el usuario (v1) | no | sí | sí | no | sí |
| Fecha de vencimiento por elemento (v1) | no | sí | no | no | no |
| Enlace y precio estimado (v1) | no | no | no | sí | no |
| Sugerencias de artículos frecuentes (v1) | sí | no | sí | no | no |
| Acción de limpieza por defecto | Vaciar comprados (borra) | Vaciar hechas (borra) | Desmarcar todo | Vaciar conseguidos (borra) | Ambas disponibles |
| Texto del estado marcado | comprado | hecha | en la maleta | conseguido | hecho |
| Asignación a miembros | sí | sí | sí | sí | sí |

## 2. Personas y casos de uso

| Persona | Descripción |
|---|---|
| **Dani** (OWNER) | Administra la instancia y el hogar. Hace la compra grande del sábado con el móvil en la mano y cobertura irregular |
| **Su pareja** (ADMIN o MEMBER) | Añade artículos desde casa mientras Dani está en el supermercado; lleva la lista de tareas pendientes de la casa |
| **Hija adolescente** (LIMITED) | Añade lo que se ha acabado y marca sus tareas; no debe poder borrar listas |
| **Abuelo sin cuenta** (miembro gestionado) | No inicia sesión, pero se le pueden asignar elementos («lo trae el abuelo») |
| **Compañero de piso** (MEMBER en hogar `GROUP`) | Comparte la lista de la compra común y la de limpieza semanal |
| **Agente de IA** (clave de API; v1) | Añade artículos por voz o chat mediante MCP con los permisos de su usuario |

Casos de uso principales:

| ID | Caso de uso |
|---|---|
| CU-01 | Añadir «leche» en dos segundos desde la pantalla de la lista, sin rellenar nada más |
| CU-02 | Hacer la compra recorriendo los pasillos en orden, marcando artículos con una mano y sin cobertura en el sótano del supermercado |
| CU-03 | Ver aparecer en el móvil, mientras se compra, lo que otro miembro añade desde casa |
| CU-04 | Repartir la compra entre dos personas en tiendas distintas («la fruta la compra Ana») y filtrar «lo mío» |
| CU-05 | Preparar la maleta a partir de la plantilla «Fin de semana» y reutilizarla en el siguiente viaje desmarcando todo |
| CU-06 | Tener cada lunes la lista de limpieza semanal reiniciada, con cada tarea asignada |
| CU-07 | Recibir cada viernes en la lista de la compra los básicos de siempre que no estén ya apuntados |
| CU-08 | Apuntar una tarea con fecha («renovar el DNI antes del 15») y recibir el aviso del núcleo |
| CU-09 | Llevar una lista privada de regalos que el resto del hogar no ve |
| CU-10 | Dictar a un agente «añade huevos y pan a la compra» |
| CU-11 | Seguir usando en fogarr las listas que ya existían en killbill, sin perder artículos ni marcas |

## 3. Requisitos funcionales

Prioridades: **MVP** (necesario para sustituir a killbill y abrir el módulo), **v1** (primera versión pública completa), **futuro** (identificado, sin compromiso). CA = criterios de aceptación.

Relación con el orden de construcción (`05-clientes-y-api.md`, apartado 8.1): los requisitos **MVP** se entregan primero en la **web** (fase 2, la que alcanza la paridad con killbill) y sus pantallas `web + app` llegan a la aplicación en la fase 4, con uso sin conexión por caché, precarga y cola de escrituras (la réplica completa, RF-LIS-17 CA1, es v1: decisión del mantenedor del 2026-12-10). **Apagar killbill es un hito propio, sin fecha** (`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`): la réplica (RF-LIS-17) ya no está entre sus condiciones (decidido el 2026-12-25). Las herramientas MCP (RF-LIS-31) bajaron de MVP a v1 (`0008`, punto 3) y se construyen en la fase 6a, igual que las propuestas de otros módulos (RF-LIS-36). Desde la fase 4 el módulo solo se da por terminado con contrato + servidor + web + pantallas de la aplicación.

### 3.1 Listas

**RF-LIS-01 · Crear lista tipada** — MVP — [KB+]
Un miembro crea una lista con `name` (1–60 caracteres tras `trim`), `type` (por defecto `SHOPPING`), `description` opcional (≤ 200; vacío → `null`), `icon` y `color` opcionales y `visibility`.
- CA1: `POST` con solo `name` crea una lista `SHOPPING`, `HOUSEHOLD`, con `sortOrder = max + 1` del hogar asignado por el servidor [KB, RN-11].
- CA2: se permiten nombres duplicados; no hay unicidad [KB, RN-09 y RN-37].
- CA3: nombre vacío o > 60 → 422 `VALIDATION_ERROR`, con el campo `name` señalado en `data` (formato de error de `05-clientes-y-api.md`, apartado 2.2).
- CA4: el `type` no se puede cambiar después de crear la lista (422 `LIST_TYPE_IMMUTABLE`).

**RF-LIS-02 · Visibilidad: del hogar o privada** — MVP — [KB+]
`visibility = HOUSEHOLD` (la ven todos los miembros con acceso al módulo) o `PRIVATE` (solo `ownerMemberId`). Sustituye al XOR «de grupo / personal» de killbill.
- CA1: una lista `PRIVATE` de A no aparece en el índice, la búsqueda, el panel ni la actividad de B, **sea cual sea el rol de B**; cualquier acceso directo por identificador devuelve 404 `LIST_NOT_FOUND`. Lo anotado en la actividad cuando la lista era del hogar también deja de verlo B (§9.1).
- CA2: solo el propietario puede cambiar la visibilidad de su lista privada a `HOUSEHOLD`; pasar de `HOUSEHOLD` a `PRIVATE` solo puede hacerlo quien la creó (o ADMIN) y la lista pasa a ser de quien ejecuta la acción.
- CA3: restricción `CHECK` en base de datos: `ownerMemberId` informado si y solo si `visibility = 'PRIVATE'`.
- CA4: en el hogar `PERSONAL` (un solo miembro) el selector de visibilidad no se muestra.

**RF-LIS-03 · Renombrar, editar, archivar y borrar lista** — MVP — [KB+] (en killbill la API existe pero ninguna pantalla la usa)
- CA1: `PATCH` admite `name`, `description`, `icon`, `color`, `visibility`; un parche sin campos reconocidos → 422 `NOTHING_TO_UPDATE` [KB, RN-21].
- CA2: archivar fija `archivedAt`; la lista archivada sale del índice principal, es de solo lectura y se puede restaurar.
- CA3: borrar exige confirmación en la interfaz y elimina en cascada elementos, secciones, recurrencia y miembros de la lista; cancela sus recordatorios (`reminders.cancelFor`) y desenlaza sus adjuntos.
- CA4: un MEMBER solo puede borrar listas creadas por él; ADMIN y OWNER, cualquiera visible para ellos.

**RF-LIS-04 · Reordenar listas** — MVP — [KB+]
- CA1: `PUT .../lists/order` con `{ order: string[] }` reescribe `sortOrder` 1..n en una transacción.
- CA2 (cambio respecto a killbill, que exigía el conjunto exacto): los identificadores visibles no incluidos se colocan al final conservando su orden relativo; los desconocidos o no visibles se ignoran. Así una reordenación hecha sin conexión no falla porque alguien haya creado una lista entretanto.

**RF-LIS-05 · Índice de listas** — MVP — [KB]
- CA1: devuelve por lista `id`, `name`, `type`, `icon`, `color`, `visibility`, `sortOrder`, `itemCount`, `checkedCount`, `myPendingCount` (elementos pendientes asignados al miembro actual) y `revision`.
- CA2: orden `sortOrder` ascendente y, a igualdad, `createdAt` ascendente [KB, RN-20].
- CA3: filtros `?type=` y `?archived=true`.

**RF-LIS-06 · Lista predeterminada al activar el módulo o crear el hogar** — MVP — NUEVO
Al activar el módulo en un hogar sin listas, y al crear un hogar que nace con el módulo activo, el núcleo llama a `lifecycle.onEnable` y se crea una lista `SHOPPING` llamada con la clave `lists.defaults.shoppingListName` traducida al idioma del hogar.
- CA1: idempotente: desactivar y reactivar no crea una segunda lista.
- CA2 (precisión): «sin listas» cuenta también las archivadas y las privadas de cualquiera; el nombre sale del fichero de textos del módulo en el idioma del hogar, con `es` de reserva.
- CA3: un hogar recién creado con el módulo activo tiene exactamente una lista, del hogar y vacía, la primera vez que alguien abre Listas. Vale para todo tipo de hogar en el que el módulo nace activo, también el `PERSONAL` que se crea con la cuenta. Los hogares que ya existían sin listas no la reciben. (NUEVO, 2026-12-20)
- CA4: un hogar creado por el importador de killbill no recibe esta lista: conserva exactamente las de origen (RF-LIS-33 CA1). (NUEVO, 2026-12-20)
- CA5: al reactivar el módulo se aplica lo que habría hecho la baja (§9.2) de cada miembro que ya no está activo y salió mientras estaba desactivado. Reactivarlo otra vez no cambia nada, y lo de quien ha vuelto no se toca. (NUEVO, 2026-12-21)

### 3.2 Elementos

**RF-LIS-07 · Captura rápida** — MVP — [KB+]
Añadir un elemento escribiendo el nombre y pulsando Intro. Solo `name` es obligatorio (1–120 caracteres; killbill admitía 80).
- CA1: tras Intro el campo se vacía y conserva el foco para seguir añadiendo; el elemento aparece al instante (actualización optimista).
- CA2 (NUEVO): la captura reconoce cantidad y unidad al principio o al final: «2 leche», «leche x2», «1,5 kg tomates» → `quantity` y `unit` informados y `name` limpio. El análisis es una función pura (`domain/quick-add.ts`) con pruebas; si hay ambigüedad, todo el texto es el nombre. «7up» y «3 en 1» no se interpretan como cantidad.
- CA3: `sortOrder = max + 1` dentro de la lista, asignado por el servidor [KB].
- CA4: nombres duplicados dentro de la lista permitidos [KB]. Si ya existe un elemento **pendiente** con el mismo nombre normalizado, la interfaz avisa de forma no bloqueante («Ya está en la lista») y ofrece añadirlo igualmente (NUEVO).
- CA5: la petición acepta `Idempotency-Key` y un `id` generado en cliente (cuid2, `createId()` de `@fogarr/core/lib/ids`) para permitir la creación sin conexión desde la aplicación (RF-LIS-18).

**RF-LIS-08 · Cantidad decimal y unidad** — MVP — [KB+]
`quantity` es decimal positivo con hasta 3 decimales, ≤ 100000 (killbill solo admitía enteros y truncaba «1,5»); `unit` es texto libre ≤ 20.
- CA1: «1,5» y «1.5» se aceptan en la interfaz; la API recibe `"quantity": "1.5"` (cadena decimal) o número.
- CA2: `0`, negativos o más de 3 decimales → 422.
- CA3: en tipos sin cantidad (tabla 1.5) el campo no se muestra y la API lo rechaza con 422 `FIELD_NOT_ALLOWED_FOR_TYPE`.

**RF-LIS-09 · Editar y borrar elemento** — MVP — [KB]
- CA1: `PATCH` admite `name`, `quantity`, `unit`, `note` (≤ 500), `aisleKey`, `assignedToMemberId` y, según tipo, `dueDate`, `url`, `estimatedPriceCents`, `sectionId`.
- CA2: borrar un elemento no pide confirmación, pero muestra «Deshacer» durante 5 s (NUEVO; killbill borraba sin confirmación ni deshacer).
- CA3: editar un elemento borrado por otro miembro → 404 `ITEM_NOT_FOUND`; la interfaz lo retira y avisa.

**RF-LIS-10 · Marcado idempotente** — MVP — [KB]
Marcar y desmarcar son operaciones de **intención** (fijan el estado deseado; nunca «alternar») y sin lectura previa: una sola actualización condicionada a que el elemento esté en el estado contrario. Aplicarlas dos veces da el mismo resultado, que es lo que permite encolarlas sin conexión (`05-clientes-y-api.md`, apartado 6.4).
- CA1: marcar un elemento ya marcado devuelve 200 con `changed: false` y no altera `checkedByMemberId` ni `checkedAt`.
- CA2: al marcar se guardan `checkedByMemberId` (miembro actual) y `checkedAt`; al desmarcar se ponen a `null`.
- CA3: dos miembros marcan a la vez: ambos reciben 200; uno `changed: true` y otro `changed: false`; el autor es el primero.
- CA4: marcar y desmarcar simultáneos: gana la última escritura que llega al servidor; no hay error de conflicto.
- CA5: acciones dedicadas `POST .../check` y `POST .../uncheck` (sustituyen al «modo conmutación» del `PATCH` de killbill, RN-16).

**RF-LIS-11 · Vaciar marcados** — MVP — [KB]
Borra (no desmarca) los elementos marcados y conserva la lista.
- CA1: exige confirmación en la interfaz con el número de elementos afectados.
- CA2: idempotente: sin marcados devuelve `cleared: 0`.
- CA3: el botón solo aparece si hay al menos un elemento marcado.

**RF-LIS-12 · Desmarcar todo (reiniciar lista)** — MVP — NUEVO
Pone `isChecked = false` en todos los elementos de la lista. Es la acción por defecto en `PACKING` y está disponible en `GENERIC` y `TODO`.
- CA1: una sola sentencia para toda la lista; devuelve `reset: n`.
- CA2: exige confirmación en la interfaz.

**RF-LIS-13 · Reordenar elementos** — MVP — [KB+]
- CA1: arrastrar y soltar dentro de un mismo grupo (pasillo o sección); misma tolerancia que RF-LIS-04 CA2.
- CA2: en listas `SHOPPING` agrupadas por pasillo el orden manual se aplica dentro de cada pasillo.

**RF-LIS-14 · Pasillos: autoasignación y agrupación** — MVP — [KB+]
Solo en listas `SHOPPING`. Vocabulario de sistema de 9 pasillos con el orden de killbill (apartado 4.6).
- CA1: al crear, si la petición **no** trae `aisleKey`, se autoasigna a partir del nombre; si trae `null` o `""` queda sin pasillo sin autoasignar; clave fuera del vocabulario → 422 `INVALID_AISLE` [KB, RN-12].
- CA2: regla de autoasignación [KB, RN-13]: nombre normalizado (minúsculas, sin tildes); gana la palabra clave **más larga**; a igual longitud, la primera según el orden de la tabla; sin coincidencia queda `null` (nunca se fuerza `other`). «Tomate frito» → despensa.
- CA3 (cambio, NUEVO): la coincidencia es por **palabra completa o prefijo de palabra**, no por subcadena. «Pantalones» ya no cae en panadería por contener «pan» («Empanada» sí cae, pero por su propia palabra clave de killbill); «tomates» sí coincide con «tomate». Se portan los tests de `aisles.test.ts` y se añaden los falsos positivos conocidos (`te`, `sal`, `pan`, `ajo`, `gel`, `cola`, `pera`, `polo`). Precisión: una palabra del nombre casa con una palabra clave si es igual, si es su plural (`+s`, `+es`) o, solo para palabras clave de 5 letras o más, si empieza por ella («tomatera» → «tomate»); las palabras clave de varias palabras casan con palabras seguidas.
- CA4: al editar el nombre **no** se recalcula el pasillo [KB, RN-14], salvo que el pasillo actual sea `null`, en cuyo caso se intenta autoasignar (NUEVO).
- CA5: la vista agrupa por pasillo en el orden del vocabulario, con «Sin pasillo» al final; las cabeceras solo se muestran si hay más de un grupo o si el único grupo tiene pasillo [KB].
- CA6: las palabras clave existen para `es`; para `gl` y `en` se entregan en v1. Se prueban las palabras clave de todos los idiomas a la vez, con independencia del idioma del usuario.

**RF-LIS-15 · Asignar elementos a miembros** — MVP — NUEVO
Cada elemento puede asignarse a un miembro activo del hogar, con o sin cuenta.
- CA1: `assignedToMemberId` se valida con `assertMembersBelong`; un miembro de otro hogar → 422.
- CA2: en listas `PRIVATE` solo se puede asignar al propietario; en `RESTRICTED`, solo a miembros de la lista.
- CA3: la fila muestra el avatar del asignado; el filtro «Lo mío» muestra solo los elementos asignados al miembro actual más los no asignados (conmutable a «solo asignados a mí»).
- CA4: asignación rápida desde la fila en dos toques como máximo. Web: el botón de la fila abre la hoja «¿Quién se encarga?», que ofrece «Nadie» y a quienes ven la lista (CA2); elegir guarda y cierra. No aparece sin permiso para editar, en lo ya marcado, si no hay entre quién elegir (una sola persona y nada asignado), con la edición de esa fila abierta ni en el modo compra. En la aplicación sigue pendiente: se asigna desde la edición del elemento, y sus gestos están aplazados (apartado 6).
- CA5: cuando un miembro pasa a `LEFT` o `REMOVED`, sus elementos **pendientes** quedan sin asignar (manejador de `core.member.left`; si el módulo estaba desactivado, al reactivarlo: RF-LIS-06 CA5).

### 3.3 Colaboración y conectividad

**RF-LIS-16 · Sincronización entre sesiones** — MVP (sondeo) / v1 (SSE y `/sync`) — [KB+] (sustituye al sondeo de 6 s, RN-22)
El MVP se entera de los cambios ajenos volviendo a pedir la instantánea. El tiempo casi real llega en v1 con los servicios del núcleo que necesita (`@/core/realtime` y `@/core/sync`, RF-NUC-161). *Decidido el 2026-12-20.*
- CA1: toda mutación de una lista incrementa `List.revision` en la misma transacción. En v1, además, tras confirmar, publica en el tema `lists.list.<listId>` un mensaje `{ revision, kind, actorMemberId }` sin datos de contenido, y en esa misma transacción llama a `recordChange()` de `@/core/sync` por cada entidad sincronizable tocada (apartado 6.6).
- CA2 (v1): con dos sesiones abiertas en la misma lista (web o aplicación, en cualquier combinación), un cambio hecho en una se refleja en la otra en menos de 2 s (p95) con conexión estable.
- CA3: con la lista abierta, un cambio hecho en otra sesión aparece como muy tarde en el siguiente sondeo de la instantánea. Web: cada 10 s y al recuperar el foco, solo con la pestaña visible. Aplicación: cada 15 s, al recuperar la red y al vaciarse la cola. En v1 el sondeo queda como reserva: si el flujo SSE cae, el cliente vuelve a él hasta que SSE se recupera (`01-stack.md`, apartado 5); el de la aplicación pasa a ser de `/sync` (`05-clientes-y-api.md`, apartado 6.3), y su flujo SSE solo existe en primer plano.
- CA4 (v1): al recibir un mensaje con `revision` mayor que la local, el cliente se pone al día agrupando avisos en una ventana de 300 ms. Web: vuelve a pedir la instantánea de la lista. Aplicación: lanza una sincronización incremental del ámbito `lists`. Los mensajes propios no provocan recarga. La suscripción usa el *hook* compartido `useLiveTopic` de `@fogarr/core/client`.
- CA5: un refresco nunca descarta un formulario de edición abierto ni el texto a medio escribir en la captura rápida.

**RF-LIS-17 · Lectura sin conexión** — v1 (solo aplicación) — NUEVO
La web requiere conexión y no lleva *service worker* (`01-stack.md`): este requisito lo cumple **solo la aplicación**, con el nivel `replica` (`05-clientes-y-api.md`, apartado 6). La fase 4 entregó una versión reducida, con caché, precarga y cola (apartado 6.6, «Estado hoy»); la réplica que pide este requisito llega con `/sync` (RF-NUC-161). Sigue pendiente, pero no es condición para apagar killbill (decidido el 2026-12-25).
- CA1: la aplicación mantiene en el dispositivo una réplica (SQLite, tablas `r_lists_*`) de **todas las listas visibles** para el miembro, con sus elementos y secciones; cualquiera de ellas se abre sin conexión con el último estado sincronizado, sin necesidad de haberla abierto antes.
- CA2: sin conexión se muestra un indicador persistente «Sin conexión · actualizado hace N min».
- CA3: al desvincular el dispositivo o al ser revocado (401 `DEVICE_REVOKED`) se borran la réplica, la cola de escrituras y las fotos pendientes. La aplicación no tiene «cerrar sesión»: la sesión es el emparejamiento.
- CA4: en la web, sin conexión, la lista abierta sigue visible en pantalla pero las escrituras fallan con un aviso y se revierte el cambio optimista; no hay copia local ni cola.

**RF-LIS-18 · Escritura sin conexión** — v1 (fase 4, solo aplicación) — NUEVO
En la aplicación, sin conexión, se puede marcar, desmarcar, añadir, editar, reordenar y borrar elementos de cualquier lista de la réplica; las operaciones se aplican de forma optimista a la réplica, se encolan en la cola de escrituras del núcleo de la aplicación (`outbox`) y se envían al recuperar la conexión. Solo se encolan los procedimientos marcados `offline: true` en el contrato (apartado 5.2). Mientras no exista la réplica, la base es la instantánea en caché, y la aplicación aún no tiene reordenar ni «editar» en «Pendientes» (apartado 6.6, «Estado hoy»).
- CA1: cada operación encolada lleva `Idempotency-Key`; las altas llevan además un `id` generado en cliente, de modo que una alta y un marcado posterior del mismo elemento se encadenan sin esperar al servidor.
- CA2: la cola se reenvía en orden de creación, una operación cada vez por hogar; un reintento tras un corte no duplica elementos.
- CA3: resolución de conflictos: marcado = operación de intención idempotente (RF-LIS-10); edición = última escritura que llega al servidor, campo a campo; un borrado gana a cualquier edición. Una operación sobre un elemento o una lista que ya no existe (404) se descarta sin molestar. Cualquier otro rechazo definitivo (403, 409 `LIST_ARCHIVED`, 422) deja la operación como fallida en la pantalla «Pendientes» de la aplicación (reintentar, editar o descartar) y la réplica se corrige volviendo a sincronizar; nunca hay ventanas bloqueantes.
- CA4: los elementos con cambios pendientes muestran un indicador de «pendiente de enviar»; la carcasa de la aplicación muestra el contador global «N cambios pendientes».
- CA5: no se pueden crear, editar, archivar, borrar ni compartir **listas** sin conexión (sí reordenarlas, RF-LIS-04 CA2); «vaciar marcados» y «desmarcar todo» tampoco (requieren conexión para evitar borrados sobre un estado desfasado). Plantillas, recurrencia, secciones y pasillos se gestionan solo con conexión. Sin conexión esos controles aparecen desactivados con el motivo.
- CA6: prueba de integración en el servidor de cada procedimiento `offline: true` (dos envíos con la misma `Idempotency-Key` → un único efecto; aplicación sobre un objetivo ya borrado → 404) y prueba de la aplicación (`jest-expo`) con la red simulada cortada: se marcan 5 elementos y se añade 1; al restaurarla, la cola envía los 6 cambios en orden. El caso real (sótano del supermercado, dos dispositivos) forma parte de la lista de comprobación manual de cada versión de la aplicación (`04-convenciones.md`).

**RF-LIS-19 · Modo compra** — v1 — NUEVO
Vista a pantalla completa de una lista `SHOPPING` pensada para el supermercado.
- CA1: filas de al menos 56 px de alto, toda la fila es objetivo táctil para marcar; los marcados bajan al final de su pasillo, atenuados.
- CA2: la pantalla no se apaga mientras el modo está activo. Web: API Wake Lock cuando el navegador la ofrece; si no, sin error. Aplicación: bloqueo nativo del apagado de pantalla expuesto por el núcleo de la aplicación (`apps/mobile/src/core`), que se libera al salir del modo.
- CA3: barra de progreso «x de y» y, al completar, propuesta de «Vaciar comprados».
- CA4: no hay ningún enlace ni acción hacia Gastos que cree un gasto; solo, si Gastos está activo, un acceso «Escanear ticket» que **navega** a la pantalla de escaneo de Gastos sin pasar datos de la lista.

### 3.4 Productividad

**RF-LIS-20 · Artículos frecuentes y sugerencias** — v1 — NUEVO
El módulo aprende los nombres usados en listas `HOUSEHOLD` de tipo `SHOPPING` y `PACKING` (tabla `lists_item_history`).
- CA1: al escribir en la captura rápida se sugieren hasta 6 coincidencias por prefijo de palabra, ordenadas por `useCount` y recencia; tocar una sugerencia añade el elemento con su pasillo y unidad habituales.
- CA2: con el campo vacío se ofrece el bloque «Frecuentes» (los 12 más usados que **no** estén pendientes en la lista).
- CA3: el pasillo elegido a mano por el usuario para un nombre se recuerda y tiene prioridad sobre la autoasignación por palabras clave la próxima vez.
- CA4: las listas `PRIVATE` y `RESTRICTED` no alimentan el historial del hogar. Si una lista del hogar deja de verla todo el hogar, en esa misma escritura se olvida lo que solo se había aprendido en ella, también lo que ya se había vaciado; lo usado además en otra lista del hogar se conserva, sin la última cantidad ni la unidad.
- CA5: se puede eliminar una sugerencia («No sugerir más», con un botón en la web y pulsación larga en la aplicación). Vale para todo el hogar, y la purga del historial no lo olvida.
- CA6: en la aplicación, las sugerencias funcionan sin conexión con la copia local del historial (tipo `itemHistory` de la réplica). En la web requieren conexión.

**RF-LIS-21 · Plantillas** — v1 — NUEVO
- CA1: «Guardar como plantilla» copia de una lista el tipo, el icono y los elementos (nombre, cantidad, unidad, nota, pasillo, sección), **sin** marcas, asignaciones ni fechas.
- CA2: «Nueva lista desde plantilla» crea una lista con todos los elementos de la plantilla sin marcar.
- CA3: «Añadir desde plantilla» en una lista existente inserta solo los elementos cuyo nombre normalizado no esté ya pendiente.
- CA4: las plantillas son del hogar, visibles para todos los miembros con acceso al módulo; se pueden renombrar, editar y borrar. Borrar una plantilla no afecta a las listas creadas con ella.
- CA5: una lista `PRIVATE` solo puede guardarse como plantilla tras avisar de que la plantilla será visible para el hogar.

**RF-LIS-22 · Listas recurrentes** — v1 — NUEVO
Una lista puede tener una regla de recurrencia (como máximo una) con dos modos:
- `RESET`: desmarca todos los elementos (limpieza semanal, rutinas).
- `APPEND_TEMPLATE`: añade los elementos de una plantilla que no estén ya pendientes (básicos de la compra).
- CA1: periodicidad `{ unit: DAY | WEEK | MONTH, every: 1..52 }` con fecha de anclaje; las mensuales en días 29–31 se recortan al último día del mes conservando el anclaje (`04-convenciones.md`, 8.6).
- CA2: se ejecuta a las 06:00 de la zona horaria del hogar del día `nextRunDate`; el trabajo `lists.recurrence.run` es idempotente (avanza `nextRunDate` con una actualización condicional, de modo que dos ejecuciones concurrentes no duplican).
- CA3: si el servidor estuvo parado varios periodos, se ejecuta **una sola vez** y `nextRunDate` salta a la siguiente fecha futura.
- CA4: se puede pausar y reanudar; con el módulo desactivado, el hogar archivado o a la espera de borrarse, o la lista archivada, no se ejecuta. Al restaurar la lista se salta lo que tocó mientras tanto. Saldando cuentas sí se ejecuta.
- CA5: si la plantilla de una regla `APPEND_TEMPLATE` se borra, la regla queda en pausa y la lista lo indica.
- CA6: en modo `RESET` las asignaciones se conservan.
- CA7: si la plantilla no cabe entera, ese día no se añade nada, la fecha pasa a la siguiente y se avisa (`lists.recurrence.full`) a quien puso la repetición. Si ya no está en el hogar o no ve la lista, a quien creó la lista; si tampoco, a nadie más, y queda en el registro del servidor. Un aviso por fecha.

**RF-LIS-23 · Tareas con fecha y recordatorio** — v1 — NUEVO
En listas `TODO` un elemento puede tener `dueDate` (fecha civil).
- CA1: al fijar o cambiar la fecha se llama a `reminders.upsert` con `dedupeKey = "lists.item:<itemId>"`, `kind = "lists.todo"`, `ref = { lists, listItem, itemId }` y asignados = `assignedToMemberId` (o, si no hay, los miembros con acceso a la lista).
- CA2: al quitar la fecha, borrar el elemento o marcarlo, el recordatorio se cancela o se completa según el caso; al desmarcar se vuelve a crear si la fecha sigue informada.
- CA3: completar el recordatorio desde el núcleo marca el elemento (manejador de `core.reminder.completed`).
- CA4: en la lista, las tareas vencidas se resaltan y existe el orden «por fecha».
- CA5: el recordatorio de una lista `PRIVATE` solo tiene como asignado a su propietario.

**RF-LIS-24 · Secciones definidas por el usuario** — v1 — NUEVO
En `TODO`, `PACKING` y `GENERIC` los elementos pueden agruparse en secciones con nombre («Ropa», «Aseo», «Documentos»).
- CA1: crear, renombrar, reordenar y borrar secciones (como mucho 50 por lista); borrar una sección deja sus elementos sin sección. Lo que llega después para esa sección entra sin ninguna, no se rechaza.
- CA2: las plantillas conservan el nombre de la sección de cada elemento.

**RF-LIS-25 · Campos de deseo** — v1 — NUEVO
En `WISHLIST` un elemento admite `url` (≤ 2000, solo `http`/`https`) y `estimatedPriceCents` (entero ≥ 0, informativo).
- CA1: la lista muestra la suma de precios estimados de los elementos pendientes, rotulada como «Estimado». Cada uno cuenta una vez, sin multiplicar por su cantidad.
- CA2: el precio estimado no se envía a Gastos ni a `@/core/costs` bajo ninguna acción.
- CA3: la `url` se abre fuera de fogarr: en la web, con `rel="noopener noreferrer"` en pestaña nueva; en la aplicación, en el navegador del sistema (nunca en un WebView propio). El servidor no la visita ni obtiene vistas previas.

**RF-LIS-26 · Visibilidad restringida** — v1 — NUEVO
`visibility = RESTRICTED`: la ven y editan solo los miembros incluidos en `lists_list.sharedWithMemberIds` (más quien la creó).
- CA1: los no incluidos reciben 404, igual que en `PRIVATE`.
- CA2: solo el creador puede cambiar los miembros de la lista; al añadir a alguien se le notifica. Si quien la creó ya no está en el hogar, puede cualquiera de los incluidos, también quitarse, mientras quede alguien que la vea.
- CA3: solo quien la creó puede pasar una lista a restringida o sacarla de ahí, tampoco un ADMIN. Si quien la creó ya no está en el hogar, cualquiera de los incluidos puede pasarla a todo el hogar, nunca a privada; si vuelve, decide otra vez solo quien la creó. Antes de guardar, la interfaz dice que la verá todo el hogar. Pasarla a todo el hogar exige enviar `sharedWithMemberIds` (vacío): sin él, 422, porque una aplicación anterior la abriría al renombrarla. Cuando alguien empieza a verla, el historial de recordatorios de sus tareas se borra: guardaba nombres y personas de cuando no la veía.
- CA4: quien deja de ver una lista pierde sus asignaciones pendientes en ella y sus recordatorios.

**RF-LIS-27 · Pasillos configurables por hogar** — v1 — NUEVO
- CA1: un ADMIN puede reordenar los pasillos (para seguir el recorrido de su supermercado), ocultar los que no use, y crear pasillos propios (como mucho 30) con nombre, emoji y palabras clave. Los de sistema admiten emoji y palabras clave del hogar, pero no cambian de nombre ni se borran. Una palabra clave del hogar gana a las de sistema.
- CA2: ocultar un pasillo, o borrar uno propio, no borra el valor de los elementos existentes; se muestran en «Sin pasillo».
- CA3: sin configuración propia, el hogar ve el vocabulario de sistema.

**RF-LIS-28 · Foto en un elemento** — v1 — NUEVO
- CA1: se puede adjuntar una foto a un elemento (p. ej. el producto exacto) con el componente del núcleo `<AttachmentUploader ref role="photo" capture />`, que existe en los dos clientes; se muestra una miniatura en la fila. Web: `<input capture>`. Aplicación: cámara del sistema o galería; sin conexión la foto queda en la cola de subida del núcleo y se enlaza al elemento cuando el servidor confirma el adjunto (`05-clientes-y-api.md`, apartados 1.5 y 2.5).
- CA2: al borrar el elemento (también con «Vaciar marcados» o al borrar la lista) se desenlaza el adjunto y, si nada más lo usa, queda borrado en ese momento.
- CA3: la foto la ve quien ve la lista y nadie más, tampoco `OWNER` ni `ADMIN`: para los demás el adjunto responde 404, y deja de verse en cuanto la lista pasa a privada. Un elemento no admite documentos del archivador.

**RF-LIS-29 · Avisos de asignación** — v1 — NUEVO
- CA1: cuando un miembro asigna un elemento a **otro**, este recibe una notificación `lists.item.assigned` (agrupadas: como máximo una por lista y autor cada 10 minutos, mediante `dedupeKey`).
- CA2: no hay notificación por cada alta de elemento ni por cada marcado.
- CA3: canales `IN_APP` (web y aplicación) y `PUSH` (aviso nativo en los dispositivos emparejados del destinatario; la web no tiene push de navegador). El texto, que el servidor entrega ya traducido, y el contenido del aviso push están en el apartado 8.5. Tocar el aviso abre la lista (`/h/{householdId}/lists/{listId}`) en la aplicación.

**RF-LIS-30 · Panel y búsqueda** — v1 — NUEVO
- CA1: widget de panel «Listas» (`lists.overview`), en el panel de la web y en el de la aplicación: hasta 3 listas con pendientes y el contador «Asignado a mí». No tiene datos propios fuera del contrato: obtiene sus datos con el *hook* compartido `useLists` (procedimiento `contract.lists.lists.list`) y hay un componente por cliente, registrado en el manifiesto de cada uno. En la aplicación lee de la réplica y funciona sin conexión.
- CA2: la búsqueda global encuentra listas y elementos pendientes por nombre, respetando la visibilidad (RF-LIS-02 CA1).

### 3.5 Agentes, datos y contexto

**RF-LIS-31 · Herramientas MCP** — v1 (fase 6a; antes MVP; `0008`, punto 3, y `0014`) — [KB+]
Se exponen las herramientas del apartado 5.3, que corrigen los defectos de killbill: `quantity` numérica (en killbill era cadena y fallaba siempre), lectura de los elementos de una lista (no existía), y edición y borrado de elementos.
- CA1: toda herramienta exige `householdId` explícito y llama a los servicios del módulo, no a la API por HTTP.
- CA2: una prueba de integración ejecuta cada herramienta de extremo a extremo.

**RF-LIS-32 · Contextos de solo lectura** — MVP — [KB+]
- CA1: en un hogar `ARCHIVED` y en listas archivadas, la interfaz oculta o desactiva todos los controles de escritura (killbill los mostraba y fallaba al usarlos) y la API responde 409 `HOUSEHOLD_NOT_WRITABLE` o `LIST_ARCHIVED`.
- CA2 (cambio respecto a killbill, RN-05): en un hogar `SETTLING` las listas **siguen siendo editables**; ese estado solo afecta a Gastos (`02-arquitectura-modular.md`, 6.2).

**RF-LIS-33 · Migración desde killbill** — MVP — NUEVO
Las listas y artículos de killbill se importan según el apartado 4.8 (sin el historial de artículos mientras la tabla no exista, §4.7).
- CA1: tras importar, el número de listas y de artículos por lista coincide con el origen, y se conservan identificadores, orden, marcas, autor y fecha de marcado.
- CA2: relanzar la importación no duplica nada.

**RF-LIS-34 · Exportación y borrado por hogar** — v1 — NUEVO
- CA1: `providers.export` aporta un JSON con listas, elementos, secciones, plantillas, recurrencias e historial. Nunca incluye las listas `PRIVATE` de otros miembros, tampoco en la exportación completa del OWNER, ni las `RESTRICTED` que quien exporta no puede ver (RF-LIS-26 CA1). *Decidido el 2026-12-20 (pregunta 6).*

**RF-LIS-36 · Elementos propuestos por otros módulos** — v1 (fase 6a) — NUEVO
Otros módulos proponen elementos para la compra («pienso», «filtro de la caldera») y un miembro los confirma antes de que entren en una lista. El núcleo guarda las propuestas y tiene su API (`01-nucleo.md` RF-NUC-170 y RF-NUC-171); Listas aporta los destinos y añade el elemento con el proveedor `providers.listTarget` (apartado 8.6). Ningún módulo conoce a otro. *Decidido el 2026-12-20; antes era futuro.*
- CA1: nada entra sin confirmación. Con una propuesta pendiente, ninguna lista cambia: ni sus elementos, ni sus recuentos, ni su `revision`.
- CA2: los destinos son las listas `SHOPPING` no archivadas que el miembro ve (RF-LIS-02 y RF-LIS-26), y solo si tiene `lists.item.create`. Una lista privada ajena no aparece para nadie, tampoco para el OWNER. Viene marcada como predeterminada la primera del índice que ve todo el hogar o, si no hay ninguna, la primera de todas.
- CA3: al confirmar se añade UN elemento a la lista elegida, como si lo escribiera quien confirma: figura como su autor, va al final, recibe pasillo automático (RF-LIS-14), sube la `revision` y emite `lists.item.created`. El nombre, la cantidad y la lista se pueden corregir antes. El texto se usa tal cual como nombre, sin el análisis de la captura rápida.
- CA4: confirmar exige `lists.item.create`, así que un LIMITED con acceso `WRITE` puede hacerlo. Sin ese permiso, 403; una lista que no es un destino para ese miembro, 404 `LIST_NOT_FOUND`; una lista llena, 422 `ITEM_LIMIT_REACHED`. En todos los casos la propuesta sigue pendiente y no se añade nada.
- CA5: dos miembros que confirman a la vez la misma propuesta añaden un solo elemento; la segunda confirmación recibe 409 `PROPOSAL_ALREADY_DECIDED` (RF-NUC-171), y también quien repite su propia confirmación tras perder la respuesta, que el cliente toma por buena (`data.decidedByYou`). Descartarla exige el mismo permiso que confirmarla y no toca ninguna lista.
- CA6: el índice y el detalle de las listas que son destino muestran la franja «N propuestas», en la web y en la aplicación, a quien puede leer Listas. «Añadir» y «Descartar» solo aparecen si puede confirmarlas. Con cero propuestas no hay franja.
- CA7: si la lista elegida ya tiene un elemento pendiente con el mismo nombre normalizado, la confirmación avisa sin bloquear, como la captura rápida (RF-LIS-07 CA4).
- CA8: sin ninguna lista de compra activa, la confirmación lo dice y ofrece crear una; la propuesta sigue pendiente. Con el módulo desactivado no hay franja ni destinos.
- CA9: confirmar y descartar exigen conexión: no van por la cola de la aplicación.

### 3.6 Futuro

| ID | Requisito | Nota |
|---|---|---|
| RF-LIS-35 | Proponer marcar como comprados los artículos de una lista que coincidan con las líneas de un ticket confirmado | NUEVO. Solo por evento de Gastos consumido aquí; nunca en sentido contrario. Depende de que Gastos emita un evento con las líneas |
| RF-LIS-37 | Invitados (`GUEST`) en listas de hogares `EPHEMERAL` | En killbill los invitados no acceden a las listas [KB, RN-04]. Depende de los hogares efímeros, aplazados sin fecha (`0008`, punto 4) |
| RF-LIS-38 | Reserva discreta en listas de deseos (quien recibe el regalo no ve quién lo ha reservado) | NUEVO |
| RF-LIS-39 | Orden de pasillos por tienda | NUEVO |
| RF-LIS-40 | Elementos recurrentes dentro de una lista («leche cada semana») | NUEVO. RF-LIS-22 `APPEND_TEMPLATE` cubre el caso habitual |
| RF-LIS-41 | Entrada por voz y lectura de código de barras | NUEVO |
| RF-LIS-42 | Plantillas de sistema traducidas (equipaje de fin de semana, botiquín) | NUEVO |

## 4. Modelo de datos

Migraciones SQL en `apps/server/migrations/lists/`. Todas las tablas llevan `householdId` NOT NULL con `onDelete: Cascade` y un índice que empieza por esa columna. Las relaciones a `Household` y `Member` se omiten en los listados por brevedad, pero deben declararse con el borrado indicado. Las migraciones siguen `04-convenciones.md` (apartado 5) y `docs/decisiones/0005-capa-de-datos-kysely.md`. Los tipos de columna y los listados de este apartado conservan la notación de Prisma con la que se redactó la especificación (`String?`, `@db.Date`, `model … { }`, `onDelete`): se leen como descripción de las tablas, no como ficheros que existan. Donde dice «SQL manual» es SQL que va en la migración, junto a su tabla. Las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`.

### 4.1 Enumerados

```prisma
enum ListType           { SHOPPING TODO PACKING WISHLIST GENERIC @@map("lists_list_type") }
enum ListVisibility     { HOUSEHOLD RESTRICTED PRIVATE           @@map("lists_list_visibility") }
enum ListRecurrenceMode { RESET APPEND_TEMPLATE                  @@map("lists_recurrence_mode") }
enum ListRecurrenceUnit { DAY WEEK MONTH                         @@map("lists_recurrence_unit") }
```

### 4.2 `List` → `lists_list`

| Columna | Tipo | Nulo | Notas |
|---|---|---|---|
| `id` | `String @id @default(cuid())` | no | Se conserva el de killbill al migrar |
| `householdId` | `String` | no | FK `Household`, `Cascade` |
| `type` | `ListType` | no | Por defecto `SHOPPING`; inmutable |
| `name` | `String @db.VarChar(60)` | no | Sin unicidad |
| `description` | `String? @db.VarChar(200)` | sí | |
| `icon` | `String?` | sí | Nombre lucide; por defecto según tipo |
| `color` | `String?` | sí | Hexadecimal |
| `visibility` | `ListVisibility` | no | Por defecto `HOUSEHOLD` |
| `ownerMemberId` | `String?` | sí | FK `Member`, **`Cascade`**. Solo en `PRIVATE` |
| `dueDate` | `DateTime? @db.Date` | sí | v1: fecha objetivo de la lista (día del viaje) |
| `sortOrder` | `Int @default(0)` | no | `max + 1` asignado por el servidor |
| `revision` | `Int @default(0)` | no | Se incrementa en cada mutación de la lista o de sus elementos |
| `archivedAt` | `DateTime? @db.Timestamptz(3)` | sí | |
| `createdByMemberId` | `String?` | sí | FK `Member`, `SetNull` |
| `createdAt`, `updatedAt` | `Timestamptz(3)` | no | |

- Índices: `(householdId, archivedAt, sortOrder)`, `(householdId, type)`, `(ownerMemberId)`, `(createdByMemberId)`.
- SQL manual: `CHECK ((visibility = 'PRIVATE') = ("ownerMemberId" IS NOT NULL))`.
- `ownerMemberId` usa `Cascade` como excepción justificada a la convención (`SetNull` violaría el `CHECK` y dejaría una lista privada sin dueño visible para nadie). Reproduce la regla de killbill «las listas personales se borran con su usuario» [KB, RN-23]. En la práctica un miembro rara vez se borra (pasa a `LEFT`); ese caso lo trata el apartado 9.2.

### 4.3 `ListItem` → `lists_item`

| Columna | Tipo | Nulo | Notas |
|---|---|---|---|
| `id` | `String @id @default(cuid())` | no | Puede venir generado por el cliente (cuid2; RF-LIS-07 CA5 y RF-LIS-18) |
| `householdId` | `String` | no | FK `Household`, `Cascade` |
| `listId` | `String` | no | FK `List`, `Cascade` |
| `sectionId` | `String?` | sí | FK `ListSection`, `SetNull` (v1). Que sea de la misma lista lo comprueba el servicio |
| `name` | `String @db.VarChar(120)` | no | Sin unicidad `(listId, name)` |
| `quantity` | `Decimal? @db.Decimal(10, 3)` | sí | > 0 y ≤ 100000. `Decimal` justificado: «1,5 kg»; no es dinero |
| `unit` | `String? @db.VarChar(20)` | sí | Texto libre |
| `note` | `String? @db.VarChar(500)` | sí | |
| `aisleKey` | `String? @db.VarChar(40)` | sí | Solo `SHOPPING`. Clave de sistema o propia del hogar (4.6) |
| `isChecked` | `Boolean @default(false)` | no | `checked` en killbill |
| `checkedByMemberId` | `String?` | sí | FK `Member`, `SetNull` |
| `checkedAt` | `DateTime? @db.Timestamptz(3)` | sí | |
| `assignedToMemberId` | `String?` | sí | FK `Member`, `SetNull` |
| `dueDate` | `DateTime? @db.Date` | sí | Solo `TODO` (v1) |
| `url` | `String? @db.VarChar(2000)` | sí | Solo `WISHLIST` (v1) |
| `estimatedPriceCents` | `Int?` | sí | Solo `WISHLIST` (v1). Informativo |
| `photoAttachmentId` | `String?` | sí | Adjunto del núcleo enlazado con `role = "photo"` (v1, RF-LIS-28). Sin clave ajena: es de otro propietario |
| `sortOrder` | `Int @default(0)` | no | `max + 1` dentro de la lista |
| `createdByMemberId` | `String?` | sí | FK `Member`, `SetNull` |
| `createdAt`, `updatedAt` | `Timestamptz(3)` | no | |

- Índices: `(householdId, listId, sortOrder)`, `(listId, isChecked)`, `(householdId, assignedToMemberId, isChecked)`, `(householdId, sectionId)`, `(householdId, photoAttachmentId)`, `(checkedByMemberId)`, `(createdByMemberId)`.
- SQL manual: `CHECK (quantity IS NULL OR (quantity > 0 AND quantity <= 100000))`, `CHECK ("estimatedPriceCents" IS NULL OR "estimatedPriceCents" >= 0)`, `CHECK ("isChecked" OR ("checkedAt" IS NULL AND "checkedByMemberId" IS NULL))`.
- **No existe** columna de precio real ni relación con gastos (se porta el test «no price field» de killbill).
- El `householdId` del elemento es siempre el de su lista: lo fija el servicio a partir de la lista cargada con `ctx.db`, y lo comprueba el test de aislamiento.

### 4.4 Miembros de una lista restringida

No hay tabla: van en `lists_list.sharedWithMemberIds` (`TEXT[]`, por defecto vacío; `CHECK`: vacío salvo en `RESTRICTED`), sin contar a quien la creó. Así quién ve una lista cambia siempre en la misma escritura que la lista. No hay clave foránea: el servicio valida a los miembros y su baja los quita.

### 4.5 `ListSection` → `lists_section` (v1)

`id`, `householdId`, `listId` (FK `List`, `Cascade`), `name` (`VarChar(60)`), `sortOrder`, `createdAt`, `updatedAt`. Índice `(householdId, listId, sortOrder)`.

### 4.6 Pasillos

**Vocabulario de sistema** (en código, `domain/aisles.ts`; no es tabla). Las claves pasan a inglés por convención; la etiqueta se traduce con `lists.aisle.<key>`; las palabras clave viven en `domain/aisle-keywords.{es,gl,en}.ts` (las de `es` se copian tal cual de `src/lib/aisles.ts` de killbill). Contrastada y copiada el 2026-12-10 (cambio `docs/cambios/2026-12-10-importador-killbill.md`): sustituye a la lista provisional del MVP, que tenía palabras que killbill no tiene («panceta», «perejil», «gelatina»…) y ponía «té» en bebidas y «atún» en despensa. Lo único que difiere de killbill es la regla de coincidencia (CA3), no la lista. Copiarlas tal cual, «empanada» incluida, está confirmado (2026-12-20; `docs/decisiones/0013-importador-killbill.md`, decisión 6).

| Clave en fogarr | Clave en killbill | Etiqueta (es) | Emoji | Orden |
|---|---|---|---|---|
| `produce` | `fruta_verdura` | Fruta y verdura | 🥦 | 1 |
| `dairy_eggs` | `lacteos` | Lácteos y huevos | 🥛 | 2 |
| `meat_fish` | `carne_pescado` | Carne y pescado | 🥩 | 3 |
| `bakery` | `panaderia` | Panadería | 🥖 | 4 |
| `frozen` | `congelados` | Congelados | 🧊 | 5 |
| `pantry` | `despensa` | Despensa | 🥫 | 6 |
| `beverages` | `bebidas` | Bebidas | 🧃 | 7 |
| `household_hygiene` | `drogueria` | Droguería e higiene | 🧼 | 8 |
| `other` | `otros` | Otros | 🛒 | 99 (sin palabras clave) |

**`ListAisle` → `lists_aisle`** (v1, RF-LIS-27): ajustes y pasillos propios por hogar.

`id`, `householdId`, `key` (`VarChar(40)`; clave de sistema, o `c_<cuid>` para pasillos propios), `label` (`String?`; obligatorio en pasillos propios, `null` en los de sistema), `emoji` (`String?`), `sortOrder`, `isHidden` (`Boolean @default(false)`), `keywords` (`String[]`), `createdAt`, `updatedAt`. Único `(householdId, key)`.

`ListItem.aisleKey` no es clave ajena: se valida en el servicio contra «claves de sistema ∪ claves propias del hogar».

### 4.7 Plantillas, recurrencia e historial (v1)

**`ListTemplate` → `lists_template`**: `id`, `householdId`, `type` (`ListType`), `name` (`VarChar(60)`), `description?`, `icon?`, `createdByMemberId?` (`SetNull`), `createdAt`, `updatedAt`. Índice `(householdId, type)`.

**`ListTemplateItem` → `lists_template_item`**: `id`, `householdId`, `templateId` (FK, `Cascade`), `name` (`VarChar(120)`), `quantity?` (`Decimal(10,3)`), `unit?`, `note?`, `aisleKey?`, `sectionName?` (`VarChar(60)`), `sortOrder`. Índice `(householdId, templateId, sortOrder)`.

**`ListRecurrence` → `lists_recurrence`**: `id`, `householdId`, `listId` (FK `List`, `Cascade`, **único**), `mode` (`ListRecurrenceMode`), `templateId?` (FK `ListTemplate`, `SetNull`), `unit` (`ListRecurrenceUnit`), `every` (`Int`, 1..52), `anchorDate` (`Date`), `nextRunDate` (`Date`), `lastRunAt?` (`Timestamptz`), `isPaused` (`Boolean @default(false)`), `createdByMemberId?` (`SetNull`), `createdAt`, `updatedAt`. Índices `(householdId, isPaused, nextRunDate)`, `(templateId)`. SQL manual: `CHECK (mode <> 'APPEND_TEMPLATE' OR "templateId" IS NOT NULL OR "isPaused")`.

**`ListItemHistory` → `lists_item_history`**: `id`, `householdId`, `type` (`ListType`), `normalizedName` (`VarChar(120)`; minúsculas, sin tildes, espacios colapsados), `displayName`, `aisleKey?`, `isAisleManual` (`Boolean`; el pasillo lo eligió el usuario), `unit?`, `lastQuantity?` (`Decimal(10,3)`), `useCount` (`Int`), `lastUsedAt` (`Timestamptz`), `isHidden` (`Boolean`; «No sugerir más»), `sourceListIds` (`String[]`; listas en las que se ha usado, para RF-LIS-20 CA4: no sale por la API, la réplica ni la exportación), `createdAt`, `updatedAt`. Único `(householdId, type, normalizedName)`; índice `(householdId, type, useCount DESC, lastUsedAt DESC)`. Tope de 1000 filas por hogar y tipo; el trabajo `lists.history.prune` elimina las menos recientes.

### 4.8 Mapeo de migración desde killbill

**Resumen.** La fuente normativa de las reglas de transformación es `07-migracion-desde-killbill.md` §4.13 (y §3.3 para el ámbito «grupo XOR personal»); este apartado fija el modelo de destino y resume el mapeo. Si discrepan, manda `07`.

| killbill | fogarr | Regla |
|---|---|---|
| `ShoppingList` con `groupId` | `lists_list` | `householdId = groupId`; `type = SHOPPING`; `visibility = HOUSEHOLD`; `ownerMemberId = NULL` |
| `ShoppingList` con `ownerId` (personal) | `lists_list` en el hogar **`PERSONAL`** del usuario | `visibility = HOUSEHOLD` (el hogar tiene un solo miembro); coherente con `03-tenancy-y-seguridad.md`, apartado 2 |
| `ShoppingList.createdById` | `createdByMemberId` | Miembro de ese usuario **en el hogar de la lista**; si no existe, `NULL` |
| `id`, `name`, `description`, `sortOrder`, `createdAt`, `updatedAt` | iguales | `revision = 0` |
| `ShoppingListItem` | `lists_item` | `householdId` = el de su lista |
| `quantity` (entero) | `quantity` (decimal) | Conversión directa; un valor ≤ 0 pasa a `NULL` con aviso |
| `aisle` | `aisleKey` | Según la tabla 4.6; valor desconocido → `NULL` y aviso en el informe |
| `checked` | `isChecked` | Si es `false`, `checkedAt` y `checkedByMemberId` quedan a `NULL` |
| `checkedById` | `checkedByMemberId` | Miembro en el hogar de la lista; si no existe, `NULL` |
| `checkedAt`, `unit`, `note`, `sortOrder` | iguales | |
| — | `lists_item_history` | NUEVO: se sembrará por hogar (compartido o personal) con los nombres de los artículos migrados (`useCount` = apariciones); detalle en `07` §4.13. **Aplazado** hasta que exista la tabla (v1, §4.7): la herramienta de 2026-12-10 no lo siembra |

Violaciones del XOR (killbill solo lo garantiza en la capa de aplicación): se aplica la regla única de `07-migracion-desde-killbill.md` §3.3, la misma que para categorías, etiquetas y gastos. Una lista con `groupId` y `ownerId` **ambos informados** va al hogar del grupo (aviso `A-XOR-BOTH`); una lista con **ambos nulos** no tiene hogar posible y se omite con sus elementos (aviso `A-XOR-NONE`). Verificación final: recuentos por lista iguales en origen y destino, descontadas las omitidas.

## 5. API y servicios

La API REST es **el contrato** que consumen la web y la aplicación (`05-clientes-y-api.md`, apartado 2). No hay ninguna otra vía de datos: cada ruta es un procedimiento del contrato del módulo (`packages/modules/lists/src/contract/index.ts`, exportado como `listsContract`), implementado en `apps/server/src/modules/lists/api/router.ts` con manejadores de una línea que llaman a un servicio. La web y la aplicación **leen y escriben por la misma API** con los mismos *hooks* (5.4): una página web no llama a los servicios ni tiene una vía de lectura propia. Los servicios devuelven los tipos de salida del contrato.

Dónde vive cada pieza del módulo (`02-arquitectura-modular.md`, apartados 3 y 7):

| Pieza | Ruta | La usan |
|---|---|---|
| Descriptor | `packages/modules/lists/src/descriptor.ts` (`@fogarr/module-lists/descriptor`) | Servidor, web y aplicación |
| Lógica pura y esquemas zod | `packages/modules/lists/src/domain/` | Servidor, web, aplicación y MCP |
| Contrato de API | `packages/modules/lists/src/contract/index.ts` | Servidor (lo implementa), web y aplicación (lo consumen) |
| *Hooks* compartidos (sin interfaz) | `packages/modules/lists/src/client/` | Web y aplicación |
| Textos `lists.*` | `packages/modules/lists/src/i18n/{es,gl,en}.json` | Web y aplicación (`use-intl` en las dos); el servidor los usa con `use-intl/core` |
| Manifiesto de servidor, servicios, API, MCP | `apps/server/src/modules/lists/` (`manifest.ts`, `server/`, `api/router.ts`, `mcp/tools.ts`) | Solo el servidor |
| Interfaz web | `apps/web/src/modules/lists/` (`manifest.ts`, `pages/`, `components/`, `widgets/`) y ficheros finos de ruta en `apps/web/src/routes/_app/h/$householdId/lists/` (con `route.tsx` como guarda de módulo) | Solo la web |
| Aplicación | `apps/mobile/src/modules/lists/` (`manifest.ts`, `screens/`, `components/`, `widgets/`, `data/` y, con la réplica, `replica/`) y ficheros finos de ruta: el índice en la pestaña (`apps/mobile/src/app/(app)/h/[householdId]/(tabs)/lists/`); el detalle y las archivadas en la pila del hogar (`apps/mobile/src/app/(app)/h/[householdId]/lists/`), sin barra de pestañas, para que la captura rápida quede sobre el teclado. La URL es la misma | Solo la aplicación |

### 5.1 Servicios (`apps/server/src/modules/lists/server/`)

| Fichero | Funciones públicas |
|---|---|
| `lists.service.ts` | `listLists`, `getListSnapshot`, `createList`, `updateList`, `archiveList`, `restoreList`, `deleteList`, `reorderLists`, `setListMembers` |
| `items.service.ts` | `createItem`, `updateItem`, `deleteItem`, `setItemChecked`, `reorderItems`, `clearChecked`, `resetList` |
| `sections.service.ts` | `createSection`, `updateSection`, `deleteSection`, `reorderSections` |
| `templates.service.ts` | `listTemplates`, `getTemplate`, `createTemplate` (a mano o con `fromListId`), `updateTemplate`, `deleteTemplate`, `applyTemplate` |
| `recurrence.service.ts` | `getRecurrence`, `setRecurrence`, `removeRecurrence`, `runDueRecurrences` |
| `history.service.ts` | `suggestItems` (también «Frecuentes», sin texto), `hideSuggestion`, `listHiddenSuggestions`, `restoreSuggestion`, `recordUsage`, `forgetList`, `pruneHistory` |
| `item-reminders.ts` | `syncItemReminders`, `syncListReminders`, `cancelItemReminders`: el recordatorio de una tarea sigue a su fila (RF-LIS-23) |
| `notices.ts` | `notifyListShared`, `notifyItemsAssigned`, `notifyRecurrenceFull` |
| `item-photos.ts` | `replacePhoto`, `releasePhotos`, `onAttachmentDeleted`, `releaseMissedPhotos` |
| `aisles.service.ts` | `listAisles`, `upsertAisle`, `deleteAisle`, `reorderAisles` |
| `access.ts` | `loadListForRead(ctx, listId)`, `loadListForWrite(ctx, listId)`: punto **único** que aplica visibilidad, archivado y pertenencia; todos los servicios pasan por él |
| `list-target.ts` (v1) | `listsListTarget` (`providers.listTarget`): `listTargets(ctx)` y `addItem(ctx, input)`, que pasa por `loadListForWrite` y `createItem` (RF-LIS-36) |
| `sync.ts` | `listsSyncProvider` (`providers.sync`): ámbito `lists`, tipos de entidad y carga por identificador **aplicando `canAccessList`** (apartado 6.6) |

Las funciones públicas devuelven los tipos de salida de `domain/types.ts` (los del contrato), nunca filas de la base de datos: así la API, las páginas web, MCP y la sincronización ven el mismo modelo.

Lógica pura en `packages/modules/lists/src/domain/`: `list-types.ts` (capacidades), `visibility.ts` (`canAccessList`), `aisles.ts` (`autoAssignAisle`, `normalizeAisle`), `quick-add.ts` (`parseQuickAdd`), `normalize.ts` (`normalizeItemName`), `recurrence.ts` (`nextRunDate`), `ordering.ts` (`mergeOrder`), `types.ts` (esquemas zod de entrada y salida). Se ejecutan **también en los clientes** (web y aplicación): `parseQuickAdd`, `autoAssignAisle` y `normalizeItemName` (alta optimista y alta sin conexión con su pasillo ya asignado, aviso «Ya está en la lista»), `LIST_TYPE_CAPABILITIES` (qué campos pinta cada tipo), `mergeOrder` (reordenación optimista) y la agrupación y ordenación por pasillo o sección.

### 5.2 Contrato de API

Prefijo: `/api/v1/households/{householdId}/lists`. Siguiendo la convención `<moduleId>/<recurso-plural>`, la colección de listas es `/lists/lists`. Nombre de procedimiento: `contract.lists.<recurso>.<acción>` (es también el `operationId` de OpenAPI y la clave de consulta). Todos llevan `module: "lists"`; toda entrada incluye `householdId` además de lo indicado.

Formato (`05-clientes-y-api.md`, apartado 2.2): **sin envoltorio `{ data }`**. Un recurso o el resultado de una acción se devuelven directamente; una colección, como `{ items, nextCursor }` (`pageOf(schema)`; las colecciones de este módulo son pequeñas y devuelven `nextCursor: null`). Los enumerados de salida (`type`, `visibility`, `mode`, `unit`) se declaran con `openEnum`: un cliente antiguo que reciba un tipo de lista que no conoce la trata como `GENERIC` y de solo lectura. `since`: los procedimientos MVP nacen con la revisión en que se publican (`lists.lists.list` con `since: 1`, que existía desde el esqueleto; el resto, con `since: 17`); los de v1 llevarán la revisión de la API en la que se publiquen, y los clientes los comprueban con `useServerSupports` antes de ofrecerlos.

| Procedimiento (`contract.lists.`) | Método y ruta (tras el prefijo) | Permiso | Entrada | Salida | `offline` | Prioridad |
|---|---|---|---|---|---|---|
| `lists.list` | `GET /lists` | `lists.list.read` | `?type&archived` | `pageOf` de resúmenes (RF-LIS-05) | — | MVP |
| `lists.create` | `POST /lists` | `lists.list.create` | `{ name, type?, description?, icon?, color?, visibility?, templateId? }` | 201 lista | no | MVP |
| `lists.reorder` | `PUT /lists/order` | `lists.list.update` | `{ order: string[] }` | `{ reordered }` | **sí** | MVP |
| `lists.get` | `GET /lists/{listId}` | `lists.list.read` | — | Instantánea: `{ list, items, sections, revision }` | — | MVP |
| `lists.update` | `PATCH /lists/{listId}` | `lists.list.update` | Campos de RF-LIS-03 | Lista | no | MVP |
| `lists.delete` | `DELETE /lists/{listId}` | `lists.list.delete` | — | `{ deleted }` | no | MVP |
| `lists.archive` · `lists.restore` | `POST /lists/{listId}/archive` · `/restore` | `lists.list.update` | — | Lista | no | MVP |
| `lists.clearChecked` | `POST /lists/{listId}/clear-checked` | `lists.item.delete` | — | `{ cleared, revision }` | no | MVP |
| `lists.reset` | `POST /lists/{listId}/reset` | `lists.item.check` | — | `{ reset, revision }` | no | MVP |
| `lists.setMembers` | `PUT /lists/{listId}/members` | `lists.list.update` | `{ memberIds }` | Lista | no | v1 |
| `lists.applyTemplate` | `POST /lists/{listId}/apply-template` | `lists.item.create` | `{ templateId }` | `{ added, skipped, revision }` | no | v1 |
| `items.create` | `POST /lists/{listId}/items` | `lists.item.create` | `{ id?, name, quantity?, unit?, note?, aisleKey?, assignedToMemberId?, sectionId?, dueDate?, url?, estimatedPriceCents? }` | 201 `{ item, revision }` | **sí** | MVP |
| `items.update` | `PATCH /lists/{listId}/items/{itemId}` | `lists.item.update` | Campos editables | `{ item, revision }` | **sí** | MVP |
| `items.delete` | `DELETE /lists/{listId}/items/{itemId}` | `lists.item.delete` | — | `{ deleted, revision }` | **sí** | MVP |
| `items.check` · `items.uncheck` | `POST /lists/{listId}/items/{itemId}/check` · `/uncheck` | `lists.item.check` | — | `{ changed, isChecked, revision }` | **sí** | MVP |
| `items.reorder` | `PUT /lists/{listId}/items/order` | `lists.item.update` | `{ order: string[] }` | `{ reordered, revision }` | **sí** | MVP |
| `sections.create` · `sections.update` · `sections.delete` | `POST /lists/{listId}/sections` · `PATCH`/`DELETE /lists/{listId}/sections/{sectionId}` | `lists.list.update` | `{ id?, name }` | `{ section, revision }` · `{ deleted, revision }` | no | v1 |
| `sections.reorder` | `PUT /lists/{listId}/sections/order` | `lists.list.update` | `{ order: string[] }` | `{ reordered, revision }` | no | v1 |
| `recurrence.get` | `GET /lists/{listId}/recurrence` | `lists.list.read` | — | Regla o `null` | — | v1 |
| `recurrence.set` · `recurrence.remove` | `PUT` · `DELETE /lists/{listId}/recurrence` | `lists.recurrence.manage` | `{ mode, templateId?, unit, every, anchorDate, isPaused? }` | Regla · 204 | no | v1 |
| `suggestions.list` | `GET /suggestions` | `lists.list.read` | `?type&q&excludeListId&limit` | `pageOf` de `{ id, name, aisleKey, unit, lastQuantity }` | — | v1 |
| `suggestions.hide` | `DELETE /suggestions/{historyId}` | `lists.item.update` | — | `{ hidden }` | no | v1 |
| `templates.list` · `templates.get` | `GET /templates` · `GET /templates/{templateId}` | `lists.list.read` | — | `pageOf` de plantillas · plantilla con elementos | — | v1 |
| `templates.create` · `templates.update` · `templates.delete` | `POST /templates` · `PATCH`/`DELETE /templates/{templateId}` | `lists.template.manage` | Plantilla con elementos; `create` admite `{ fromListId }` | Plantilla · 204 | no | v1 |
| `aisles.list` | `GET /aisles` | `lists.list.read` | — | `pageOf` del vocabulario efectivo del hogar | — | MVP |
| `aisles.upsert` · `aisles.delete` · `aisles.reorder` | `PUT /aisles/{key}` · `DELETE /aisles/{key}` · `PUT /aisles/order` | `lists.aisle.manage` | `{ label?, emoji?, isHidden?, keywords? }` (la clave de uno propio, `c_<cuid2>`, la pone el cliente) | Pasillo · `{ deleted }` · `{ reordered }` | no | v1 |

Todo procedimiento `offline: true` cumple las condiciones de `05-clientes-y-api.md`, apartado 6.4: acepta `Idempotency-Key`, las altas aceptan un `id` de cliente, es de intención (no de alternancia) y **no rechaza por datos obsoletos** (no hay cabecera ni campo de «revisión esperada»: `revision` es solo de salida). La lectura sin conexión de la aplicación no usa estas rutas sino la ruta del núcleo `GET /api/v1/households/{householdId}/sync?scope=lists` (apartado 6.6).

Las propuestas de otros módulos (RF-LIS-36) no añaden rutas a este contrato: los clientes usan las del núcleo, `contract.core.listProposals.list`, `.accept` y `.dismiss` (`GET /api/v1/households/{householdId}/list-proposals`, `POST …/{id}/accept` y `POST …/{id}/dismiss`; `01-nucleo.md` RF-NUC-171).

Códigos de error propios, declarados con `.errors()` en cada procedimiento (además de los comunes de `commonErrors`: `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `VALIDATION_ERROR`, `RATE_LIMITED`…). Formato de oRPC: `{ "defined": true, "code", "status", "message", "data" }`, con `message` ya traducido al idioma del usuario para los clientes que no conozcan el código:

| HTTP | `code` | Cuándo |
|---|---|---|
| 404 | `LIST_NOT_FOUND` | No existe, es de otro hogar o **no es visible** para el miembro (unifica el 403 `LIST_OUT_OF_SCOPE` y el 404 de killbill para no revelar la existencia) |
| 404 | `ITEM_NOT_FOUND` | El elemento no existe o no pertenece a esa lista [KB, RN-07] |
| 409 | `LIST_ARCHIVED` | Escritura en lista archivada |
| 409 | `ID_CONFLICT` | El `id` de cliente ya existe y no corresponde a la misma alta (regla de implementación 3) |
| 422 | `INVALID_AISLE`, `NOTHING_TO_UPDATE`, `LIST_TYPE_IMMUTABLE`, `FIELD_NOT_ALLOWED_FOR_TYPE`, `ASSIGNEE_NOT_ALLOWED` | Validación |
| 404 | `SECTION_NOT_FOUND` | La sección no existe o no es de esa lista |
| 422 | `INVALID_SECTION`, `INVALID_PHOTO` | Sección con formato no válido; foto que no existe, no se puede ver o no es una imagen |
| 422 | `LIST_LIMIT_REACHED`, `ITEM_LIMIT_REACHED`, `SECTION_LIMIT_REACHED`, `AISLE_LIMIT_REACHED` | Límites del apartado 10 |
| 422 | `INVALID_ID` | El `id` de cliente de `items.create` no es un cuid2 (regla de implementación 3) |

Un cuerpo JSON mal formado devuelve 400 (en killbill devolvía 500).

Precisiones: `lists.list` acepta `cursor` y `limit` (los declara desde la revisión 1) y los ignora: devuelve todas las listas que el miembro ve. Un campo no válido de `name`, `description`, `icon`, `color`, `quantity`, `unit` o `note` responde 422 `VALIDATION_ERROR` con el campo en `data.field`. Pedir `RESTRICTED` (v1) al crear o editar responde 400. Cambiar la visibilidad sin poder hacerlo (RF-LIS-02 CA2) responde 403 `FORBIDDEN`. Asignar al crear exige además `lists.item.update`.

Reglas de implementación:

1. Toda mutación de elementos ejecuta en la misma transacción `UPDATE lists_list SET revision = revision + 1` y devuelve la nueva `revision`.
2. Si procede, `emit(..., { tx })` en esa misma transacción (`02-arquitectura-modular.md` §6.11). En v1, tras confirmar: `publish(ctx, "lists.list.<listId>", { revision, kind, actorMemberId })`.
3. `id` de cliente: se valida su formato (cuid2). Si ya existe en **la misma lista** con el mismo contenido (reenvío de una alta), se devuelve el elemento existente; si existe en cualquier otro sitio, incluido **otro hogar**, se responde 409 `ID_CONFLICT` sin más información.
4. `recordUsage` (historial) se ejecuta fuera de la transacción principal y su fallo no hace fallar el alta. Un reenvío no cuenta otra vez. Lo añadido al aceptar una propuesta (RF-LIS-36) no alimenta el historial.
5. En v1, con la réplica, toda escritura sobre una entidad sincronizable llama a `recordChanges(tx, ctx, cambios)` de `@/core/sync` una vez, al final de sus escrituras y dentro de la misma transacción (apartado 6.6); incluye las escrituras hechas por trabajos (recurrencia), manejadores de eventos y herramientas MCP, porque todas pasan por los servicios.
6. El módulo no limita el número de peticiones: ninguna de sus rutas responde hoy 429. Lo que acota son los topes del apartado 10 (422). `RATE_LIMITED` sigue entre los errores comunes del contrato y, si algún día llega, la cola de escrituras de la aplicación lo trata como error transitorio y reintenta.

### 5.3 Herramientas MCP (`apps/server/src/modules/lists/mcp/tools.ts`)

| Herramienta | Parámetros | Notas |
|---|---|---|
| `lists_list_lists` | `householdId`, `type?`, `archived?` | Resúmenes con recuentos. Sin `archived`, las activas; con `true`, solo las archivadas |
| `lists_get_list` | `householdId`, `listId` | NUEVO: devuelve los elementos (en killbill no había forma de leerlos) |
| `lists_create_list` | `householdId`, `name`, `type?`, `description?`, `private?`, `templateId?` | |
| `lists_add_item` | `householdId`, `listId`, `name`, `quantity?` (**número**), `unit?`, `note?`, `aisleKey?`, `assignedToMemberId?` | Corrige el fallo de `quantity` como cadena |
| `lists_add_items` | `householdId`, `listId`, `items[]` (máx. 50) | NUEVO: alta en bloque en una transacción |
| `lists_update_item` | `householdId`, `listId`, `itemId`, campos | NUEVO |
| `lists_check_item` | `householdId`, `listId`, `itemId`, `checked` | |
| `lists_delete_item` | `householdId`, `listId`, `itemId` | NUEVO |
| `lists_clear_checked` | `householdId`, `listId` | |
| `lists_list_templates` | `householdId` | Plantillas del hogar |
| `lists_apply_template` | `householdId`, `listId`, `templateId` | Añade lo que no esté ya pendiente |

El *prompt* `shopping_trip` de killbill se conserva como `lists_shopping_trip(householdId, listId?)`, con sus argumentos opcionales declarados realmente como opcionales.

MCP es un segundo adaptador sobre los mismos servicios, no un cliente de la API HTTP; se autentica con claves de API personales, no participa en el versionado de `/api/v1` y la aplicación móvil no lo usa (`05-clientes-y-api.md`, apartado 2.6). Sus esquemas de entrada reutilizan los de `@fogarr/module-lists/domain`.

### 5.4 *Hooks* compartidos (`packages/modules/lists/src/client/`)

Las pantallas de la web y de la aplicación no contienen reglas: pintan lo que devuelven estos *hooks* (sin JSX ni estilos; obtienen el cliente con `useApiSlice<typeof listsContract>("lists")`).

| *Hook* | Qué resuelve |
|---|---|
| `useLists(householdId, filter?)` | Índice con recuentos; reordenación optimista. Lo usa también el widget del panel |
| `useListSnapshot(householdId, listId)` | Elementos agrupados por pasillo o sección, progreso, filtro «Lo mío», estado de conexión (`polling` / `offline`; en v1, también `live`, con la suscripción de `useLiveTopic`) |
| `useItemMutations(listId)` | Marcar, desmarcar, editar, borrar con «Deshacer», asignar y reordenar; actualización optimista y reversión dentro del *hook*; marca «pendiente de enviar» |
| `useQuickAdd(listId)` | Captura rápida: `parseQuickAdd`, autoasignación de pasillo, aviso de duplicado, `id` de cliente, conserva el texto a medio escribir ante un refresco (RF-LIS-16 CA5) |
| `useItemForm(list, item?)` | Formulario de edición según `LIST_TYPE_CAPABILITIES` (react-hook-form + esquema zod) |
| `useSuggestions(listId, q)` | Sugerencias y «Frecuentes» (v1) |
| `useShopMode(listId)` | Modo compra: orden de pasillos, marcados al final, progreso, propuesta de «Vaciar comprados» (v1) |
| `useTemplates`, `useRecurrence`, `useAisles` | Consultas y mutaciones de plantillas, recurrencia y pasillos |

La fuente de datos es lo único que cambia entre clientes y queda oculto tras el *hook*: en la web, la API con la caché de TanStack Query (el `loader` de la ruta puede precargar la consulta con `ensureQueryData` y el *hook* lee después de la misma caché); en la aplicación, la réplica local, con las escrituras `offline: true` pasando por la cola (`02-arquitectura-modular.md`, apartado 7).

## 6. Pantallas y flujos (primero móvil, 360 px)

Rutas bajo `/h/{householdId}/lists`, **idénticas en la web y en la aplicación** (un enlace, una notificación o un `href` de entidad valen para las dos). Entrada de navegación primaria: `{ id: "lists.index", icon: "ListChecks", href: "/lists", placement: "primary", order: 20 }`: barra inferior en la web móvil y pestaña en la aplicación (en killbill las listas no estaban en la barra inferior).

| Pantalla | Ruta | Clientes | Prioridad |
|---|---|---|---|
| Índice | `/lists` | web + app | MVP |
| Detalle | `/lists/{listId}` | web + app | MVP |
| Enlace a un elemento | `/lists/items/{itemId}` (redirige al detalle de su lista con el elemento resaltado) | web + app | v1 |
| Modo compra | `/lists/{listId}/shop` | web + app | v1 |
| Añadir a la lista | `/lists/add` (§6.7) | web (la aplicación, pendiente) | v1 |
| Archivadas | `/lists/archived` | web + app | MVP |
| Plantillas (gestión) | `/lists/templates` | solo web | v1 |
| Pasillos del hogar | `/lists/settings/aisles` | solo web | v1 |
| Artículos que ya no se sugieren | `/lists/settings/suggestions` | solo web | v1 |

Las pantallas `solo web` abren en la aplicación la pantalla estándar «Abrir en la web». Lo que se hace a diario con plantillas («Nueva lista desde plantilla», «Añadir desde plantilla», «Guardar como plantilla») y la recurrencia de una lista son hojas del índice y del detalle, disponibles en los dos clientes; solo la **edición** de plantillas y la configuración de pasillos quedan en la web.

Diferencias generales de presentación. Web: páginas de React DOM en `apps/web/src/modules/lists/pages/` sobre los mismos *hooks* (5.4) y el sistema de diseño web (`@/ui`, Radix + Tailwind), primero móvil (360 px) y también escritorio; requiere conexión. Aplicación: pantallas nativas en `apps/mobile/src/modules/lists/screens/` sobre los mismos *hooks* (5.4), listas con `@shopify/flash-list`, gestos con `react-native-gesture-handler` y respuesta háptica al marcar; lee de la réplica y funciona sin conexión (6.6). Hoy (primer corte de la fase 4) las listas usan `SectionList` de React Native, no hay gestos de deslizar (borrar desde la hoja de edición, con «Deshacer»; asignar desde la hoja) ni respuesta háptica: exigirían módulos nativos nuevos y otra compilación de desarrollo; quedan aplazados hasta la siguiente compilación nativa (confirmado el 2026-12-20).

### 6.1 Índice — `/lists`

- Tarjetas de lista con icono y color, nombre, «x/y» y barra de progreso, avatares de quienes tienen pendientes asignados, y un candado en las privadas.
- Filtro por tipo en fichas horizontales (Todas, Compra, Tareas, Equipaje, Deseos, Otras); solo se muestran los tipos con alguna lista.
- Botón flotante «Nueva lista» → hoja inferior: nombre, tipo (cinco fichas con icono), visibilidad («Del hogar» / «Solo yo»), y en v1 «Desde plantilla».
- Menú de cada tarjeta (pulsación larga o «⋯»): renombrar, guardar como plantilla, archivar, borrar. Reordenar por arrastre.
- Franja «N propuestas» encima de las tarjetas (v1, RF-LIS-36), si las hay. Abre la hoja de propuestas: cada una con su texto, su cantidad, de dónde viene («Mascotas · Pienso de Luna»; solo para quien tiene acceso a ese módulo) y, si puede confirmarla, los botones «Añadir» y «Descartar». «Añadir» abre la confirmación con nombre, cantidad y lista de destino ya rellenos.
- Estado vacío con llamada a la acción: «Crea tu primera lista».
- Acceso secundario a «Archivadas», «Plantillas» y «Pasillos» desde el menú de la cabecera.

### 6.2 Detalle — `/lists/{listId}`

- Cabecera: nombre, progreso, indicador de conexión (sondeo / sin conexión y, en v1, en vivo; en la aplicación, además, «actualizado hace N min» cuando no hay red), filtro «Lo mío», menú (editar, recurrencia, plantilla, modo compra, archivar).
- **Captura rápida fija en la parte inferior**, sobre el teclado: campo «Añadir…» + Intro; debajo, sugerencias (v1). El foco se conserva tras cada alta.
- Franja «N propuestas» (v1, RF-LIS-36) bajo la cabecera, solo en las listas de la compra activas: la misma hoja que en el índice, con esta lista como destino propuesto.
- Lista agrupada por pasillo (`SHOPPING`) o por sección (v1); marcados al final de cada grupo, tachados y atenuados.
- Fila: casilla circular de 44 px (optimista con reversión si falla), nombre, meta «cantidad unidad · nota», avatar del asignado, indicador de pendiente de enviar. En la web, el avatar son sus iniciales en un botón de 44 px a la derecha, lejos de la casilla, que abre la hoja «¿Quién se encarga?» (RF-LIS-15 CA4); sin asignar, un icono. El nombre completo va siempre en la meta, también en lo marcado. Tocar la fila abre la hoja de edición; deslizar a la izquierda borra (con «Deshacer»); deslizar a la derecha asigna.
- Hoja de edición: nombre, cantidad, unidad, pasillo o sección, asignado, nota y los campos del tipo (fecha, enlace, precio estimado, foto).
- Barra inferior contextual cuando hay marcados: «Vaciar comprados (n)» o «Desmarcar todo», con diálogo de confirmación.
- En contexto de solo lectura no se muestran la captura rápida ni los controles de edición.
- Web de escritorio: Intro añade, la edición se abre en un panel lateral en lugar de una hoja inferior y los gestos de deslizar se sustituyen por los botones de la fila. Aplicación: la captura rápida se mantiene sobre el teclado nativo, los gestos de deslizar son nativos y, sin conexión, los controles que exigen red (vaciar, desmarcar todo, plantilla, recurrencia) aparecen desactivados.

### 6.3 Modo compra — `/lists/{listId}/shop` (v1)

Pantalla completa sin barra de navegación (RF-LIS-19): pasillos como cabeceras fijas al desplazarse, filas grandes, progreso, pantalla siempre encendida, botón «Terminar». Es la pantalla pensada para la aplicación: allí funciona entera sin cobertura (marcar, desmarcar y añadir) y sincroniza al salir del supermercado; en la web exige conexión. El acceso «Escanear ticket» navega a la ruta de escaneo de Gastos, que en la aplicación abre la captura del ticket de ese módulo.

### 6.4 Plantillas — `/lists/templates` (v1) y Pasillos — `/lists/settings/aisles` (v1) — solo web

Listado, edición de elementos de plantilla con la misma captura rápida, y ordenación de pasillos por arrastre con interruptor de visibilidad.

### 6.5 Flujos principales

| Flujo | Pasos |
|---|---|
| Compra en pareja (CU-02, CU-03) | Abrir «Compra» → modo compra → marcar por pasillos; la pareja añade «pan» desde casa → aparece en panadería en el siguiente refresco (en v1, en menos de 2 s) → al terminar, «Vaciar comprados» → (opcional) «Escanear ticket» lleva a Gastos |
| Sin cobertura (CU-02), solo aplicación | La lista se abre desde la réplica local, aunque no se hubiera abierto antes → se marcan y añaden elementos (quedan «pendientes de enviar») → al recuperar la red la cola se envía sola y se recibe lo añadido por otros |
| Equipaje (CU-05) | «Nueva lista» → tipo Equipaje → «Desde plantilla: Fin de semana» → marcar al hacer la maleta → a la vuelta, «Desmarcar todo» o archivar |
| Limpieza semanal (CU-06) | Lista `TODO` «Limpieza» con tareas asignadas → menú «Repetir» → cada semana, lunes, modo «Desmarcar todo» |
| Agente (CU-10) | `lists_list_lists` → `lists_add_items` → los cambios aparecen en vivo en la web y en la aplicación |
| Propuesta de otro módulo (RF-LIS-36, v1) | Se acaba el pienso en Mascotas → «1 propuesta» en Listas → «Añadir» → corregir cantidad o lista si hace falta → confirmar → «Pienso» aparece en «Compra» |
| Aviso de asignación (RF-LIS-29) | Ana asigna «fruta» a Dani → aviso push en el móvil de Dani → al tocarlo se abre la lista en la aplicación (o en la web, desde la bandeja de notificaciones) |

### 6.6 Comportamiento sin conexión (solo aplicación)

Nivel declarado en el descriptor: `offline: { level: "replica", scope: "lists" }` (`05-clientes-y-api.md`, apartado 6). La web no tiene copia local ni cola: requiere conexión.

**Qué se replica.** Tablas locales `r_lists_<entidad>` (SQLite, una base por servidor emparejado), definidas en `apps/mobile/src/modules/lists/replica/`; cada fila guarda las columnas indexables y el objeto completo tal como lo define el contrato.

| Tipo de entidad (`/sync`) | Tabla local | Contenido | Prioridad |
|---|---|---|---|
| `list` | `r_lists_list` | Listas visibles para el miembro (también archivadas). Los recuentos (`itemCount`, `checkedCount`, `myPendingCount`, `pendingAssigneeIds`) no viajan: el *hook* los calcula sobre la réplica | v1 |
| `listItem` | `r_lists_item` | Elementos de esas listas | v1 |
| `listSection` | `r_lists_section` | Secciones | v1 |
| `listAisle` | `r_lists_aisle` | Ajustes y pasillos propios del hogar (el vocabulario de sistema va en el código compartido) | v1 |
| `itemHistory` | `r_lists_item_history` | Historial para sugerencias y «Frecuentes» (RF-LIS-20 CA6) | v1 |
| `listProposal` | `r_lists_proposal` | Propuestas PENDIENTES de otros módulos (RF-LIS-36), de la tabla del núcleo `core_list_proposal`, para todo el que lee Listas; `source` llega `null` a quien no accede al módulo de origen. Aceptada, descartada o retirada, llega como retirada. Sirve para pintar la franja sin conexión; confirmarla y descartarla exigen conexión (CA9) | v1 |

Plantillas y recurrencias no se replican: se consultan con conexión (caché de consultas, nivel `cache`). *Las propuestas se replican desde el 2026-12-20 (`docs/cambios/2026-12-20-propuestas-a-listas.md`); antes no.*

**Servidor.** `listsSyncProvider` (5.1) declara el ámbito `lists` y esos tipos, y carga las entidades por identificador con el esquema de salida del contrato. Requisitos propios de este módulo por la visibilidad:

1. La carga aplica `canAccessList`: una lista `PRIVATE` o `RESTRICTED` ajena, sus elementos y sus secciones **nunca** se entregan a otro miembro, tampoco en la instantánea inicial.
2. Cuando una lista deja de ser visible para alguien (pasa a `PRIVATE`, o se le retira de una `RESTRICTED`), su réplica debe borrarla junto con sus elementos; cuando pasa a ser visible, debe recibirla entera. El servicio anota la lista **y todos sus elementos y secciones** en cada cambio de visibilidad o de miembros, para quienes la veían y quienes la ven, y el núcleo entrega como `DELETE` a cada miembro los cambios cuya entidad el proveedor no le devuelve. A quien nunca la vio no le llega nada, ni el identificador.
3. Las operaciones en bloque («vaciar marcados», «desmarcar todo», recurrencia, aplicar plantilla, alta en bloque por MCP) anotan un cambio por elemento afectado, en una sola llamada a `recordChanges` por transacción. Cada escritura de un elemento anota también su lista, porque cambia su `revision`.

**Qué se ve sin conexión.** Índice, detalle y modo compra de cualquier lista de la réplica, con «Sin conexión · actualizado hace N min»; sugerencias y pasillos desde la réplica; el widget del panel. No se ven la gestión de plantillas ni la recurrencia si no estaban en la caché de consultas.

**Qué se puede hacer sin conexión** (procedimientos `offline: true`, apartado 5.2): añadir, editar, borrar, marcar, desmarcar y reordenar elementos; reordenar listas. Todo lo demás exige conexión y aparece desactivado (RF-LIS-18 CA5). Una foto de elemento hecha sin conexión queda en la cola de subida del núcleo.

**Conflictos** (RF-LIS-18 CA3): gana la última escritura que llega al servidor, campo a campo; un borrado gana a cualquier edición; marcar y desmarcar son de intención; 404 se descarta en silencio; otros rechazos definitivos van a «Pendientes». Casos concretos:

| Situación | Resultado |
|---|---|
| A marca sin conexión; B ya había marcado | `changed: false`; el autor sigue siendo B (RF-LIS-10 CA1) |
| A edita la nota sin conexión; B cambió la cantidad | Se conservan los dos cambios (campos distintos) |
| A y B renombran el mismo elemento | Queda el nombre de quien sincroniza el último |
| A marca sin conexión un elemento que B borró o que desapareció con «Vaciar marcados» | 404: la operación se descarta y el elemento desaparece de la réplica de A |
| A añade elementos sin conexión a una lista que B archivó | 409 `LIST_ARCHIVED`: las altas quedan en «Pendientes» |
| A añade sin conexión y la lista alcanza el límite de elementos | 422 `ITEM_LIMIT_REACHED`: queda en «Pendientes» |
| A reordena sin conexión y B añadió elementos | Sin error: los no incluidos van al final (RF-LIS-04 CA2, RF-LIS-13) |

**Cuándo sincroniza**: lo decide el núcleo de la aplicación (al abrir el hogar, al volver a primer plano, al recuperar la red, al recibir un aviso push, tras vaciar la cola y en tiempo real con la lista abierta). La réplica es desechable: si el servidor responde `reset: true` o cambia el esquema local, se descarga de nuevo; la cola de escrituras nunca se pierde por ello.

**Estado hoy (primer corte de la fase 4, `docs/cambios/2026-12-10-app-listas.md`).** El servidor ya sirve la réplica (`GET …/sync`, RF-NUC-161, `docs/cambios/2026-12-20-sincronizacion-y-replica.md`) y la lógica pura del cliente existe (`src/domain/replica.ts`); falta en la aplicación (RF-LIS-17), sin ser condición para apagar killbill. En su lugar: caché de consultas persistida en SQLite (7 días) y precarga, desde el índice y el widget, de la instantánea de cada lista activa (máximo 30, confirmado el 2026-12-20); una lista que no se precargó nunca con conexión no se abre sin ella. Las escrituras de elementos van SIEMPRE por la cola (también con conexión; confirmado el 2026-12-20), con cambio optimista sobre la instantánea en caché; reordenar elementos y listas no está en la aplicación. No hay sincronización incremental: con la lista abierta se vuelve a pedir su instantánea cada 15 s, al recuperar la red y al vaciarse la cola. Las listas de las que se pierde la visibilidad desaparecen al refrescar el índice; su instantánea en caché caduca a los 7 días.

**Compatibilidad de versiones.** La aplicación comprueba con `useServerSupports` los procedimientos de v1 antes de ofrecerlos; un tipo de entidad de `/sync` que una aplicación antigua no conoce se ignora.

### 6.7 Añadir a la lista — `/lists/add` (solo web, por ahora)

Adonde lleva la acción «Añadir a la lista» del botón «+» global (RF-NUC-66). El módulo la declara en `quickActions` de su descriptor (`lists.addItem`, con `lists.item.create`).

- Se elige la lista (propone la primera de la compra) y se escribe en la misma captura rápida del detalle: cantidad, aviso de repetido (RF-LIS-07), sugerencias y «Frecuentes» (RF-LIS-20). Cambiar de lista conserva lo tecleado.
- No se sale al añadir, para apuntar varias cosas seguidas. En una lista con secciones el elemento entra sin sección (RF-LIS-24).
- Lo que no se ha podido añadir, también sin red, sigue en pantalla con «Reintentar» y «Quitar».
- En el modo compra no hay botón «+» (pantalla completa, RF-LIS-19): tiene su propio campo para añadir.

## 7. Permisos por rol

Claves declaradas en el descriptor (`packages/modules/lists/src/descriptor.ts`). La evaluación ocurre siempre en el servidor; web y aplicación reciben los permisos efectivos con el hogar y los usan solo para ocultar o desactivar controles (`useCan`):

| Permiso | Rol mínimo | `ownOnly` | Qué permite |
|---|---|---|---|
| `lists.list.read` | LIMITED | — | Ver listas visibles, elementos, plantillas, sugerencias, pasillos |
| `lists.list.create` | MEMBER | — | Crear listas |
| `lists.list.update` | MEMBER | — | Renombrar, archivar, reordenar, cambiar visibilidad, secciones |
| `lists.list.delete` | MEMBER | sí | Borrar listas (MEMBER: solo las creadas por él) |
| `lists.item.create` | LIMITED | — | Añadir elementos |
| `lists.item.check` | LIMITED | — | Marcar, desmarcar, «Desmarcar todo» |
| `lists.item.update` | MEMBER | — | Editar, asignar y reordenar elementos |
| `lists.item.delete` | MEMBER | — | Borrar elementos y «Vaciar marcados» |
| `lists.template.manage` | MEMBER | — | Crear, editar y borrar plantillas |
| `lists.recurrence.manage` | MEMBER | — | Configurar la recurrencia de una lista |
| `lists.aisle.manage` | ADMIN | — | Configurar pasillos del hogar |

Matriz resultante:

| Acción | OWNER / ADMIN | MEMBER | LIMITED (con acceso `WRITE`) | LIMITED (`READ`) | GUEST |
|---|---|---|---|---|---|
| Ver listas del hogar | sí | sí | sí | sí | no |
| Ver listas privadas ajenas | **no** | no | no | no | no |
| Añadir y marcar elementos | sí | sí | sí | no | no |
| Editar, asignar y borrar elementos | sí | sí | no | no | no |
| Crear listas, plantillas, recurrencias | sí | sí | no | no | no |
| Borrar listas | cualquiera visible | las propias | no | no | no |
| Configurar pasillos | sí | no | no | no | no |

Reglas adicionales:

1. **La visibilidad se evalúa después del permiso** y no depende del rol: `canAccessList(member, list)` devuelve `true` si `HOUSEHOLD`; si `PRIVATE`, solo para `ownerMemberId`; si `RESTRICTED`, para los de `sharedWithMemberIds` y el creador.
2. Un miembro LIMITED puede añadir y marcar (también «Desmarcar todo»), pero no editar, asignar ni borrar, ni siquiera lo que él mismo añadió (pregunta 4, resuelta).
3. `GUEST` no accede a las listas, igual que en killbill [KB, RN-04].
4. Los miembros sin cuenta no actúan, pero pueden ser asignados.
5. Confirmar una propuesta de otro módulo (RF-LIS-36) exige `lists.item.create` y ver la lista de destino, sin permiso propio: es añadir un elemento. Lo comprueba Listas en `addItem`, además de lo que exija la ruta del núcleo.
6. Las claves de API, las herramientas MCP y los dispositivos emparejados de la aplicación actúan con los permisos y la visibilidad del miembro al que pertenecen; los servicios no distinguen por dónde entró la llamada (`resolveActor`, `05-clientes-y-api.md`, apartado 4.6).
7. Diferencia con killbill: allí todos los miembros eran equivalentes [KB, RN-03]; aquí MEMBER conserva exactamente esas capacidades salvo borrar listas ajenas, y se añade el nivel LIMITED.

## 8. Integración con otros módulos y servicios del núcleo

El módulo se define en tres partes (`02-arquitectura-modular.md`, apartado 3):

- **Descriptor** (`packages/modules/lists/src/descriptor.ts`, compartido): `id: "lists"`; `icon: "ListChecks"`; `defaultEnabled: { PERSONAL: true, HOME: true, GROUP: true, EPHEMERAL: false }`; `allowedHouseholdTypes`: los cuatro; `routes: { basePath: "/lists", apiBasePath: "/lists" }`; navegación (apartado 6); permisos (apartado 7); entidades (tabla siguiente, con su `href`); eventos emitidos (apartado 9.1); `dashboard: [{ id: "lists.overview", order: 20, size: "small", permission: "lists.list.read" }]` (v1); `offline: { level: "replica", scope: "lists" }`.
- **Manifiesto de servidor** (`apps/server/src/modules/lists/manifest.ts`): `tables: ["lists_list", "lists_item", "lists_section", "lists_aisle", "lists_template", "lists_template_item", "lists_recurrence", "lists_item_history"]`; `router`; `resolvers` (`list`, `listItem`); `consumes` (9.2); `jobs` (9.3); `providers`: `search`, `mcp`, `export`, `listTarget` (RF-LIS-36) y `sync` (obligatorio por ser de nivel `replica`); `lifecycle.onEnable` (RF-LIS-06).
- **Clientes**: `apps/web/src/modules/lists/manifest.ts` (web: widget `lists.overview` y cargadores de los mensajes `lists.*`) y `apps/mobile/src/modules/lists/manifest.ts` (aplicación: widget `lists.overview` y `replica`).

Entidades declaradas en el descriptor:

| `type` | `attachable` | `remindable` | `costable` | Resolución |
|---|---|---|---|---|
| `list` | no | no (la fecha objetivo de una lista no está hecha) | **no** | Título = nombre; `href` = `/lists/{id}` |
| `listItem` | sí (v1) | sí (v1) | **no** | Título = nombre; subtítulo = nombre de la lista; `href` = `/lists/items/{id}` (el `href` del descriptor solo recibe el identificador de la entidad; esa ruta, presente en web y en aplicación, lleva al detalle de su lista con el elemento resaltado) |

Los resolutores (en el manifiesto de servidor) aplican la visibilidad: una entidad no visible para el miembro no se resuelve. Devuelven título y subtítulo; el `href` sale del descriptor. Los clientes resuelven referencias con `contract.core.entities.resolve`.

### 8.1 Recordatorios (`@/core/reminders`)

- Tareas con fecha (RF-LIS-23): `upsert` con `dedupeKey = "lists.item:<itemId>"`, `kind = "lists.todo"`.
- Pendiente: la fecha objetivo de una lista (`List.dueDate`), con `dedupeKey = "lists.list:<listId>"` y `kind = "lists.listDue"`. Ningún requisito la pide.
- Quién lo ve: lo decide el núcleo con `providers.visibility` (`02-arquitectura-modular.md`, 6.7). Sin asignado, es de quienes ven la lista.
- Al borrar o archivar: `cancelFor(ref)`.
- La recurrencia de listas **no** usa recordatorios: es un trabajo propio, porque su efecto es modificar la lista, no avisar a alguien.

### 8.2 Adjuntos (`@/core/attachments`)

Foto de elemento con `role = "photo"` (RF-LIS-28). El módulo solo guarda el enlace y el identificador del adjunto, nunca rutas. El descriptor marca `list` y `listItem` como `memberScoped`: el núcleo pregunta al resolutor, elemento a elemento, antes de enseñar un adjunto. Consume `core.attachment.deleted` para soltar la foto que se borra en el núcleo. La subida va siempre por el punto de entrada único del núcleo (`POST .../attachments`); los procedimientos del módulo nunca reciben ficheros. En la aplicación, la cámara del sistema o la galería y la cola de subida sin conexión las aporta el núcleo.

### 8.3 Gasto asociado (`@/core/costs`)

**No se usa.** Es la traducción arquitectónica del principio 1.2. El único contacto con Gastos es un enlace de navegación desde el modo compra hacia la pantalla de escaneo de tickets, visible solo si `isModuleEnabled(householdId, "expenses")`; el enlace es una ruta fija del hogar y no requiere importar nada de `expenses`.

### 8.4 Calendario

Sin proveedor propio: las tareas con fecha ya aparecen en el calendario por ser recordatorios, y aportar un proveedor las duplicaría.

### 8.5 Notificaciones, panel, búsqueda, tiempo real

- Notificaciones: `lists.item.assigned`, `lists.list.shared` y `lists.recurrence.full` (v1), siempre con `notify()` del núcleo. Canales `IN_APP` (web y aplicación), `PUSH` (nativo, a los dispositivos emparejados; no hay Web Push) y, si el usuario lo activa, `EMAIL`. El servidor entrega el texto ya traducido al idioma de cada destinatario. Textos (claves en `packages/modules/lists/src/i18n`):

  | Tipo | Título (`es`) | Cuerpo (`es`) | Destino |
  |---|---|---|---|
  | `lists.item.assigned` | «{listName}» | «{actorName} te ha asignado elementos» | `/lists/{listId}` |
  | `lists.list.shared` | «{listName}» | «{actorName} te ha añadido a esta lista» | `/lists/{listId}` |
  | `lists.recurrence.full` | «{listName}» | «La lista está llena y no ha cabido la plantilla «{templateName}», así que esta vez no se ha añadido nada. Haz sitio para la próxima.» | `/lists/{listId}` |

  Aviso push: con `FOGARR_PUSH_CONTENT=generic` (por defecto) el aviso lleva solo «Listas» / «Tienes un aviso nuevo» y la aplicación obtiene el texto real del servidor al abrirlo; con `full` lleva el título y el cuerpo de la tabla, que incluyen el nombre de la lista (también el de una lista `RESTRICTED`) y transitan por el relé push. Los nombres de elementos y las notas **no** viajan nunca en un aviso de este módulo. Los avisos de tareas con fecha (RF-LIS-23) son recordatorios del núcleo y siguen sus reglas.
- Panel: widget `lists.overview` (v1), permiso `lists.list.read`; declarado en el descriptor, con un componente web y otro en la aplicación sobre el *hook* `useLists` (RF-LIS-30).
- Búsqueda: `providers.search` sobre nombres de listas y elementos pendientes, filtrando por visibilidad.
- Sincronización: `providers.sync` y `recordChanges()` (apartado 6.6).
- Tiempo real (v1; en el MVP hay sondeo, RF-LIS-16): tema `lists.list.<listId>`, consumido en web y en aplicación con `useLiveTopic` (la web con `EventSource`; la aplicación con `fetch` en modo *streaming* y solo en primer plano; en segundo plano se entera por el aviso push o al volver a primer plano). **Requisito hacia el núcleo**: el flujo SSE autoriza hoy por pertenencia al hogar; para listas privadas se necesita que el módulo pueda autorizar la suscripción a un tema (un gancho `authorizeTopic` en el manifiesto de servidor). Mientras no exista, el mensaje no lleva contenido (solo `revision`), de modo que lo único que podría inferir otro miembro del hogar que conociera el identificador es que la lista ha cambiado.

### 8.6 Otros módulos

- Ningún módulo importa a `lists` ni al revés. Los módulos que proponen elementos (RF-LIS-36) llaman a `propose()` de `@/core/list-proposals`, que guarda la propuesta en `core_list_proposal`. Listas es el único que implementa el puerto, como Gastos con los costes:

  | Operación del puerto (`providers.listTarget`) | Qué hace Listas |
  |---|---|
  | `listTargets(ctx)` → `{ listId, name, isDefault }[]` | Las listas de RF-LIS-36 CA2, en el orden del índice. Vacío sin `lists.item.create` |
  | `readPermission` · `decidePermission` | `lists.list.read` para ver las propuestas; `lists.item.create` para aceptarlas o descartarlas |
  | `visibleItems(ctx, itemIds)` → `Set<string>` | Los elementos que el miembro ve: la propuesta aceptada solo enlaza a su elemento para ellos |
  | `addItem(ctx, { listId?, text, quantity?, note? })` → `{ itemRef, href }` | Crea el elemento con `createItem`, con los permisos, la visibilidad, los límites y los eventos de cualquier alta. Sin `listId`, en la predeterminada. `text` es el nombre (hasta 120 caracteres; más, 422 `VALIDATION_ERROR`), `quantity` la cantidad (RF-LIS-08) y `note` la nota |

  El `itemRef` queda en la propuesta, que es del hogar. Si el elemento fue a una lista privada, no se resuelve para los demás, porque el resolutor aplica la visibilidad. Con Listas desactivado, el núcleo no guarda propuestas y los módulos no muestran el botón. Marcar el elemento no avisa al módulo que lo propuso: cerrar ese ciclo es futuro.
- Para RF-LIS-35, Listas consumiría un evento de Gastos con las líneas del ticket confirmado; el nombre y el contenido de ese evento los fija la especificación de Gastos.

## 9. Eventos

### 9.1 Emitidos

| Evento | Payload | `audit` | Cuándo |
|---|---|---|---|
| `lists.list.created` | `{ listId, type, visibility }` | sí | Alta de lista |
| `lists.list.updated` | `{ listId, fields: string[] }` | sí, con `changes` | Cambio de nombre, descripción, icono, color o visibilidad |
| `lists.list.archived` / `lists.list.restored` | `{ listId }` | sí | |
| `lists.list.deleted` | `{ listId, name, itemCount }` | sí | |
| `lists.list.checkedCleared` | `{ listId, cleared }` | sí | «Vaciar marcados» |
| `lists.list.reset` | `{ listId, reset, source: "manual" \| "recurrence" }` | no | «Desmarcar todo» |
| `lists.list.completed` | `{ listId }` | no | El último elemento pendiente se marca |
| `lists.item.created` | `{ listId, itemId }` | no | |
| `lists.item.checked` / `lists.item.unchecked` | `{ listId, itemId, memberId }` | no | Solo cuando `changed = true` |
| `lists.item.assigned` | `{ listId, itemId, assignedToMemberId \| null }` | no | |
| `lists.item.deleted` | `{ listId, itemId }` | no | |
| `lists.recurrence.executed` | `{ listId, mode, affected }` | sí | Ejecución de una recurrencia |
| `lists.template.created` / `lists.template.deleted` | `{ templateId }` | no | |

Criterios: los eventos por elemento no se auditan para no inundar la actividad del hogar (una compra son decenas de marcados). Las listas `PRIVATE` y `RESTRICTED` **no emiten eventos auditados** (la actividad es visible para todo el hogar). Cómo: el servidor emite con `emit(..., { audit: false })` (opción del núcleo que omite la entrada de actividad de esa emisión) cuando la lista, DESPUÉS del cambio, no la ve todo el hogar; los suscriptores, si los hay, reciben el evento igual. Pasar una lista del hogar a privada no se anota, y lo anotado mientras era del hogar se queda (con su nombre de entonces), porque la actividad no se reescribe, pero deja de enseñarse a quien ya no ve la lista (`providers.visibility`); si la lista se borra siendo privada, no vuelve a verse para nadie, tampoco para quien la borró (confirmado el 2026-12-20). Al pasar una lista privada al hogar solo se anota ese paso, no cómo se llamaba antes.

### 9.2 Consumidos

| Evento | Manejador | Efecto (idempotente) |
|---|---|---|
| `core.member.left` | `on-member-left.ts` | Quita la asignación de sus elementos pendientes; lo retira de `sharedWithMemberIds`; archiva sus listas `PRIVATE` y las `RESTRICTED` que ya no ve nadie (siguen sin ser visibles para nadie; un ADMIN puede purgarlas desde ajustes sin ver su contenido) |
| `core.attachment.deleted` | `item-photos.ts` | Quita la foto del elemento que la tenía (RF-LIS-28) |
| `core.reminder.completed` (filtrando `refModule = "lists"`) | `on-reminder-completed.ts` | Marca el elemento enlazado con `setItemChecked` |
| `core.reminder.skipped` (ídem) | `on-reminder-skipped.ts` | Ninguno sobre el elemento; solo deja de resaltarse como vencido si el núcleo creó el siguiente |

### 9.3 Trabajos

| Trabajo | Programación | Función |
|---|---|---|
| `lists.recurrence.run` | Cada 15 minutos | Por cada hogar con el módulo activo, ejecuta las reglas con `nextRunDate <= hoy` cuando la hora local del hogar es ≥ 06:00 |
| `lists.history.prune` | Diario, 04:45 | Aplica el tope del historial de artículos frecuentes |

## 10. Requisitos no funcionales

| Área | Requisito |
|---|---|
| Rendimiento | Abrir una lista de 300 elementos: instantánea servida en < 300 ms (p95) en el servidor; en la aplicación, primera pintura desde la réplica local en < 1 s en un móvil de gama media, con o sin red; en la web no hay datos precargados por el servidor: el `loader` de la ruta precarga la instantánea por la API y la página pinta directamente con datos, sin pasar por un estado vacío. Marcar: respuesta visual inmediata (optimista), confirmación del servidor en < 200 ms (p95) |
| Tiempo real | MVP: sondeo de la instantánea con la lista abierta, cada 10 s en la web (solo con la pestaña visible) y cada 15 s en la aplicación. v1: propagación entre sesiones < 2 s (p95) por SSE, sean web o aplicación, con el sondeo como reserva (RF-LIS-16). Con la aplicación en segundo plano no hay tiempo real |
| Sin conexión | Solo en la aplicación (nivel `replica`, apartado 6.6). Hoy, caché y precarga; en v1, réplica en SQLite de todas las listas visibles y, después, del historial de sugerencias; escrituras por la cola del núcleo de la aplicación, sin colas propias del módulo; la sincronización completa inicial de un hogar con 200 listas y 500 elementos por lista termina en < 10 s con buena conexión y la incremental en < 1 s. Los datos locales no se cifran en v1 y se borran al desvincular o revocar el dispositivo. La web no tiene *service worker*, IndexedDB ni cola |
| Concurrencia | Conmutaciones con una actualización condicional, nunca leer-modificar-escribir. Altas simultáneas pueden compartir `sortOrder`; desempata `createdAt` y después `id` |
| Idempotencia | `Idempotency-Key` en todos los procedimientos `offline: true` (el servidor conserva clave y respuesta 30 días) e `id` de cliente en las altas de elementos; manejadores de eventos y trabajos idempotentes |
| Compatibilidad de versiones | Dentro de `/api/v1` el contrato del módulo solo cambia de forma aditiva (`pnpm api:check`); enumerados de salida abiertos; la aplicación funciona contra servidores de los últimos 12 meses y oculta con `useServerSupports` lo que el servidor no tenga |
| Dispositivos | El módulo no gestiona credenciales: la aplicación llega con su credencial de dispositivo y el servicio recibe el mismo `HouseholdContext` que desde la web. Un dispositivo revocado pierde el acceso y su réplica en la siguiente petición |
| Límites | 200 listas activas por hogar, 500 elementos y 50 secciones por lista, 30 pasillos propios por hogar, 50 plantillas, 1000 entradas de historial por tipo. Sin límite de peticiones propio del módulo (apartado 5.2, regla 6) |
| Aislamiento | Solo `ctx.db`; test `expectTenantIsolation()` sobre todas las rutas; test específico de visibilidad (un miembro del mismo hogar no accede a una lista privada ajena por ninguna ruta, ni por MCP, búsqueda, panel, resolución de entidades o exportación parcial) |
| Privacidad | No se registran en `pino` (ni en el registro de la aplicación) nombres de elementos ni notas. El servidor no visita las `url` de los deseos. Las listas `PRIVATE` y `RESTRICTED` ajenas no llegan nunca a la réplica de otro miembro. Los avisos push no llevan nombres de elementos (apartado 8.5) |
| Accesibilidad | Objetivos táctiles ≥ 44 px en la web y ≥ 44 pt en la aplicación (56 en modo compra); en la aplicación, etiquetas de accesibilidad en controles sin texto y tamaño de letra del sistema respetado; casillas con rol y estado accesibles; el arrastre tiene alternativa por menú («Mover arriba/abajo»); los gestos de deslizar tienen equivalente en la hoja de edición; modo oscuro |
| Internacionalización | Todos los textos por claves `lists.*` en `es`, `gl`, `en`, en `packages/modules/lists/src/i18n` (compartidos por web y aplicación). Notificaciones, actividad y títulos de entidad llegan ya traducidos del servidor. Etiquetas de pasillo traducidas por clave; los nombres escritos por el usuario se guardan tal cual |
| Pruebas obligatorias | Unitarias de `domain/` (se portan `aisles.test.ts` y `list-crud.test.ts` de killbill y se añaden `quick-add`, `recurrence`, `ordering`, `visibility`); pruebas de los *hooks* de `client/` (`useQuickAdd`, `useItemMutations`), que no se repiten por cliente; integración por ruta con rol insuficiente (403) y módulo desactivado (404); por cada procedimiento `offline: true`, doble envío con la misma `Idempotency-Key` (un único efecto) y aplicación sobre un objetivo ya borrado (404); la réplica reconstruida por `/sync` coincide con la lectura directa, también tras cambios de visibilidad y operaciones en bloque; MCP de extremo a extremo; e2e web (Playwright en `apps/web/e2e/lists/`, contra el servidor compilado sirviendo la web compilada, viewport móvil y de escritorio): captura rápida, marcado entre dos sesiones y vaciar marcados; aplicación (`jest-expo`): las pantallas usan los *hooks* y pintan sus estados, y la escritura sin conexión de RF-LIS-18 CA6; lista de comprobación manual en un Android y un iPhone reales para el modo compra sin cobertura |
| Compatibilidad | Web: Wake Lock requiere HTTPS y un navegador que lo ofrezca; sin ello el modo compra funciona sin esa mejora. Aplicación: Android e iOS con el mismo código; el uso sin conexión no depende del navegador ni de HTTPS (más allá de lo que exige el emparejamiento) |

## 11. Preguntas abiertas para el usuario

1. **Alcance de tipos en el MVP.** *Resuelta (2026-12-10):* los cinco tipos desde el MVP; lo propio de cada tipo llega en v1. Texto original: la propuesta abre los cinco tipos desde el MVP porque comparten modelo; lo específico de cada uno (fechas, secciones, campos de deseo) llega en v1. ¿Prefieres un MVP solo con la lista de la compra, idéntico a killbill?
2. **Uso sin conexión: ¿cuándo?** *Resuelta (2026-12-20, `0014`):* hoy la aplicación tiene caché, precarga de 30 listas y cola; la réplica completa (RF-LIS-17) es v1. Desde el 2026-12-25 no es condición para apagar killbill, que es un hito propio y sin fecha. El uso sin conexión sigue existiendo solo en la aplicación.
3. **Listas personales de killbill.** *Resuelta (2026-12-10):* el mantenedor no tiene listas personales en killbill; se mantiene el valor por defecto (si las hubiera, al hogar «Personal»). Texto original: se migran a tu hogar «Personal», no como listas privadas dentro de la casa. ¿Usas hoy listas personales? Si prefieres verlas junto a las de casa, se pueden migrar como `PRIVATE` en el hogar `HOME`.
4. **Menores (rol LIMITED).** *Resuelta (2026-12-10):* LIMITED solo añade y marca; no edita ni borra nada, tampoco lo suyo. Texto original: propuesta: pueden añadir y marcar, pero no editar ni borrar. ¿Deberían poder editar o borrar al menos lo que ellos mismos añadieron?
5. **Listas privadas frente a administradores.** *Resuelta (2026-12-10):* una lista privada no la ve nadie más, tampoco el OWNER. Texto original: propuesta: nadie más las ve, ni siquiera el OWNER. ¿De acuerdo, o el OWNER debe poder verlas?
6. **Exportación del hogar.** *Resuelta (2026-12-20):* se excluyen siempre, por privacidad (RF-LIS-34). Texto original: ¿La exportación completa del OWNER debe incluir las listas privadas de otros miembros (portabilidad total) o excluirlas (privacidad)?
7. **Listas de tareas frente a Mantenimiento y recordatorios.** *Resuelta (2026-12-20):* se mantiene la frontera. Texto original: propuesta de frontera: Listas = tareas puntuales marcables; Mantenimiento = tareas periódicas sobre elementos de la casa con historial; recordatorios del núcleo = avisos sueltos. ¿Te encaja, o esperabas un único gestor de tareas del hogar?
8. **Sugerir marcados a partir del ticket (RF-LIS-35).** *Resuelta (2026-12-20):* futuro. Texto original: respeta el principio de que la lista no genera gastos (es el ticket el que marca la lista), pero acopla ligeramente los dos módulos por evento. ¿Interesa para v1 o se deja en futuro?
9. **Que otros módulos añadan a la compra (RF-LIS-36).** *Resuelta (2026-12-20, `0014`):* sí, en v1 (fase 6a), con el puerto `listTarget` del núcleo y siempre con confirmación. Texto original: «Se acaba el pienso» o «comprar filtro» como propuesta en la lista de la compra. ¿Lo quieres? Exige un puerto nuevo en el núcleo.
10. **Invitados en hogares efímeros.** *Sin objeto por ahora (`0008`, punto 4):* los hogares efímeros con invitados están aplazados sin fecha; la pregunta vuelve si se retoman (RF-LIS-37).
11. **Pasillos.** *Resuelta (2026-12-20):* los 9, con orden por hogar en v1 (RF-LIS-27); por tienda, futuro (RF-LIS-39). Texto original: ¿Te sirven los 9 actuales con orden configurable (v1), o necesitas orden distinto por supermercado (futuro)?
12. **Hora de las listas recurrentes.** *Resuelta (2026-12-20):* fija a las 06:00. Texto original: fijada a las 06:00 locales. ¿Suficiente o debe ser configurable por lista?
13. **Lista «Compra» en un hogar nuevo.** *Resuelta (2026-12-20):* se crea también al crear el hogar (RF-LIS-06 CA3).
14. **Refresco entre sesiones en el MVP.** *Resuelta (2026-12-20):* basta el sondeo, 10 s en la web y 15 s en la aplicación; SSE es v1 (RF-LIS-16).
15. **Contenido del widget «Listas».** *Resuelta en la web (2026-12-25):* lo que pide RF-LIS-30 CA1, hasta 3 con pendientes y el contador «Asignado a mí». La aplicación enseña aún las 5 primeras listas: ¿se iguala?

Asuntos técnicos a confirmar con el equipo de arquitectura (no requieren al usuario):

- **Ruta `/lists/lists`**: resultado literal de la convención `<moduleId>/<recurso-plural>`; se puede aceptar o declarar una excepción.
- **Autorización de temas SSE por módulo** (apartado 8.5), necesaria para las listas privadas. La visibilidad de la actividad (apartado 9.1) ya existe.
- **Sincronización y visibilidad** (apartado 6.6). *Resuelta (2026-12-20, `docs/cambios/2026-12-20-sincronizacion-y-replica.md`):* `/sync` entrega como `DELETE` lo que el `SyncProvider` ya no devuelve a ese miembro y no revela identificadores de listas privadas ajenas. Los tipos que no son entidades del descriptor (`listSection`, `listAisle`, `itemHistory`) se declaran en `SyncProvider.entities` con su tabla.
- **`id` de cliente repetido**: `05-clientes-y-api.md` (6.4) dice que si el `id` ya existe en el hogar con el mismo contenido se devuelve el existente; aquí se mantiene además 409 `ID_CONFLICT` para el resto de casos.
- **Pantalla encendida en la aplicación** (RF-LIS-19 CA2): hace falta un módulo nativo (p. ej. `expo-keep-awake`) que no figura en `01-stack.md`; debe añadirse al stack y exponerse desde `apps/mobile/src/core`.
- **Ruta `/lists/items/{itemId}`** como `href` de `listItem`: necesaria porque `EntityDef.href` solo recibe el identificador de la entidad.
- **Paridad en la aplicación**: se propone que la edición de plantillas y la configuración de pasillos sean `solo web`.
- **`SETTLING`**: se asume que no bloquea escrituras en Listas, a diferencia de killbill.
