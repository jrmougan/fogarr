# 04 · Módulo de Mascotas (`pets`)

> Especificación de producto y técnica. Módulo **NUEVO**: no existe nada equivalente en killbill, así que todo lo descrito aquí es funcionalidad nueva y no hay migración de datos. Respeta los documentos normativos de `docs/arquitectura/` en su revisión 3 (stack, contrato de módulo, tenancy, convenciones, clientes y API; servidor Hono + web React/Vite + aplicación Expo, decisión en `docs/decisiones/0003-servidor-hono-y-web-vite.md`): fogarr tiene **web, Android e iOS**, y este módulo se especifica para los tres clientes. Identificador de módulo: `pets`. Prefijo de requisitos: `RF-MAS`.
>
> Vocabulario: **web** es la interfaz de navegador (`apps/web`, una aplicación React + Vite de una sola página que el servidor sirve como ficheros estáticos y que lee y escribe solo por la API); **aplicación** es la aplicación nativa de Android e iOS (`apps/mobile`, un solo código). Cuando un requisito dice «el móvil» sin más, vale para la web abierta en un teléfono y para la aplicación.

## 1. Propósito y alcance

Reunir en un solo sitio todo lo que el hogar necesita saber y hacer por sus animales: quiénes son, qué les toca (vacunas, desparasitaciones, medicación, revisiones), quién se ocupa de qué, dónde están sus papeles, cuánto cuestan y cuándo hay que volver a comprar pienso o arena.

### Qué entra

- Ficha de la mascota: especie, raza, sexo, nacimiento, identificación (microchip, pasaporte, registro), foto, estado y peso histórico.
- Cartilla sanitaria: vacunas, desparasitaciones internas y externas, pautas preventivas configurables, tratamientos y medicación con pauta y registro de tomas.
- Visitas al veterinario (programadas y pasadas) con informe, adjuntos y coste.
- Contactos para mascotas (clínica, urgencias, peluquería, residencia, cuidador, aseguradora, tienda), tomados de la agenda única del hogar, que es del núcleo.
- Seguros (responsabilidad civil, salud) con renovación y pagos.
- Documentos (pasaporte, cartilla, certificado de microchip, pedigrí, contrato de adopción) con caducidad, guardados en el archivador del núcleo y visibles en la ficha.
- Alimentación (dieta vigente e historial) y suministros de compra recurrente (pienso, arena, antiparasitarios) con aviso de reposición.
- Rutinas de cuidado repartidas entre miembros (paseos, comidas, arenero) y registro de «hecho», sobre los recordatorios y los turnos del núcleo.
- Servicios no veterinarios y otros gastos (peluquería, residencia, adiestramiento).
- Gastos por mascota mediante el servicio `costs` del núcleo, funcione o no el módulo de Gastos.
- Recordatorios, calendario, panel del hogar, búsqueda, exportación y herramientas MCP.

### Qué no entra

- **Normativa codificada.** El módulo no sabe qué es obligatorio en cada comunidad autónoma ni lo valida. Ofrece plantillas editables y casillas «obligatoria en mi zona» que decide el hogar (apartado 3.3).
- Consejo veterinario, cálculo de dosis o diagnóstico. Las dosis son texto que escribe el usuario.
- Integración con registros oficiales (REIAC, registros autonómicos), clínicas o aseguradoras.
- Cría, camadas, genealogía, exposiciones y gestión de protectoras o criaderos.
- Localización GPS, collares inteligentes y dispositivos (comederos, areneros conectados).
- Reparto del gasto entre miembros: se hace siempre en Gastos (regla 1 de `02-arquitectura-modular.md`, apartado 6.8).
- Animales de explotación ganadera.

### Disponibilidad

- Disponible en hogares `HOME`, `PERSONAL` y `GROUP` (`allowedHouseholdTypes: ["HOME", "PERSONAL", "GROUP"]`), activado por defecto solo en `HOME` (`defaultEnabled: { HOME: true }`): en un hogar personal o en un grupo lo activa a mano un administrador.
- Hogar `SETTLING` («Saldando cuentas»): se escribe con normalidad. Un coste con «Añadir a Gastos» queda `UNLINKED`, porque Gastos no admite gastos nuevos (RF-NUC-129), y la visita, la compra o el servicio se guarda igual. Lo que no se puede es cambiar el importe, la fecha o el pagador de un coste que ya tiene gasto: se impide con un mensaje (RF-NUC-128).
- Hogar `ARCHIVED`: solo lectura. Módulo desactivado: 404 en páginas y API, recordatorios en pausa, datos intactos.

### Clientes y entrega

- **Web**: completa. Todo lo que describe este documento se puede hacer en la web.
- **Aplicación (Android e iOS)**: cubre el uso diario (consultar fichas y papeles, marcar rutinas y tomas, registrar vacunas, visitas, pesos y compras, recibir avisos). Cada pantalla del apartado 6 está marcada `web + app` o `solo web`; las `solo web` se abren desde la aplicación con la pantalla estándar «Abrir en la web».
- **Sin conexión**: solo en la aplicación y con nivel `queue`: lectura de lo último consultado y cola para dos operaciones, marcar una toma y marcar una rutina (apartado 6.2). La web requiere conexión.
- **Orden de construcción**: Mascotas es la fase 6d, anterior a la publicación en las tiendas (`docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`). **No empieza hasta terminar la fase 6a** (núcleo para los módulos), porque hasta sus requisitos MVP dependen de servicios que el núcleo entrega en ella: recordatorios y agenda (RF-NUC-80 a RF-NUC-87), turnos y rutinas (RF-NUC-168 y RF-NUC-169), costes (RF-NUC-125 a RF-NUC-129), contactos (RF-NUC-165 y RF-NUC-166), archivador (RF-NUC-76 y RF-NUC-167), propuestas a Listas (RF-NUC-170 y RF-NUC-171) y servidor MCP (RF-NUC-143). Se aplica la definición de «terminado» de `05-clientes-y-api.md` (apartado 8.1): contrato + servidor + web + pantallas `web + app` de la aplicación + textos en `es`; además, cada función se entrega con sus herramientas MCP desde el primer día (apartado 5.3). Hasta que el módulo esté en el registro de la aplicación (`apps/mobile/src/modules/registry.ts`), la aplicación lo lista en «Más» y lo abre en la web. Las prioridades MVP / v1 / futuro del apartado 3 ordenan el trabajo **dentro** del módulo y valen para los dos clientes.

## 2. Personas y casos de uso

| Persona | Descripción | Necesidad principal |
|---|---|---|
| **Responsable principal** (rol `MEMBER` o superior) | Quien lleva la cartilla y va al veterinario | No olvidar vacunas ni desparasitaciones; tener los papeles a mano en la consulta |
| **Conviviente** (`MEMBER`) | Pareja, hijo adulto, compañero | Saber si el animal ya ha comido o salido; apuntar lo que hace; saber qué le toca esta semana |
| **Menor o cuidador puntual** (`LIMITED`) | Hijo menor, abuela, canguro de mascotas con cuenta limitada | Ver la ficha y, si un administrador le concede acceso `WRITE` al módulo, marcar rutinas y tomas, sin tocar datos sanitarios ni ver costes |
| **Administrador del hogar** (`ADMIN`, `OWNER`) | Configura el módulo | Ajustes, plantillas de pautas, borrados |
| **Agente MCP** | Asistente con clave de API | Consultar próximos cuidados y registrar pesos, tomas o compras por voz o chat |

Casos de uso principales:

1. **CU-1 Alta rápida.** Doy de alta a «Nube» (gata, nacida en 2021, microchip) con una foto desde el móvil en menos de un minuto y elijo qué pautas preventivas sugeridas quiero.
2. **CU-2 Vacuna puesta.** Salgo del veterinario, registro la vacuna (fecha, producto, lote, foto de la pegatina) y el módulo me propone la próxima fecha y crea el recordatorio.
3. **CU-3 Tratamiento.** El veterinario receta un antibiótico cada 12 horas durante 10 días: creo la medicación y cada miembro recibe el aviso y marca la toma; nadie la duplica, y la que nadie marcó queda «sin confirmar» hasta que alguien lo aclara.
4. **CU-4 «¿Ha comido?»** Llego a casa, abro «Hoy» y veo que la cena la marcó otro miembro a las 20:10.
5. **CU-5 Turnos.** Los paseos de la mañana rotan por semanas entre tres miembros; cada uno ve cuándo le toca.
6. **CU-6 Visita con gasto.** Registro la visita (motivo, diagnóstico, factura adjunta, 85,00 €) y el gasto aparece en Gastos para repartirlo.
7. **CU-7 Pienso.** Compro un saco de 12 kg; el módulo estima cuándo se acaba y me avisa una semana antes y propone añadirlo a la lista de la compra; no se añade nada hasta que alguien lo confirma.
8. **CU-8 Papeles.** En la residencia me piden la cartilla y el seguro: los abro desde la ficha.
9. **CU-9 Cuidador.** Me voy de viaje: comparto la «ficha para cuidadores» (rutinas, dieta, medicación, veterinario de urgencias) en PDF o imprimible.
10. **CU-10 Cuánto cuesta.** Consulto el gasto anual por mascota desglosado por tipo.
11. **CU-11 Despedida.** Una mascota fallece: se marca el estado, se cancelan recordatorios y rutinas y su historial se conserva.

## 3. Requisitos funcionales

Prioridades: **MVP** (primera versión utilizable), **v1** (versión 1.0 pública), **futuro** (no comprometido). Todo es NUEVO respecto a killbill.

### 3.1 Ficha de la mascota

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-01 | Crear, editar y listar mascotas del hogar | MVP | (a) Solo `name` y `speciesKey` son obligatorios. (b) La lista muestra foto, nombre, especie, edad y el próximo cuidado pendiente. (c) Un miembro de otro hogar recibe 404 al pedir la mascota por su identificador. (d) La creación exige conexión: no es `offline`, así que no atiende `Idempotency-Key` |
| RF-MAS-02 | Especie desde catálogo de sistema con opción libre | MVP | (a) Catálogo de claves estables traducidas por i18n (`pets.species.<key>`): `dog`, `cat`, `rabbit`, `ferret`, `rodent`, `bird`, `fish`, `reptile`, `horse`, `other`. (b) Con `other` es obligatorio `speciesCustom`. (c) La raza es texto libre |
| RF-MAS-03 | Nacimiento exacto o aproximado y cálculo de edad | MVP | (a) `birthDate` es fecha civil; con `isBirthDateApproximate = true` la interfaz muestra «≈ 4 años». (b) La edad se calcula con `todayIn(household.timezone)`; no cambia según la zona del navegador |
| RF-MAS-04 | Datos de identificación: microchip, fecha y lugar de implantación, pasaporte, registro | MVP | (a) `microchipNumber` admite solo dígitos y letras, 9–20 caracteres, se guarda sin espacios. (b) No puede haber dos mascotas del mismo hogar con el mismo microchip (409 `PET_MICROCHIP_DUPLICATED`). (c) Si la especie está en `identificationRequiredSpecies` de los ajustes y no hay microchip, la ficha muestra un aviso no bloqueante «Falta la identificación». (d) Quitar la especie de los ajustes hace desaparecer el aviso |
| RF-MAS-05 | Foto de la mascota | MVP | (a) Se sube con `<AttachmentUploader role="avatar" capture />` y se enlaza a la entidad `pet`. (b) Cambiar la foto desenlaza la anterior. (c) Sin foto se muestra el icono de la especie |
| RF-MAS-06 | Historial de peso | MVP | (a) Alta de pesaje con fecha (por defecto hoy) y peso en kg con hasta 3 decimales, guardado en gramos. (b) Gráfica temporal y variación respecto al pesaje anterior. (c) Registrar el peso en una visita crea el mismo pesaje (uno solo por visita). (d) Peso ≤ 0 → 422 |
| RF-MAS-07 | Estado vital: activa, fallecida, cedida, perdida | MVP | (a) Pasar a `DECEASED` o `REHOMED` exige confirmación, cancela recordatorios (`cancelFor`), desactiva rutinas, medicaciones y pautas, archiva sus documentos (lo que cancela sus avisos de caducidad) y mueve la mascota a «Anteriores». (b) El historial sigue siendo consultable. (c) Volver a `ACTIVE` no reactiva nada automáticamente, salvo los documentos que se archivaron con ella, que vuelven (`restoreDocumentsFor`): ofrece revisar pautas |
| RF-MAS-08 | Datos de salud fijos: sexo, esterilización, alergias, condiciones crónicas, notas | MVP | Alergias y condiciones aparecen destacadas en la cabecera de la ficha y en la ficha para cuidadores |
| RF-MAS-09 | Borrado definitivo de una mascota | v1 | (a) Solo `ADMIN`. (b) Exige escribir el nombre. (c) Borra en cascada los datos del módulo, cancela recordatorios, borra los turnos de sus rutinas y sus documentos del archivador (`removeDocumentsFor`), desenlaza adjuntos y llama a `removeCost` por cada coste (los gastos ya creados en Gastos se conservan salvo que se marque «Borrar también sus gastos», desmarcado por defecto; los ya liquidados no se borran nunca). (d) Se recomienda en pantalla usar el cambio de estado en su lugar |
| RF-MAS-10 | Peso objetivo y aviso de desviación | futuro | Aviso si los dos últimos pesajes se desvían más de un porcentaje configurable |
| RF-MAS-11 | Cumpleaños en el calendario | v1 | Si el ajuste `birthdayReminders` está activo y la fecha no es aproximada, el cumpleaños aparece en el calendario (proveedor, no recordatorio) |

### 3.2 Cartilla sanitaria: vacunas y desparasitaciones

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-20 | Registrar una vacuna administrada | MVP | (a) Campos: fecha, nombre, enfermedades cubiertas (claves o texto), producto, fabricante, lote, veterinario o clínica, validez hasta, notas, adjuntos (foto de la pegatina). (b) Fecha futura → 422. (c) Emite `pets.vaccination.recorded` |
| RF-MAS-21 | Registrar una desparasitación interna o externa | MVP | (a) Campos: fecha, tipo (`INTERNAL`, `EXTERNAL`, `BOTH`), producto, presentación (comprimido, pipeta, collar, inyectable), peso en el momento (opcional), protección hasta. (b) Emite `pets.deworming.recorded` |
| RF-MAS-22 | Cartilla cronológica por mascota | MVP | Vista única con vacunas, desparasitaciones, visitas y tratamientos ordenados por fecha descendente, filtrable por tipo y paginada por cursor |
| RF-MAS-23 | Exportar la cartilla | v1 | Página imprimible (y PDF desde el navegador) con identificación, vacunas, desparasitaciones y tratamientos vigentes, en el idioma del usuario. Pantalla `solo web`: la aplicación la abre en el navegador del sistema |
| RF-MAS-24 | Cargar historial previo en bloque | v1 | Formulario de varias filas para volcar la cartilla en papel (fecha + nombre), sin crear recordatorios de fechas ya pasadas. Pantalla `solo web` |

### 3.3 Pautas preventivas configurables (contexto normativo)

Una **pauta preventiva** (`carePlan`) es «a esta mascota le toca X cada N meses». Es el mecanismo que sustituye a cualquier regla legal codificada.

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-30 | Crear pautas por mascota: tipo, nombre, periodicidad, antelaciones, obligatoriedad | MVP | (a) Periodicidad = entero ≥ 1 + unidad (`DAY`, `WEEK`, `MONTH`, `YEAR`). (b) Cada pauta activa con `nextDueDate` tiene exactamente un recordatorio del núcleo (`dedupeKey = pets:carePlan:<id>`). (c) Editar la periodicidad recalcula `nextDueDate` desde `lastDoneOn` y actualiza el recordatorio |
| RF-MAS-31 | Enlazar un registro (vacuna, desparasitación, visita) con su pauta | MVP | (a) Al guardar el registro con `carePlanId`, `lastDoneOn` = fecha del registro y `nextDueDate` = fecha + periodicidad (o la «validez hasta» si el usuario la indicó). (b) El recordatorio pendiente se completa y se crea el siguiente. Marcarlo «Hecho» desde Recordatorios, la agenda o el aviso abre el formulario del registro (vacuna, desparasitación o visita, según el tipo de pauta), con la pauta y la fecha de hoy puestas: guardarlo lo cierra; cancelar lo deja pendiente (RF-NUC-175). (c) El formulario propone la pauta que coincide por tipo y clave |
| RF-MAS-32 | Plantillas de pautas sugeridas al dar de alta | MVP | (a) Las plantillas viven en código (`domain/care-plan-templates.ts`) con clave estable y texto i18n, agrupadas por especie y por conjunto (`templateSet`). (b) Son **sugerencias desmarcables**: nada se crea sin que el usuario lo acepte. (c) Con `templateSet = "none"` no se sugiere nada. (d) Toda plantilla es editable una vez creada (periodicidad, nombre, obligatoriedad). (e) Ningún conjunto se publica sin que alguien lo haya revisado: hasta entonces solo se ofrece `"none"` y cada hogar crea sus pautas |
| RF-MAS-33 | Marca «obligatoria en mi zona» decidida por el hogar | MVP | (a) `isRequired` es un booleano informativo que el usuario activa por pauta; ninguna plantilla lo trae activado. (b) Las pautas marcadas se muestran con distintivo y, vencidas, encabezan la lista de pendientes. (c) El módulo no bloquea ninguna acción por incumplimiento |
| RF-MAS-34 | Ajustes del módulo por hogar para el contexto normativo | MVP | (a) `identificationRequiredSpecies` (por defecto `["dog","cat","ferret"]`, editable). (b) `templateSet` (por defecto `"none"`; `"es"` se ofrece cuando su contenido esté revisado, RF-MAS-32 e). (c) `regionNote`: texto libre que el hogar escribe (p. ej. «Galicia: revisar antirrábica») y se muestra en la pantalla de pautas. (d) Cambiar los ajustes no modifica pautas ya creadas |
| RF-MAS-35 | Copiar pautas de otra mascota del hogar | v1 | Crea pautas nuevas sin fechas; el usuario fija la última realización |
| RF-MAS-36 | Conjuntos de plantillas aportados por la comunidad (otros países o regiones) | futuro | Nuevos `templateSet` como ficheros de datos, sin cambios de esquema |

Nota de contexto (no normativa del producto): en España la identificación de perros, gatos y hurones es obligatoria, y la exigencia y periodicidad de la vacuna antirrábica dependen de cada comunidad autónoma y cambian con el tiempo. Por eso el producto se limita a (1) avisar de la falta de microchip según una lista de especies configurable y (2) ofrecer la antirrábica, cuando haya un conjunto de plantillas revisado, como plantilla con periodicidad editable y la casilla «obligatoria en mi zona» sin marcar. La interfaz incluye junto a ambos un texto fijo: «Comprueba la normativa de tu comunidad o pregunta a tu veterinario».

### 3.4 Tratamientos y medicación

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-40 | Crear una medicación o tratamiento con pauta | MVP | (a) Campos: nombre, motivo, dosis (texto), vía, pauta, fecha de inicio, fecha de fin (vacía = crónico), con o sin comida, instrucciones, visita de origen. (b) Tipos de pauta: `DAILY_TIMES` (horas fijas del día), `EVERY_N_HOURS`, `EVERY_N_DAYS`, `AS_NEEDED`. (c) `DAILY_TIMES` exige al menos una hora; `EVERY_N_*` exige intervalo ≥ 1 |
| RF-MAS-41 | Generar los avisos de toma | MVP | (a) `DAILY_TIMES`: un recordatorio recurrente diario por cada hora, en la zona del hogar, hasta `endDate`. (b) `EVERY_N_HOURS` con N divisor de 24 se convierte en horas fijas a partir de la primera toma; en otro caso, y en `EVERY_N_DAYS`, el módulo crea solo el recordatorio de la **siguiente** toma y, al registrarla o al quedar sin confirmar (RF-MAS-46), calcula y crea la posterior. (c) `AS_NEEDED` no genera avisos. (d) Antelación `[0]`: avisa a la hora. Aparte de ese, una toma solo puede dar un aviso más: el de «sin confirmar» (RF-MAS-46) |
| RF-MAS-42 | Registrar una toma (dada u omitida) | MVP | (a) Un toque desde «Hoy», la ficha o la notificación (la notificación dentro de fogarr ofrece «Hecho»; el aviso push de la aplicación abre la pantalla de la medicación con las tomas de hoy, sin botones de acción en el propio aviso en v1). (b) Dos miembros que marcan la misma toma a la vez producen **una** sola fila (unicidad `medicationId + scheduledAt`, operación condicional); el segundo ve «Ya la dio Ana a las 20:10», también si la marcó sin conexión y su operación llega después (RF-MAS-42 e). (c) Completar el recordatorio desde el núcleo registra la toma (evento `core.reminder.completed`). (d) Se puede registrar una toma no programada. (e) En la aplicación se puede marcar sin conexión: `medicationDoses.create` se encola con su `Idempotency-Key`; si al enviarse la toma ya la había marcado otro miembro, no se duplica, se conserva la primera, se informa de quién la dio y cuándo, y la operación sale de la cola sin quedar como fallida |
| RF-MAS-43 | Pausar, reanudar y finalizar | MVP | (a) Pausar o finalizar cancela las tomas que aún no han llegado a su hora; las que ya habían llegado y nadie marcó quedan sin confirmar (RF-MAS-46). (b) Pasada `endDate` un trabajo cambia el estado a `COMPLETED`, con el mismo efecto. (c) El historial de tomas se conserva |
| RF-MAS-44 | Cumplimiento del tratamiento | v1 | La ficha de la medicación muestra tomas dadas / previstas, las omitidas y, aparte, las sin confirmar, que no cuentan como dadas ni como omitidas |
| RF-MAS-45 | Existencias del medicamento y aviso de reposición | futuro | Unidades restantes descontadas por toma |
| RF-MAS-46 | Tomas sin confirmar | MVP | (a) Una toma que nadie marca **no se omite sola**: cuando llega la hora de la siguiente toma prevista de esa medicación pasa a «Sin confirmar» (RF-NUC-169 j). La última de un tratamiento, cuando habría llegado la siguiente. (b) Sigue visible, sin caducar, en «Hoy» (arriba, sea del día que sea), en la ficha de la medicación y en el widget, hasta que alguien la marca «Dada» u «Omitida». (c) Si se acumulan varias, cada una aparece por separado con su día y su hora, de la más antigua a la más reciente, y con el total; se marcan una a una y marcar una no cambia las demás ni la siguiente prevista. (d) Al quedar sin confirmar se envía **un** aviso por toma, a los mismos destinatarios que el de su hora, y no se repite: tres tomas sin confirmar son tres avisos. (e) Marcarla antes de que llegue la siguiente evita ese aviso. (f) «Dada» pregunta cuándo se dio y propone la hora PREVISTA, no la de ahora; se puede cambiar (`loggedAt`, ni futuro ni más de un día antes de su hora). Sin `loggedAt` queda a la prevista, igual que al completarla desde los recordatorios (RF-NUC-169 j); por MCP hay que decirla. Una toma pendiente se sigue marcando con un toque. (g) En las pautas por intervalo, la posterior se crea a la hora prevista más el intervalo y avisa a su hora; marcar después la que quedó sin confirmar no la mueve. (h) Deshacer la marca de una toma programada la devuelve a sin confirmar, sin aviso nuevo; si su hora aún no ha llegado, vuelve a estar pendiente y avisa a su hora. (i) Pausar o finalizar la medicación las conserva; borrar la medicación, o que la mascota deje de estar activa, las retira |

### 3.5 Visitas al veterinario

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-50 | Programar una visita | MVP | (a) Fecha obligatoria, hora opcional, clínica, motivo. (b) Crea un recordatorio (`dueAt` si hay hora, `dueDate` si no) con `dedupeKey = pets:vetVisit:<id>`; aparece en el calendario del hogar. (c) Cambiar la fecha actualiza el recordatorio; cancelar lo cancela |
| RF-MAS-51 | Registrar una visita realizada | MVP | (a) Campos: fecha, clínica y profesional, motivo, diagnóstico, notas, peso, adjuntos (informe, analítica, factura), coste. (b) Desde la visita se pueden añadir vacunas, desparasitaciones y medicaciones, que quedan enlazadas (`visitId`). (c) Una visita programada se convierte en realizada sin duplicarse. (d) Emite `pets.vetVisit.completed` |
| RF-MAS-52 | Revisión de seguimiento | MVP | Indicar «volver el…» crea un recordatorio `pets.vetVisit.followUp` con acceso directo a «Programar visita» |
| ~~RF-MAS-53~~ | Retirado: el coste de la visita lo define RF-MAS-110, que decía lo mismo | MVP | |
| RF-MAS-54 | Extraer datos de la factura o informe con OCR | futuro | Depende de que el núcleo exponga el OCR como servicio (hoy es interno de Gastos) |

### 3.6 Contactos

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-60 | Contactos de la agenda del hogar en Mascotas | MVP | (a) El módulo no tiene agenda propia: usa la del núcleo (RF-NUC-165) con las clases `vetClinic`, `vetEmergency`, `groomer`, `petBoarding`, `petSitter`, `petTrainer`, `petShop`, `breederShelter`, `insurer` y `other`. (b) Donde hay que indicar un contacto (veterinario habitual, visita, vacuna, desparasitación, póliza, suministro, servicio) se elige con `<ContactPicker>`, filtrado por las clases que encajan y con alta al vuelo (RF-NUC-166). Se guarda solo la referencia, nunca una copia del nombre ni del teléfono. (c) Teléfono, correo y dirección se abren con `tel:`, `mailto:` y el mapa del dispositivo |
| RF-MAS-61 | Veterinario habitual por mascota | MVP | La ficha muestra el contacto con botón de llamada; se propone por defecto en visitas y vacunas |
| RF-MAS-62 | No se puede borrar un contacto en uso sin aviso | MVP | (a) El borrado lo hace el núcleo (RF-NUC-166); Mascotas aporta cuántos registros suyos lo usan y cuáles son (`providers.contactUsage`), visibles solo para quien tiene acceso al módulo. (b) Al confirmarlo, las referencias quedan a `NULL` (`SetNull`); archivar el contacto las conserva |
| ~~RF-MAS-63~~ | Retirado: lo sustituyen RF-NUC-165 y RF-NUC-166 (agenda única del hogar en el núcleo) | futuro | |

### 3.7 Seguro

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-70 | Registrar pólizas | v1 | (a) Campos: aseguradora, número, tipo (`LIABILITY`, `HEALTH`, `COMBINED`, `OTHER`), inicio, renovación, prima, frecuencia de pago, capital, franquicia, teléfono de siniestros, renovación automática. (b) Una póliza cubre una o varias mascotas del hogar. (c) Admite adjuntos (condiciones, recibo) |
| RF-MAS-71 | Aviso de renovación | v1 | Recordatorio `pets.insurance.renewal` con antelaciones por defecto 30 y 7 días; al completarlo, la fecha de renovación avanza un año si `autoRenews`; `insurancePolicies.renew` hace lo mismo desde la póliza |
| RF-MAS-72 | Registrar el pago de la prima como coste | v1 | Crea un `serviceRecord` de tipo `INSURANCE_PREMIUM` enlazado a la póliza (RF-MAS-112) |
| RF-MAS-73 | Siniestros y reembolsos | futuro | |

### 3.8 Documentos

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-80 | Guardar documentos por mascota | MVP | (a) Son documentos del archivador del núcleo con la mascota como sujeto (RF-NUC-167): se ven en la ficha y en `/h/{id}/documents`, sin tabla propia. (b) Tipos que declara el módulo: pasaporte, cartilla sanitaria, certificado de microchip, inscripción en registro o censo, póliza, pedigrí, contrato de adopción o compra, licencia, analítica y receta; además, «otro», del núcleo. (c) Uno o varios ficheros por documento (imagen o PDF). (d) Desde el móvil se puede fotografiar directamente (web: `<input capture>`; aplicación: cámara del sistema o galería); elegir y ver PDF en la aplicación lo aporta RF-NUC-173. (e) Los de tipo póliza no los ve un `LIMITED`, ni en la ficha ni en el archivador |
| RF-MAS-81 | Caducidad con aviso | MVP | Un documento con `expiresOn` avisa 30 y 7 días antes; quitar la fecha o archivarlo cancela el aviso. El recordatorio (`core.document.expiry`) lo crea el núcleo (RF-NUC-75, RF-NUC-167), no el módulo |
| RF-MAS-82 | Acceso rápido | MVP | La cabecera de la ficha enlaza al pasaporte y a la cartilla (documentos de tipo `pets.passport` y `pets.healthBooklet`) si existen; los documentos se ven sin descargar (imágenes) o se descargan (PDF) según las reglas del núcleo |

### 3.9 Alimentación y compras recurrentes

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-90 | Dieta vigente e historial | v1 | (a) Campos: alimento, marca, tipo, cantidad diaria en gramos, número de comidas, horas, notas. (b) Crear una dieta nueva cierra la anterior (`endDate`). (c) Solo hay una dieta abierta por mascota |
| RF-MAS-91 | Suministros recurrentes | v1 | (a) Campos: nombre, categoría (alimento, arena, antiparasitario, higiene, premios, otro), mascota o «todas», tamaño del envase y unidad, consumo diario, modo de reposición, antelación, tienda habitual, precio habitual. (b) Modos: `ESTIMATED` (envase ÷ consumo diario), `FIXED_INTERVAL` (cada N días), `MANUAL` (sin aviso). (c) Con compras apuntadas ya no pasa a otra mascota. (d) Uno de «todas» no avisa ni se propone mientras no quede ninguna mascota en casa |
| RF-MAS-92 | Registrar una compra | v1 | (a) Fecha, número de envases, coste opcional. Repetir el envío tras un corte, con el `id` que el formulario genera al abrirse, devuelve la misma compra sin otro gasto; con otros datos, 409 `PET_RECORD_ALREADY_SAVED`. (b) Recalcula `estimatedRunOutDate`: en `ESTIMATED`, `max(fecha de compra, agotamiento previo) + envases × tamaño ÷ consumo diario` redondeado hacia abajo; en `FIXED_INTERVAL`, fecha + N días. Cada compra guarda los días que cubre con la regla de cuando se apunta: cambiar el envase, el consumo o el modo solo recalcula la última. (c) Actualiza el recordatorio `pets.supply.restock` (`dedupeKey = pets:supply:<id>`) a `estimatedRunOutDate − leadDays` |
| RF-MAS-93 | Proponer la reposición a la lista de la compra | v1 | (a) El día del aviso (o al completarlo), el módulo deja una propuesta pendiente con el nombre del suministro (RF-NUC-170), una sola vez por ciclo de compra; se ve en Listas y en la ficha del suministro. (b) Al pulsar «Añadir a la lista» se abre la confirmación con el texto, la cantidad y la lista de destino ya rellenos; cancelar no deja nada nuevo (si ya había una propuesta pendiente, sigue como estaba). (c) Nada entra en una lista sin que alguien lo confirme (RF-NUC-171), y dos propuestas del mismo suministro no se acumulan. (d) Registrar la compra retira la propuesta pendiente; también se retira si el suministro cambia de nombre o su aviso pasa a más adelante, y vuelve cuando toque. (e) Sin Listas activo no hay propuesta ni botón, y el aviso llega igualmente como recordatorio. Mascotas no importa nada de Listas |
| RF-MAS-94 | Cerrar el ciclo desde la lista de la compra | futuro | Marcar el producto en Listas registraría la compra en Mascotas (requiere un evento de Listas) |

### 3.10 Reparto de cuidados

El módulo no tiene motor propio de repeticiones ni de turnos: cada hora de una rutina es una serie de recordatorios de rutina del núcleo (RF-NUC-169) y la rotación es la del núcleo (RF-NUC-168). Mascotas guarda qué hay que hacer y quién lo ha hecho.

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-100 | Definir rutinas de cuidado | MVP | (a) Campos: título, tipo (comida, paseo, arenero o limpieza, cepillado, juego, otro), mascota o «todas», días de la semana, horas del día, aviso si no se marca (RF-MAS-104) y «Mostrar en el calendario». (b) Al menos una hora y un día. (c) Cada hora crea una serie de recordatorios del núcleo (`dedupeKey = pets:care:<taskId>:<HH:mm>`); cambiar los días, las horas o los asignados actualiza las series y cancela las de las horas que desaparecen (`cancelByKey`), sin duplicar ninguna. (d) Las ocurrencias sin marcar no se acumulan: al llegar la siguiente, la anterior queda omitida sola. (e) Desactivada por defecto, «Mostrar en el calendario» decide rutina a rutina si sale en la agenda y en «Próximamente». (f) Desactivar o borrar la rutina cancela sus series; borrarla elimina también su rotación y conserva el registro de lo hecho |
| RF-MAS-101 | Asignación fija, por turnos o libre | MVP | (a) `FIXED`: uno o varios miembros. (b) `ROTATION`: lista ordenada de miembros que rota por día o por semana desde una fecha de anclaje. Es una rotación del núcleo (RF-NUC-168) cuya dueña es la rutina y que comparten todas sus horas; a quién le toca sale de la fecha, es igual en cualquier dispositivo y no depende de si se hizo la vez anterior. (c) `ANYONE`: sin asignado. (d) Se pueden asignar miembros sin cuenta (no reciben avisos) |
| RF-MAS-102 | Vista «Hoy» con marcado de un toque | MVP | (a) Lista las ocurrencias de hoy de todas las mascotas con hora, responsable y estado. (b) Marcar crea una fila de registro con quién y cuándo y completa el recordatorio de esa ocurrencia en la misma transacción (`complete` con `tx`); desmarcar retira la marca (solo el autor o `MEMBER`+; la fila se conserva con `undoneAt`, y un evento atrasado no la devuelve) pero no reabre el recordatorio: esa ocurrencia vuelve a verse sin marcar y ya no avisa. (c) Marcado simultáneo por dos miembros → una sola fila (unicidad `careTaskId + forDate + slot`). (d) El cambio se propaga a los demás dispositivos en menos de 2 s (tiempo real; en la aplicación, solo con la pantalla en primer plano) o en el siguiente sondeo. (e) Completar el recordatorio desde el núcleo crea la misma fila, una sola vez. (f) En la aplicación se puede marcar sin conexión: `careLogs.create` se encola con su `Idempotency-Key`; si al enviarse ya la había marcado otro miembro, no se duplica, se informa de quién y cuándo, y la operación sale de la cola sin quedar como fallida |
| RF-MAS-103 | Registro de cuidado puntual | MVP | «Paseo extra», «Baño»: registro sin rutina, con hora y nota |
| RF-MAS-104 | Aviso de rutina pendiente | v1 | (a) Las rutinas son recordatorios del núcleo sin antelaciones y ocultos por defecto del calendario: avisan una vez a su hora (RF-NUC-169 f), sin «sigue pendiente». (b) Si la rutina tiene `notifyAfterMinutes`, el núcleo avisa al responsable (o a todos si es libre) cuando pasa ese margen sin marcar, una sola vez por ocurrencia (`overdueNotifyMinutes`, RF-NUC-169). (c) Marcarla antes evita el aviso. (d) Cambiar el margen vale desde la ocurrencia pendiente. El módulo no tiene trabajo ni notificación propios para esto |
| RF-MAS-105 | Reasignación cuando un miembro sale del hogar | v1 | (a) En las rutinas por turnos lo resuelve el núcleo: sale de la rotación y, si era su turno, pasa al siguiente (RF-NUC-168). (b) En las de asignación fija, al consumir `core.member.left` el módulo lo retira; una rutina `FIXED` sin asignados pasa a `ANYONE`, se actualizan sus series y se notifica a los administradores |
| RF-MAS-106 | Intercambio de turnos y ausencias | futuro | Depende de que lo ofrezcan los turnos del núcleo (RF-NUC-168) |
| RF-MAS-107 | Estadísticas de reparto (quién hace qué) | futuro | |

### 3.11 Gastos asociados

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-110 | Coste en visitas veterinarias | MVP | (a) El formulario incluye `<CostField />` del núcleo (importe, fecha, pagador, «Añadir a Gastos»). (b) Guardar llama a `recordCost` con `source = vetVisit`, `subject = pet`, `categoryHint = "pets"`; al gasto pasa solo la factura (`costReceiptRoles`). (c) Con Gastos activo se crea el gasto y se muestra `<CostBadge />` con «Ajustar reparto»; con Gastos inactivo el coste queda `UNLINKED` y cuenta en los totales. (d) Editar el importe en Gastos se refleja en la visita sin intervención (la fuente de verdad es el gasto). (e) Con el hogar en `SETTLING` la visita se guarda y su coste queda `UNLINKED`, con el aviso de RF-NUC-129 |
| RF-MAS-111 | Coste en compras de suministros | v1 | `source = supplyPurchase`; `subject = pet` si el suministro es de una mascota, o el propio `supply` si es compartido |
| RF-MAS-112 | Servicios y otros gastos | v1 | (a) Registro de peluquería, residencia (con fecha de inicio y fin), guardería, paseador, adiestramiento, prima de seguro, tasas, accesorios, otro. (b) Coste con `source = serviceRecord`. (c) **Reserva**: peluquería, residencia, guardería, paseador, adiestramiento y «otro» admiten una fecha futura; se apuntan al reservar y salen en la agenda (de una estancia, solo el primer día cuenta como pendiente en «Próximamente»). Una prima, una tasa o un accesorio, no: 422. (d) El coste lleva la fecha del **pago**, nunca futura (hoy por defecto en una reserva); sin pagar todavía, se deja sin coste y se añade al pagar. Mover la reserva no mueve el pago. Con señal y resto, el servicio lleva el primer pago, y el segundo es un gasto normal imputado a la mascota (RF-NUC-174). (e) **Cancelar**, hasta el día en que empieza, la quita de la agenda y la deja en la lista como cancelada; el gasto se conserva salvo que se diga que se ha devuelto. Después ya no cambia de tipo ni de fechas. (f) Repetir el envío no duplica, como en RF-MAS-92 |
| RF-MAS-113 | Total de gasto por mascota | MVP | (a) La ficha muestra el total del año en curso y de los últimos 12 meses con `sumCostsBySubject`. (b) Desglose por tipo de origen (veterinario, suministros, servicios, seguro). (c) Los importes coinciden al céntimo con los de Gastos cuando hay gasto enlazado |
| RF-MAS-114 | Resumen de gasto del módulo | v1 | Total por mascota y bloque «Compartidos» (suministros y pólizas sin mascota única); no se prorratea entre mascotas |
| RF-MAS-115 | Borrado con coste | MVP | Borrar una visita, compra o servicio llama a `removeCost`; si el gasto enlazado existe, se pregunta si borrarlo también (nunca si está liquidado). Sus documentos del archivador se borran con el registro (RF-NUC-167 e), y antes se dice cuántos son, sin títulos; también los del gasto, si se borra |
| RF-MAS-116 | Imputar a una mascota un gasto ya existente en Gastos (p. ej. creado fotografiando el ticket de la tienda de animales) | v1 (con el módulo) | El mecanismo existe en el núcleo (RF-NUC-174). El módulo declara `costAllocationPermission` en `pet`, aporta `providers.costTargets` y llama a `removeAllocationsFor` al borrar la mascota. El importe suma en los gastos de la mascota |
| RF-MAS-117 | Prorrateo de costes compartidos entre mascotas | futuro | |

### 3.12 Transversales

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-120 | Pendientes por mascota y del hogar | MVP | Lista «Próximos cuidados» (pautas, visitas, renovaciones, caducidades, reposiciones) ordenada por fecha, con los vencidos primero, obtenida de `reminders.listFor` / `listUpcoming` y, para las caducidades, del archivador. Las rutinas no salen aquí: están en «Hoy» |
| RF-MAS-121 | Widgets del panel del hogar | MVP | «Mascotas hoy» (rutinas y tomas pendientes) y «Próximos cuidados» (7 días), en el panel de la web y en el de la aplicación (apartado 8.5) |
| RF-MAS-122 | Ficha para cuidadores | v1 | Página imprimible por mascota: foto, identificación, alergias, dieta, rutinas, medicación activa, veterinario habitual y de urgencias, seguro. Sin costes. Pantalla `solo web` |
| RF-MAS-123 | Búsqueda global | v1 | Proveedor de búsqueda: mascotas por nombre o microchip. Los contactos y los documentos los busca el núcleo |
| RF-MAS-124 | Herramientas MCP | v1 (fase 6d) | (a) Las del apartado 5.3. (b) Cada herramienta se entrega con la función que usa, desde la primera versión del módulo, también las de los requisitos MVP |
| RF-MAS-125 | Exportación y borrado por hogar | v1 | `providers.export` genera `pets.json` con todas las tablas del módulo y la relación de adjuntos; los contactos, los documentos, los recordatorios y los turnos van en `core.json` |
| RF-MAS-126 | Enlace público temporal de la ficha para cuidadores (sin cuenta) | futuro | Token con caducidad, solo lectura |
| RF-MAS-127 | Aviso de mascota perdida con cartel | futuro | |

## 4. Modelo de datos

Migraciones SQL en `apps/server/migrations/pets/`. Convenciones de `02-arquitectura-modular.md` (apartado 5): todas las tablas llevan `id` (cuid), `householdId` NOT NULL con relación a `Household` (`onDelete: Cascade`), `createdAt`, `updatedAt` y al menos un índice que empieza por `householdId`. No se repiten en las tablas siguientes. Salvo indicación, las relaciones internas a `Pet` son `onDelete: Cascade` y las columnas `...MemberId` son relación a `Member` con `onDelete: SetNull` (autoría o asignación; el módulo no tiene filas contables). No hay claves ajenas a otros módulos. Los importes de coste **no** se guardan en el módulo: viven en `core_cost`. Los `id` los genera el servidor, salvo en las dos creaciones `offline: true` (`medicationDoses.create` y `careLogs.create`, apartado 6.2), que admiten el `id` generado por el cliente. Las filas de la base de datos no salen del servidor: los servicios devuelven los tipos de salida del contrato (`domain/types.ts`), y los enumerados siguientes viajan en la API como enumerados abiertos (`openEnum`). Las migraciones siguen `04-convenciones.md` (apartado 5) y `docs/decisiones/0005-capa-de-datos-kysely.md`. Los tipos de columna y los listados de este apartado conservan la notación de Prisma con la que se redactó la especificación (`String?`, `@db.Date`, `model … { }`, `onDelete`): se leen como descripción de las tablas, no como ficheros que existan. Donde dice «SQL manual» es SQL que va en la migración, junto a su tabla. Las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`.

**Punto de partida.** La migración inicial (`pets/0001_init.sql`) solo crea `pets_pet`; el comentario que anuncia `pets_contact` y `pets_document` ya no vale, pero una migración aplicada no se edita. Esas dos tablas no llegaron a crearse. La primera migración de la fase 6d añade a `pets_pet` la columna `primaryVetContactId` y crea el resto del apartado.

Fechas civiles: `@db.Date` (`PlainDate` en la aplicación). Instantes: `@db.Timestamptz(3)`. Horas del día: cadenas `"HH:mm"` interpretadas en `Household.timezone`.

### 4.1 Enumerados

Todos son tipos enumerados de PostgreSQL con nombre `pets_<nombre>`.

| Enumerado | Valores |
|---|---|
| `PetSex` | `MALE`, `FEMALE`, `UNKNOWN` |
| `PetStatus` | `ACTIVE`, `DECEASED`, `REHOMED`, `LOST` |
| `PetIntervalUnit` | `DAY`, `WEEK`, `MONTH`, `YEAR` |
| `PetCarePlanKind` | `VACCINATION`, `DEWORMING_INTERNAL`, `DEWORMING_EXTERNAL`, `CHECKUP`, `OTHER` |
| `PetDewormingType` | `INTERNAL`, `EXTERNAL`, `BOTH` |
| `PetMedicationSchedule` | `DAILY_TIMES`, `EVERY_N_HOURS`, `EVERY_N_DAYS`, `AS_NEEDED` |
| `PetMedicationStatus` | `ACTIVE`, `PAUSED`, `COMPLETED`, `CANCELLED` |
| `PetDoseStatus` | `GIVEN`, `SKIPPED` |
| `PetVisitStatus` | `SCHEDULED`, `COMPLETED`, `CANCELLED` |
| `PetVisitReason` | `CHECKUP`, `VACCINATION`, `ILLNESS`, `EMERGENCY`, `SURGERY`, `DENTAL`, `FOLLOW_UP`, `OTHER` |
| `PetInsuranceType` | `LIABILITY`, `HEALTH`, `COMBINED`, `OTHER` |
| `PetPaymentFrequency` | `MONTHLY`, `QUARTERLY`, `SEMIANNUAL`, `ANNUAL` |
| `PetPolicyStatus` | `ACTIVE`, `EXPIRED`, `CANCELLED` |
| `PetFoodType` | `DRY`, `WET`, `RAW`, `HOMEMADE`, `MIXED`, `OTHER` |
| `PetSupplyCategory` | `FOOD`, `LITTER`, `ANTIPARASITIC`, `HYGIENE`, `TREATS`, `OTHER` |
| `PetSupplyUnit` | `GRAM`, `MILLILITER`, `UNIT` |
| `PetRestockMode` | `ESTIMATED`, `FIXED_INTERVAL`, `MANUAL` |
| `PetServiceKind` | `GROOMING`, `BOARDING`, `DAYCARE`, `WALKING`, `TRAINING`, `INSURANCE_PREMIUM`, `FEE`, `ACCESSORY`, `OTHER` |
| `PetCareTaskKind` | `FEEDING`, `WALK`, `LITTER`, `GROOMING`, `PLAY`, `OTHER` |
| `PetCareAssignment` | `FIXED`, `ROTATION`, `ANYONE` |
| `PetCareLogStatus` | `DONE`, `SKIPPED` |

### 4.2 `Pet` → `pets_pet` (MVP)

| Campo | Tipo | Restricciones y notas |
|---|---|---|
| `name` | `String` | 1–60 caracteres |
| `speciesKey` | `String` | Clave del catálogo en código (RF-MAS-02); validada con zod |
| `speciesCustom` | `String?` | Obligatorio si `speciesKey = "other"` |
| `breed` | `String?` | |
| `sex` | `PetSex` | Por defecto `UNKNOWN` |
| `isNeutered` | `Boolean?` | `NULL` = no se sabe |
| `birthDate` | `DateTime? @db.Date` | No futura |
| `isBirthDateApproximate` | `Boolean` | Por defecto `false` |
| `arrivalDate` | `DateTime? @db.Date` | Adopción o llegada al hogar |
| `description` | `String?` | Capa, color, señas |
| `microchipNumber` | `String?` | Normalizado sin espacios, mayúsculas. Único parcial (abajo) |
| `microchipDate` | `DateTime? @db.Date` | |
| `microchipLocation` | `String?` | Zona de implantación |
| `passportNumber` | `String?` | |
| `registryName`, `registryNumber` | `String?` | Registro o censo donde consta; texto libre |
| `allergies`, `chronicConditions`, `notes` | `String?` | |
| `status` | `PetStatus` | Por defecto `ACTIVE` |
| `statusDate` | `DateTime? @db.Date` | Fecha del cambio de estado |
| `primaryCarerMemberId` | `String?` | `Member`, `SetNull`. Destinatario por defecto de los recordatorios |
| `primaryVetContactId` | `String?` | Contacto de la agenda (`core_contact`), `SetNull` |
| `targetWeightGrams` | `Int?` | Reservado (RF-MAS-10) |
| `archivedAt` | `DateTime? @db.Timestamptz(3)` | Se fija al salir de `ACTIVE` |
| `createdByMemberId` | `String?` | `Member`, `SetNull` |

Índices: `(householdId, status, name)`. SQL manual: índice único parcial `(householdId, microchipNumber) WHERE microchipNumber IS NOT NULL`. La foto no es una columna: es un adjunto enlazado a la entidad `pet` con `role = "avatar"`.

### 4.3 `PetWeightEntry` → `pets_weight_entry` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `measuredOn` | `DateTime @db.Date` | No futura |
| `weightGrams` | `Int` | `CHECK (weightGrams > 0)` |
| `visitId` | `String?` | `PetVetVisit`, `SetNull`. Único cuando no es nulo (un pesaje por visita) |
| `notes` | `String?` | |
| `recordedByMemberId` | `String?` | |

Índice: `(householdId, petId, measuredOn)`.

### 4.4 `PetCarePlan` → `pets_care_plan` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `kind` | `PetCarePlanKind` | |
| `name` | `String` | Texto del usuario o copiado de la plantilla en su idioma |
| `templateKey` | `String?` | Clave de la plantilla de origen (p. ej. `rabies`); sirve para emparejar registros |
| `intervalValue` | `Int` | `CHECK (intervalValue >= 1)` |
| `intervalUnit` | `PetIntervalUnit` | |
| `isRequired` | `Boolean` | Por defecto `false`. Informativo (RF-MAS-33) |
| `lastDoneOn` | `DateTime? @db.Date` | |
| `nextDueDate` | `DateTime? @db.Date` | Calculada desde los registros enlazados, `baselineDoneOn` y `manualDueDate` |
| `baselineDoneOn` | `DateTime? @db.Date` | Última vez dicha a mano, antes de haber registros |
| `manualDueDate` | `DateTime? @db.Date` | Próxima fecha puesta a mano: manda hasta el siguiente registro |
| `leadTimeDays` | `Int[]` | Por defecto `[14, 3]`; se traduce a minutos al llamar a recordatorios |
| `isActive` | `Boolean` | Por defecto `true` |
| `notes` | `String?` | |
| `createdByMemberId` | `String?` | |

Índices: `(householdId, petId, isActive)`, `(householdId, nextDueDate)`.

### 4.5 `PetVaccination` → `pets_vaccination` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `administeredOn` | `DateTime @db.Date` | No futura |
| `name` | `String` | Nombre de la vacuna |
| `targets` | `String[]` | Claves (`rabies`, `parvovirus`…) o texto libre; sin semántica normativa |
| `productName`, `manufacturer`, `batchNumber` | `String?` | |
| `validUntilDate` | `DateTime? @db.Date` | Si existe, manda sobre el cálculo de la pauta |
| `carePlanId` | `String?` | `PetCarePlan`, `SetNull` |
| `visitId` | `String?` | `PetVetVisit`, `SetNull` |
| `contactId` | `String?` | Contacto de la agenda (`core_contact`), `SetNull` |
| `administeredBy` | `String?` | Nombre del profesional, texto |
| `notes` | `String?` | |
| `createdByMemberId` | `String?` | |

Índices: `(householdId, petId, administeredOn)`, `(householdId, carePlanId)`, `(householdId, visitId)`.

### 4.6 `PetDeworming` → `pets_deworming` (MVP)

Igual que `PetVaccination` en `petId`, `administeredOn`, `productName`, `carePlanId`, `visitId`, `contactId`, `notes`, `createdByMemberId`, más:

| Campo | Tipo | Notas |
|---|---|---|
| `type` | `PetDewormingType` | |
| `form` | `String?` | Presentación: comprimido, pipeta, collar, inyectable |
| `weightGrams` | `Int?` | Peso en el momento, `CHECK (> 0)` |
| `protectedUntilDate` | `DateTime? @db.Date` | |

Índices: `(householdId, petId, administeredOn)`, `(householdId, carePlanId)`.

### 4.7 `PetMedication` → `pets_medication` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `name` | `String` | Medicamento o tratamiento |
| `reason` | `String?` | |
| `dose` | `String?` | Texto libre («½ comprimido», «2 ml») |
| `route` | `String?` | Oral, tópica, ótica… |
| `schedule` | `PetMedicationSchedule` | |
| `timesOfDay` | `String[]` | `"HH:mm"`, ordenadas; obligatorio en `DAILY_TIMES` |
| `intervalHours` | `Int?` | Obligatorio en `EVERY_N_HOURS`, `>= 1` |
| `intervalDays` | `Int?` | Obligatorio en `EVERY_N_DAYS`, `>= 1` |
| `startDate` | `DateTime @db.Date` | |
| `firstDoseAt` | `DateTime? @db.Timestamptz(3)` | Ancla de las pautas por intervalo |
| `endDate` | `DateTime? @db.Date` | `NULL` = crónico. `CHECK (endDate >= startDate)` |
| `withFood` | `Boolean?` | |
| `instructions` | `String?` | |
| `status` | `PetMedicationStatus` | Por defecto `ACTIVE` |
| `visitId` | `String?` | `PetVetVisit`, `SetNull` |
| `createdByMemberId` | `String?` | |

SQL manual: `CHECK` de coherencia entre `schedule` y sus campos. Índice: `(householdId, petId, status)`.

### 4.8 `PetMedicationDose` → `pets_medication_dose` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | Desnormalizado para consultas de «Hoy» |
| `medicationId` | `String` | `Cascade` |
| `scheduledAt` | `DateTime? @db.Timestamptz(3)` | `NULL` = toma no programada |
| `status` | `PetDoseStatus` | |
| `loggedAt` | `DateTime @db.Timestamptz(3)` | Momento real de la toma u omisión |
| `loggedByMemberId` | `String?` | |
| `notes` | `String?` | |

Único: `(medicationId, scheduledAt)` (los `NULL` no colisionan). Índice: `(householdId, petId, loggedAt)`.

Una toma **sin confirmar** no tiene fila aquí, ni hay un valor para ella en `PetDoseStatus`: es un recordatorio `pets.medication.dose` en estado `UNCONFIRMED` (`core_reminder`, RF-NUC-169). La fila nace al marcarla, con `scheduledAt` igual al `dueAt` del recordatorio.

### 4.9 `PetVetVisit` → `pets_vet_visit` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `status` | `PetVisitStatus` | |
| `visitDate` | `DateTime @db.Date` | Siempre presente; ordena la cartilla |
| `startsAt` | `DateTime? @db.Timestamptz(3)` | Solo si la cita tiene hora; su fecha civil en la zona del hogar debe coincidir con `visitDate` |
| `reason` | `PetVisitReason` | |
| `reasonText` | `String?` | |
| `contactId` | `String?` | Contacto de la agenda (`core_contact`), `SetNull` |
| `vetName` | `String?` | |
| `diagnosis`, `notes` | `String?` | |
| `followUpDate` | `DateTime? @db.Date` | |
| `carePlanId` | `String?` | Para pautas de tipo `CHECKUP` |
| `createdByMemberId` | `String?` | |

Índices: `(householdId, petId, visitDate)`, `(householdId, status, visitDate)`.

### 4.10 Contactos: sin tabla propia

Los contactos viven en `core_contact` (RF-NUC-165). Las tablas del módulo guardan `primaryVetContactId`, `insurerContactId`, `shopContactId` o `contactId` con clave ajena compuesta `("householdId", "<columna>") → core_contact ("householdId", "id") ON DELETE SET NULL ("<columna>")`. Cada columna lleva un índice que empieza por `householdId`, para contar los usos (`providers.contactUsage`).

### 4.11 Documentos: sin tabla propia

Los documentos viven en `core_document` con `subjectModule = "pets"`, `subjectType = "pet"` y `subjectId` = la mascota (RF-NUC-167). El módulo declara sus tipos en `descriptor.documentKinds`:

| Clave | Tipo | Permiso de lectura añadido |
|---|---|---|
| `pets.passport` | Pasaporte | |
| `pets.healthBooklet` | Cartilla sanitaria | |
| `pets.microchipCertificate` | Certificado de microchip | |
| `pets.registration` | Inscripción en registro o censo | |
| `pets.insurancePolicy` | Póliza | `pets.insurance.read` |
| `pets.pedigree` | Pedigrí | |
| `pets.adoptionContract` | Contrato de adopción o compra | |
| `pets.license` | Licencia | |
| `pets.labResult` | Analítica | |
| `pets.prescription` | Receta | |

El formulario de la ficha ofrece estos tipos y `other`, del núcleo. No ofrece el `policy` del núcleo, que no llevaría el permiso de seguros. Las pólizas, las vacunas y las visitas tienen lógica propia: no son documentos y siguen en las tablas del módulo.

### 4.12 `PetInsurancePolicy` → `pets_insurance_policy` y `PetInsurancePolicyPet` → `pets_insurance_policy_pet` (v1)

Póliza: `insurerName`, `insurerContactId?` (`core_contact`, `SetNull`), `policyNumber?`, `type` (`PetInsuranceType`), `startDate?`, `renewalDate?`, `premiumCents Int?` (`CHECK >= 0`, informativo), `paymentFrequency?`, `coverageLimitCents Int?`, `deductibleCents Int?`, `claimsPhone?`, `autoRenews Boolean` (por defecto `true`), `status` (`PetPolicyStatus`), `notes?`, `createdByMemberId?`. Índice: `(householdId, status, renewalDate)`.

Tabla de unión: `householdId`, `policyId`, `petId`; única `(policyId, petId)`; índice `(householdId, petId)`.

### 4.13 `PetDiet` → `pets_diet` (v1)

`petId`, `foodName`, `brand?`, `foodType` (`PetFoodType`), `dailyAmountGrams Int?` (`CHECK > 0`), `mealsPerDay Int?`, `mealTimes String[]`, `supplyId?` (`PetSupply`, `SetNull`), `startDate`, `endDate?`, `notes?`, `createdByMemberId?`. SQL manual: índice único parcial `(petId) WHERE endDate IS NULL`. Índice: `(householdId, petId, startDate)`.

### 4.14 `PetSupply` → `pets_supply` y `PetSupplyPurchase` → `pets_supply_purchase` (v1)

| Campo de `PetSupply` | Tipo | Notas |
|---|---|---|
| `petId` | `String?` | `NULL` = compartido por todas las mascotas. `SetNull` |
| `name`, `brand?` | `String` | |
| `category` | `PetSupplyCategory` | |
| `packageQuantity` | `Int?` | Tamaño del envase en `packageUnit`, `CHECK > 0` |
| `packageUnit` | `PetSupplyUnit` | |
| `dailyConsumption` | `Int?` | En `packageUnit` por día; obligatorio en `ESTIMATED` |
| `restockMode` | `PetRestockMode` | |
| `restockIntervalDays` | `Int?` | Obligatorio en `FIXED_INTERVAL` |
| `leadDays` | `Int` | Por defecto 7 |
| `lastPurchasedOn` | `DateTime? @db.Date` | |
| `estimatedRunOutDate` | `DateTime? @db.Date` | Calculada |
| `restockRequestedAt` | `DateTime? @db.Timestamptz(3)` | Evita que el módulo proponga dos veces la reposición en el mismo ciclo, aunque la primera se descartara; se anula al registrar una compra (no una antigua que no cambia cuándo se acaba) |
| `usualPriceCents` | `Int?` | Sugerencia para el formulario de compra |
| `shopContactId` | `String?` | Contacto de la agenda (`core_contact`), `SetNull` |
| `isActive` | `Boolean` | |

Compra: `supplyId` (`Cascade`), `purchasedOn`, `packages Int` (`CHECK >= 1`), `coverageDays Int?` (los días que cubre), `notes?`, `createdByMemberId?`. Índices: `(householdId, isActive, estimatedRunOutDate)` y `(householdId, supplyId, purchasedOn)`.

### 4.15 `PetServiceRecord` → `pets_service_record` (v1)

`petId?` (`SetNull`; `NULL` solo si hay `policyId`), `policyId?` (`PetInsurancePolicy`, `SetNull`), `kind` (`PetServiceKind`), `title`, `startDate`, `endDate?` (estancias), `cancelledOn?` (reserva cancelada), `contactId?` (`core_contact`, `SetNull`), `notes?`, `createdByMemberId?`. Índice: `(householdId, petId, startDate)`.

### 4.16 `PetCareTask`, `PetCareTaskAssignee`, `PetCareLog` (MVP)

`PetCareTask` → `pets_care_task`:

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String?` | `NULL` = todas las mascotas activas |
| `kind` | `PetCareTaskKind` | |
| `title` | `String` | |
| `daysOfWeek` | `Int[]` | ISO 1–7 (lunes = 1); no vacío |
| `timesOfDay` | `String[]` | `"HH:mm"`; no vacío. Cada hora es un `slot` y una serie de recordatorios del núcleo |
| `assignment` | `PetCareAssignment` | En `ROTATION`, los miembros, el orden, el periodo y la fecha de anclaje están en la rotación del núcleo |
| `notifyAfterMinutes` | `Int?` | `NULL` = sin aviso; mínimo 5. Se pasa a los recordatorios como `overdueNotifyMinutes` |
| `showInCalendar` | `Boolean` | Por defecto `false`. Se pasa a los recordatorios |
| `isActive` | `Boolean` | |
| `createdByMemberId` | `String?` | |

`PetCareTaskAssignee` → `pets_care_task_assignee`: `householdId`, `careTaskId` (`Cascade`), `memberId` (`Member`, `Cascade`); única `(careTaskId, memberId)`. Solo para la asignación `FIXED`.

`PetCareLog` → `pets_care_log`: `petId?`, `careTaskId?` (`SetNull`), `kind`, `forDate @db.Date`, `slot String?` (`"HH:mm"`), `status` (`PetCareLogStatus`), `loggedAt`, `loggedByMemberId?`, `notes?` y `title?` (el de la rutina, para que lo hecho se entienda si se borra). `undoneAt?`: se desmarcó; no se muestra ni cuenta. Única `(careTaskId, forDate, slot)`. Índice: `(householdId, forDate)`.

Los turnos viven en `core_rotation` y `core_rotation_member`, con la rutina como dueña (`refModule = "pets"`, `refType = "careTask"`) y modo `DAY` o `WEEK`. La regla es la de `@fogarr/core/lib/rotation` (RF-NUC-168); el módulo no tiene otra. Una ocurrencia omitida a propósito se guarda como `SKIPPED`; la que nadie marcó no deja fila.

### 4.17 Ajustes del módulo (`core_household_module.settings`)

El esquema vive en `packages/modules/pets/src/domain/settings.ts` y se declara en `descriptor.settings`.

```ts
export const petsSettingsSchema = z.object({
  identificationRequiredSpecies: z.array(z.string()).default(["dog", "cat", "ferret"]),
  templateSet: z.enum(["es", "none"]).default("none"), // "es" no se ofrece hasta que su contenido esté revisado
  regionNote: z.string().max(500).default(""),
  weightUnit: z.enum(["kg", "lb"]).default("kg"),       // solo presentación; se guarda en gramos
  birthdayReminders: z.boolean().default(true),
  defaultLeadTimeDays: z.array(z.number().int().min(0)).default([14, 3]),
  createExpenseByDefault: z.boolean().default(true),     // «Añadir a Gastos» viene marcado al registrar un coste
});
```

## 5. API y servicios

La API es **el contrato que consumen la web y la aplicación** (`05-clientes-y-api.md`, apartado 2): no hay rutas solo para la web: la web es una aplicación de una sola página que lee y escribe por las mismas rutas que la aplicación. El módulo define su parte en `packages/modules/pets/src/contract/index.ts` (`petsContract`, procedimientos oRPC con esquemas zod de `domain/types.ts`) y el servidor la implementa en `apps/server/src/modules/pets/api/router.ts` con manejadores de una línea que llaman a los servicios del apartado 5.2. Ya no existe `defineRoute`: actor (sesión web, credencial de dispositivo o clave de API), hogar, módulo activo, permiso, límite de peticiones e idempotencia los aplica `@/core/http` a partir de los metadatos de cada procedimiento.

### 5.1 Contrato de API (`contract.pets.*`)

Reglas comunes a todos los procedimientos de la tabla:

- **Ruta**: relativa a `/api/v1/households/{householdId}/pets`, con la forma normativa `/<recurso-plural>[/{id}[/<acción>]]`. La colección de mascotas es, por tanto, `/api/v1/households/{householdId}/pets/pets` (como `/vehicles/vehicles` en el ejemplo normativo). Los recursos hijos **no se anidan** bajo la mascota: se listan con `?petId=` y se crean con `petId` en el cuerpo; así toda entidad se puede leer solo con su identificador, que es lo que necesitan los enlaces de recordatorios y notificaciones (apartado 5.4).
- **Metadatos**: `module: "pets"`, el permiso indicado, su `since` (`pets.list`, 1; lo de `docs/cambios/2026-12-22-mascotas-seguros-y-suministros.md`, 43; lo demás, 42) y **`offline: false`** en todos menos `medicationDoses.create` y `careLogs.create`, que son **`offline: true`** (el módulo es de nivel `queue`; apartado 6.2). Lo que se añada tras la primera publicación llevará su `since` y se usará en la aplicación tras `useServerSupports(...)`.
- **Entrada**: un único objeto zod con `householdId`, los parámetros de ruta, los de consulta y el cuerpo.
- **Salida**: el recurso **directamente**, sin envoltorio; las colecciones, `{ items, nextCursor }` (`pageOf(schema)`, cursor y `limit` ≤ 100); los borrados, 200 con `{ id, deleted: true }`. Las creaciones responden 201, salvo las dos operaciones de marcado, que fijan un estado y responden 200 con la marca que haya y `alreadyLogged`.
- **Enumerados de salida abiertos** (`openEnum`): todos los del apartado 4.1. Los catálogos de sistema (especies, plantillas de pautas) devuelven la clave estable y además `name` ya traducido, para aplicaciones más antiguas que el servidor.
- **Errores**: formato de oRPC (`{ defined, code, status, message, data }`) con `message` en el idioma del usuario. Además de los comunes, el módulo declara con `.errors()`: `PET_MICROCHIP_DUPLICATED` (409), `PET_NOT_ACTIVE` (409, escribir cuidados en una mascota no activa, salvo las dos operaciones de marcado: apartado 6.2), `PET_MEDICATION_NOT_ACTIVE` (409, pausar, reanudar o finalizar una medicación que no lo admite), `PET_VISIT_ALREADY_COMPLETED` (409), `PET_DIET_OVERLAP` (409). Los clientes los traducen con `errors.<CODE>`.
- **Ficheros**: ningún procedimiento recibe ficheros. Las fotos y los ficheros se suben antes por la ruta de adjuntos del núcleo y aquí viaja `attachmentIds`. Los documentos y los contactos se leen y se escriben con las rutas del núcleo (`documents.*` y `contacts.*`).
- **Fechas y cantidades**: fechas civiles `"YYYY-MM-DD"`, instantes ISO 8601 UTC, pesos en gramos (`weightGrams`), importes en céntimos.

Acciones estándar: `list`, `get`, `create`, `update` (`PATCH`), `remove` (`DELETE`). «CRUD» en la tabla significa esas cinco sobre `/<recurso>` y `/<recurso>/{id}`.

| Procedimientos (`contract.pets.…`) | Método y ruta | Permiso | Descripción |
|---|---|---|---|
| `pets.list` · `pets.create` | `GET /pets` · `POST /pets` | `pets.pet.read` · `pets.pet.create` | Lista (`?scope=`: `CURRENT`, las de casa, también perdidas; `FORMER`; `ALL`) y alta |
| `pets.get` · `pets.update` · `pets.remove` | `GET` · `PATCH` · `DELETE /pets/{petId}` | `pets.pet.read` · `pets.pet.update` · `pets.pet.delete` | Ficha con resumen (próximos cuidados, último peso, totales si hay permiso) |
| `pets.setStatus` | `PUT /pets/{petId}/status` | `pets.pet.update` | Cambio de estado (RF-MAS-07) |
| `pets.timeline` | `GET /pets/{petId}/timeline` | `pets.health.read` | Cartilla cronológica (`?types=&cursor=`) |
| `pets.careSheet` | `GET /pets/{petId}/care-sheet` | `pets.pet.read` | Datos de la ficha para cuidadores |
| `pets.costs` | `GET /pets/{petId}/costs?from=&to=` | `pets.cost.read` | Totales y desglose (RF-MAS-113) |
| `weights.list` · `weights.create` · `weights.remove` | `GET /weights?petId=` · `POST /weights` · `DELETE /weights/{weightId}` | `pets.pet.read` · `pets.weight.create` · `pets.health.delete` | Peso |
| `carePlanTemplates.list` | `GET /care-plan-templates?speciesKey=` | `pets.health.read` | Plantillas del `templateSet` del hogar, con `name` traducido |
| `carePlans.*` (CRUD) | `/care-plans` (`?petId=`) | `pets.health.read` · `pets.health.create` · `update` · `delete` | Pautas |
| `vaccinations.*` (CRUD) | `/vaccinations` (`?petId=`) | ídem | Vacunas |
| `vaccinations.bulkCreate` | `POST /vaccinations/bulk` | `pets.health.create` | Carga de historial (RF-MAS-24) |
| `dewormings.*` (CRUD) | `/dewormings` (`?petId=`) | ídem | Desparasitaciones |
| `medications.*` (CRUD) | `/medications` (`?petId=&status=`) | ídem | Medicación |
| `medications.pause` · `medications.resume` · `medications.finish` | `POST /medications/{medicationId}/pause` · `/resume` · `/finish` | `pets.health.update` | Ciclo de vida |
| `medicationDoses.create` · `medicationDoses.remove` | `POST /medication-doses` · `DELETE /medication-doses/{doseId}` | `pets.medication.logDose` | Registrar o deshacer toma. Cuerpo: `{ id?, medicationId, scheduledAt?, status, loggedAt?, notes? }`. `create` es `offline: true` y acepta `Idempotency-Key`. Es una operación de intención (fija el estado, no lo alterna): si ya existe la toma, 200 con la fila existente. Con `scheduledAt`, cierra en la misma transacción el recordatorio de esa toma, esté pendiente o sin confirmar; `remove` lo devuelve a sin confirmar o, antes de su hora, a pendiente (`reopen`, RF-MAS-46) |
| `visits.*` (CRUD) | `/visits` (`?petId=&status=`) | `pets.health.*` | Visitas; el cuerpo admite `cost` (entrada de `<CostField />`), `weightGrams` y `attachmentIds` |
| `visits.complete` · `visits.cancel` | `POST /visits/{visitId}/complete` · `/cancel` | `pets.health.update` | |
| `diets.*` (CRUD) | `/diets` (`?petId=`) | `pets.pet.read` · `pets.supply.manage` | Dieta |
| `serviceRecords.*` (CRUD y `cancel`) | `/service-records` (`?petId=`) · `POST /service-records/{id}/cancel` | `pets.cost.read` · `pets.supply.manage` | Servicios y otros gastos. `create` admite `id?`; `cancel`, `{ refunded? }`. Errores: 409 `PET_SERVICE_NOT_CANCELLABLE`, `PET_SERVICE_CANCELLED`, `PET_RECORD_ALREADY_SAVED` |
| `insurancePolicies.*` (CRUD y `renew`) | `/insurance-policies` | `pets.insurance.read` · `pets.insurance.manage` | Pólizas |
| `supplies.*` (CRUD) | `/supplies` | `pets.supply.read` · `pets.supply.manage` | Suministros |
| `supplies.requestRestock` | `POST /supplies/{supplyId}/request-restock` | `pets.supply.recordPurchase` | «Añadir a la lista»: al confirmar, crea la propuesta o recupera la pendiente y la devuelve; el cliente la acepta a continuación con `listProposals.accept`, del núcleo. Sin Listas, `{ available: false }` |
| `supplyPurchases.get` · `supplyPurchases.create` · `supplyPurchases.remove` | `GET /supply-purchases/{purchaseId}` · `POST /supply-purchases` · `DELETE /supply-purchases/{purchaseId}` | `pets.supply.read` · `pets.supply.recordPurchase` | Compra (cuerpo con `supplyId`; admite `cost`) |
| `careTasks.*` (CRUD) | `/care-tasks` | `pets.care.read` · `pets.care.manage` | Rutinas. Admite `assigneeMemberIds` (`FIXED`) o `rotation: { mode, anchorDate, memberIds }` (`ROTATION`, `mode` = `DAY` o `WEEK`) |
| `today.get` | `GET /today?date=` | `pets.care.read` | Ocurrencias de rutinas y tomas del día con responsable y estado y, aparte, `unconfirmedDoses`: todas las tomas sin confirmar, de cualquier día, de la más antigua a la más reciente (`{ medicationId, petId, scheduledAt }[]`). Es también la fuente del widget «Mascotas hoy» |
| `careLogs.create` · `careLogs.remove` | `POST /care-logs` · `DELETE /care-logs/{careLogId}` | `pets.care.log` | Marcar y desmarcar. Cuerpo: `{ id?, careTaskId?, petId?, kind, forDate, slot?, status, loggedAt?, notes? }`. `create` es `offline: true` y acepta `Idempotency-Key`. Operación de intención: si ya existe la fila de esa ocurrencia, 200 con la existente |
| `upcoming.list` | `GET /upcoming?days=&petId=` | `pets.pet.read` | Próximos cuidados del hogar. Fuente del widget «Próximos cuidados» |
| `costs.summary` | `GET /costs/summary?from=&to=` | `pets.cost.read` | Resumen del módulo (RF-MAS-114) |
| `pets.remove` | `DELETE /pets/{petId}` | `pets.pet.delete` | Borrado definitivo: `{ confirmName, deleteExpenses? }`; 422 `CONFIRM_NAME_MISMATCH` |
| `pets.healthRecord` · `pets.careSheet` | `GET /pets/{petId}/health-record` · `/care-sheet` | `pets.health.read` · `pets.pet.read` | Imprimibles (RF-MAS-23 y RF-MAS-122) |
| `carePlans.copy` · `vaccinations.createMany` | `POST /care-plans/copy` · `POST /vaccinations/bulk` | `pets.health.create` | RF-MAS-35 y RF-MAS-24 |

Además: `settings.get` · `settings.update` (`GET` · `PATCH /settings`; `pets.pet.read` · `pets.settings.manage`, `ADMIN`), que cambian solo lo enviado, y `entities.locate` (`GET /entities/{entityType}/{entityId}`), que dice qué pantalla muestra un registro del que solo se conoce la referencia: la usan los enlaces `/pets/go/…`.

Reutilizar en una marca el `id` de cliente de otra toma u ocurrencia responde 409 `CONFLICT` (`data.reason = "log-id-reused"`).

### 5.2 Servicios (`apps/server/src/modules/pets/server/`)

Firma `async function verboObjeto(ctx, input)`, `requirePermission` en la primera línea de cada escritura, transacción con `ctx.db.transaction()`, eventos dentro de ella (`emit(ctx, …, { tx })`) y `publish` tras confirmar. `input` y el resultado son tipos de `domain/types.ts` (los mismos del contrato), nunca filas de la base de datos: la API y MCP ven el mismo modelo, y la web y la aplicación lo reciben por la API. Los servicios no saben si la llamada llegó por cookie, por credencial de dispositivo o por clave de API.

| Fichero | Funciones públicas principales |
|---|---|
| `pets.service.ts` | `listPets`, `getPet`, `createPet`, `updatePet`, `changePetStatus`, `deletePet`, `recordWeight` |
| `health.service.ts` | `listTimeline`, `createCarePlan`, `updateCarePlan`, `recordVaccination`, `recordDeworming`, `bulkImportVaccinations` |
| `medications.service.ts` | `createMedication`, `pauseMedication`, `resumeMedication`, `finishMedication`, `logDose`, `undoDose`, `syncDoseReminders` |
| `visits.service.ts` | `scheduleVisit`, `completeVisit`, `cancelVisit`, `updateVisit`, `deleteVisit` |
| `care.service.ts` | `listToday`, `createCareTask`, `updateCareTask`, `logCare`, `undoCareLog`. `listToday` junta las rutinas activas que tocan ese día de la semana, hora a hora, con su registro y con `assigneeFor` del núcleo |
| `supplies.service.ts` | `createSupply`, `recordPurchase`, `requestRestock`, `setDiet`, `createServiceRecord` |
| `insurance.service.ts` | CRUD de pólizas y sincronización de su recordatorio |
| `costs.service.ts` | `getPetCostSummary`, `getModuleCostSummary` (sobre `@/core/costs`) |
| `reminders-sync.ts` | Único punto que llama a `reminders.upsert` / `cancelByKey` (una sola serie) / `cancelFor` (claves del apartado 8.1) y a `upsertRotation` / `removeRotation` |
| `resolvers.ts`, `calendar.ts`, `search.ts`, `contact-usage.ts`, `export.ts`, `jobs.ts`, `on-*.ts` | Proveedores, trabajos y manejadores de eventos. Los resolutores devuelven `{ id, title, subtitle?, icon }` con el título ya traducido; el `href` sale del descriptor |

Lógica pura en `packages/modules/pets/src/domain/` (con tests; la ejecutan igual el servidor, la web y la aplicación): `age.ts`, `care-plan-schedule.ts` (próxima fecha), `care-plan-templates.ts`, `medication-schedule.ts` (ocurrencias de tomas, conversión de «cada N horas»), `supply-forecast.ts`, `microchip.ts` (normalización), `types.ts` (esquemas zod de entrada y de salida). La fecha actual entra siempre por parámetro. Los turnos no están aquí: son de `@fogarr/core/lib/rotation`.

Reglas de `domain/` que se ejecutan **también en los clientes**, para previsualizar sin ir al servidor y con el mismo resultado que este calculará: edad (`age`), «Próxima: …» al registrar una vacuna o desparasitación (`care-plan-schedule`), horas de toma resultantes de una pauta (`medication-schedule`), fecha estimada de agotamiento (`supply-forecast`) y validación de microchip (`microchip`). A quién le toca cada turno lo previsualizan con `assigneeFor` de `@fogarr/core/lib/rotation` (RF-MAS-101 b).

### 5.3 Herramientas MCP (fase 6d)

Se entregan desde el primer día, cada una con la función que usa (RF-MAS-124). Los contactos, los documentos y los recordatorios se consultan con las herramientas del núcleo.

Registradas con `providers.mcp` en `apps/server/src/modules/pets/mcp/tools.ts`. MCP es un segundo adaptador sobre los mismos servicios, no un cliente de la API HTTP: las herramientas llaman a los servicios con `actor.kind = "api"` y los permisos del usuario, reutilizan los esquemas zod del paquete del módulo y se autentican con clave de API personal (no con credenciales de dispositivo). La aplicación no usa MCP. Pesos en kg; importes en céntimos enteros (RF-NUC-144).

| Herramienta | Hace |
|---|---|
| `pets_list_pets` | Mascotas activas con edad, último peso y próximo cuidado |
| `pets_get_pet` | Ficha completa, medicación activa, pautas y las tomas y rutinas de hoy o de otro día |
| `pets_list_upcoming_care` | Qué toca, del hogar o de una mascota: tomas y rutinas de hoy y próximos cuidados. Cada pauta, cita o compra dice con qué herramienta se registra y con qué identificador |
| `pets_record_weight` | Registra un pesaje |
| `pets_record_vaccination` · `pets_record_deworming` | Registra y avanza la pauta que cumple, y cierra su aviso |
| `pets_record_vet_visit` | Visita realizada, con coste opcional; una programada pasa a hecha sin duplicarse |
| `pets_log_dose` · `pets_log_care` | Marca toma o rutina |
| `pets_undo_dose` | Deshace la marca de una toma (RF-MAS-46 h). Destructiva: la persona la confirma antes |
| `pets_record_supply_purchase` | Compra con coste opcional; si el suministro no se encuentra, devuelve los que hay |
| `pets_get_cost_summary` | Gasto por mascota en un rango |

### 5.4 Descriptor y manifiestos

El módulo se define en cuatro sitios (`02-arquitectura-modular.md`, apartado 3): paquete compartido (descriptor y contrato), servidor, web y aplicación.

**Descriptor compartido** — `packages/modules/pets/src/descriptor.ts` (`petsDescriptor`), solo datos:

- Identidad: `id: "pets"`, `icon: "PawPrint"`, `version: 1`, `defaultEnabled: { HOME: true }`, `allowedHouseholdTypes: ["HOME", "PERSONAL", "GROUP"]`, `routes: { basePath: "/pets", apiBasePath: "/pets" }`.
- `navigation`: apartado 6. `permissions`: apartado 7. `events`: apartado 9.1, con sus esquemas zod. `settings`: apartado 4.17. `dashboard`: apartado 8.5.
- `documentKinds`: apartado 4.11.
- `offline: { level: "queue" }` (apartado 6.2).
- `entities`, con el `href` (relativo a `/h/{householdId}`, válido en web y en aplicación) que usan recordatorios, notificaciones, actividad, calendario, búsqueda y costes:

| `type` | `attachable` | `remindable` | `costable` | `href(id)` |
|---|---|---|---|---|
| `pet` | sí | no | no (es sujeto de costes) | `/pets/{id}` |
| `vetVisit` | sí | sí | sí | `/pets/visits/{id}` |
| `medication` | no | sí | no | `/pets/medications/{id}` |
| `carePlan` | no | sí | no | `/pets/go/carePlan/{id}` |
| `vaccination` | sí | no | no | `/pets/go/vaccination/{id}` |
| `deworming` | no | no | no | `/pets/go/deworming/{id}` |
| `careTask` | no | sí | no | `/pets/go/careTask/{id}` |
| `insurancePolicy` | sí | sí | no (sujeto) | `/pets/insurance/{id}` |
| `supply` | no | sí | no (sujeto) | `/pets/supplies/{id}` |
| `supplyPurchase` | sí | no | sí | `/pets/supply-purchases/{id}` |
| `serviceRecord` | sí | no | sí | `/pets/service-records/{id}` |

Las de salud (`vetVisit`, `medication`, `carePlan`, `vaccination`, `deworming`) declaran `readPermission: "pets.health.read"`; `careTask`, `pets.care.read`, y `pet`, `pets.pet.read` y `costAllocationPermission: "pets.supply.manage"`. Sin él, sus recordatorios, avisos, agenda, actividad y adjuntos no se ven. `vetVisit` declara `costReceiptRoles: ["invoice"]`: al gasto pasa solo la factura, nunca un informe.

`insurancePolicy` declara `readPermission: "pets.insurance.read"`: sin él no se ven la póliza, sus adjuntos ni su recordatorio de renovación.

Una toma que nadie marca (`missedPolicy: "CONFIRM"`) no crea fila ni se omite: queda sin confirmar (RF-MAS-46) y así cuenta en el cumplimiento (RF-MAS-44).

Como `href` solo recibe el identificador de la entidad, las entidades sin pantalla propia tienen una **ruta de entrada** (apartado 6) que lee la entidad y redirige a la pantalla que la muestra.

**Manifiesto de servidor** — `apps/server/src/modules/pets/manifest.ts`: `tables` (todas las del apartado 4), `router`, un resolutor por cada tipo de entidad, `consumes` (apartado 9.2), `jobs` (apartado 9.3), `providers` (`calendar`, `search`, `contactUsage`, `mcp`, `export`; **sin** `sync`, que es solo para el nivel `replica`) y `lifecycle` (apartado 8.7). No hay `seed`.

**Manifiesto de la web** — `apps/web/src/modules/pets/manifest.ts` (junto a `pages/`, `components/` y `widgets/`): los dos widgets del panel y los cargadores de mensajes de `es`, `gl` y `en`. **Manifiesto de la aplicación** — `apps/mobile/src/modules/pets/manifest.ts` con los dos widgets nativos y `outbox.onSent` (apartado 6.2); sin `replica`. Los widgets se deducen de los widgets declarados en el descriptor.

### 5.5 *Hooks* compartidos (`packages/modules/pets/src/client/`)

Consultas, mutaciones y lógica de formularios viven aquí, sin interfaz, y las usan por igual las páginas web y las pantallas de la aplicación. Una pantalla no contiene reglas: si al escribir la segunda versión hay que copiar un cálculo, va a `domain/` o a `client/`. Las mutaciones invalidan la caché dentro del *hook*.

| Fichero | Contenido no trivial |
|---|---|
| `api.ts` | `usePetsApi()` = `useApiSlice<typeof petsContract>("pets")` |
| `use-pets.ts`, `use-pet.ts` | Lista y ficha; `usePetForm` (alta en tres pasos, validación de microchip, especie `other`) |
| `use-care-plan-suggestions.ts` | Paso 3 del alta: plantillas sugeridas desmarcables y fecha de la última vez (RF-MAS-32) |
| `use-today.ts` | `useToday(householdId, date)`: consulta `today.get`, se suscribe a `pets.pet.<petId>` con `useLiveTopic`, y expone `logDose`, `logCare` y `undo` con respuesta optimista (en la aplicación, `logDose` y `logCare` pasan por la cola) y resolución de «ya lo hizo otro» (RF-MAS-42 b, RF-MAS-102 c). Lo usan la pantalla de inicio, la ficha y el widget «Mascotas hoy» |
| `use-health-record-form.ts` | Formularios de vacuna y desparasitación: pauta propuesta, veterinario habitual y previsualización de «Próxima: …» (RF-MAS-31) |
| `use-medication-form.ts` | Tipos de pauta, validaciones cruzadas y previsualización de las horas de toma (RF-MAS-40, RF-MAS-41) |
| `use-visit-form.ts` | Programar, completar (con peso, registros enlazados, adjuntos y `useCostField` del núcleo) |
| `use-care-task-form.ts` | Asignación y previsualización de turnos con `assigneeFor` del núcleo |
| `use-supplies.ts` | Lista, compra, previsualización de la fecha de agotamiento y «Añadir a la lista» con la confirmación del núcleo |
| `use-upcoming.ts` | Próximos cuidados (pantalla y widget) |

### 5.6 Dónde vive el código

| Qué | Sitio |
|---|---|
| Descriptor, `domain/`, `contract/`, `client/`, `i18n/{es,gl,en}.json` | `packages/modules/pets/src/` (paquete `@fogarr/module-pets`; sin dependencias de plataforma) |
| Servicios, repositorios, proveedores, trabajos, manejadores de eventos | `apps/server/src/modules/pets/server/` |
| Implementación del contrato | `apps/server/src/modules/pets/api/router.ts` |
| Herramientas MCP | `apps/server/src/modules/pets/mcp/tools.ts` |
| Páginas (`*-page.tsx`), componentes, widgets y manifiesto de la web | `apps/web/src/modules/pets/{pages,components,widgets}/` y `manifest.ts` (ficheros finos de ruta y guarda de módulo `route.tsx` en `apps/web/src/routes/_app/h/$householdId/pets/`) |
| Pantallas (`*-screen.tsx`), componentes, widgets y manifiesto de la aplicación | `apps/mobile/src/modules/pets/{screens,components,widgets}/` y `manifest.ts` (ficheros finos en `apps/mobile/src/app/(app)/h/[householdId]/(tabs)/pets/`) |
| Esquema (migraciones SQL) | `apps/server/migrations/pets/` |

El componente equivalente lleva el mismo nombre en los dos clientes (`PetCard`, `TodayList`, `DoseCheckbox`). En el resto del documento, `domain/…` se refiere al paquete compartido, `server/…` al servidor y `@/core/<servicio>` a `apps/server/src/core/<servicio>`; en la web y en la aplicación, `@/ui` y `@/core` son los de cada cliente (`apps/web/src` y `apps/mobile/src`).

## 6. Pantallas y flujos

Las rutas cuelgan de `/h/{householdId}/pets` y son **idénticas en la web y en la aplicación**: un enlace, un `href` de entidad o el destino de una notificación valen para los dos clientes. Cada pantalla se marca `web + app` o `solo web`; una ruta `solo web` (o una que una aplicación antigua no conozca) muestra en la aplicación la pantalla estándar «Abrir en la web».

- **Web**: diseño primero para móvil (360 px) y también escritorio, objetivos táctiles ≥ 44 px, modo oscuro, componentes de `@/ui` de `apps/web` (sobre Radix y Tailwind), páginas en `pages/*-page.tsx`. Son páginas de la aplicación de una sola página: leen y escriben por la API con los *hooks* del apartado 5.5, sin datos precargados por el servidor. Los listados, formularios y fichas sencillos (pautas, suministros, historiales) se montan con las piezas genéricas `DataTable`, `FormFields` y `DetailList` de `@/ui`, configuradas con los esquemas zod y las claves i18n del módulo; solo se escriben a mano las pantallas con interacción propia («Hoy», alta en tres pasos, medicación, completar visita, gráfica de peso).
- **Aplicación**: pantallas nativas en `screens/*-screen.tsx` con el sistema de diseño nativo (`@/ui` de `apps/mobile`) sobre los mismos *tokens*, objetivos táctiles ≥ 44 pt, modo oscuro, tamaño de letra del sistema, listas largas virtualizadas.
- En ambos: textos por i18n desde `@fogarr/module-pets/i18n` y comportamiento desde los *hooks* del apartado 5.5.

| Ruta | Pantalla | Clientes | Contenido |
|---|---|---|---|
| `/pets` | Inicio del módulo | web + app | Bloque **Hoy** (primero, las tomas sin confirmar de cualquier día; después, rutinas y tomas con casilla grande, hora y avatar del responsable), tarjetas de mascotas (foto, edad, distintivos de pendiente o vencido), acceso a «Próximos cuidados». Estado vacío con «Añadir tu primera mascota» |
| `/pets/new` | Alta | web + app | Paso 1: foto, nombre, especie, nacimiento. Paso 2 (opcional): identificación. Paso 3 (opcional): pautas propias con la fecha de la última vez; sin conjunto de plantillas revisado no se sugiere ninguna |
| `/pets/{petId}` | Ficha | web + app | Cabecera (foto, nombre, edad, peso, alergias, botón de llamar al veterinario) y pestañas deslizables (`?tab=`): **Resumen** (pendientes, medicación activa, rutinas), **Salud** (cartilla cronológica, pautas, botón «+» con vacuna, desparasitación, visita, medicación, peso), **Cuidados** (rutinas, dieta, suministros), **Papeles** (`<DocumentList subject={mascota}>` del núcleo y seguro), **Gastos** (totales, desglose, lista de costes con `<CostBadge />`) |
| `/pets/{petId}/edit` | Edición | web + app | Formulario por secciones plegables. El borrado definitivo (RF-MAS-09) solo se ofrece en la web |
| `/pets/{petId}/weights` | Peso | web + app | Gráfica y lista; alta en hoja inferior |
| `/pets/visits/{visitId}` | Visita | web + app | Datos, registros enlazados, adjuntos, coste, actividad (`<ActivityTimeline />`) |
| `/pets/medications/{medicationId}` | Medicación | web + app | Tomas sin confirmar, con «Dada» y «Omitida» en cada una; pauta, tomas de hoy, historial y cumplimiento |
| `/pets/care` | Reparto de cuidados | web + app | Rutinas del hogar, con su opción «Mostrar en el calendario», y vista semanal de turnos por miembro |
| `/pets/supplies` | Suministros | web + app | Lista ordenada por fecha estimada de agotamiento, «Comprado» y, con Listas activo, «Añadir a la lista»; la propuesta pendiente se ve en su suministro |
| `/pets/insurance` | Seguros | web + app | Pólizas con fecha de renovación |
| `/pets/{petId}/health-record` | Cartilla imprimible (RF-MAS-23) | solo web | Vista imprimible |
| `/pets/{petId}/vaccinations/import` | Carga de historial (RF-MAS-24) | solo web | Formulario de varias filas |
| `/pets/{petId}/care-sheet` | Ficha para cuidadores | solo web | Vista imprimible |
| `/pets/settings` | Ajustes | solo web | Especies con identificación obligatoria, conjunto de plantillas, nota de zona, unidad de peso |

Las pantallas de visita y de medicación dejan de colgar de `/pets/{petId}/…` para que su ruta se pueda construir solo con el identificador de la entidad (`EntityDef.href`); los segmentos estáticos (`visits`, `care`, `supplies`…) conviven con `{petId}` porque un `cuid` nunca coincide con ellos.

**Rutas de entrada** (web + app, sin interfaz propia: leen la entidad con su procedimiento `get` y sustituyen la navegación por la pantalla que la muestra):

| Ruta | Lleva a |
|---|---|
| `/pets/go/carePlan/{id}` | `/pets/{petId}?tab=health&carePlan={id}` (pauta destacada, con «Registrar» que abre el formulario precargado) |
| `/pets/go/vaccination/{id}` · `/pets/go/deworming/{id}` | `/pets/{petId}?tab=health&record={id}` |
| `/pets/insurance/{id}` | `/pets/insurance?policy={id}` |
| `/pets/supplies/{id}` · `/pets/supply-purchases/{id}` | `/pets/supplies?supply={id}` |
| `/pets/service-records/{id}` | `/pets/{petId}?tab=costs&record={id}` (o la póliza, si el registro no tiene mascota) |
| `/pets/go/careTask/{id}` | `/pets?careTask={id}` («Hoy», con la rutina destacada) |

Navegación del descriptor: una entrada `primary` (`pets.home`, icono `PawPrint`, `href: "/pets"`, `order: 30`; barra inferior en la web móvil y pestaña en la aplicación) y entradas `secondary` para cuidados, suministros, seguros y ajustes (esta última con `clients: ["web"]`). La agenda de contactos (`/h/{id}/contacts`) y el archivador (`/h/{id}/documents`) son pantallas del núcleo: la ficha enlaza a ellas.

Flujos clave:

1. **Registrar vacuna (≤ 4 toques tras abrir la ficha).** «+» → Vacuna → el formulario llega con fecha de hoy, la pauta sugerida, el veterinario habitual y «Próxima: 07/12/2027» calculada → Guardar. Opcional: foto de la pegatina con la cámara.
2. **Marcar toma o rutina.** Desde «Hoy» o desde la notificación (en la aplicación, tocar el aviso push abre la pantalla de destino: la medicación con sus tomas de hoy, o «Hoy» para una rutina): un toque. Respuesta optimista en `useToday` (TanStack Query); si otro miembro se adelantó, se muestra quién y cuándo. Deshacer disponible durante la sesión.
3. **Visita con gasto.** Programada → el día de la cita, el recordatorio abre la visita → «Registrar como realizada» → diagnóstico, peso, factura (cámara), importe en `<CostField />` → Guardar → `<CostBadge />` con «Ajustar reparto» que lleva a Gastos (`editHref`, válido en web y en aplicación).
4. **Reposición.** Notificación «A Nube le quedan unos 7 días de pienso» (texto real dentro de fogarr; el aviso push lo lleva solo con `FOGARR_PUSH_CONTENT=full`, apartado 8.5) → «Comprado» (envases, importe opcional), «Añadir a la lista» (confirmando texto, cantidad y lista) o «Posponer».
5. **Sin conexión.** Solo en la aplicación: las lecturas recientes se sirven desde la caché local y se pueden marcar tomas y rutinas, que quedan «pendientes de enviar»; las demás escrituras requieren conexión y muestran un aviso claro. Detalle en el apartado 6.2. La web requiere conexión.

### 6.1 Diferencias entre la web y la aplicación

| Aspecto | Web | Aplicación (Android e iOS) |
|---|---|---|
| Fotos (mascota, pegatina de la vacuna, factura, documentos) | `<AttachmentUploader capture />` con `<input capture>` y reescalado en `canvas` | El mismo componente del núcleo en su versión nativa: cámara del sistema o galería, preparación con `expo-image-manipulator` (convierte HEIC) y subida por `@/core/attachments`. El módulo no accede a la cámara por su cuenta |
| Documentos PDF | Selector de ficheros; descarga según las reglas del núcleo | Selector de ficheros del sistema a través del núcleo (RF-NUC-173); se abren con el visor del sistema. Las imágenes se ven en `<AttachmentGallery />` con caché en disco |
| Avisos | Notificaciones dentro de fogarr y correo. **No hay push de navegador** | Además, notificación push nativa en cada dispositivo emparejado del destinatario; al tocarla se abre la ruta de destino (apartado 8.5) |
| Tiempo real en «Hoy» | `EventSource` | Flujo SSE solo con la aplicación en primer plano; al volver a primer plano se refresca la consulta |
| Sin conexión | No disponible | Nivel `queue`: consulta, y marcar tomas y rutinas (apartado 6.2) |
| Gráfica de peso | SVG propio, sin estilos en línea, como la analítica de Gastos | Gráfica de líneas sencilla con `react-native-svg`; la misma tabla alternativa accesible |
| Pestañas de la ficha | Pestañas con desplazamiento | Pestañas deslizables nativas; acciones del botón «+» en hoja inferior |
| Llamar, correo, mapa (RF-MAS-60) | Enlaces `tel:`, `mailto:` y de mapa | `Linking` del sistema con los mismos esquemas; funcionan sin conexión sobre contactos ya consultados |
| Imprimir y PDF (cartilla, ficha para cuidadores) | Impresión del navegador | «Abrir en la web» |
| Ajustes del módulo, carga de historial, borrado definitivo | Sí | «Abrir en la web» |
| Widgets del panel del hogar | Componente web | Componente nativo; mismos datos y mismo *hook* |
| Widgets de la pantalla de inicio del sistema (Android/iOS) | — | No hay en v1 (pregunta abierta 15) |

### 6.2 Comportamiento sin conexión (solo aplicación)

Nivel declarado en el descriptor: **`queue`** (`05-clientes-y-api.md`, apartados 6.1 y 6.4). Se encolan dos operaciones, `medicationDoses.create` y `careLogs.create`; todo lo demás es solo consulta.

- **Qué se ve sin conexión**: lo último que se consultó en ese dispositivo (caché de TanStack Query persistida en SQLite, hasta 7 días), con la marca «Sin conexión · actualizado hace …»: lista de mascotas, fichas visitadas (identificación, alergias, microchip, medicación activa, cartilla), «Hoy», próximos cuidados, veterinario habitual (con llamada directa) y las imágenes de documentos ya abiertas. Es el caso «estoy en la consulta sin cobertura y me piden el microchip o la fecha de la última vacuna» (CU-8). Un PDF que no se haya abierto antes no está disponible.
- **Qué se puede marcar**: una toma (dada u omitida), una rutina y un cuidado puntual, desde «Hoy», la ficha, la medicación o el widget, si la pantalla está en la caché. La casilla queda marcada con «pendiente de enviar» y la operación va a la cola del núcleo (`@/core/outbox`) con su `Idempotency-Key`, el `id` generado en el dispositivo y `loggedAt` con la hora en que se marcó, no la del envío. En «Hoy» se añade «Puede que alguien ya lo haya marcado», porque el estado mostrado puede estar anticuado.
- **Qué no se puede hacer**: el resto de escrituras. Sus botones se muestran desactivados con el aviso «Necesitas conexión para registrar esto». Desmarcar algo que todavía está en la cola lo retira de ella; desmarcar lo ya enviado exige conexión.
- **«Ya lo marcó otro»**: las dos operaciones son de intención y las protege su clave única (RF-MAS-42 y RF-MAS-102). Si al enviarse ya existe esa toma o esa ocurrencia, el servidor responde 200 con la fila existente, sin duplicarla ni cambiarla: vale la primera que llegó. La aplicación ve que el autor es otro, sustituye su marca por la fila real, informa («Ya la dio Ana a las 20:10») y saca la operación de la cola. No queda en «Pendientes» como fallida.
- **Otros conflictos**: si la medicación o la rutina ya no existe, 404 y se descarta. Si entre tanto se pausó o terminó la medicación, se desactivó la rutina o la mascota dejó de estar activa, el registro se guarda igual, porque cuenta algo que ya ocurrió, y no reactiva nada ni crea recordatorios. Un permiso retirado (403) deja la operación fallida en «Pendientes». Mientras la marca no llegue, el servidor no la conoce: los demás ven la ocurrencia sin marcar y puede salir su aviso de pendiente.
- **Ocurrencias pasadas**: si la marca de una rutina llega cuando la ocurrencia ya había quedado omitida por sí sola, se crea el registro con su día y su hora y el recordatorio no se toca. Si es una toma que ya había quedado sin confirmar, la marca la cierra. Las tomas sin confirmar también se pueden marcar sin conexión.
- **Lo que aporta el núcleo**: completar un recordatorio también se puede encolar. Si se completa sin conexión el de una toma (`pets.medication.dose`) o el de una rutina (`pets.care.routine`), al llegar, el manejador de `core.reminder.completed` crea el registro como siempre, sin duplicar el de otro miembro.
- **Fotos**: la subida de adjuntos sí es encolable en el núcleo, pero el registro que las enlaza (vacuna, visita, documento) no; por tanto el formulario completo exige conexión.
- **Datos locales**: la caché y la cola se borran al desvincular o revocar el dispositivo, y la caché del hogar, cuando el servidor responde 404 al hogar.
- **Propuesta no adoptada**: los recordatorios locales en el dispositivo (`05-clientes-y-api.md`, apartado 5.5, paso 1) harían que los avisos de tomas y vacunas suenen aunque el servidor no sea alcanzable.

## 7. Permisos por rol

Permisos declarados en el descriptor (`descriptor.permissions`, con `minRole`; orden `OWNER > ADMIN > MEMBER > LIMITED > GUEST`). `GUEST` no aplica: el módulo no existe en hogares efímeros. La evaluación ocurre siempre en el servidor; la web y la aplicación reciben los permisos efectivos del miembro con el hogar y los usan solo para ocultar o desactivar controles (`useCan("pets.health.create")`).

| Permiso | Rol mínimo | `ownOnly` | Cubre |
|---|---|---|---|
| `pets.pet.read` | LIMITED | | Fichas, peso, dieta, ficha para cuidadores, próximos cuidados |
| `pets.pet.create` | MEMBER | | |
| `pets.pet.update` | MEMBER | | Datos y cambio de estado |
| `pets.pet.delete` | ADMIN | | Borrado definitivo |
| `pets.weight.create` | LIMITED | | Registrar pesajes |
| `pets.health.read` | LIMITED | | Cartilla, pautas, medicación, visitas |
| `pets.health.create` | MEMBER | | |
| `pets.health.update` | MEMBER | | |
| `pets.health.delete` | MEMBER | sí | Por debajo de `ADMIN`, solo registros creados por el propio miembro |
| `pets.medication.logDose` | LIMITED | | Marcar y deshacer tomas propias |
| `pets.care.read` | LIMITED | | Rutinas y «Hoy» |
| `pets.care.log` | LIMITED | | Marcar rutinas; deshacer las propias (de `MEMBER` en adelante, también las ajenas) |
| `pets.care.manage` | MEMBER | | Crear y editar rutinas y turnos |
| `pets.insurance.read` | MEMBER | | Pólizas y documentos de tipo póliza; un `LIMITED` no los ve |
| `pets.insurance.manage` | MEMBER | | |
| `pets.supply.read` | LIMITED | | |
| `pets.supply.manage` | MEMBER | | Suministros, dietas, servicios |
| `pets.supply.recordPurchase` | MEMBER | | |
| `pets.cost.read` | MEMBER | | Totales e importes; un `LIMITED` no ve dinero |
| `pets.settings.manage` | ADMIN | | Ajustes del módulo |

Resumen por rol:

| Acción | OWNER / ADMIN | MEMBER | LIMITED (acceso `WRITE`) | LIMITED (acceso `READ`) |
|---|---|---|---|---|
| Ver fichas, cartilla, documentos (menos pólizas) y contactos | sí | sí | sí | sí |
| Marcar rutinas y tomas, registrar peso | sí | sí | sí | no |
| Crear y editar mascotas, registros sanitarios, rutinas, suministros | sí | sí | no | no |
| Ver costes y seguros | sí | sí | no | no |
| Borrar registros ajenos, borrar mascotas, ajustes | sí | no | no | no |

Un `LIMITED` entra con acceso `READ` a Mascotas (RF-NUC-36): para que marque rutinas y tomas, un administrador le concede `WRITE`.

Los contactos y los documentos usan los permisos del núcleo: `core.contact.*` (RF-NUC-165) y `core.document.*` (RF-NUC-167). Un documento de una mascota exige además acceso de lectura a Mascotas para verlo y de escritura para crearlo o cambiarlo, y si es una póliza, `pets.insurance.read`. Hacen falta las dos cosas: un `LIMITED` con acceso `WRITE` no crea ni cambia documentos, solo los lee. La agenda es del hogar: se ve sin tener acceso a Mascotas, pero los registros del módulo que usan un contacto, no.

Los costes se registran a través del núcleo: crear el gasto enlazado exige además el permiso correspondiente de Gastos, que evalúa el proveedor; si el miembro no lo tiene, el coste queda `UNLINKED`.

**Dispositivos.** El módulo no tiene autenticación propia. La aplicación llama con la credencial del dispositivo emparejado (`05-clientes-y-api.md`, apartado 4), que identifica a un **usuario** y da exactamente los mismos permisos que su sesión web; el hogar viaja en la ruta y la pertenencia se lee de la base de datos en cada petición. Consecuencias para Mascotas: (a) un cuidador puntual o un menor con rol `LIMITED` puede emparejar su propio teléfono y solo verá y marcará lo que este apartado le permite; (b) revocar un dispositivo desde `/account/devices` corta el acceso de inmediato y la aplicación borra la caché local y la cola, incluidos datos sanitarios, documentos ya vistos y marcas sin enviar; (c) los miembros sin cuenta (RF-MAS-101 d) no pueden emparejar ni reciben avisos; (d) las herramientas MCP usan claves de API, no credenciales de dispositivo.

## 8. Integración con el núcleo y con otros módulos

Mascotas no importa de ningún otro módulo, en ninguna de sus cuatro partes (paquete compartido, servidor, web, aplicación). Todo pasa por servicios del núcleo. Los servicios `@/core/<servicio>` de este apartado viven en el servidor (`apps/server/src/core/`); los clientes los usan a través de las rutas del núcleo en el contrato y de los *hooks* de `@fogarr/core/client`, y los componentes del núcleo citados (`<AttachmentUploader />`, `<AttachmentGallery />`, `<CostField />`, `<CostBadge />`, `<ActivityTimeline />`, `<ContactPicker />`, `<DocumentList />`) existen con el mismo nombre y las mismas propiedades en la web y en la aplicación.

### 8.1 Recordatorios (`@/core/reminders`)

Siempre `upsert` con `dedupeKey`; `ref` apunta a la entidad indicada. Asignados: `primaryCarerMemberId` si existe; si no, sin asignados (todos los miembros con acceso al módulo). En las rutinas, los asignados son los de la rutina: los fijos, la rotación (`rotationId`) o nadie.

| `kind` | Entidad (`refType`) | `dedupeKey` | Fecha | Recurrencia | Antelaciones por defecto |
|---|---|---|---|---|---|
| `pets.carePlan` | `carePlan` | `pets:carePlan:<id>` | `dueDate = nextDueDate` | Ninguna: el módulo crea el siguiente al registrar | 14 y 3 días |
| `pets.medication.dose` | `medication` | `pets:medication:<id>:<HH:mm>` o `pets:medication:<id>:next` | `dueAt` | `DAY` cada 1, `anchor: "DUE"`, `until = endDate` en horas fijas; ninguna en pautas por intervalo. Siempre `missedPolicy: "CONFIRM"` | A la hora (`[0]`); `overdueNotifyMinutes` = minutos hasta la siguiente toma prevista de la medicación (con una sola hora al día, 1440; por intervalo, el intervalo, con una semana como máximo, el tope del núcleo) |
| `pets.vetVisit` | `vetVisit` | `pets:vetVisit:<id>` | `dueAt` o `dueDate` | — | 1 día (y 2 h si hay hora) |
| `pets.vetVisit.followUp` | `vetVisit` | `pets:vetVisit:<id>:followUp` | `dueDate` | — | 7 y 1 días |
| `pets.care.routine` | `careTask` | `pets:care:<taskId>:<HH:mm>` | `dueAt` = siguiente día que toca, a esa hora local | `WEEK` cada 1 con `weekdays`, `anchor: "DUE"`, `missedPolicy: "SKIP"` | Ninguna (`[]`); `overdueNotifyMinutes = notifyAfterMinutes` y `showInCalendar` según la rutina (por defecto `false`) |
| `pets.insurance.renewal` | `insurancePolicy` | `pets:insurancePolicy:<id>` | `dueDate = renewalDate` | — | 30 y 7 días |
| `pets.supply.restock` | `supply` | `pets:supply:<id>` | `dueDate = estimatedRunOutDate − leadDays` | — | El mismo día |

El destino de cada recordatorio es el `href` de su entidad en el descriptor (apartado 5.4), el mismo en la web y en la aplicación.

Reglas: un recordatorio `pets.carePlan` no se completa desde el núcleo (409 `REMINDER_NEEDS_RECORD`): «Hecho» abre el formulario de registro precargado, y el registro es el que lo cierra y avanza la pauta (RF-NUC-175). Ni él ni el de una cita (`pets.vetVisit`) se omiten: 409 `REMINDER_NOT_SKIPPABLE`. Completar `pets.medication.dose` sí registra la toma como `GIVEN` (y `skip` como `SKIPPED`). Completar `pets.care.routine` crea el registro `DONE` de esa ocurrencia, y omitirlo a mano, el `SKIPPED`; la omisión automática de `missedPolicy: "SKIP"` no crea nada. Las tomas nunca se omiten solas (RF-MAS-46). Cambiar las horas, pausar o finalizar una medicación usa `syncFor`, que conserva las tomas sin confirmar. Al cambiar el estado de la mascota, archivarla o borrarla: `cancelFor` sobre todas sus entidades. El recordatorio de caducidad de un documento es del núcleo (`core.document.expiry`).

### 8.2 Adjuntos (`@/core/attachments`)

Entidades `attachable`: `pet` (`avatar`, `photo`), `vaccination` (`photo`), `vetVisit` (`document`, `invoice`), `insurancePolicy` (`document`), `supplyPurchase` y `serviceRecord` (`receipt`, `invoice`). Se usan `<AttachmentUploader />` y `<AttachmentGallery />` (en la web, captura con `<input capture>`; en la aplicación, cámara, galería y subida gestionadas por el núcleo de la aplicación). El flujo es siempre de dos pasos: subir el adjunto y después llamar al procedimiento del módulo con `attachmentIds`. El módulo no guarda rutas ni URL.

Los documentos de la mascota son entidades `core/document` con sus propios adjuntos (apartado 4.11). El archivador muestra además los adjuntos `document` e `invoice` de las visitas, las compras, los servicios y las pólizas; los de una póliza exigen `pets.insurance.read`, como la póliza.

### 8.3 Costes y Gastos (`@/core/costs`)

| Origen (`source`) | Sujeto (`subject`) | `categoryHint` |
|---|---|---|
| `vetVisit` | `pet` | `pets` |
| `supplyPurchase` | `pet` si el suministro tiene mascota; si no, `supply` | `pets` |
| `serviceRecord` | `pet` si tiene mascota; si no, `insurancePolicy` | `pets` |

- El módulo no copia importes: lee con `getCostFor`, `listCostsBySubject` y `sumCostsBySubject`. Así no hay nada que sincronizar cuando el gasto cambia en Gastos.
- Con el hogar en `SETTLING`, o sin permiso para crear gastos, el coste nuevo queda `UNLINKED` y la operación del módulo se guarda (RF-NUC-129). Cambiar el importe, la fecha o el pagador de un coste ya enlazado que el gasto no admite se impide, y no se guarda nada (RF-NUC-128).
- El descriptor declara `costs.readPermission` y, en cada entidad `costable`, `costReceiptRoles`: `vetVisit`, `invoice`; `supplyPurchase` y `serviceRecord`, `receipt` e `invoice`.
- Con Gastos activo, el reparto entre miembros se ajusta en Gastos mediante `editHref`. Con Gastos inactivo, los totales por mascota siguen funcionando.
- El resumen del módulo recorre los sujetos conocidos (mascotas, suministros compartidos, pólizas). Sería más simple con una consulta del núcleo por módulo de origen.
- Se espera que Gastos aporte una categoría de sistema para la clave `pets` (véase la nota de `docs/killbill/05-…`, «Categorías compartidas entre módulos»).

### 8.4 Calendario (`@/core/calendar`)

Lo futuro ya está en el calendario por ser recordatorio. El proveedor `calendar` aporta solo lo que no lo es: visitas realizadas, vacunas y desparasitaciones pasadas (`pets.vaccination`, `pets.deworming`), servicios reservados y hechos, sin los cancelados (`serviceRecord`, `pets.service`; una estancia, un elemento por día) y cumpleaños (`pets.birthday`). El proveedor no aporta las rutinas: salen en el calendario solo las que tienen `showInCalendar` activado, como recordatorios.

### 8.5 Notificaciones, tiempo real, actividad, panel, búsqueda, exportación

- **Notificaciones**: solo mediante `notify`. Tipos propios: `pets.care.unassigned` (RF-MAS-105), `pets.medication.finished`. El resto llegan como recordatorios del núcleo. Canales: dentro de fogarr (web y aplicación), **push nativo** a los dispositivos emparejados del destinatario y correo si hay SMTP. Ya no existe Web Push: quien solo usa la web recibe los avisos dentro de fogarr y por correo. El módulo nunca llama al servicio push; el servidor entrega título y cuerpo ya traducidos al idioma de cada destinatario.
- **Texto del aviso push**: con `FOGARR_PUSH_CONTENT=generic` (valor por defecto) todos los avisos del módulo salen como título «Mascotas» y cuerpo «Tienes un aviso nuevo», sin nombre del animal, medicamento ni producto; el texto real se obtiene del servidor al abrir. Con `full`, el aviso lleva el texto de la tabla. Los datos del aviso son siempre `{ notificationId, path }`, con `path` = `href` de la entidad.

  | Aviso | Título (`full`) | Cuerpo (`full`) | Destino |
  |---|---|---|---|
  | Recordatorio `pets.carePlan` | «{mascota}: {pauta}» | «Toca el {fecha}» / «Venció el {fecha}» | `/pets/go/carePlan/{id}` |
  | Recordatorio `pets.medication.dose` | «{mascota}: {medicamento}» | «Toma de las {hora} · {dosis}» | `/pets/medications/{id}` |
  | Recordatorio `pets.medication.dose` (sin confirmar, uno por toma) | «{mascota}: {medicamento} sin confirmar» | «¿Se dio la toma del {fecha} a las {hora}?» | `/pets/medications/{id}` |
  | Recordatorio `pets.vetVisit` | «{mascota}: veterinario» | «{fecha y hora} · {clínica}» | `/pets/visits/{id}` |
  | Recordatorio `pets.vetVisit.followUp` | «{mascota}: revisión pendiente» | «Volver el {fecha}» | `/pets/visits/{id}` |
  | Recordatorio `pets.insurance.renewal` | «Seguro {aseguradora}» | «Se renueva el {fecha}» | `/pets/insurance/{id}` |
  | Recordatorio `pets.supply.restock` | «{suministro}» | «A {mascota} le quedan unos {n} días» | `/pets/supplies/{id}` |
  | Recordatorio `pets.care.routine` (pasado el margen) | «{mascota}: {rutina}» | «Sin marcar desde las {hora}» | `/pets/go/careTask/{id}` |
  | `pets.care.unassigned` | «Rutina sin responsable» | «{rutina} ha quedado sin asignar» | `/pets/care` |
  | `pets.medication.finished` | «{mascota}: {medicamento}» | «El tratamiento ha terminado» | `/pets/medications/{id}` |

  Las claves viven en `packages/modules/pets/src/i18n` (`pets.notifications.*`). El aviso push no lleva botones de acción en v1: se marca desde la pantalla de destino. Con `FOGARR_PUSH=off` no sale ningún aviso push y los de tomas solo se ven dentro de fogarr (y por correo si se configura), lo que la pantalla de ajustes del módulo advierte.
- **Tiempo real**: `publish(ctx, "pets.pet.<petId>", …)` al registrar tomas y rutinas; `useToday` usa `useLiveTopic` (de `@fogarr/core/client`) y recurre al sondeo si cae la conexión. En la aplicación el flujo solo está abierto en primer plano.
- **Actividad**: los eventos con `audit: true` (apartado 9) alimentan `<ActivityTimeline ref />` en la ficha y en la visita, en ambos clientes; el resumen llega ya traducido del servidor.
- **Panel**: widgets declarados en `descriptor.dashboard`: `pets.today` (orden 30, `size: "wide"`, permiso `pets.care.read`) y `pets.upcoming` (orden 31, `size: "small"`, `pets.pet.read`), ambos para web y aplicación. Cada uno tiene un componente web (`apps/web/src/modules/pets/widgets/`, registrado en el manifiesto de la web) y otro nativo (`apps/mobile/src/modules/pets/widgets/`) que obtienen los datos por la API con `useToday` y `useUpcoming` (procedimientos `today.get` y `upcoming.list`); no hay datos de widget fuera del contrato. En «Mascotas hoy» se puede marcar con un toque, igual que en la pantalla de inicio del módulo.
- **Búsqueda** y **exportación**: proveedores `search` y `export` (RF-MAS-123, RF-MAS-125). La búsqueda global está en los dos clientes; la exportación del hogar es `solo web`.

### 8.6 Listas

Sin dependencia directa: se pasa por el servicio de propuestas del núcleo (`@/core/list-proposals`, RF-NUC-170 y RF-NUC-171).

- **Origen automático**: el día de `pets.supply.restock` (lo mira `pets.supply.forecast`; el núcleo no emite un evento al vencer un recordatorio) o al completarlo, el módulo llama a `proposeFrom` con `source` = el suministro, `text` = su nombre (de 1 a 120 caracteres; si es más largo, se recorta) y `dedupeKey = pets:supply:<id>`, y anota `restockRequestedAt`.
- **Origen manual**: «Añadir a la lista» abre la confirmación con texto, cantidad y lista. Cancelar no escribe nada; confirmar llama a `supplies.requestRestock`, que crea la propuesta o recupera la pendiente, y la acepta con `listProposals.accept`.
- **Confirmar o descartar** es del núcleo; el elemento lo añade Listas con los permisos de quien confirma. Una propuesta descartada no vuelve a salir sola hasta el siguiente ciclo de compra; el botón sigue disponible.
- **Registrar la compra** retira la propuesta pendiente (`withdraw`).
- Sin Listas activo, `propose` no hace nada y el botón no se muestra.

### 8.7 Ciclo de vida del módulo

- `onEnable`: no crea datos (ni pautas de ejemplo).
- `onDisable`: nada propio; el núcleo pausa recordatorios y los trabajos saltan el hogar.
- `seed`: no hay tablas de catálogo; especies y plantillas viven en código del paquete compartido (`domain/`) con clave estable e i18n.
- Módulo desactivado: además de lo anterior, la aplicación deja de mostrar su pestaña y sus widgets en cuanto recibe la lista de módulos del hogar, y sus rutas responden 404.

## 9. Eventos

### 9.1 Emitidos

Todos llevan `householdId` implícito en el contexto. Se declaran en `descriptor.events` con su esquema zod. El bus de eventos existe solo en el servidor: los clientes no emiten ni reciben eventos (se enteran por tiempo real, notificaciones y actividad). Los de contactos, documentos y propuestas a Listas los emite el núcleo.

| Evento | Payload | `audit` |
|---|---|---|
| `pets.pet.created` · `pets.pet.updated` · `pets.pet.deleted` | `{ petId }` (sin los valores cambiados) | sí |
| `pets.pet.statusChanged` | `{ petId, from, to }` | sí |
| `pets.weight.recorded` | `{ petId, weightEntryId, weightGrams, measuredOn }` | no |
| `pets.vaccination.recorded` | `{ petId, vaccinationId, carePlanId?, nextDueDate? }` | sí |
| `pets.deworming.recorded` | `{ petId, dewormingId, carePlanId?, nextDueDate? }` | sí |
| `pets.carePlan.created` · `.updated` · `.deleted` | `{ petId, carePlanId }` | sí |
| `pets.vaccination.updated` · `.deleted`, `pets.deworming.updated` · `.deleted` | los de su alta | sí |
| `pets.medication.started` · `.updated` · `.finished` · `.deleted` | `{ petId, medicationId }` | sí |
| `pets.medicationDose.logged` | `{ petId, medicationId, doseId, status }` | no |
| `pets.vetVisit.scheduled` · `.completed` · `.updated` · `.cancelled` · `.deleted` | `{ petId, visitId, visitDate }` | sí |
| `pets.insurancePolicy.created` · `pets.insurancePolicy.updated` | `{ policyId, petIds }` | sí |
| `pets.supplyPurchase.recorded` | `{ supplyId, purchaseId, petId? }` | sí |
| `pets.careTask.created` · `.updated` · `.deleted` | `{ careTaskId, petId? }` | sí |
| `pets.careLog.recorded` | `{ careLogId, careTaskId?, petId?, status }` | no |

### 9.2 Consumidos

Declarados en `consumes` del manifiesto de servidor; manejadores en `apps/server/src/modules/pets/server/`.

| Evento | Manejador | Efecto (idempotente) |
|---|---|---|
| `core.reminder.completed` (filtro `refModule = "pets"`) | `on-reminder-completed.ts` | `pets.medication.dose` → registra la toma `GIVEN` si no existe y, en pautas por intervalo, crea el siguiente recordatorio si aún no lo hay. `pets.care.routine` → crea el registro `DONE` si no existe, con el día y la hora de la ocurrencia. `pets.supply.restock` → propone la reposición si `restockRequestedAt` es nulo (apartado 8.6). `pets.insurance.renewal` → avanza `renewalDate` si `autoRenews` |
| `core.reminder.skipped` (filtro `pets`) | `on-reminder-skipped.ts` | Toma `SKIPPED`. Rutina: registro `SKIPPED` si la omitió una persona (`origin = "USER"`); nada si fue automática (`SYSTEM`). Resto sin efecto |
| `core.reminder.unconfirmed` (filtro `pets.medication.dose`) | `on-reminder-unconfirmed.ts` | En pautas por intervalo, crea la toma posterior a `dueAt` más el intervalo, con `noticeSince = dueAt` para que no pierda su aviso, si la medicación sigue activa y no existe ya. En horas fijas, nada: la crea el núcleo |
| `core.member.left` | `on-member-left.ts` | Retira al miembro de las rutinas de asignación fija y de `primaryCarerMemberId` (RF-MAS-105); de los turnos lo retira el núcleo |

Los manejadores de `completed` y `skipped` miran `origin`. Ignoran `MODULE`: es el eco de una marca hecha desde Mascotas, que ya tiene su fila, y así no reaparece una que se desmarcó antes de llegar el evento. Ignoran también `SYSTEM`: la omisión automática de una rutina no deja registro. Solo actúan con `USER`.

### 9.3 Trabajos

Declarados en `jobs` del manifiesto de servidor. Las rutinas no tienen trabajo propio: generar sus ocurrencias, omitir las no marcadas y avisar de las pendientes es del núcleo (RF-NUC-169).

| Trabajo | Cron | Hace |
|---|---|---|
| `pets.medication.sweep` | diario 03:30 | Pasa a `COMPLETED` las medicaciones con `endDate` vencida; las tomas ya llegadas y sin marcar quedan sin confirmar (RF-MAS-43). Repasa además los recordatorios de todas las mascotas y rutinas, pasa a `EXPIRED` las pólizas sin renovación automática cuya fecha ha pasado, y absorbe lo marcado desde el núcleo mientras el módulo estaba desactivado |
| `pets.supply.forecast` | diario 04:00 | Recalcula `estimatedRunOutDate`, repara los avisos que falten y propone la compra el día del aviso (apartado 8.6) |

## 10. Requisitos no funcionales

| ID | Requisito |
|---|---|
| RNF-MAS-01 | **Aislamiento**: test de integración con `expectTenantIsolation()` sobre todas las rutas del contrato, llamadas a través del cliente tipado; todo identificador recibido (`petId`, `contactId`, `carePlanId`, `memberId`, `attachmentId`) se valida contra el hogar con `ctx.db`, `assertMembersBelong` o `assertContact` |
| RNF-MAS-02 | **Permisos**: por cada ruta de escritura, un caso con rol insuficiente (403) y otro con módulo desactivado (404) |
| RNF-MAS-03 | **Concurrencia**: marcar tomas y rutinas usa inserción con clave única u `updateMany` condicional; test con dos peticiones simultáneas que produce una sola fila. Las dos operaciones `offline: true` se prueban además con dos envíos de la misma `Idempotency-Key` (un solo efecto), con otro miembro que se adelantó (200 y la fila del primero) y con el objetivo ya borrado (404) |
| RNF-MAS-04 | **Lógica pura probada**: `care-plan-schedule` (meses de 28–31 días, 29 de febrero), `medication-schedule` (cambio de hora de verano e invierno en `Europe/Madrid`, tratamientos que cruzan medianoche), `supply-forecast` (compra anticipada, consumo cero), `age` (fechas aproximadas). Los turnos los prueba el núcleo |
| RNF-MAS-05 | **Fechas**: fechas civiles como `PlainDate`, nunca convertidas a `Date`; «hoy» en la zona del hogar; horas de tomas y rutinas en la zona del hogar |
| RNF-MAS-06 | **Rendimiento**: la página `/pets` y los procedimientos `pets.list` y `today.get` responden en menos de 300 ms (p95) con 10 mascotas, 20 rutinas y 5 años de historial en un equipo tipo Raspberry Pi 4; sin consultas N+1 (adjuntos con `listForMany`, entidades con `resolveEntities`) |
| RNF-MAS-07 | **Web en móvil y escritorio**: flujos del apartado 6 probados con Playwright en viewport de 360 px y de escritorio; subida de foto con `<input capture>` y compresión en cliente |
| RNF-MAS-08 | **Privacidad**: los datos sanitarios, el microchip y los documentos no se escriben en registros (`pino` en el servidor, `@/core/logger` en la aplicación). El módulo no llama a servicios externos; la única salida es el aviso push que envía el núcleo, que con el valor por defecto (`generic`) no lleva nombres de mascotas, medicamentos ni productos (apartado 8.5) |
| RNF-MAS-09 | **Internacionalización**: mensajes compartidos por web y aplicación en `packages/modules/pets/src/i18n/{es,gl,en}.json` (raíz `pets`; lo exclusivo de un cliente bajo `pets.web.*` o `pets.app.*`); `es.json` completo; especies, tipos, plantillas y textos de aviso por clave; `gl` y `en` con la misma estructura. Notificaciones, actividad y títulos de entidad los traduce el servidor. Pesos e importes con `Intl` |
| RNF-MAS-10 | **Accesibilidad** (web y aplicación): casillas de «Hoy» con etiqueta accesible que incluye mascota, tarea y hora; la gráfica de peso tiene tabla alternativa; el estado «vencido» no se comunica solo con color |
| RNF-MAS-11 | **Sin normativa embebida**: ningún test ni regla de dominio depende de una especie, vacuna o región concreta; las plantillas son datos |
| RNF-MAS-12 | **Idempotencia**: manejadores de eventos y trabajos reejecutables sin duplicar tomas, registros de rutina, recordatorios ni propuestas de reposición |
| RNF-MAS-13 | **Límites**: máximo 50 mascotas activas por hogar, 12 horas por pauta diaria y 100 rutinas por hogar (constantes de módulo), para acotar el volumen de recordatorios |
| RNF-MAS-14 | **Extremo a extremo web** (Playwright, `apps/web/e2e/pets/*.spec.ts`, contra el servidor compilado sirviendo la web compilada): alta de mascota con pautas; registrar vacuna y ver la próxima fecha; medicación con dos miembros marcando la misma toma; dos tomas sin confirmar que se marcan por separado; visita con coste y aparición en Gastos; reposición de suministro |
| RNF-MAS-15 | **Paridad de clientes**: toda pantalla `web + app` del apartado 6 existe en los dos clientes y usa los mismos *hooks* de `@fogarr/module-pets/client`; ninguna pantalla contiene reglas ni llama a `fetch`. Un PR que añade una pantalla `web + app` incluye las dos o deja abierta la tarea de la otra; el módulo no se da por entregado hasta que existen las dos |
| RNF-MAS-16 | **Pruebas por capa**: lógica pura en `packages/modules/pets/src/domain/*.test.ts` (una sola vez, vale para el servidor y los dos clientes); *hooks* con lógica (`useToday`, formularios de medicación, registro sanitario y rutinas) en `packages/modules/pets/src/client/*.test.ts` con cliente de API simulado; servicios y rutas en `*.int.test.ts` del servidor; componentes web con interacción no trivial en `apps/web/src/modules/pets/**/*.test.tsx` (Vitest y Testing Library, con cliente de API simulado); pantallas de la aplicación con `jest-expo` comprobando solo que usan el *hook* y pintan sus estados (cargando, vacío, sin conexión, «ya lo hizo otro»). No hay extremo a extremo automatizado en dispositivo: la lista manual de cada versión de la aplicación incluye foto de documento con la cámara, aviso push de una toma y consulta de una ficha sin conexión |
| RNF-MAS-17 | **Compatibilidad de la API**: el contrato solo cambia de forma aditiva dentro de `/api/v1` (`pnpm api:check`); todo `switch` de los clientes sobre un enumerado del apartado 4.1 tiene rama por defecto (un valor desconocido se pinta como «no disponible en esta versión»); la aplicación usa `useServerSupports(...)` antes de llamar a cualquier procedimiento con `since` posterior a su servidor mínimo |
| RNF-MAS-18 | **Sin conexión (aplicación)**: con el dispositivo sin red, una ficha ya visitada, «Hoy» y el veterinario habitual se muestran desde la caché con la marca de antigüedad; se puede marcar una toma y una rutina, que al recuperar la red se envían en orden y una sola vez; las demás escrituras quedan desactivadas con aviso. Solo `medicationDoses.create` y `careLogs.create` son `offline: true` (apartado 6.2) |
| RNF-MAS-19 | **Rendimiento en la aplicación**: listas largas (cartilla, historial de tomas) virtualizadas y con paginación por cursor; imágenes con miniatura (`variant=thumb`) y caché en disco |

## 11. Preguntas abiertas para el usuario

1. **Alcance del MVP.** *Resuelta (2026-12-20):* se mantiene el corte propuesto. Texto original: La propuesta deja para v1 seguros, dieta, suministros y servicios, y mete en el MVP ficha, cartilla, pautas, medicación, visitas, contactos, documentos, rutinas y coste de visitas. ¿Es el orden correcto para tu uso, o las compras recurrentes de pienso deberían entrar antes que el reparto de cuidados?
2. **Imputar a una mascota un gasto creado desde Gastos** (el flujo que ya usas: foto del ticket de la tienda de animales). La arquitectura solo contempla el sentido Mascotas → Gastos. Hacerlo al revés exige que el núcleo `costs` permita enlazar un gasto existente a un sujeto. ¿Lo quieres en v1? Afecta al núcleo y a la especificación de Gastos. *Resuelta (2026-12-21):* sí, desde el detalle del gasto, con un mecanismo común a los tres módulos (RF-NUC-174, RF-MAS-116).
3. **Suministros y lista de la compra.** *Resuelta (2026-12-20):* se propone y alguien confirma antes de añadir (RF-MAS-93, con RF-NUC-170 y RF-NUC-171); que marcarlo en la lista registre la compra sigue en futuro (RF-MAS-94). Texto original: ¿Quieres que la reposición añada el producto a la lista automáticamente, que lo proponga y tú confirmes, o que solo avise? ¿Y que marcarlo como comprado en la lista registre la compra en Mascotas?
4. **Contactos.** *Resuelta (2026-12-20):* agenda única del hogar en el núcleo, antes de construir la fase 6 (RF-NUC-165 y RF-NUC-166); desaparece la tabla propia y se retira RF-MAS-63. Texto original: Mascotas, Vehículos y Mantenimiento necesitan agenda (veterinario, taller, fontanero). Aquí se especifica una tabla propia para no bloquear; ¿prefieres una agenda única del hogar en el núcleo?
5. **Costes compartidos.** *Resuelta (2026-12-20):* sin prorrateo, en el bloque «Compartidos»; RF-MAS-117 sigue en futuro. Texto original: Un saco de pienso para dos gatos se imputa hoy al suministro y aparece como «Compartidos». ¿Basta, o quieres prorrateo entre mascotas? Además convendría una consulta del núcleo de costes por módulo de origen.
6. **Rol `LIMITED`.** *Resuelta (2026-12-20):* lectura por defecto; `WRITE` lo concede un administrador. Texto original: La arquitectura dice que por defecto puede «marcar tareas», pero también que el acceso `READ` solo concede permisos `*.read`. Para que un menor marque «le he dado de comer» necesita acceso `WRITE` al módulo. ¿Se le concede por defecto en Mascotas?
7. **Rutinas y recordatorios.** *Resuelta (2026-12-20):* las rutinas se apoyan en los recordatorios y los turnos del núcleo, sin motor propio, ocultas por defecto del calendario común y con una opción por rutina para mostrarlas (RF-MAS-100 a RF-MAS-105, RF-NUC-168 y RF-NUC-169). Texto original: Se ha decidido que las rutinas diarias no creen recordatorios del núcleo (serían decenas al día en el calendario) y tengan su propio aviso opcional. ¿De acuerdo, o prefieres verlas en el calendario común?
8. **Plantillas de pautas.** *Resuelta (2026-12-20):* sin plantillas hasta que alguien las revise: `templateSet` vale `"none"` por defecto (RF-MAS-32 y RF-MAS-34). Texto original: ¿Quieres un conjunto inicial `es` (perro, gato, hurón, conejo) revisado por ti o por un veterinario antes de publicarlo, o empezar con `templateSet = "none"` y que cada hogar cree las suyas? Las plantillas son sugerencias, pero al ser un proyecto público conviene decidir quién responde de su contenido.
9. **Visibilidad de costes y seguros** para el rol `LIMITED`. *Resuelta (2026-12-20):* se ocultan, también los documentos de tipo póliza.
10. **Ficha para cuidadores con enlace público.** *Resuelta (2026-12-20):* futuro (RF-MAS-126); se comparte impresa o en PDF. Texto original: un enlace sin cuenta para una residencia o un canguro: está como futuro por sus implicaciones de seguridad. ¿Es una necesidad real a corto plazo?
11. **Especies.** *Resuelta (2026-12-20):* un perro. Su flujo (paseos, comidas, cartilla, pastillas) va primero en pantallas, iconos y tipos de rutina, y el arenero no se propone a un perro; las demás especies conservan todo. Sin plantillas sanitarias (n.º 8). Texto original: ¿Qué animales hay hoy en tu hogar? Sirve para priorizar plantillas, iconos y tipos de rutina (el arenero o el paseo no aplican a todas).
12. **Ubicación del documento.** Resuelta: la revisión 2 de `02-arquitectura-modular.md` fija `docs/spec/`.
13. **Marcar sin conexión.** *Resuelta (2026-12-20):* sí, se encolan las dos operaciones de marcado y se acepta descubrir después que otro ya lo marcó (apartado 6.2). Texto original: La arquitectura deja Mascotas en nivel `cache`: sin cobertura se consulta, pero no se marca «le he dado la pastilla» ni «ya ha comido». ¿Basta para v1, o quieres subir a nivel `queue` las dos operaciones de marcado (tomas y rutinas), aceptando que al recuperar la conexión puedas descubrir que otro miembro ya lo había marcado?
14. **Qué queda solo en la web.** *Resuelta (2026-12-20):* las cinco, solo en la web. Texto original: Se propone que cartilla imprimible, ficha para cuidadores, carga de historial en bloque, ajustes del módulo y borrado definitivo sean `solo web`. ¿Alguna debe estar también en la aplicación (por ejemplo, compartir la ficha para cuidadores desde el teléfono)?
15. **Avisos de tomas y privacidad.** *Resuelta en lo que toca al push (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 7): activos con contenido genérico por defecto*; el aviso dice solo «Mascotas · Tienes un aviso nuevo». Para la medicación es poco útil sin abrir la aplicación; los recordatorios locales en el dispositivo siguen siendo una propuesta no adoptada. Relacionado: ¿quieres más adelante un widget de pantalla de inicio (Android/iOS) con «Hoy»? No está en v1.
16. **Tipos de hogar.** *Resuelta (2026-12-20):* Mascotas se puede activar también en hogares `PERSONAL` y `GROUP`; por defecto solo está activado en `HOME` (apartado 1).
17. **Hogar «Saldando cuentas».** *Resuelta (2026-12-20):* se escribe con normalidad y los costes quedan sin enlazar a Gastos (apartados 1 y 8.3).
