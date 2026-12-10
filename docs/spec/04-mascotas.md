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
- Contactos del hogar para mascotas: clínica, urgencias, peluquería, residencia, cuidador, aseguradora, tienda.
- Seguros (responsabilidad civil, salud) con renovación y pagos.
- Documentos (pasaporte, cartilla, certificado de microchip, pedigrí, contrato de adopción) con caducidad.
- Alimentación (dieta vigente e historial) y suministros de compra recurrente (pienso, arena, antiparasitarios) con aviso de reposición.
- Rutinas de cuidado repartidas entre miembros (paseos, comidas, arenero) y registro de «hecho».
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

- Solo en hogares de tipo `HOME` (`allowedHouseholdTypes: ["HOME"]`, `defaultEnabled: { HOME: true }`), conforme a la política por tipo de `03-tenancy-y-seguridad.md`.
- Hogar `ARCHIVED`: solo lectura. Módulo desactivado: 404 en páginas y API, recordatorios en pausa, datos intactos.

### Clientes y entrega

- **Web**: completa. Todo lo que describe este documento se puede hacer en la web.
- **Aplicación (Android e iOS)**: cubre el uso diario (consultar fichas y papeles, marcar rutinas y tomas, registrar vacunas, visitas, pesos y compras, recibir avisos). Cada pantalla del apartado 6 está marcada `web + app` o `solo web`; las `solo web` se abren desde la aplicación con la pantalla estándar «Abrir en la web».
- **Sin conexión**: solo en la aplicación y con nivel `cache` (lectura de lo último consultado; apartado 6.2). La web requiere conexión.
- **Orden de construcción**: Mascotas pertenece a la fase 6 de `05-clientes-y-api.md` (apartado 8.1), posterior a la publicación de la aplicación en las tiendas. Se aplica la definición de «terminado» de esa fase: contrato + servidor + web + pantallas `web + app` de la aplicación + textos en `es`. Hasta que el módulo esté en el registro de la aplicación (`apps/mobile/src/modules/registry.ts`), la aplicación lo lista en «Más» y lo abre en la web. Las prioridades MVP / v1 / futuro del apartado 3 ordenan el trabajo **dentro** del módulo y valen para los dos clientes.

## 2. Personas y casos de uso

| Persona | Descripción | Necesidad principal |
|---|---|---|
| **Responsable principal** (rol `MEMBER` o superior) | Quien lleva la cartilla y va al veterinario | No olvidar vacunas ni desparasitaciones; tener los papeles a mano en la consulta |
| **Conviviente** (`MEMBER`) | Pareja, hijo adulto, compañero | Saber si el animal ya ha comido o salido; apuntar lo que hace; saber qué le toca esta semana |
| **Menor o cuidador puntual** (`LIMITED`) | Hijo menor, abuela, canguro de mascotas con cuenta limitada | Ver la ficha y marcar rutinas y tomas, sin tocar datos sanitarios ni ver costes |
| **Administrador del hogar** (`ADMIN`, `OWNER`) | Configura el módulo | Ajustes, plantillas de pautas, borrados |
| **Agente MCP** | Asistente con clave de API | Consultar próximos cuidados y registrar pesos, tomas o compras por voz o chat |

Casos de uso principales:

1. **CU-1 Alta rápida.** Doy de alta a «Nube» (gata, nacida en 2021, microchip) con una foto desde el móvil en menos de un minuto y elijo qué pautas preventivas sugeridas quiero.
2. **CU-2 Vacuna puesta.** Salgo del veterinario, registro la vacuna (fecha, producto, lote, foto de la pegatina) y el módulo me propone la próxima fecha y crea el recordatorio.
3. **CU-3 Tratamiento.** El veterinario receta un antibiótico cada 12 horas durante 10 días: creo la medicación y cada miembro recibe el aviso y marca la toma; nadie la duplica.
4. **CU-4 «¿Ha comido?»** Llego a casa, abro «Hoy» y veo que la cena la marcó otro miembro a las 20:10.
5. **CU-5 Turnos.** Los paseos de la mañana rotan por semanas entre tres miembros; cada uno ve cuándo le toca.
6. **CU-6 Visita con gasto.** Registro la visita (motivo, diagnóstico, factura adjunta, 85,00 €) y el gasto aparece en Gastos para repartirlo.
7. **CU-7 Pienso.** Compro un saco de 12 kg; el módulo estima cuándo se acaba y me avisa una semana antes, con opción de mandarlo a la lista de la compra.
8. **CU-8 Papeles.** En la residencia me piden la cartilla y el seguro: los abro desde la ficha.
9. **CU-9 Cuidador.** Me voy de viaje: comparto la «ficha para cuidadores» (rutinas, dieta, medicación, veterinario de urgencias) en PDF o imprimible.
10. **CU-10 Cuánto cuesta.** Consulto el gasto anual por mascota desglosado por tipo.
11. **CU-11 Despedida.** Una mascota fallece: se marca el estado, se cancelan recordatorios y rutinas y su historial se conserva.

## 3. Requisitos funcionales

Prioridades: **MVP** (primera versión utilizable), **v1** (versión 1.0 pública), **futuro** (no comprometido). Todo es NUEVO respecto a killbill.

### 3.1 Ficha de la mascota

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-01 | Crear, editar y listar mascotas del hogar | MVP | (a) Solo `name` y `speciesKey` son obligatorios. (b) La lista muestra foto, nombre, especie, edad y el próximo cuidado pendiente. (c) Un miembro de otro hogar recibe 404 al pedir la mascota por su identificador. (d) La creación acepta `Idempotency-Key` |
| RF-MAS-02 | Especie desde catálogo de sistema con opción libre | MVP | (a) Catálogo de claves estables traducidas por i18n (`pets.species.<key>`): `dog`, `cat`, `rabbit`, `ferret`, `rodent`, `bird`, `fish`, `reptile`, `horse`, `other`. (b) Con `other` es obligatorio `speciesCustom`. (c) La raza es texto libre |
| RF-MAS-03 | Nacimiento exacto o aproximado y cálculo de edad | MVP | (a) `birthDate` es fecha civil; con `isBirthDateApproximate = true` la interfaz muestra «≈ 4 años». (b) La edad se calcula con `todayIn(household.timezone)`; no cambia según la zona del navegador |
| RF-MAS-04 | Datos de identificación: microchip, fecha y lugar de implantación, pasaporte, registro | MVP | (a) `microchipNumber` admite solo dígitos y letras, 9–20 caracteres, se guarda sin espacios. (b) No puede haber dos mascotas del mismo hogar con el mismo microchip (409 `PET_MICROCHIP_DUPLICATED`). (c) Si la especie está en `identificationRequiredSpecies` de los ajustes y no hay microchip, la ficha muestra un aviso no bloqueante «Falta la identificación». (d) Quitar la especie de los ajustes hace desaparecer el aviso |
| RF-MAS-05 | Foto de la mascota | MVP | (a) Se sube con `<AttachmentUploader role="avatar" capture />` y se enlaza a la entidad `pet`. (b) Cambiar la foto desenlaza la anterior. (c) Sin foto se muestra el icono de la especie |
| RF-MAS-06 | Historial de peso | MVP | (a) Alta de pesaje con fecha (por defecto hoy) y peso en kg con hasta 3 decimales, guardado en gramos. (b) Gráfica temporal y variación respecto al pesaje anterior. (c) Registrar el peso en una visita crea el mismo pesaje (uno solo por visita). (d) Peso ≤ 0 → 422 |
| RF-MAS-07 | Estado vital: activa, fallecida, cedida, perdida | MVP | (a) Pasar a `DECEASED` o `REHOMED` exige confirmación, cancela recordatorios (`cancelFor`), desactiva rutinas, medicaciones y pautas, y mueve la mascota a «Anteriores». (b) El historial sigue siendo consultable. (c) Volver a `ACTIVE` no reactiva nada automáticamente: ofrece revisar pautas |
| RF-MAS-08 | Datos de salud fijos: sexo, esterilización, alergias, condiciones crónicas, notas | MVP | Alergias y condiciones aparecen destacadas en la cabecera de la ficha y en la ficha para cuidadores |
| RF-MAS-09 | Borrado definitivo de una mascota | v1 | (a) Solo `ADMIN`. (b) Exige escribir el nombre. (c) Borra en cascada los datos del módulo, cancela recordatorios, desenlaza adjuntos y llama a `removeCost` por cada coste (los gastos ya creados en Gastos **no** se borran). (d) Se recomienda en pantalla usar el cambio de estado en su lugar |
| RF-MAS-10 | Peso objetivo y aviso de desviación | futuro | Aviso si los dos últimos pesajes se desvían más de un porcentaje configurable |
| RF-MAS-11 | Aviso de cumpleaños | v1 | Si el ajuste `birthdayReminders` está activo y la fecha no es aproximada, el cumpleaños aparece en el calendario (proveedor, no recordatorio) |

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
| RF-MAS-31 | Enlazar un registro (vacuna, desparasitación, visita) con su pauta | MVP | (a) Al guardar el registro con `carePlanId`, `lastDoneOn` = fecha del registro y `nextDueDate` = fecha + periodicidad (o la «validez hasta» si el usuario la indicó). (b) El recordatorio pendiente se completa y se crea el siguiente. (c) El formulario propone la pauta que coincide por tipo y clave |
| RF-MAS-32 | Plantillas de pautas sugeridas al dar de alta | MVP | (a) Las plantillas viven en código (`domain/care-plan-templates.ts`) con clave estable y texto i18n, agrupadas por especie y por conjunto (`templateSet`). (b) Son **sugerencias desmarcables**: nada se crea sin que el usuario lo acepte. (c) Con `templateSet = "none"` no se sugiere nada. (d) Toda plantilla es editable una vez creada (periodicidad, nombre, obligatoriedad) |
| RF-MAS-33 | Marca «obligatoria en mi zona» decidida por el hogar | MVP | (a) `isRequired` es un booleano informativo que el usuario activa por pauta; ninguna plantilla lo trae activado. (b) Las pautas marcadas se muestran con distintivo y, vencidas, encabezan la lista de pendientes. (c) El módulo no bloquea ninguna acción por incumplimiento |
| RF-MAS-34 | Ajustes del módulo por hogar para el contexto normativo | MVP | (a) `identificationRequiredSpecies` (por defecto `["dog","cat","ferret"]`, editable). (b) `templateSet` (por defecto `"es"`). (c) `regionNote`: texto libre que el hogar escribe (p. ej. «Galicia: revisar antirrábica») y se muestra en la pantalla de pautas. (d) Cambiar los ajustes no modifica pautas ya creadas |
| RF-MAS-35 | Copiar pautas de otra mascota del hogar | v1 | Crea pautas nuevas sin fechas; el usuario fija la última realización |
| RF-MAS-36 | Conjuntos de plantillas aportados por la comunidad (otros países o regiones) | futuro | Nuevos `templateSet` como ficheros de datos, sin cambios de esquema |

Nota de contexto (no normativa del producto): en España la identificación de perros, gatos y hurones es obligatoria, y la exigencia y periodicidad de la vacuna antirrábica dependen de cada comunidad autónoma y cambian con el tiempo. Por eso el producto se limita a (1) avisar de la falta de microchip según una lista de especies configurable y (2) ofrecer la antirrábica como plantilla con periodicidad editable y la casilla «obligatoria en mi zona» sin marcar. La interfaz incluye junto a ambos un texto fijo: «Comprueba la normativa de tu comunidad o pregunta a tu veterinario».

### 3.4 Tratamientos y medicación

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-40 | Crear una medicación o tratamiento con pauta | MVP | (a) Campos: nombre, motivo, dosis (texto), vía, pauta, fecha de inicio, fecha de fin (vacía = crónico), con o sin comida, instrucciones, visita de origen. (b) Tipos de pauta: `DAILY_TIMES` (horas fijas del día), `EVERY_N_HOURS`, `EVERY_N_DAYS`, `AS_NEEDED`. (c) `DAILY_TIMES` exige al menos una hora; `EVERY_N_*` exige intervalo ≥ 1 |
| RF-MAS-41 | Generar los avisos de toma | MVP | (a) `DAILY_TIMES`: un recordatorio recurrente diario por cada hora, en la zona del hogar, hasta `endDate`. (b) `EVERY_N_HOURS` con N divisor de 24 se convierte en horas fijas a partir de la primera toma; en otro caso, y en `EVERY_N_DAYS`, el módulo crea solo el recordatorio de la **siguiente** toma y, al registrarla, calcula y crea la posterior. (c) `AS_NEEDED` no genera avisos. (d) Antelación `[0]`: avisa a la hora |
| RF-MAS-42 | Registrar una toma (dada u omitida) | MVP | (a) Un toque desde «Hoy», la ficha o la notificación (la notificación dentro de fogarr ofrece «Hecho»; el aviso push de la aplicación abre la pantalla de la medicación con las tomas de hoy, sin botones de acción en el propio aviso en v1). (b) Dos miembros que marcan la misma toma a la vez producen **una** sola fila (unicidad `medicationId + scheduledAt`, operación condicional); el segundo ve «Ya la dio Ana a las 20:10». (c) Completar el recordatorio desde el núcleo registra la toma (evento `core.reminder.completed`). (d) Se puede registrar una toma no programada |
| RF-MAS-43 | Pausar, reanudar y finalizar | MVP | (a) Pausar o finalizar cancela los recordatorios pendientes. (b) Al llegar `endDate` un trabajo pasa el estado a `COMPLETED`. (c) El historial de tomas se conserva |
| RF-MAS-44 | Cumplimiento del tratamiento | v1 | La ficha de la medicación muestra tomas dadas / previstas y las omitidas |
| RF-MAS-45 | Existencias del medicamento y aviso de reposición | futuro | Unidades restantes descontadas por toma |

### 3.5 Visitas al veterinario

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-50 | Programar una visita | MVP | (a) Fecha obligatoria, hora opcional, clínica, motivo. (b) Crea un recordatorio (`dueAt` si hay hora, `dueDate` si no) con `dedupeKey = pets:vetVisit:<id>`; aparece en el calendario del hogar. (c) Cambiar la fecha actualiza el recordatorio; cancelar lo cancela |
| RF-MAS-51 | Registrar una visita realizada | MVP | (a) Campos: fecha, clínica y profesional, motivo, diagnóstico, notas, peso, adjuntos (informe, analítica, factura), coste. (b) Desde la visita se pueden añadir vacunas, desparasitaciones y medicaciones, que quedan enlazadas (`visitId`). (c) Una visita programada se convierte en realizada sin duplicarse. (d) Emite `pets.vetVisit.completed` |
| RF-MAS-52 | Revisión de seguimiento | MVP | Indicar «volver el…» crea un recordatorio `pets.vetVisit.followUp` con acceso directo a «Programar visita» |
| RF-MAS-53 | Coste de la visita | MVP | Véase RF-MAS-110 |
| RF-MAS-54 | Extraer datos de la factura o informe con OCR | futuro | Depende de que el núcleo exponga el OCR como servicio (hoy es interno de Gastos) |

### 3.6 Contactos

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-60 | Agenda de contactos del hogar para mascotas | MVP | (a) Tipos: clínica veterinaria, urgencias, peluquería, residencia, cuidador o paseador, adiestrador, aseguradora, tienda, criador o protectora, otro. (b) Campos: nombre, teléfono, teléfono de urgencias, correo, dirección, web, horario, notas. (c) Teléfono, correo y dirección se abren con `tel:`, `mailto:` y el mapa del dispositivo |
| RF-MAS-61 | Veterinario habitual por mascota | MVP | La ficha muestra el contacto con botón de llamada; se propone por defecto en visitas y vacunas |
| RF-MAS-62 | No se puede borrar un contacto en uso sin aviso | MVP | Borrar un contacto referenciado deja las referencias a `NULL` (`SetNull`) tras confirmación que indica cuántos registros lo usan |
| RF-MAS-63 | Agenda de contactos común a todo el hogar | futuro | Depende de una decisión del núcleo (pregunta abierta 4) |

### 3.7 Seguro

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-70 | Registrar pólizas | v1 | (a) Campos: aseguradora, número, tipo (`LIABILITY`, `HEALTH`, `COMBINED`, `OTHER`), inicio, renovación, prima, frecuencia de pago, capital, franquicia, teléfono de siniestros, renovación automática. (b) Una póliza cubre una o varias mascotas del hogar. (c) Admite adjuntos (condiciones, recibo) |
| RF-MAS-71 | Aviso de renovación | v1 | Recordatorio `pets.insurance.renewal` con antelaciones por defecto 30 y 7 días; al completarlo, la fecha de renovación avanza un periodo si `autoRenews` |
| RF-MAS-72 | Registrar el pago de la prima como coste | v1 | Crea un `serviceRecord` de tipo `INSURANCE_PREMIUM` enlazado a la póliza (RF-MAS-112) |
| RF-MAS-73 | Siniestros y reembolsos | futuro | |

### 3.8 Documentos

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-80 | Guardar documentos por mascota | MVP | (a) Tipos: pasaporte, cartilla sanitaria, certificado de microchip, inscripción en registro o censo, póliza, pedigrí, contrato de adopción o compra, licencia, analítica, receta, otro. (b) Uno o varios ficheros por documento (imagen o PDF) mediante el servicio de adjuntos con `role = "document"`. (c) Desde el móvil se puede fotografiar directamente (web: `<input capture>`; aplicación: cámara nativa o galería) |
| RF-MAS-81 | Caducidad con aviso | MVP | Un documento con `expiresOn` tiene un recordatorio `pets.document.expiry` (antelaciones 30 y 7 días); quitar la fecha lo cancela |
| RF-MAS-82 | Acceso rápido | MVP | La cabecera de la ficha enlaza al pasaporte y a la cartilla si existen; los documentos se ven sin descargar (imágenes) o se descargan (PDF) según las reglas del núcleo |

### 3.9 Alimentación y compras recurrentes

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-90 | Dieta vigente e historial | v1 | (a) Campos: alimento, marca, tipo, cantidad diaria en gramos, número de comidas, horas, notas. (b) Crear una dieta nueva cierra la anterior (`endDate`). (c) Solo hay una dieta abierta por mascota |
| RF-MAS-91 | Suministros recurrentes | v1 | (a) Campos: nombre, categoría (alimento, arena, antiparasitario, higiene, premios, otro), mascota o «todas», tamaño del envase y unidad, consumo diario, modo de reposición, antelación, tienda habitual, precio habitual. (b) Modos: `ESTIMATED` (envase ÷ consumo diario), `FIXED_INTERVAL` (cada N días), `MANUAL` (sin aviso) |
| RF-MAS-92 | Registrar una compra | v1 | (a) Fecha, número de envases, coste opcional. (b) Recalcula `estimatedRunOutDate`: en `ESTIMATED`, `max(fecha de compra, agotamiento previo) + envases × tamaño ÷ consumo diario` redondeado hacia abajo; en `FIXED_INTERVAL`, fecha + N días. (c) Actualiza el recordatorio `pets.supply.restock` (`dedupeKey = pets:supply:<id>`) a `estimatedRunOutDate − leadDays` |
| RF-MAS-93 | Pedir reposición | v1 | (a) Al vencer el recordatorio, o al pulsar «Se está acabando», se emite `pets.supply.restockRequested` una sola vez por ciclo de compra. (b) Si Listas está activo y decide consumir el evento, el producto aparece en la lista de la compra; Mascotas no importa nada de Listas. (c) Sin Listas, el aviso llega igualmente como recordatorio |
| RF-MAS-94 | Cerrar el ciclo desde la lista de la compra | futuro | Marcar el producto en Listas registraría la compra en Mascotas (requiere un evento de Listas; pregunta abierta 3) |

### 3.10 Reparto de cuidados

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-100 | Definir rutinas de cuidado | MVP | (a) Campos: título, tipo (comida, paseo, arenero o limpieza, cepillado, juego, otro), mascota o «todas», días de la semana, horas del día. (b) Al menos una hora y un día |
| RF-MAS-101 | Asignación fija, por turnos o libre | MVP | (a) `FIXED`: uno o varios miembros. (b) `ROTATION`: lista ordenada de miembros que rota por día o por semana desde una fecha de anclaje; la función pura `assigneeFor(task, date)` devuelve el mismo resultado para la misma fecha en cualquier dispositivo. (c) `ANYONE`: sin asignado. (d) Se pueden asignar miembros sin cuenta (no reciben avisos) |
| RF-MAS-102 | Vista «Hoy» con marcado de un toque | MVP | (a) Lista las ocurrencias de hoy de todas las mascotas con hora, responsable y estado. (b) Marcar crea una fila de registro con quién y cuándo; desmarcar la borra (solo el autor o `MEMBER`+). (c) Marcado simultáneo por dos miembros → una sola fila (unicidad `careTaskId + forDate + slot`). (d) El cambio se propaga a los demás dispositivos en menos de 2 s (tiempo real; en la aplicación, solo con la pantalla en primer plano) o en el siguiente sondeo |
| RF-MAS-103 | Registro de cuidado puntual | MVP | «Paseo extra», «Baño»: registro sin rutina, con hora y nota |
| RF-MAS-104 | Aviso de rutina pendiente | v1 | (a) Las rutinas **no** crean recordatorios del núcleo (evita inundar el calendario). (b) Si la rutina tiene `notifyAfterMinutes`, un trabajo notifica al responsable (o a todos si es libre) cuando pasa ese margen sin marcar; una vez por ocurrencia (`dedupeKey`). (c) Marcarla antes evita el aviso |
| RF-MAS-105 | Reasignación cuando un miembro sale del hogar | v1 | Al consumir `core.member.left`, el miembro se retira de asignaciones; una rutina `FIXED` sin asignados pasa a `ANYONE` y se notifica a los administradores |
| RF-MAS-106 | Intercambio de turnos y ausencias | futuro | |
| RF-MAS-107 | Estadísticas de reparto (quién hace qué) | futuro | |

### 3.11 Gastos asociados

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-110 | Coste en visitas veterinarias | MVP | (a) El formulario incluye `<CostField />` del núcleo (importe, fecha, pagador, «Añadir a Gastos»). (b) Guardar llama a `recordCost` con `source = vetVisit`, `subject = pet`, `categoryHint = "pets"` y los adjuntos de tipo factura. (c) Con Gastos activo se crea el gasto y se muestra `<CostBadge />` con «Ajustar reparto»; con Gastos inactivo el coste queda `UNLINKED` y cuenta en los totales. (d) Editar el importe en Gastos se refleja en la visita sin intervención (la fuente de verdad es el gasto) |
| RF-MAS-111 | Coste en compras de suministros | v1 | `source = supplyPurchase`; `subject = pet` si el suministro es de una mascota, o el propio `supply` si es compartido |
| RF-MAS-112 | Servicios y otros gastos | v1 | (a) Registro de peluquería, residencia (con fecha de inicio y fin), guardería, paseador, adiestramiento, prima de seguro, tasas, accesorios, otro. (b) Coste con `source = serviceRecord` |
| RF-MAS-113 | Total de gasto por mascota | MVP | (a) La ficha muestra el total del año en curso y de los últimos 12 meses con `sumCostsBySubject`. (b) Desglose por tipo de origen (veterinario, suministros, servicios, seguro). (c) Los importes coinciden al céntimo con los de Gastos cuando hay gasto enlazado |
| RF-MAS-114 | Resumen de gasto del módulo | v1 | Total por mascota y bloque «Compartidos» (suministros y pólizas sin mascota única); no se prorratea entre mascotas |
| RF-MAS-115 | Borrado con coste | MVP | Borrar una visita, compra o servicio llama a `removeCost`; si el gasto enlazado existe, se pregunta si borrarlo también (nunca si está liquidado) |
| RF-MAS-116 | Imputar a una mascota un gasto ya existente en Gastos (p. ej. creado fotografiando el ticket de la tienda de animales) | futuro | Requiere una operación nueva del núcleo `costs` (pregunta abierta 2) |
| RF-MAS-117 | Prorrateo de costes compartidos entre mascotas | futuro | |

### 3.12 Transversales

| ID | Requisito | Prioridad | Criterios de aceptación |
|---|---|---|---|
| RF-MAS-120 | Pendientes por mascota y del hogar | MVP | Lista «Próximos cuidados» (pautas, visitas, renovaciones, caducidades, reposiciones) ordenada por fecha, con los vencidos primero, obtenida de `reminders.listFor` / `listUpcoming` |
| RF-MAS-121 | Widgets del panel del hogar | MVP | «Mascotas hoy» (rutinas y tomas pendientes) y «Próximos cuidados» (7 días), en el panel de la web y en el de la aplicación (apartado 8.5) |
| RF-MAS-122 | Ficha para cuidadores | v1 | Página imprimible por mascota: foto, identificación, alergias, dieta, rutinas, medicación activa, veterinario habitual y de urgencias, seguro. Sin costes. Pantalla `solo web` |
| RF-MAS-123 | Búsqueda global | v1 | Proveedor de búsqueda: mascotas por nombre o microchip, contactos por nombre, documentos por título |
| RF-MAS-124 | Herramientas MCP | v1 | Apartado 5.3 |
| RF-MAS-125 | Exportación y borrado por hogar | v1 | `providers.export` genera `pets.json` con todas las tablas y la relación de adjuntos |
| RF-MAS-126 | Enlace público temporal de la ficha para cuidadores (sin cuenta) | futuro | Token con caducidad, solo lectura |
| RF-MAS-127 | Aviso de mascota perdida con cartel | futuro | |

## 4. Modelo de datos

Migraciones SQL en `apps/server/migrations/pets/`. Convenciones de `02-arquitectura-modular.md` (apartado 5): todas las tablas llevan `id` (cuid), `householdId` NOT NULL con relación a `Household` (`onDelete: Cascade`), `createdAt`, `updatedAt` y al menos un índice que empieza por `householdId`. No se repiten en las tablas siguientes. Salvo indicación, las relaciones internas a `Pet` son `onDelete: Cascade` y las columnas `...MemberId` son relación a `Member` con `onDelete: SetNull` (autoría o asignación; el módulo no tiene filas contables). No hay claves ajenas a otros módulos. Los importes de coste **no** se guardan en el módulo: viven en `core_cost`. Ninguna creación del módulo es `offline: true` (apartado 6.2), así que los `id` los genera siempre el servidor. Las filas de la base de datos no salen del servidor: los servicios devuelven los tipos de salida del contrato (`domain/types.ts`), y los enumerados siguientes viajan en la API como enumerados abiertos (`openEnum`). Las migraciones siguen `04-convenciones.md` (apartado 5) y `docs/decisiones/0005-capa-de-datos-kysely.md`. Los tipos de columna y los listados de este apartado conservan la notación de Prisma con la que se redactó la especificación (`String?`, `@db.Date`, `model … { }`, `onDelete`): se leen como descripción de las tablas, no como ficheros que existan. Donde dice «SQL manual» es SQL que va en la migración, junto a su tabla. Las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`.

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
| `PetContactKind` | `VET_CLINIC`, `EMERGENCY_VET`, `GROOMER`, `BOARDING`, `SITTER`, `TRAINER`, `INSURER`, `SHOP`, `BREEDER_SHELTER`, `OTHER` |
| `PetInsuranceType` | `LIABILITY`, `HEALTH`, `COMBINED`, `OTHER` |
| `PetPaymentFrequency` | `MONTHLY`, `QUARTERLY`, `SEMIANNUAL`, `ANNUAL` |
| `PetPolicyStatus` | `ACTIVE`, `EXPIRED`, `CANCELLED` |
| `PetDocumentKind` | `PASSPORT`, `HEALTH_BOOKLET`, `MICROCHIP_CERTIFICATE`, `REGISTRATION`, `INSURANCE_POLICY`, `PEDIGREE`, `ADOPTION_CONTRACT`, `LICENSE`, `LAB_RESULT`, `PRESCRIPTION`, `OTHER` |
| `PetFoodType` | `DRY`, `WET`, `RAW`, `HOMEMADE`, `MIXED`, `OTHER` |
| `PetSupplyCategory` | `FOOD`, `LITTER`, `ANTIPARASITIC`, `HYGIENE`, `TREATS`, `OTHER` |
| `PetSupplyUnit` | `GRAM`, `MILLILITER`, `UNIT` |
| `PetRestockMode` | `ESTIMATED`, `FIXED_INTERVAL`, `MANUAL` |
| `PetServiceKind` | `GROOMING`, `BOARDING`, `DAYCARE`, `WALKING`, `TRAINING`, `INSURANCE_PREMIUM`, `FEE`, `ACCESSORY`, `OTHER` |
| `PetCareTaskKind` | `FEEDING`, `WALK`, `LITTER`, `GROOMING`, `PLAY`, `OTHER` |
| `PetCareAssignment` | `FIXED`, `ROTATION`, `ANYONE` |
| `PetRotationUnit` | `DAY`, `WEEK` |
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
| `primaryVetContactId` | `String?` | `PetContact`, `SetNull` |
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
| `nextDueDate` | `DateTime? @db.Date` | Calculada; editable a mano |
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
| `contactId` | `String?` | `PetContact`, `SetNull` |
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

### 4.9 `PetVetVisit` → `pets_vet_visit` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `status` | `PetVisitStatus` | |
| `visitDate` | `DateTime @db.Date` | Siempre presente; ordena la cartilla |
| `startsAt` | `DateTime? @db.Timestamptz(3)` | Solo si la cita tiene hora; su fecha civil en la zona del hogar debe coincidir con `visitDate` |
| `reason` | `PetVisitReason` | |
| `reasonText` | `String?` | |
| `contactId` | `String?` | `PetContact`, `SetNull` |
| `vetName` | `String?` | |
| `diagnosis`, `notes` | `String?` | |
| `followUpDate` | `DateTime? @db.Date` | |
| `carePlanId` | `String?` | Para pautas de tipo `CHECKUP` |
| `createdByMemberId` | `String?` | |

Índices: `(householdId, petId, visitDate)`, `(householdId, status, visitDate)`.

### 4.10 `PetContact` → `pets_contact` (MVP)

`kind` (`PetContactKind`), `name`, `phone?`, `emergencyPhone?`, `email?`, `address?`, `website?`, `openingHours?`, `notes?`, `archivedAt?`, `createdByMemberId?`. Es del hogar, no de una mascota. Índice: `(householdId, kind, name)`.

### 4.11 `PetDocument` → `pets_document` (MVP)

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String` | |
| `kind` | `PetDocumentKind` | |
| `title` | `String` | |
| `documentNumber`, `issuer` | `String?` | |
| `issuedOn`, `expiresOn` | `DateTime? @db.Date` | |
| `notes` | `String?` | |
| `createdByMemberId` | `String?` | |

Los ficheros son adjuntos del núcleo enlazados a la entidad `document`. Índices: `(householdId, petId, kind)`, `(householdId, expiresOn)`.

### 4.12 `PetInsurancePolicy` → `pets_insurance_policy` y `PetInsurancePolicyPet` → `pets_insurance_policy_pet` (v1)

Póliza: `insurerName`, `insurerContactId?` (`PetContact`, `SetNull`), `policyNumber?`, `type` (`PetInsuranceType`), `startDate?`, `renewalDate?`, `premiumCents Int?` (`CHECK >= 0`, informativo), `paymentFrequency?`, `coverageLimitCents Int?`, `deductibleCents Int?`, `claimsPhone?`, `autoRenews Boolean` (por defecto `true`), `status` (`PetPolicyStatus`), `notes?`, `createdByMemberId?`. Índice: `(householdId, status, renewalDate)`.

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
| `restockRequestedAt` | `DateTime? @db.Timestamptz(3)` | Evita emitir dos veces el evento en el mismo ciclo; se anula al registrar una compra |
| `usualPriceCents` | `Int?` | Sugerencia para el formulario de compra |
| `shopContactId` | `String?` | `PetContact`, `SetNull` |
| `isActive` | `Boolean` | |

Compra: `supplyId` (`Cascade`), `purchasedOn`, `packages Int` (`CHECK >= 1`), `notes?`, `createdByMemberId?`. Índices: `(householdId, isActive, estimatedRunOutDate)` y `(householdId, supplyId, purchasedOn)`.

### 4.15 `PetServiceRecord` → `pets_service_record` (v1)

`petId?` (`SetNull`; `NULL` solo si hay `policyId`), `policyId?` (`PetInsurancePolicy`, `SetNull`), `kind` (`PetServiceKind`), `title`, `startDate`, `endDate?` (estancias), `contactId?`, `notes?`, `createdByMemberId?`. Índice: `(householdId, petId, startDate)`.

### 4.16 `PetCareTask`, `PetCareTaskAssignee`, `PetCareLog` (MVP)

`PetCareTask` → `pets_care_task`:

| Campo | Tipo | Notas |
|---|---|---|
| `petId` | `String?` | `NULL` = todas las mascotas activas |
| `kind` | `PetCareTaskKind` | |
| `title` | `String` | |
| `daysOfWeek` | `Int[]` | ISO 1–7 (lunes = 1); no vacío |
| `timesOfDay` | `String[]` | `"HH:mm"`; no vacío. Cada hora es un `slot` |
| `assignment` | `PetCareAssignment` | |
| `rotationUnit` | `PetRotationUnit?` | Obligatorio en `ROTATION` |
| `rotationAnchorDate` | `DateTime? @db.Date` | Obligatorio en `ROTATION`; semanas de lunes a domingo |
| `notifyAfterMinutes` | `Int?` | `NULL` = sin aviso |
| `isActive` | `Boolean` | |
| `createdByMemberId` | `String?` | |

`PetCareTaskAssignee` → `pets_care_task_assignee`: `householdId`, `careTaskId` (`Cascade`), `memberId` (`Member`, `Cascade`), `position Int`; única `(careTaskId, memberId)`.

`PetCareLog` → `pets_care_log`: `petId?`, `careTaskId?` (`SetNull`), `kind`, `forDate @db.Date`, `slot String?` (`"HH:mm"`), `status` (`PetCareLogStatus`), `loggedAt`, `loggedByMemberId?`, `notes?`. Única `(careTaskId, forDate, slot)`. Índice: `(householdId, forDate)`.

Regla de turnos (`domain/care-rotation.ts`, pura): `índice = floor(periodos entre rotationAnchorDate y la fecha) mod n`, sobre los asignados con miembro activo ordenados por `position`.

### 4.17 Ajustes del módulo (`core_household_module.settings`)

El esquema vive en `packages/modules/pets/src/domain/types.ts` y se declara en `descriptor.settings`.

```ts
export const petsSettingsSchema = z.object({
  identificationRequiredSpecies: z.array(z.string()).default(["dog", "cat", "ferret"]),
  templateSet: z.enum(["es", "none"]).default("es"),
  regionNote: z.string().max(500).default(""),
  weightUnit: z.enum(["kg", "lb"]).default("kg"),       // solo presentación; se guarda en gramos
  birthdayReminders: z.boolean().default(true),
  defaultLeadTimeDays: z.array(z.number().int().min(0)).default([14, 3]),
});
```

## 5. API y servicios

La API es **el contrato que consumen la web y la aplicación** (`05-clientes-y-api.md`, apartado 2): no hay rutas solo para la web: la web es una aplicación de una sola página que lee y escribe por las mismas rutas que la aplicación. El módulo define su parte en `packages/modules/pets/src/contract/index.ts` (`petsContract`, procedimientos oRPC con esquemas zod de `domain/types.ts`) y el servidor la implementa en `apps/server/src/modules/pets/api/router.ts` con manejadores de una línea que llaman a los servicios del apartado 5.2. Ya no existe `defineRoute`: actor (sesión web, credencial de dispositivo o clave de API), hogar, módulo activo, permiso, límite de peticiones e idempotencia los aplica `@/core/http` a partir de los metadatos de cada procedimiento.

### 5.1 Contrato de API (`contract.pets.*`)

Reglas comunes a todos los procedimientos de la tabla:

- **Ruta**: relativa a `/api/v1/households/{householdId}/pets`, con la forma normativa `/<recurso-plural>[/{id}[/<acción>]]`. La colección de mascotas es, por tanto, `/api/v1/households/{householdId}/pets/pets` (como `/vehicles/vehicles` en el ejemplo normativo). Los recursos hijos **no se anidan** bajo la mascota: se listan con `?petId=` y se crean con `petId` en el cuerpo; así toda entidad se puede leer solo con su identificador, que es lo que necesitan los enlaces de recordatorios y notificaciones (apartado 5.4).
- **Metadatos**: `module: "pets"`, el permiso indicado, `since: 1` y **`offline: false`** en todos (el módulo es de nivel `cache`; apartado 6.2). Lo que se añada tras la primera publicación llevará su `since` y se usará en la aplicación tras `useServerSupports(...)`.
- **Entrada**: un único objeto zod con `householdId`, los parámetros de ruta, los de consulta y el cuerpo.
- **Salida**: el recurso **directamente**, sin envoltorio; las colecciones, `{ items, nextCursor }` (`pageOf(schema)`, cursor y `limit` ≤ 100); los borrados y las acciones sin resultado, 204. Las creaciones responden 201.
- **Enumerados de salida abiertos** (`openEnum`): todos los del apartado 4.1. Los catálogos de sistema (especies, plantillas de pautas) devuelven la clave estable y además `name` ya traducido, para aplicaciones más antiguas que el servidor.
- **Errores**: formato de oRPC (`{ defined, code, status, message, data }`) con `message` en el idioma del usuario. Además de los comunes, el módulo declara con `.errors()`: `PET_MICROCHIP_DUPLICATED` (409), `PET_NOT_ACTIVE` (409, escribir cuidados en una mascota no activa), `PET_MEDICATION_NOT_ACTIVE` (409), `PET_VISIT_ALREADY_COMPLETED` (409), `PET_DIET_OVERLAP` (409). Los clientes los traducen con `errors.<CODE>`.
- **Ficheros**: ningún procedimiento recibe ficheros. Fotos y documentos se suben antes por la ruta de adjuntos del núcleo y aquí viaja `attachmentIds`.
- **Fechas y cantidades**: fechas civiles `"YYYY-MM-DD"`, instantes ISO 8601 UTC, pesos en gramos (`weightGrams`), importes en céntimos.

Acciones estándar: `list`, `get`, `create`, `update` (`PATCH`), `remove` (`DELETE`). «CRUD» en la tabla significa esas cinco sobre `/<recurso>` y `/<recurso>/{id}`.

| Procedimientos (`contract.pets.…`) | Método y ruta | Permiso | Descripción |
|---|---|---|---|
| `pets.list` · `pets.create` | `GET /pets` · `POST /pets` | `pets.pet.read` · `pets.pet.create` | Lista (`?status=`) y alta |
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
| `medicationDoses.create` · `medicationDoses.remove` | `POST /medication-doses` · `DELETE /medication-doses/{doseId}` | `pets.medication.logDose` | Registrar o deshacer toma. Cuerpo: `{ medicationId, scheduledAt?, status, loggedAt?, notes? }`. Es una operación de intención (fija el estado, no lo alterna): si ya existe, 200 con la fila existente |
| `visits.*` (CRUD) | `/visits` (`?petId=&status=`) | `pets.health.*` | Visitas; el cuerpo admite `cost` (entrada de `<CostField />`), `weightGrams` y `attachmentIds` |
| `visits.complete` · `visits.cancel` | `POST /visits/{visitId}/complete` · `/cancel` | `pets.health.update` | |
| `documents.*` (CRUD) | `/documents` (`?petId=`) | `pets.document.read` · `pets.document.manage` | Documentos |
| `diets.list` · `diets.create` · `diets.update` | `GET /diets?petId=` · `POST /diets` · `PATCH /diets/{dietId}` | `pets.pet.read` · `pets.supply.manage` | Dieta |
| `serviceRecords.*` (CRUD) | `/service-records` (`?petId=`) | `pets.cost.read` · `pets.supply.manage` | Servicios y otros gastos |
| `contacts.*` (CRUD) | `/contacts` | `pets.contact.read` · `pets.contact.manage` | Contactos |
| `insurancePolicies.*` (CRUD) | `/insurance-policies` | `pets.insurance.read` · `pets.insurance.manage` | Pólizas |
| `supplies.*` (CRUD) | `/supplies` | `pets.supply.read` · `pets.supply.manage` | Suministros |
| `supplies.requestRestock` | `POST /supplies/{supplyId}/request-restock` | `pets.supply.recordPurchase` | «Se está acabando» |
| `supplyPurchases.get` · `supplyPurchases.create` · `supplyPurchases.remove` | `GET /supply-purchases/{purchaseId}` · `POST /supply-purchases` · `DELETE /supply-purchases/{purchaseId}` | `pets.supply.read` · `pets.supply.recordPurchase` | Compra (cuerpo con `supplyId`; admite `cost`) |
| `careTasks.*` (CRUD) | `/care-tasks` | `pets.care.read` · `pets.care.manage` | Rutinas |
| `today.get` | `GET /today?date=` | `pets.care.read` | Ocurrencias de rutinas y tomas del día con responsable y estado. Es también la fuente del widget «Mascotas hoy» |
| `careLogs.create` · `careLogs.remove` | `POST /care-logs` · `DELETE /care-logs/{careLogId}` | `pets.care.log` | Marcar y desmarcar. Cuerpo: `{ careTaskId?, petId?, kind, forDate, slot?, status, notes? }`. Operación de intención: si ya existe la fila de esa ocurrencia, 200 con la existente |
| `upcoming.list` | `GET /upcoming?days=&petId=` | `pets.pet.read` | Próximos cuidados del hogar. Fuente del widget «Próximos cuidados» |
| `costs.summary` | `GET /costs/summary?from=&to=` | `pets.cost.read` | Resumen del módulo (RF-MAS-114) |

Los ajustes del módulo se leen y escriben por la ruta del núcleo de módulos (permiso `pets.settings.manage`).

### 5.2 Servicios (`apps/server/src/modules/pets/server/`)

Firma `async function verboObjeto(ctx, input)`, `requirePermission` en la primera línea de cada escritura, transacción con `ctx.db.transaction()`, eventos dentro de ella (`emit(ctx, …, { tx })`) y `publish` tras confirmar. `input` y el resultado son tipos de `domain/types.ts` (los mismos del contrato), nunca filas de la base de datos: la API y MCP ven el mismo modelo, y la web y la aplicación lo reciben por la API. Los servicios no saben si la llamada llegó por cookie, por credencial de dispositivo o por clave de API.

| Fichero | Funciones públicas principales |
|---|---|
| `pets.service.ts` | `listPets`, `getPet`, `createPet`, `updatePet`, `changePetStatus`, `deletePet`, `recordWeight` |
| `health.service.ts` | `listTimeline`, `createCarePlan`, `updateCarePlan`, `recordVaccination`, `recordDeworming`, `bulkImportVaccinations` |
| `medications.service.ts` | `createMedication`, `pauseMedication`, `resumeMedication`, `finishMedication`, `logDose`, `undoDose`, `syncDoseReminders` |
| `visits.service.ts` | `scheduleVisit`, `completeVisit`, `cancelVisit`, `updateVisit`, `deleteVisit` |
| `care.service.ts` | `listToday`, `createCareTask`, `updateCareTask`, `logCare`, `undoCareLog` |
| `supplies.service.ts` | `createSupply`, `recordPurchase`, `requestRestock`, `setDiet`, `createServiceRecord` |
| `documents.service.ts`, `contacts.service.ts`, `insurance.service.ts` | CRUD y sincronización de recordatorios |
| `costs.service.ts` | `getPetCostSummary`, `getModuleCostSummary` (sobre `@/core/costs`) |
| `reminders-sync.ts` | Único punto que llama a `reminders.upsert` / `cancelFor` con las claves del apartado 8.1 |
| `resolvers.ts`, `calendar.ts`, `search.ts`, `export.ts`, `jobs.ts`, `on-*.ts` | Proveedores, trabajos y manejadores de eventos. Los resolutores devuelven `{ id, title, subtitle?, icon }` con el título ya traducido; el `href` sale del descriptor |

Lógica pura en `packages/modules/pets/src/domain/` (con tests; la ejecutan igual el servidor, la web y la aplicación): `age.ts`, `care-plan-schedule.ts` (próxima fecha), `care-plan-templates.ts`, `medication-schedule.ts` (ocurrencias de tomas, conversión de «cada N horas»), `care-rotation.ts`, `care-occurrences.ts` (ocurrencias del día), `supply-forecast.ts`, `microchip.ts` (normalización), `types.ts` (esquemas zod de entrada y de salida). La fecha actual entra siempre por parámetro.

Reglas de `domain/` que se ejecutan **también en los clientes**, para previsualizar sin ir al servidor y con el mismo resultado que este calculará: edad (`age`), «Próxima: …» al registrar una vacuna o desparasitación (`care-plan-schedule`), horas de toma resultantes de una pauta (`medication-schedule`), a quién le toca cada turno (`care-rotation`, RF-MAS-101 b), fecha estimada de agotamiento (`supply-forecast`) y validación de microchip (`microchip`).

### 5.3 Herramientas MCP (v1)

Registradas con `providers.mcp` en `apps/server/src/modules/pets/mcp/tools.ts`. MCP es un segundo adaptador sobre los mismos servicios, no un cliente de la API HTTP: las herramientas llaman a los servicios con `actor.kind = "api"` y los permisos del usuario, reutilizan los esquemas zod del paquete del módulo y se autentican con clave de API personal (no con credenciales de dispositivo). La aplicación no usa MCP. Pesos en kg e importes en euros con decimales en el borde.

| Herramienta | Hace |
|---|---|
| `pets_list_pets` | Mascotas activas con edad, último peso y próximo cuidado |
| `pets_get_pet` | Ficha completa, medicación activa y pendientes |
| `pets_list_upcoming_care` | Próximos cuidados del hogar o de una mascota |
| `pets_record_weight` | Registra un pesaje |
| `pets_record_vaccination` · `pets_record_deworming` | Registra y avanza la pauta |
| `pets_record_vet_visit` | Visita realizada, con coste opcional |
| `pets_log_dose` · `pets_log_care` | Marca toma o rutina |
| `pets_record_supply_purchase` | Compra con coste opcional |
| `pets_get_cost_summary` | Gasto por mascota en un rango |

### 5.4 Descriptor y manifiestos

El módulo se define en cuatro sitios (`02-arquitectura-modular.md`, apartado 3): paquete compartido (descriptor y contrato), servidor, web y aplicación.

**Descriptor compartido** — `packages/modules/pets/src/descriptor.ts` (`petsDescriptor`), solo datos:

- Identidad: `id: "pets"`, `icon: "PawPrint"`, `version: 1`, `defaultEnabled: { HOME: true }`, `allowedHouseholdTypes: ["HOME"]`, `routes: { basePath: "/pets", apiBasePath: "/pets" }`.
- `navigation`: apartado 6. `permissions`: apartado 7. `events`: apartado 9.1, con sus esquemas zod. `settings`: apartado 4.17. `dashboard`: apartado 8.5.
- `offline: { level: "cache" }` (apartado 6.2).
- `entities`, con el `href` (relativo a `/h/{householdId}`, válido en web y en aplicación) que usan recordatorios, notificaciones, actividad, calendario, búsqueda y costes:

| `type` | `attachable` | `remindable` | `costable` | `href(id)` |
|---|---|---|---|---|
| `pet` | sí | no | no (es sujeto de costes) | `/pets/{id}` |
| `vetVisit` | sí | sí | sí | `/pets/visits/{id}` |
| `medication` | no | sí | no | `/pets/medications/{id}` |
| `carePlan` | no | sí | no | `/pets/care-plans/{id}` |
| `vaccination` | sí | no | no | `/pets/vaccinations/{id}` |
| `deworming` | no | no | no | `/pets/dewormings/{id}` |
| `document` | sí | sí | no | `/pets/documents/{id}` |
| `insurancePolicy` | sí | sí | no (sujeto) | `/pets/insurance/{id}` |
| `supply` | no | sí | no (sujeto) | `/pets/supplies/{id}` |
| `supplyPurchase` | sí | no | sí | `/pets/supply-purchases/{id}` |
| `serviceRecord` | sí | no | sí | `/pets/service-records/{id}` |
| `contact` | no | no | no | `/pets/contacts/{id}` |

Como `href` solo recibe el identificador de la entidad, las entidades sin pantalla propia tienen una **ruta de entrada** (apartado 6) que lee la entidad y redirige a la pantalla que la muestra.

**Manifiesto de servidor** — `apps/server/src/modules/pets/manifest.ts`: `tables` (todas las del apartado 4), `router`, un resolutor por cada tipo de entidad, `consumes` (apartado 9.2), `jobs` (apartado 9.3), `providers` (`calendar`, `search`, `mcp`, `export`; **sin** `sync`, que es solo para el nivel `replica`) y `lifecycle` (apartado 8.7). No hay `seed`.

**Manifiesto de la web** — `apps/web/src/modules/pets/manifest.ts` (junto a `pages/`, `components/` y `widgets/`): los dos widgets del panel y los cargadores de mensajes de `es`, `gl` y `en`. **Manifiesto de la aplicación** — `apps/mobile/src/modules/pets/manifest.ts` con los dos widgets nativos; sin `replica`. Ambos se deducen de los widgets declarados en el descriptor.

### 5.5 *Hooks* compartidos (`packages/modules/pets/src/client/`)

Consultas, mutaciones y lógica de formularios viven aquí, sin interfaz, y las usan por igual las páginas web y las pantallas de la aplicación. Una pantalla no contiene reglas: si al escribir la segunda versión hay que copiar un cálculo, va a `domain/` o a `client/`. Las mutaciones invalidan la caché dentro del *hook*.

| Fichero | Contenido no trivial |
|---|---|
| `api.ts` | `usePetsApi()` = `useApiSlice<typeof petsContract>("pets")` |
| `use-pets.ts`, `use-pet.ts` | Lista y ficha; `usePetForm` (alta en tres pasos, validación de microchip, especie `other`) |
| `use-care-plan-suggestions.ts` | Paso 3 del alta: plantillas sugeridas desmarcables y fecha de la última vez (RF-MAS-32) |
| `use-today.ts` | `useToday(householdId, date)`: consulta `today.get`, se suscribe a `pets.pet.<petId>` con `useLiveTopic`, y expone `logDose`, `logCare` y `undo` con respuesta optimista y resolución de «ya lo hizo otro» (RF-MAS-42 b, RF-MAS-102 c). Lo usan la pantalla de inicio, la ficha y el widget «Mascotas hoy» |
| `use-health-record-form.ts` | Formularios de vacuna y desparasitación: pauta propuesta, veterinario habitual y previsualización de «Próxima: …» (RF-MAS-31) |
| `use-medication-form.ts` | Tipos de pauta, validaciones cruzadas y previsualización de las horas de toma (RF-MAS-40, RF-MAS-41) |
| `use-visit-form.ts` | Programar, completar (con peso, registros enlazados, adjuntos y `useCostField` del núcleo) |
| `use-care-task-form.ts` | Asignación y previsualización de turnos con `assigneeFor` |
| `use-supplies.ts` | Lista, compra y previsualización de la fecha de agotamiento |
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

- **Web**: diseño primero para móvil (360 px) y también escritorio, objetivos táctiles ≥ 44 px, modo oscuro, componentes de `@/ui` de `apps/web` (sobre Radix y Tailwind), páginas en `pages/*-page.tsx`. Son páginas de la aplicación de una sola página: leen y escriben por la API con los *hooks* del apartado 5.5, sin datos precargados por el servidor. Los listados, formularios y fichas sencillos (contactos, documentos, pautas, suministros, historiales) se montan con las piezas genéricas `DataTable`, `FormFields` y `DetailList` de `@/ui`, configuradas con los esquemas zod y las claves i18n del módulo; solo se escriben a mano las pantallas con interacción propia («Hoy», alta en tres pasos, medicación, completar visita, gráfica de peso).
- **Aplicación**: pantallas nativas en `screens/*-screen.tsx` con el sistema de diseño nativo (`@/ui` de `apps/mobile`) sobre los mismos *tokens*, objetivos táctiles ≥ 44 pt, modo oscuro, tamaño de letra del sistema, listas largas con `@shopify/flash-list`.
- En ambos: textos por i18n desde `@fogarr/module-pets/i18n` y comportamiento desde los *hooks* del apartado 5.5.

| Ruta | Pantalla | Clientes | Contenido |
|---|---|---|---|
| `/pets` | Inicio del módulo | web + app | Bloque **Hoy** (rutinas y tomas con casilla grande, hora y avatar del responsable), tarjetas de mascotas (foto, edad, distintivos de pendiente o vencido), acceso a «Próximos cuidados». Estado vacío con «Añadir tu primera mascota» |
| `/pets/new` | Alta | web + app | Paso 1: foto, nombre, especie, nacimiento. Paso 2 (opcional): identificación. Paso 3 (opcional): pautas sugeridas desmarcables con la fecha de la última vez |
| `/pets/{petId}` | Ficha | web + app | Cabecera (foto, nombre, edad, peso, alergias, botón de llamar al veterinario) y pestañas deslizables (`?tab=`): **Resumen** (pendientes, medicación activa, rutinas), **Salud** (cartilla cronológica, pautas, botón «+» con vacuna, desparasitación, visita, medicación, peso), **Cuidados** (rutinas, dieta, suministros), **Papeles** (documentos, seguro), **Gastos** (totales, desglose, lista de costes con `<CostBadge />`) |
| `/pets/{petId}/edit` | Edición | web + app | Formulario por secciones plegables. El borrado definitivo (RF-MAS-09) solo se ofrece en la web |
| `/pets/{petId}/weights` | Peso | web + app | Gráfica y lista; alta en hoja inferior |
| `/pets/visits/{visitId}` | Visita | web + app | Datos, registros enlazados, adjuntos, coste, actividad (`<ActivityTimeline />`) |
| `/pets/medications/{medicationId}` | Medicación | web + app | Pauta, tomas de hoy, historial y cumplimiento |
| `/pets/care` | Reparto de cuidados | web + app | Rutinas del hogar, vista semanal de turnos por miembro |
| `/pets/supplies` | Suministros | web + app | Lista ordenada por fecha estimada de agotamiento, «Comprado» y «Se está acabando» de un toque |
| `/pets/contacts` | Contactos | web + app | Agrupados por tipo, con llamada directa |
| `/pets/insurance` | Seguros | web + app | Pólizas con fecha de renovación |
| `/pets/{petId}/health-record` | Cartilla imprimible (RF-MAS-23) | solo web | Vista imprimible |
| `/pets/{petId}/vaccinations/import` | Carga de historial (RF-MAS-24) | solo web | Formulario de varias filas |
| `/pets/{petId}/care-sheet` | Ficha para cuidadores | solo web | Vista imprimible |
| `/pets/settings` | Ajustes | solo web | Especies con identificación obligatoria, conjunto de plantillas, nota de zona, unidad de peso |

Las pantallas de visita y de medicación dejan de colgar de `/pets/{petId}/…` para que su ruta se pueda construir solo con el identificador de la entidad (`EntityDef.href`); los segmentos estáticos (`visits`, `care`, `supplies`…) conviven con `{petId}` porque un `cuid` nunca coincide con ellos.

**Rutas de entrada** (web + app, sin interfaz propia: leen la entidad con su procedimiento `get` y sustituyen la navegación por la pantalla que la muestra):

| Ruta | Lleva a |
|---|---|
| `/pets/care-plans/{id}` | `/pets/{petId}?tab=health&carePlan={id}` (pauta destacada, con «Registrar» que abre el formulario precargado) |
| `/pets/vaccinations/{id}` · `/pets/dewormings/{id}` | `/pets/{petId}?tab=health&record={id}` |
| `/pets/documents/{id}` | `/pets/{petId}?tab=papers&document={id}` |
| `/pets/insurance/{id}` | `/pets/insurance?policy={id}` |
| `/pets/supplies/{id}` · `/pets/supply-purchases/{id}` | `/pets/supplies?supply={id}` |
| `/pets/service-records/{id}` | `/pets/{petId}?tab=costs&record={id}` (o la póliza, si el registro no tiene mascota) |
| `/pets/contacts/{id}` | `/pets/contacts?contact={id}` |

Navegación del descriptor: una entrada `primary` (`pets.home`, icono `PawPrint`, `href: "/pets"`, `order: 30`; barra inferior en la web móvil y pestaña en la aplicación) y entradas `secondary` para cuidados, suministros, contactos, seguros y ajustes (esta última con `clients: ["web"]`).

Flujos clave:

1. **Registrar vacuna (≤ 4 toques tras abrir la ficha).** «+» → Vacuna → el formulario llega con fecha de hoy, la pauta sugerida, el veterinario habitual y «Próxima: 07/12/2027» calculada → Guardar. Opcional: foto de la pegatina con la cámara.
2. **Marcar toma o rutina.** Desde «Hoy» o desde la notificación (en la aplicación, tocar el aviso push abre la pantalla de destino: la medicación con sus tomas de hoy, o «Hoy» para una rutina): un toque. Respuesta optimista en `useToday` (TanStack Query); si otro miembro se adelantó, se muestra quién y cuándo. Deshacer disponible durante la sesión.
3. **Visita con gasto.** Programada → el día de la cita, el recordatorio abre la visita → «Registrar como realizada» → diagnóstico, peso, factura (cámara), importe en `<CostField />` → Guardar → `<CostBadge />` con «Ajustar reparto» que lleva a Gastos (`editHref`, válido en web y en aplicación).
4. **Reposición.** Notificación «A Nube le quedan unos 7 días de pienso» (texto real dentro de fogarr; el aviso push lo lleva solo con `FOGARR_PUSH_CONTENT=full`, apartado 8.5) → «Comprado» (envases, importe opcional) o «Posponer».
5. **Sin conexión.** Solo en la aplicación: las lecturas recientes se sirven desde la caché local; las escrituras requieren conexión en v1 y muestran un aviso claro (el módulo no usa la cola de escrituras). Detalle en el apartado 6.2. La web requiere conexión.

### 6.1 Diferencias entre la web y la aplicación

| Aspecto | Web | Aplicación (Android e iOS) |
|---|---|---|
| Fotos (mascota, pegatina de la vacuna, factura, documentos) | `<AttachmentUploader capture />` con `<input capture>` y reescalado en `canvas` | El mismo componente del núcleo en su versión nativa: cámara del sistema o galería, preparación con `expo-image-manipulator` (convierte HEIC) y subida por `@/core/attachments`. El módulo no accede a la cámara por su cuenta |
| Documentos PDF | Selector de ficheros; descarga según las reglas del núcleo | Selector de ficheros del sistema a través del núcleo; se abren con el visor del sistema. Las imágenes se ven en `<AttachmentGallery />` con caché en disco |
| Avisos | Notificaciones dentro de fogarr y correo. **No hay push de navegador** | Además, notificación push nativa en cada dispositivo emparejado del destinatario; al tocarla se abre la ruta de destino (apartado 8.5) |
| Tiempo real en «Hoy» | `EventSource` | Flujo SSE solo con la aplicación en primer plano; al volver a primer plano se refresca la consulta |
| Sin conexión | No disponible | Nivel `cache` (apartado 6.2) |
| Gráfica de peso | `recharts` | Gráfica de líneas sencilla con `react-native-svg`; la misma tabla alternativa accesible |
| Pestañas de la ficha | Pestañas con desplazamiento | Pestañas deslizables nativas; acciones del botón «+» en hoja inferior |
| Llamar, correo, mapa (RF-MAS-60) | Enlaces `tel:`, `mailto:` y de mapa | `Linking` del sistema con los mismos esquemas; funcionan sin conexión sobre contactos ya consultados |
| Imprimir y PDF (cartilla, ficha para cuidadores) | Impresión del navegador | «Abrir en la web» |
| Ajustes del módulo, carga de historial, borrado definitivo | Sí | «Abrir en la web» |
| Widgets del panel del hogar | Componente web | Componente nativo; mismos datos y mismo *hook* |
| Widgets de la pantalla de inicio del sistema (Android/iOS) | — | No hay en v1 (pregunta abierta 15) |

### 6.2 Comportamiento sin conexión (solo aplicación)

Nivel declarado en el descriptor: **`cache`**, el que `05-clientes-y-api.md` (apartado 6.1) fija para Mascotas en v1.

- **Qué se ve sin conexión**: lo último que se consultó en ese dispositivo (caché de TanStack Query persistida en SQLite, hasta 7 días), con la marca «Sin conexión · actualizado hace …»: lista de mascotas, fichas visitadas (identificación, alergias, microchip, medicación activa, cartilla), «Hoy», próximos cuidados, contactos (con llamada directa) y las imágenes de documentos ya abiertas. Es el caso «estoy en la consulta sin cobertura y me piden el microchip o la fecha de la última vacuna» (CU-8). Un PDF que no se haya abierto antes no está disponible.
- **Qué no se puede hacer**: ninguna escritura del módulo. Las casillas de «Hoy» y los botones de alta se muestran desactivados con el aviso «Necesitas conexión para registrar esto». En «Hoy» se añade «Puede que alguien ya lo haya marcado», porque el estado mostrado puede estar anticuado.
- **Excepción que aporta el núcleo**: completar un recordatorio es una operación encolable del núcleo (`queue`). Si el usuario completa sin conexión el recordatorio de una toma (`pets.medication.dose`), la operación viaja en la cola del núcleo y, al llegar, el manejador de `core.reminder.completed` registra la toma como siempre (idempotente: si otro miembro ya la registró, no se duplica).
- **Conflictos**: no los hay en el módulo, porque no encola nada propio. Los marcados simultáneos con conexión se resuelven en el servidor con las claves únicas de RF-MAS-42 y RF-MAS-102.
- **Fotos**: la subida de adjuntos sí es encolable en el núcleo, pero el registro que las enlaza (vacuna, visita, documento) no; por tanto el formulario completo exige conexión.
- **Datos locales**: se borran al desvincular o revocar el dispositivo y cuando el servidor responde 404 al hogar.
- **Evolución prevista**: `medicationDoses.create` y `careLogs.create` ya son operaciones de intención protegidas por clave única, así que son candidatas naturales a `offline: true` (nivel `queue`) si el uso lo pide; exigiría aceptar `id` de cliente e `Idempotency-Key` y decidir qué se muestra cuando la toma ya la dio otro (pregunta abierta 13). Los recordatorios locales en el dispositivo (`05-clientes-y-api.md`, apartado 5.5, paso 1) harían que los avisos de tomas y vacunas suenen aunque el servidor no sea alcanzable.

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
| `pets.care.log` | LIMITED | | Marcar rutinas; deshacer las propias |
| `pets.care.manage` | MEMBER | | Crear y editar rutinas y turnos |
| `pets.contact.read` | LIMITED | | |
| `pets.contact.manage` | MEMBER | | |
| `pets.document.read` | LIMITED | | |
| `pets.document.manage` | MEMBER | | |
| `pets.insurance.read` | MEMBER | | |
| `pets.insurance.manage` | MEMBER | | |
| `pets.supply.read` | LIMITED | | |
| `pets.supply.manage` | MEMBER | | Suministros, dietas, servicios |
| `pets.supply.recordPurchase` | MEMBER | | |
| `pets.cost.read` | MEMBER | | Totales e importes; un `LIMITED` no ve dinero |
| `pets.settings.manage` | ADMIN | | Ajustes del módulo |

Resumen por rol:

| Acción | OWNER / ADMIN | MEMBER | LIMITED (acceso `WRITE`) | LIMITED (acceso `READ`) |
|---|---|---|---|---|
| Ver fichas, cartilla, documentos, contactos | sí | sí | sí | sí |
| Marcar rutinas y tomas, registrar peso | sí | sí | sí | no (véase pregunta abierta 6) |
| Crear y editar mascotas, registros sanitarios, rutinas, suministros | sí | sí | no | no |
| Ver costes y seguros | sí | sí | no | no |
| Borrar registros ajenos, borrar mascotas, ajustes | sí | no | no | no |

Los costes se registran a través del núcleo: crear el gasto enlazado exige además el permiso correspondiente de Gastos, que evalúa el proveedor; si el miembro no lo tiene, el coste queda `UNLINKED`.

**Dispositivos.** El módulo no tiene autenticación propia. La aplicación llama con la credencial del dispositivo emparejado (`05-clientes-y-api.md`, apartado 4), que identifica a un **usuario** y da exactamente los mismos permisos que su sesión web; el hogar viaja en la ruta y la pertenencia se lee de la base de datos en cada petición. Consecuencias para Mascotas: (a) un cuidador puntual o un menor con rol `LIMITED` puede emparejar su propio teléfono y solo verá y marcará lo que este apartado le permite; (b) revocar un dispositivo desde `/account/devices` corta el acceso de inmediato y la aplicación borra la caché local, incluidos datos sanitarios y documentos ya vistos; (c) los miembros sin cuenta (RF-MAS-101 d) no pueden emparejar ni reciben avisos; (d) las herramientas MCP usan claves de API, no credenciales de dispositivo.

## 8. Integración con el núcleo y con otros módulos

Mascotas no importa de ningún otro módulo, en ninguna de sus cuatro partes (paquete compartido, servidor, web, aplicación). Todo pasa por servicios del núcleo. Los servicios `@/core/<servicio>` de este apartado viven en el servidor (`apps/server/src/core/`); los clientes los usan a través de las rutas del núcleo en el contrato y de los *hooks* de `@fogarr/core/client`, y los componentes del núcleo citados (`<AttachmentUploader />`, `<AttachmentGallery />`, `<CostField />`, `<CostBadge />`, `<ActivityTimeline />`) existen con el mismo nombre y las mismas propiedades en la web y en la aplicación.

### 8.1 Recordatorios (`@/core/reminders`)

Siempre `upsert` con `dedupeKey`; `ref` apunta a la entidad indicada. Asignados: `primaryCarerMemberId` si existe; si no, sin asignados (todos los miembros con acceso al módulo).

| `kind` | Entidad (`refType`) | `dedupeKey` | Fecha | Recurrencia | Antelaciones por defecto |
|---|---|---|---|---|---|
| `pets.carePlan` | `carePlan` | `pets:carePlan:<id>` | `dueDate = nextDueDate` | Ninguna: el módulo crea el siguiente al registrar | 14 y 3 días |
| `pets.medication.dose` | `medication` | `pets:medication:<id>:<HH:mm>` o `pets:medication:<id>:next` | `dueAt` | `DAY` cada 1, `anchor: "DUE"`, `until = endDate` en horas fijas; ninguna en pautas por intervalo | A la hora (`[0]`) |
| `pets.vetVisit` | `vetVisit` | `pets:vetVisit:<id>` | `dueAt` o `dueDate` | — | 1 día (y 2 h si hay hora) |
| `pets.vetVisit.followUp` | `vetVisit` | `pets:vetVisit:<id>:followUp` | `dueDate` | — | 7 y 1 días |
| `pets.document.expiry` | `document` | `pets:document:<id>` | `dueDate = expiresOn` | — | 30 y 7 días |
| `pets.insurance.renewal` | `insurancePolicy` | `pets:insurancePolicy:<id>` | `dueDate = renewalDate` | — | 30 y 7 días |
| `pets.supply.restock` | `supply` | `pets:supply:<id>` | `dueDate = estimatedRunOutDate − leadDays` | — | El mismo día |

El destino de cada recordatorio es el `href` de su entidad en el descriptor (apartado 5.4), el mismo en la web y en la aplicación.

Reglas: completar un recordatorio `pets.carePlan` desde el núcleo **no** crea por sí solo una vacuna; abre el formulario de registro precargado (el registro es el que avanza la pauta). Completar `pets.medication.dose` sí registra la toma como `GIVEN` (y `skip` como `SKIPPED`). Al cambiar el estado de la mascota, archivarla o borrarla: `cancelFor` sobre todas sus entidades.

### 8.2 Adjuntos (`@/core/attachments`)

Entidades `attachable`: `pet` (`avatar`, `photo`), `vaccination` (`photo`), `vetVisit` (`document`, `invoice`), `document` (`document`), `insurancePolicy` (`document`), `supplyPurchase` y `serviceRecord` (`receipt`, `invoice`). Se usan `<AttachmentUploader />` y `<AttachmentGallery />` (en la web, captura con `<input capture>`; en la aplicación, cámara nativa, galería y subida gestionadas por el núcleo de la aplicación). El flujo es siempre de dos pasos: subir el adjunto y después llamar al procedimiento del módulo con `attachmentIds`. El módulo no guarda rutas ni URL.

### 8.3 Costes y Gastos (`@/core/costs`)

| Origen (`source`) | Sujeto (`subject`) | `categoryHint` |
|---|---|---|
| `vetVisit` | `pet` | `pets` |
| `supplyPurchase` | `pet` si el suministro tiene mascota; si no, `supply` | `pets` |
| `serviceRecord` | `pet` si tiene mascota; si no, `insurancePolicy` | `pets` |

- El módulo no copia importes: lee con `getCostFor`, `listCostsBySubject` y `sumCostsBySubject`. Así no hay nada que sincronizar cuando el gasto cambia en Gastos.
- Con Gastos activo, el reparto entre miembros se ajusta en Gastos mediante `editHref`. Con Gastos inactivo, los totales por mascota siguen funcionando.
- El resumen del módulo recorre los sujetos conocidos (mascotas, suministros compartidos, pólizas). Sería más simple con una consulta del núcleo por módulo de origen (pregunta abierta 5).
- Se espera que Gastos aporte una categoría de sistema para la clave `pets` (véase la nota de `docs/killbill/05-…`, «Categorías compartidas entre módulos»).

### 8.4 Calendario (`@/core/calendar`)

Lo futuro ya está en el calendario por ser recordatorio. El proveedor `calendar` aporta solo lo que no lo es: visitas realizadas, vacunas y desparasitaciones pasadas (`pets.vaccination`, `pets.deworming`), estancias en residencia (`serviceRecord` con rango, `pets.boarding`) y cumpleaños (`pets.birthday`). Las rutinas diarias no se aportan.

### 8.5 Notificaciones, tiempo real, actividad, panel, búsqueda, exportación

- **Notificaciones**: solo mediante `notify`. Tipos propios: `pets.care.pending` (RF-MAS-104), `pets.care.unassigned` (RF-MAS-105), `pets.medication.finished`. El resto llegan como recordatorios del núcleo. Canales: dentro de fogarr (web y aplicación), **push nativo** a los dispositivos emparejados del destinatario y correo si hay SMTP. Ya no existe Web Push: quien solo usa la web recibe los avisos dentro de fogarr y por correo. El módulo nunca llama al servicio push; el servidor entrega título y cuerpo ya traducidos al idioma de cada destinatario.
- **Texto del aviso push**: con `FOGARR_PUSH_CONTENT=generic` (valor por defecto) todos los avisos del módulo salen como título «Mascotas» y cuerpo «Tienes un aviso nuevo», sin nombre del animal, medicamento ni producto; el texto real se obtiene del servidor al abrir. Con `full`, el aviso lleva el texto de la tabla. Los datos del aviso son siempre `{ notificationId, path }`, con `path` = `href` de la entidad.

  | Aviso | Título (`full`) | Cuerpo (`full`) | Destino |
  |---|---|---|---|
  | Recordatorio `pets.carePlan` | «{mascota}: {pauta}» | «Toca el {fecha}» / «Venció el {fecha}» | `/pets/care-plans/{id}` |
  | Recordatorio `pets.medication.dose` | «{mascota}: {medicamento}» | «Toma de las {hora} · {dosis}» | `/pets/medications/{id}` |
  | Recordatorio `pets.vetVisit` | «{mascota}: veterinario» | «{fecha y hora} · {clínica}» | `/pets/visits/{id}` |
  | Recordatorio `pets.vetVisit.followUp` | «{mascota}: revisión pendiente» | «Volver el {fecha}» | `/pets/visits/{id}` |
  | Recordatorio `pets.document.expiry` | «{mascota}: {documento}» | «Caduca el {fecha}» | `/pets/documents/{id}` |
  | Recordatorio `pets.insurance.renewal` | «Seguro {aseguradora}» | «Se renueva el {fecha}» | `/pets/insurance/{id}` |
  | Recordatorio `pets.supply.restock` | «{suministro}» | «A {mascota} le quedan unos {n} días» | `/pets/supplies/{id}` |
  | `pets.care.pending` | «{mascota}: {rutina}» | «Sin marcar desde las {hora}» | `/pets` |
  | `pets.care.unassigned` | «Rutina sin responsable» | «{rutina} ha quedado sin asignar» | `/pets/care` |
  | `pets.medication.finished` | «{mascota}: {medicamento}» | «El tratamiento ha terminado» | `/pets/medications/{id}` |

  Las claves viven en `packages/modules/pets/src/i18n` (`pets.notifications.*`). El aviso push no lleva botones de acción en v1: se marca desde la pantalla de destino. Con `FOGARR_PUSH=off` no sale ningún aviso push y los de tomas solo se ven dentro de fogarr (y por correo si se configura), lo que la pantalla de ajustes del módulo advierte.
- **Tiempo real**: `publish(ctx, "pets.pet.<petId>", …)` al registrar tomas y rutinas; `useToday` usa `useLiveTopic` (de `@fogarr/core/client`) y recurre al sondeo si cae la conexión. En la aplicación el flujo solo está abierto en primer plano.
- **Actividad**: los eventos con `audit: true` (apartado 9) alimentan `<ActivityTimeline ref />` en la ficha y en la visita, en ambos clientes; el resumen llega ya traducido del servidor.
- **Panel**: widgets declarados en `descriptor.dashboard`: `pets.today` (orden 30, `size: "wide"`, permiso `pets.care.read`) y `pets.upcoming` (orden 31, `size: "small"`, `pets.pet.read`), ambos para web y aplicación. Cada uno tiene un componente web (`apps/web/src/modules/pets/widgets/`, registrado en el manifiesto de la web) y otro nativo (`apps/mobile/src/modules/pets/widgets/`) que obtienen los datos por la API con `useToday` y `useUpcoming` (procedimientos `today.get` y `upcoming.list`); no hay datos de widget fuera del contrato. En «Mascotas hoy» se puede marcar con un toque, igual que en la pantalla de inicio del módulo.
- **Búsqueda** y **exportación**: proveedores `search` y `export` (RF-MAS-123, RF-MAS-125). La búsqueda global está en los dos clientes; la exportación del hogar es `solo web`.

### 8.6 Listas

Sin dependencia directa. Mascotas emite `pets.supply.restockRequested`; si la especificación de Listas decide consumirlo, añade el producto a la lista de la compra con procedencia `EntityRef` hacia `supply`. Si no, no pasa nada.

### 8.7 Ciclo de vida del módulo

- `onEnable`: no crea datos (ni contactos ni pautas de ejemplo).
- `onDisable`: nada propio; el núcleo pausa recordatorios y los trabajos saltan el hogar.
- `seed`: no hay tablas de catálogo; especies y plantillas viven en código del paquete compartido (`domain/`) con clave estable e i18n.
- Módulo desactivado: además de lo anterior, la aplicación deja de mostrar su pestaña y sus widgets en cuanto recibe la lista de módulos del hogar, y sus rutas responden 404.

## 9. Eventos

### 9.1 Emitidos

Todos llevan `householdId` implícito en el contexto. Se declaran en `descriptor.events` con su esquema zod. El bus de eventos existe solo en el servidor: los clientes no emiten ni reciben eventos (se enteran por tiempo real, notificaciones y actividad).

| Evento | Payload | `audit` |
|---|---|---|
| `pets.pet.created` · `pets.pet.updated` · `pets.pet.deleted` | `{ petId }` (+ `changes` en `updated`) | sí |
| `pets.pet.statusChanged` | `{ petId, from, to }` | sí |
| `pets.weight.recorded` | `{ petId, weightEntryId, weightGrams, measuredOn }` | no |
| `pets.vaccination.recorded` | `{ petId, vaccinationId, carePlanId?, nextDueDate? }` | sí |
| `pets.deworming.recorded` | `{ petId, dewormingId, carePlanId?, nextDueDate? }` | sí |
| `pets.carePlan.created` · `pets.carePlan.updated` | `{ petId, carePlanId }` | sí |
| `pets.medication.started` · `pets.medication.finished` | `{ petId, medicationId }` | sí |
| `pets.medicationDose.logged` | `{ petId, medicationId, doseId, status }` | no |
| `pets.vetVisit.scheduled` · `pets.vetVisit.completed` · `pets.vetVisit.cancelled` | `{ petId, visitId, visitDate }` | sí |
| `pets.document.added` | `{ petId, documentId, kind }` | sí |
| `pets.insurancePolicy.created` · `pets.insurancePolicy.updated` | `{ policyId, petIds }` | sí |
| `pets.supplyPurchase.recorded` | `{ supplyId, purchaseId, petId? }` | sí |
| `pets.supply.restockRequested` | `{ supplyId, petId?, name, brand?, category, estimatedRunOutDate? }` | no |
| `pets.careLog.recorded` | `{ careLogId, careTaskId?, petId?, status }` | no |

### 9.2 Consumidos

Declarados en `consumes` del manifiesto de servidor; manejadores en `apps/server/src/modules/pets/server/`.

| Evento | Manejador | Efecto (idempotente) |
|---|---|---|
| `core.reminder.completed` (filtro `refModule = "pets"`) | `on-reminder-completed.ts` | `pets.medication.dose` → registra la toma `GIVEN` si no existe y, en pautas por intervalo, crea el siguiente recordatorio. `pets.supply.restock` → emite `pets.supply.restockRequested` si `restockRequestedAt` es nulo. `pets.insurance.renewal` → avanza `renewalDate` si `autoRenews` |
| `core.reminder.skipped` (filtro `pets`) | `on-reminder-skipped.ts` | Toma `SKIPPED`; resto sin efecto |
| `core.reminder.due` (filtro `pets.supply.restock`) | `on-reminder-due.ts` | Emite `pets.supply.restockRequested` una vez por ciclo |
| `core.member.left` | `on-member-left.ts` | Retira al miembro de rutinas y de `primaryCarerMemberId` (RF-MAS-105) |

### 9.3 Trabajos

Declarados en `jobs` del manifiesto de servidor.

| Trabajo | Cron | Hace |
|---|---|---|
| `pets.care.notifyPending` | cada 15 min | Notifica rutinas sin marcar pasado `notifyAfterMinutes` |
| `pets.medication.sweep` | diario 03:30 | Pasa a `COMPLETED` las medicaciones con `endDate` vencida y cancela sus recordatorios |
| `pets.supply.forecast` | diario 04:00 | Recalcula `estimatedRunOutDate` y repara recordatorios que falten (red de seguridad) |

## 10. Requisitos no funcionales

| ID | Requisito |
|---|---|
| RNF-MAS-01 | **Aislamiento**: test de integración con `expectTenantIsolation()` sobre todas las rutas del contrato, llamadas a través del cliente tipado; todo identificador recibido (`petId`, `contactId`, `carePlanId`, `memberId`, `attachmentId`) se valida contra el hogar con `ctx.db` o `assertMembersBelong` |
| RNF-MAS-02 | **Permisos**: por cada ruta de escritura, un caso con rol insuficiente (403) y otro con módulo desactivado (404) |
| RNF-MAS-03 | **Concurrencia**: marcar tomas y rutinas usa inserción con clave única u `updateMany` condicional; test con dos peticiones simultáneas que produce una sola fila |
| RNF-MAS-04 | **Lógica pura probada**: `care-plan-schedule` (meses de 28–31 días, 29 de febrero), `medication-schedule` (cambio de hora de verano e invierno en `Europe/Madrid`, tratamientos que cruzan medianoche), `care-rotation` (salida de un miembro, semanas de lunes a domingo), `supply-forecast` (compra anticipada, consumo cero), `age` (fechas aproximadas) |
| RNF-MAS-05 | **Fechas**: fechas civiles como `PlainDate`, nunca convertidas a `Date`; «hoy» en la zona del hogar; horas de tomas y rutinas en la zona del hogar |
| RNF-MAS-06 | **Rendimiento**: la página `/pets` y los procedimientos `pets.list` y `today.get` responden en menos de 300 ms (p95) con 10 mascotas, 20 rutinas y 5 años de historial en un equipo tipo Raspberry Pi 4; sin consultas N+1 (adjuntos con `listForMany`, entidades con `resolveEntities`) |
| RNF-MAS-07 | **Web en móvil y escritorio**: flujos del apartado 6 probados con Playwright en viewport de 360 px y de escritorio; subida de foto con `<input capture>` y compresión en cliente |
| RNF-MAS-08 | **Privacidad**: los datos sanitarios, el microchip y los documentos no se escriben en registros (`pino` en el servidor, `@/core/logger` en la aplicación). El módulo no llama a servicios externos; la única salida es el aviso push que envía el núcleo, que con el valor por defecto (`generic`) no lleva nombres de mascotas, medicamentos ni productos (apartado 8.5) |
| RNF-MAS-09 | **Internacionalización**: mensajes compartidos por web y aplicación en `packages/modules/pets/src/i18n/{es,gl,en}.json` (raíz `pets`; lo exclusivo de un cliente bajo `pets.web.*` o `pets.app.*`); `es.json` completo; especies, tipos, plantillas y textos de aviso por clave; `gl` y `en` con la misma estructura. Notificaciones, actividad y títulos de entidad los traduce el servidor. Pesos e importes con `Intl` |
| RNF-MAS-10 | **Accesibilidad** (web y aplicación): casillas de «Hoy» con etiqueta accesible que incluye mascota, tarea y hora; la gráfica de peso tiene tabla alternativa; el estado «vencido» no se comunica solo con color |
| RNF-MAS-11 | **Sin normativa embebida**: ningún test ni regla de dominio depende de una especie, vacuna o región concreta; las plantillas son datos |
| RNF-MAS-12 | **Idempotencia**: manejadores de eventos y trabajos reejecutables sin duplicar tomas, recordatorios ni eventos de reposición |
| RNF-MAS-13 | **Límites**: máximo 50 mascotas activas por hogar, 12 horas por pauta diaria y 100 rutinas por hogar (constantes de módulo), para acotar el volumen de recordatorios |
| RNF-MAS-14 | **Extremo a extremo web** (Playwright, `apps/web/e2e/pets/*.spec.ts`, contra el servidor compilado sirviendo la web compilada): alta de mascota con pautas; registrar vacuna y ver la próxima fecha; medicación con dos miembros marcando la misma toma; visita con coste y aparición en Gastos; reposición de suministro |
| RNF-MAS-15 | **Paridad de clientes**: toda pantalla `web + app` del apartado 6 existe en los dos clientes y usa los mismos *hooks* de `@fogarr/module-pets/client`; ninguna pantalla contiene reglas ni llama a `fetch`. Un PR que añade una pantalla `web + app` incluye las dos o deja abierta la tarea de la otra |
| RNF-MAS-16 | **Pruebas por capa**: lógica pura en `packages/modules/pets/src/domain/*.test.ts` (una sola vez, vale para el servidor y los dos clientes); *hooks* con lógica (`useToday`, formularios de medicación, registro sanitario y rutinas) en `packages/modules/pets/src/client/*.test.ts` con cliente de API simulado; servicios y rutas en `*.int.test.ts` del servidor; componentes web con interacción no trivial en `apps/web/src/modules/pets/**/*.test.tsx` (Vitest y Testing Library, con cliente de API simulado); pantallas de la aplicación con `jest-expo` comprobando solo que usan el *hook* y pintan sus estados (cargando, vacío, sin conexión, «ya lo hizo otro»). No hay extremo a extremo automatizado en dispositivo: la lista manual de cada versión de la aplicación incluye foto de documento con la cámara, aviso push de una toma y consulta de una ficha sin conexión |
| RNF-MAS-17 | **Compatibilidad de la API**: el contrato solo cambia de forma aditiva dentro de `/api/v1` (`pnpm api:check`); todo `switch` de los clientes sobre un enumerado del apartado 4.1 tiene rama por defecto (un valor desconocido se pinta como «no disponible en esta versión»); la aplicación usa `useServerSupports(...)` antes de llamar a cualquier procedimiento con `since` posterior a su servidor mínimo |
| RNF-MAS-18 | **Sin conexión (aplicación)**: con el dispositivo sin red, una ficha ya visitada, «Hoy» y los contactos se muestran desde la caché con la marca de antigüedad, y las escrituras quedan desactivadas con aviso; ningún procedimiento del módulo es `offline: true` ni se encola nada propio (apartado 6.2) |
| RNF-MAS-19 | **Rendimiento en la aplicación**: listas largas (cartilla, historial de tomas) con `@shopify/flash-list` y paginación por cursor; imágenes con miniatura (`variant=thumb`) y caché en disco |

## 11. Preguntas abiertas para el usuario

1. **Alcance del MVP.** La propuesta deja para v1 seguros, dieta, suministros y servicios, y mete en el MVP ficha, cartilla, pautas, medicación, visitas, contactos, documentos, rutinas y coste de visitas. ¿Es el orden correcto para tu uso, o las compras recurrentes de pienso deberían entrar antes que el reparto de cuidados?
2. **Imputar a una mascota un gasto creado desde Gastos** (el flujo que ya usas: foto del ticket de la tienda de animales). La arquitectura solo contempla el sentido Mascotas → Gastos. Hacerlo al revés exige que el núcleo `costs` permita enlazar un gasto existente a un sujeto. ¿Lo quieres en v1? Afecta al núcleo y a la especificación de Gastos.
3. **Suministros y lista de la compra.** ¿Quieres que la reposición añada el producto a la lista automáticamente, que lo proponga y tú confirmes, o que solo avise? ¿Y que marcarlo como comprado en la lista registre la compra en Mascotas?
4. **Contactos.** Mascotas, Vehículos y Mantenimiento necesitan agenda (veterinario, taller, fontanero). Aquí se especifica una tabla propia para no bloquear; ¿prefieres una agenda única del hogar en el núcleo?
5. **Costes compartidos.** Un saco de pienso para dos gatos se imputa hoy al suministro y aparece como «Compartidos». ¿Basta, o quieres prorrateo entre mascotas? Además convendría una consulta del núcleo de costes por módulo de origen.
6. **Rol `LIMITED`.** La arquitectura dice que por defecto puede «marcar tareas», pero también que el acceso `READ` solo concede permisos `*.read`. Para que un menor marque «le he dado de comer» necesita acceso `WRITE` al módulo. ¿Se le concede por defecto en Mascotas?
7. **Rutinas y recordatorios.** Se ha decidido que las rutinas diarias no creen recordatorios del núcleo (serían decenas al día en el calendario) y tengan su propio aviso opcional. ¿De acuerdo, o prefieres verlas en el calendario común?
8. **Plantillas de pautas.** ¿Quieres un conjunto inicial `es` (perro, gato, hurón, conejo) revisado por ti o por un veterinario antes de publicarlo, o empezar con `templateSet = "none"` y que cada hogar cree las suyas? Las plantillas son sugerencias, pero al ser un proyecto público conviene decidir quién responde de su contenido.
9. **Visibilidad de costes y seguros** para el rol `LIMITED`: se ocultan. ¿Correcto?
10. **Ficha para cuidadores con enlace público** (sin cuenta) para una residencia o un canguro: está como futuro por sus implicaciones de seguridad. ¿Es una necesidad real a corto plazo?
11. **Especies.** ¿Qué animales hay hoy en tu hogar? Sirve para priorizar plantillas, iconos y tipos de rutina (el arenero o el paseo no aplican a todas).
12. **Ubicación del documento.** Resuelta: la revisión 2 de `02-arquitectura-modular.md` fija `docs/spec/`.
13. **Marcar sin conexión.** La arquitectura deja Mascotas en nivel `cache`: sin cobertura se consulta, pero no se marca «le he dado la pastilla» ni «ya ha comido». ¿Basta para v1, o quieres subir a nivel `queue` las dos operaciones de marcado (tomas y rutinas), aceptando que al recuperar la conexión puedas descubrir que otro miembro ya lo había marcado?
14. **Qué queda solo en la web.** Se propone que cartilla imprimible, ficha para cuidadores, carga de historial en bloque, ajustes del módulo y borrado definitivo sean `solo web`. ¿Alguna debe estar también en la aplicación (por ejemplo, compartir la ficha para cuidadores desde el teléfono)?
15. **Avisos de tomas y privacidad.** *Resuelta en lo que toca al push (`docs/decisiones/0008-decisiones-de-alcance.md`, punto 7): activos con contenido genérico por defecto*; el aviso dice solo «Mascotas · Tienes un aviso nuevo». Para la medicación es poco útil sin abrir la aplicación; los recordatorios locales en el dispositivo siguen siendo una propuesta no adoptada. Relacionado: ¿quieres más adelante un widget de pantalla de inicio (Android/iOS) con «Hoy»? No está en v1.
