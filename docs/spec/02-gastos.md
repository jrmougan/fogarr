# 02 · Módulo de Gastos (`expenses`)

> Especificación de producto y técnica. Sintetiza `docs/killbill/01` a `06` y respeta `docs/arquitectura/01` a `05` (revisión 3: servidor Hono, web React + Vite como SPA, y aplicación de Android e iOS con Expo; `docs/decisiones/0003-servidor-hono-y-web-vite.md`), que son normativos.
>
> - Identificador de módulo: `expenses`. Prefijo de tabla `expenses_`. Paquete compartido `@fogarr/module-expenses`. Rutas de página y de pantalla `/h/{householdId}/expenses` (idénticas en web y aplicación) y API `/api/v1/households/{householdId}/expenses`.
> - Clientes: la **web** es completa; la **aplicación** (Android e iOS, un solo código) cubre el uso diario. Cada pantalla se marca `web + app` o `solo web` en §6. «Web» significa siempre la SPA de `apps/web`, que el propio servidor sirve como ficheros estáticos; «aplicación», la aplicación nativa de `apps/mobile`; «servidor» o «instancia», la instalación de fogarr (`apps/server`).
> - Identificadores de requisito: `RF-GAS-nn`. No se reutilizan ni se renumeran.
> - **NUEVO** marca todo lo que killbill no hace hoy. Lo no marcado existe en killbill (se cita la regla de origen como `kb02 RN-11` = documento `docs/killbill/02-…`, regla RN-11).
> - Prioridades: **MVP** = imprescindible para la paridad con killbill en el uso diario (killbill se apaga después, en un hito propio y sin fecha: `docs/decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md`); **v1** = resto de la paridad y generalizaciones; **futuro** = fuera de esta pasada. La prioridad se refiere a la función (servidor, contrato y web); las pantallas de la aplicación llegan en la fase que indica §10.3.
> - Lista de comprobación de `02-arquitectura-modular.md` §8 (se conserva la numeración de apartados de este documento): 1 objetivo → §1; 2 modelo → §4; 3 descriptor y manifiesto de servidor → §5.1; 4 reglas de dominio → §3 y anexo A (las que se ejecutan también en los clientes, §5.7); 5 contrato de API → §5.2 a §5.5; 6 *hooks* compartidos → §5.7; 7 pantallas → §6; 8 sin conexión → §6.6; 9 servicios del núcleo y texto del aviso push → §8.2 y §8.4; 10 MCP → §5.6; 11 pruebas → §10.2; 12 migración → anexo C.

---

## 1. Propósito y alcance

Gastos permite a un hogar registrar lo que paga cada miembro, repartirlo entre quienes lo disfrutan, saber en todo momento quién debe a quién y saldarlo. Su función principal, heredada de killbill, es **repartir un gasto fotografiando el ticket**: la foto se convierte en líneas editables que se asignan a personas y de ahí salen las partes.

Sustituye por completo a killbill: debe conservar su comportamiento numérico (céntimos, reparto determinista, libro mayor de suma cero) y aceptar sus datos sin descuadrar un céntimo.

### Entra

- Gastos compartidos de un hogar y gastos personales (en el hogar `PERSONAL` de cada usuario).
- Pagador, participantes y seis estrategias de reparto; reparto por líneas de ticket para N miembros.
- OCR de tickets con proveedores configurables por variables de entorno, confirmación del usuario y trazabilidad.
- Libro mayor de partida doble, saldos por miembro, plan de pagos simplificado para N miembros y liquidaciones con confirmación.
- Categorías en tres niveles, etiquetas, presupuestos, gastos recurrentes.
- Importación de CSV bancario, exportación CSV, analítica, widgets del panel.
- Herramientas MCP (v1), proveedor de costes («gasto asociado») para los demás módulos (v1) y migración desde killbill.
- Pantallas en la web y en la aplicación de Android e iOS (§6), con captura de tickets con la cámara del sistema o desde la galería y captura sin conexión en la aplicación (§6.6).

### No entra

- Hogares, miembros, invitaciones, roles, ciclo de vida del hogar, sesiones, claves de API: son del núcleo (`docs/spec/01-…`).
- Emparejamiento y credenciales de dispositivo, negociación de versiones, entrega de notificaciones push, cámara, cola de escrituras y caché local de la aplicación: son del núcleo (servidor y carcasa de la aplicación). Este módulo solo declara qué usa de ellos.
- Listas de la compra: módulo `lists`. Las listas no generan gastos (igual que en killbill, kb01 RN-37).
- Almacenamiento y validación de ficheros, recordatorios, notificaciones, calendario, actividad: servicios del núcleo que este módulo usa.
- Multimoneda dentro de un hogar, varios pagadores por gasto, conexión directa con bancos, ingresos y contabilidad doméstica completa (futuro o descartado, §3.9).

### Cómo se traduce el modelo de killbill

| killbill | fogarr |
|---|---|
| Gasto `SHARED` de un espacio (`coupleId`) | Gasto de un hogar `HOME` o `GROUP` (los espacios `EPHEMERAL` de killbill se migran como `GROUP` archivados; el tipo `EPHEMERAL` está aplazado sin fecha) |
| Gasto `PERSONAL` (`ownerId`, sin espacio, sin partes ni asiento) | Gasto del hogar `PERSONAL` del usuario: un único miembro, una única parte por el total, sin asientos (delta cero) |
| `userId` en pagador, partes, líneas, liquidaciones | `memberId` del hogar de esa fila |
| Ámbito XOR `coupleId`/`ownerId` en categorías, etiquetas, presupuestos | `householdId NOT NULL`; lo «personal» es lo del hogar `PERSONAL` |
| «Espacio activo» por cookie | El hogar va siempre en la URL |

---

## 2. Personas y casos de uso

| Persona | Rol típico | Qué necesita |
|---|---|---|
| **Dani**, quien registra | `OWNER` de su hogar `HOME` | Hacer la foto al ticket en el súper, marcar qué es de quién y guardar en menos de un minuto |
| **Pareja u otro adulto** | `MEMBER` | Ver su saldo, confirmar que ha recibido un pago, corregir un gasto mal repartido |
| **Familia de 3 a 6** (adultos y menores) | `MEMBER`, `LIMITED`, miembros sin cuenta | Repartir «entre los adultos», «todos menos el peque», por pesos; que la parte de un menor recaiga en sus tutores |
| **Compañeros de piso** | `MEMBER` de un hogar `GROUP` | Un plan claro de «quién paga a quién» con el mínimo de transferencias |
| **Amigos de viaje** (aplazado sin fecha, con los hogares efímeros) | `GUEST` en hogar `EPHEMERAL` | Apuntar gastos sin cuenta, ver el saldo, cerrar el viaje y liquidar |
| **Administrador de la instancia** | — | Configurar el OCR por variables de entorno (o dejarlo apagado) y migrar killbill |
| **Agente de IA** (v1) | Clave de API de un usuario | Crear gastos con desglose, consultar saldos y presupuestos por MCP |
| **Otro módulo** (Mascotas, Vehículos, Mantenimiento) | — | Registrar un coste y que aparezca como gasto repartible sin conocer Gastos |

Casos de uso principales:

1. **CU-1 Ticket del súper repartido por líneas** (flujo estrella): foto → «Ticket detectado» → revisar líneas → asignar líneas a personas → guardar. Las partes y el saldo se actualizan al instante.
2. **CU-2 Gasto rápido a partes iguales**: importe, concepto, guardar.
3. **CU-3 Gasto con reparto especial**: importes exactos, porcentajes, pesos o «favor para alguien».
4. **CU-4 Saldar**: ver el plan del hogar, declarar un pago, la otra persona lo confirma.
5. **CU-5 Gasto personal**: apunte privado en el hogar personal; más tarde puede pasarse a un hogar compartido.
6. **CU-6 Suscripción o alquiler recurrente**: se genera solo cada periodo.
7. **CU-7 Presupuesto mensual por categoría** con semáforo.
8. **CU-8 Importar el extracto del banco** y promover a compartidos los movimientos que procedan.
9. **CU-9 Coste del veterinario registrado en Mascotas** que aparece en Gastos listo para repartir.
10. **CU-10 Cerrar un viaje**: pasar el hogar a «liquidando» y generar las liquidaciones de todos.

---

## 3. Requisitos funcionales

Formato: identificador · título · prioridad. Debajo, descripción y criterios de aceptación (CA) comprobables.

**Corte del MVP (decisión `docs/decisiones/0008-decisiones-de-alcance.md`, punto 3).** Bajan de MVP a **v1**: «pasar a compartido» (RF-GAS-08), «cerrar para liquidar» (RF-GAS-42) y las herramientas MCP (RF-GAS-58). Se quedan en el MVP la importación de CSV bancario (RF-GAS-53), la exportación (RF-GAS-54) y la analítica (RF-GAS-55). Las tres existen ya. Mientras no estuvieron, las consecuencias eran: (a) un gasto personal no se puede mover a un hogar compartido hasta v1; `expenses_import_tombstone` existe igualmente desde el MVP, porque la migración la rellena (`07-migracion-desde-killbill.md` §4.5), el borrado de un gasto importado la escribe (RF-GAS-05 CA6) y la importación la consulta (RF-GAS-53 CA2); (b) el `OWNER` pasa el hogar a `SETTLING` («Saldando cuentas») y lo devuelve a `ACTIVE` a mano desde los ajustes del hogar (`01-nucleo.md` RF-NUC-25) y RF-GAS-09 bloquea las escrituras, pero Gastos no crea solo las liquidaciones del plan hasta v1 ni consume `core.household.statusChanged`: se declaran a mano (RF-GAS-37); (c) los agentes no tienen herramientas de Gastos hasta v1 (fase 6a). Todo lo que este documento dice de hogares `EPHEMERAL` y de miembros `GUEST` queda en suspenso mientras los hogares efímeros con invitados sigan aplazados (`0008`, punto 4; `01-nucleo.md` §3).

### 3.1 Gastos

**RF-GAS-01 · Registrar un gasto · MVP**
Un miembro registra un gasto con descripción (1–200 caracteres), importe (> 0, máximo 99 999 999 céntimos), fecha, categoría, pagador, notas opcionales (≤ 2000), etiquetas opcionales y reparto. Todo en una sola petición y una sola transacción (gasto, partes, líneas, etiquetas, asiento).
- CA1: con solo importe y descripción se crea un gasto con fecha de hoy (zona del hogar), categoría `other`, pagador = quien registra y el reparto predeterminado del hogar (RF-GAS-20).
- CA2: la suma de las partes guardadas es exactamente el importe; si no, la operación entera se revierte.
- CA3: descripción vacía, importe ≤ 0 o categoría ajena al hogar devuelven 422 con `code` (`INVALID_DESCRIPTION`, `INVALID_AMOUNT`, `INVALID_CATEGORY`); una categoría desconocida **nunca** se convierte en `other` (kb05 RN-03).
- CA4: repetir la petición con la misma cabecera `Idempotency-Key` no crea un segundo gasto. (NUEVO)
- CA5: las etiquetas viajan en la propia alta (en killbill eran N llamadas posteriores, kb05 RN-37).
- CA6: el alta acepta un `id` generado en el cliente (cuid2); si ya existe en el hogar un gasto con ese `id` y el mismo contenido, se devuelve el existente; con otro contenido (o si el `id` ya lo usa otro hogar), 409 `CONFLICT` con `data.reason = "expense-id-reused"`. «Mismo contenido» es la misma ENTRADA que la del alta original: el servidor guarda con el gasto la huella de esa entrada (`clientInputHash`, §4.2) y compara el reenvío con ella, no con el gasto tal como esté después; lo que el cliente dejó al valor por defecto no viaja y no cuenta. Así, el reenvío de un alta ya guardada devuelve el gasto aunque alguien lo haya editado o el hogar haya pasado después a `SETTLING` (en un hogar archivado el núcleo rechaza toda escritura, RF-NUC-25). Los gastos creados antes de guardar la huella se comparan con su contenido explícito actual. Es lo que permite encolarla sin conexión en la aplicación (RF-GAS-75). (NUEVO; huella, 2026-12-11)
- CA7: el alta y la edición congelan la pertenencia al hogar durante su transacción: la baja simultánea de quien paga o participa espera a que el gasto se confirme, o el gasto ve la baja ya confirmada y responde 422 (`INVALID_PAYER`, `SPLIT_MEMBER_INVALID`). Ningún gasto se guarda a nombre de alguien cuya baja se confirmó antes que él. (NUEVO, 2026-12-11)
- CA8: admite los datos de la compra, todos opcionales: comercio (≤ 120), dirección (≤ 200), NIF del comercio (≤ 32), número de ticket (≤ 64) y hora local impresa (`HH:MM`). Son textos no fiables: se limpian de caracteres de control e invisibles, y no van a la actividad, a los avisos ni al registro. Uno no válido, 422 `INVALID_PURCHASE`. (NUEVO, 2026-12-31)
- CA9: si otro gasto del hogar tiene el mismo NIF, número de ticket (los dos sin contar separadores ni mayúsculas), fecha e importe, la respuesta lo avisa con su `id` (`possibleDuplicateId`). No impide guardar. Sin NIF o sin número no se compara. La web abre entonces el gasto recién guardado, que enlaza el otro. (NUEVO, 2026-12-31)

**RF-GAS-02 · Fecha del gasto informable y editable · MVP · NUEVO**
La fecha es una fecha civil (`YYYY-MM-DD`) separada del instante de registro. killbill no permite fijarla (kb01 R-09).
- CA1: se puede crear un gasto con fecha de ayer y aparece ordenado en ese día.
- CA2: cambiar la fecha actualiza `postedDate` del asiento sin alterar importes.
- CA3: no se admiten fechas a más de un día en el futuro (422 `INVALID_DATE`).

**RF-GAS-03 · Gastos personales · MVP**
Los gastos del hogar `PERSONAL` son privados del usuario. Funcionan con el mismo formulario; el editor de reparto, los saldos y las liquidaciones no se muestran.
- CA1: un gasto del hogar personal tiene una única parte por el total y no genera entradas de libro mayor.
- CA2: ningún otro usuario puede leerlo: con el contexto de otro hogar la API devuelve 404.
- CA3: el formulario de alta permite elegir el hogar de destino entre los del usuario (equivale a «Compartido / Personal» de killbill); `?household=personal` preselecciona el personal.

**RF-GAS-04 · Editar un gasto · MVP**
Se pueden cambiar descripción, importe, fecha, categoría, pagador, notas, etiquetas, reparto, líneas y ticket. El cliente envía siempre la **estrategia**, no solo importes (corrige la degradación a `CUSTOM` de killbill, kb02 R-04).
- CA1: cambiar solo el pagador no toca las partes pero vuelve a publicar el asiento (kb02 RN-16).
- CA2: cambiar el importe sin enviar reparto recalcula según la estrategia persistida (RF-GAS-17).
- CA3: un pagador que no es miembro del hogar devuelve 422 tanto al crear como al editar (killbill lo ignoraba al crear, kb02 R-10).
- CA4: `amountCents: 0` devuelve 422 (killbill lo ignoraba en silencio, kb02 R-11).
- CA5: si el gasto cambió desde que se cargó el formulario (`expectedUpdatedAt` distinto), 409 `EXPENSE_CONFLICT`. `expectedUpdatedAt` es opcional: sin él no se comprueba. Web y aplicación fijan la versión al abrir el formulario: volver a leer el gasto mientras se edita (al recuperar el foco, al vaciar la cola de escrituras) no borra lo tecleado ni cambia la versión enviada. Tras el 409 ofrecen «Volver a cargar», que lee el gasto otra vez y abre el formulario con la versión nueva. (NUEVO; previsto para v1 y adelantado al MVP con las liquidaciones, 2026-12-10; recuperación en los clientes, 2026-12-11)
- CA6: si el gasto es anterior a una liquidación `CONFIRMED` en la que paga o cobra quien lo pagó o alguien con parte en él (confirmada después de registrar el gasto, o con fecha posterior a la suya), web y aplicación avisan al editarlo de que cambiará un saldo ya liquidado. Lo decide el servidor (`affectsSettledBalance` en el detalle); la edición sigue permitida y el saldo se corrige solo. (NUEVO, 2026-12-10)
- CA7: de los datos de la compra (RF-GAS-01 CA8) cambia solo lo que se envía; `null` quita uno, o todos. (NUEVO, 2026-12-31)

**RF-GAS-05 · Eliminar un gasto · MVP**
Borra el gasto con sus partes, líneas, vínculos de etiquetas y su asiento; el saldo se corrige solo (kb02 RN-56).
- CA1: tras borrar, la suma de saldos del hogar sigue siendo cero.
- CA2: el adjunto del ticket queda sin enlace y el núcleo lo purga (en killbill quedaba huérfano en disco, kb03 RN-70).
- CA3: borrar una ocurrencia de una serie recurrente no afecta a la serie.
- CA4 (v1, con RF-GAS-57): si el gasto procede de otro módulo se notifica al núcleo de costes (§8.1). Si está imputado, su coste desaparece con él (RF-NUC-174). Hasta entonces ningún gasto tiene procedencia.
- CA5: con la misma condición que RF-GAS-04 CA6, la confirmación del borrado avisa de que cambiará un saldo ya liquidado. (NUEVO, 2026-12-10)
- CA6: si el gasto vino de una importación de CSV (tiene `importFingerprint`), su huella queda en una lápida `DELETED` de `expenses_import_tombstone` del mismo hogar, en la misma transacción que el borrado: reimportar el mismo extracto no lo vuelve a crear salvo que se incluya de forma explícita (RF-GAS-53 CA2). Un gasto sin huella no deja lápida. (NUEVO, 2026-12-11; killbill lo volvía a crear)
- CA7: los documentos del archivador que tenga (RF-NUC-167) se borran con él en la misma transacción, con sus recordatorios; sus ficheros siguen el camino del CA2. Vale igual cuando lo borra el registro del que procede, su vehículo o su contrato. Antes de confirmar, la web dice cuántos son, sin sus títulos: quien borra puede no tener permiso para leerlos. (NUEVO, 2026-12-22)

**RF-GAS-06 · Ver un gasto · MVP**
Detalle con importe, fecha, pagador, «Añadido por» si difiere, parte de cada persona, estrategia, etiquetas, desglose del ticket con resumen «Común / Solo X», imagen del ticket, procedencia («Viene de: …»; v1, con RF-GAS-57) y actividad.
- CA1: el desglose muestra para cada línea a quién está asignada (N personas).
- CA2: la imagen solo se sirve a miembros del hogar (ruta autenticada del núcleo).
- CA3 (v1): un gasto sin procedencia ofrece «Imputar a…» a quien puede editarlo y registrar costes en algún módulo; ya imputado, dice a qué («Imputado a: …») y permite cambiarlo o quitarlo (RF-NUC-174). Antes de borrar uno imputado se avisa de que su importe deja de contar allí.
- CA4: enseña los datos de la compra que tenga, plegados, y si parece repetido (RF-GAS-01 CA9), el aviso con el enlace al otro. (NUEVO, 2026-12-31)

**RF-GAS-07 · Listado y filtros en servidor · MVP**
Cronología de gastos y liquidaciones mezclados por fecha descendente (kb05 RN-55), paginada por cursor. Filtros: texto (cada palabra, en cualquier orden y sin distinguir mayúsculas ni acentos, en la descripción, en el comercio, su dirección o el número de ticket, o en una línea de su ticket: lo mismo que la búsqueda del hogar, RF-GAS-62), categorías (OR), periodo (semana móvil, mes, año, rango), pagador (NUEVO), etiqueta (NUEVO), módulo de origen (NUEVO; la API ya lo admite y las pantallas lo ofrecen en v1, cuando haya gastos con procedencia: RF-GAS-57; incluye los imputados a una entidad de ese módulo, RF-NUC-174), «con ticket».
- CA1: con 5000 gastos, la primera página responde sin cargar el resto (killbill cargaba todo en memoria).
- CA2: al filtrar por categoría, etiqueta o texto las liquidaciones no aparecen.
- CA3: el resumen (número de resultados e importe total) cuenta solo gastos y se calcula en servidor.
- CA4: las liquidaciones llegan con `include=settlements`: cada página trae, en `settlements`, las `PENDING` y `CONFIRMED` cuya fecha cae en el tramo de fechas de esa página (las rechazadas, canceladas y anuladas solo están en el historial, RF-GAS-43), y el cliente las intercala por fecha. El filtro de pagador se aplica a las liquidaciones como deudor (`fromMemberId`). El periodo (semana móvil, mes, año) es un atajo del cliente que rellena el rango `from`/`to` con «hoy» en la zona del hogar.
- CA5 (NUEVO, 2026-12-25): en la web los filtros empiezan siempre plegados: a la vista quedan la búsqueda y el botón «Filtros», con cuántos hay activos (la búsqueda no cuenta; las fechas cuentan como uno); desde 1024 px también categoría, pagador y periodo, y el botón, «Más filtros», despliega el resto. Cada filtro activo se ve sin desplegar nada y se quita con un toque, aunque su valor ya no exista, y «Quitar filtros» los quita todos, búsqueda incluida. A 390x844 el primer gasto se ve entero sin desplazarse.

**RF-GAS-08 · Pasar un gasto personal a un hogar compartido · v1 (antes MVP; `0008`, punto 3)**
Existe en el servidor y en la web (revisión 51; `docs/cambios/2026-12-20-gastos-dinero-entre-personas.md`). Equivale a «Compartir» de killbill (kb02 RN-53 a RN-55; `POST /api/expenses/[id]/share`). Mueve el gasto del hogar `PERSONAL` del usuario a otro hogar suyo en estado `ACTIVE`, donde no sea invitado. Es la única operación de Gastos que toca dos hogares: el servicio recibe los dos `HouseholdContext` del mismo actor (el de origen y el de destino, cada uno con su comprobación de pertenencia y permiso) y hace todo en una transacción (`inBothHouseholds` de `@/core/households`).
- CA1: el gasto conserva importe, fecha, descripción, notas, datos de la compra, líneas y ticket; el pagador pasa a ser el miembro del usuario en el hogar destino.
- CA6: **ticket**. El adjunto no se mueve ni se vuelve a subir: Gastos llama a `attachments.copyToHousehold(ctxOrigen, ctxDestino, attachmentId)` del núcleo (`01-nucleo.md` §5.6, RF-NUC-78), que crea en el hogar destino un adjunto nuevo con copia del fichero y de la miniatura; después lo enlaza al gasto con `role: "receipt"` y desenlaza el de origen, que la purga del núcleo elimina. Si la copia falla, la transacción entera se revierte, el gasto sigue siendo personal y no queda ningún fichero suelto. La copia lleva un nombre neutro: el del fichero original no pasa.
- CA7: **`importFingerprint`**. La huella es única por hogar y su ámbito cambia con el tipo de hogar (§4.2), así que no es trasladable: en el destino queda a `NULL`. Para que reimportar el mismo extracto en el hogar personal no vuelva a crear el gasto que se compartió, la huella de origen se conserva en una fila de `expenses_import_tombstone` (`householdId` del hogar personal, `importFingerprint`, `movedExpenseId`; único `(householdId, importFingerprint)`), que la importación (RF-GAS-53 CA2) consulta igual que consulta los gastos existentes. Es el comportamiento de killbill, donde el gasto compartido conservaba su huella de usuario.
- CA2: en el diálogo se eligen reparto y pagador (NUEVO; killbill aplicaba siempre partes iguales o por líneas, kb02 R-35). Por defecto, el reparto predeterminado del destino.
- CA3: la categoría se vuelve a resolver por `key` en el destino; si no existe, se pide elegir una (corrige kb01 R-15). Las etiquetas se emparejan por nombre; las que no existan se descartan con aviso (`discardedTags`). Una categoría personalizada del hogar personal no se nombra en el destino.
- CA4: es irreversible; repetirlo, también a la vez, devuelve 409 `EXPENSE_ALREADY_SHARED` con el hogar y el gasto de destino (`expenses_shared_expense`), así que una respuesta perdida no lo duplica; reenviar el alta original con su `id`, tampoco. Un gasto de un hogar compartido no puede volver a personal.
- CA5: si el gasto era la primera ocurrencia de una serie, la serie se mueve con él y su próxima ejecución se recalcula hacia el futuro (kb05 RN-32). La serie de origen termina y nace otra en el destino con la descripción, las notas, el importe y el reparto del gasto tal como llega, no con los que guardara la serie; las ocurrencias ya creadas se quedan en el hogar personal. Una serie que aún crea killbill (RF-GAS-59 CA6) no se mueve: pasa solo el gasto.
- CA8: el gasto de destino es nuevo y no dice de dónde viene. Los demás miembros no ven nada más del hogar personal: ni su historial, ni la lectura del ticket, ni otras fotos. En el origen se borra con las reglas de RF-GAS-05: el coste de otro módulo queda sin gasto (`DETACHED`) y una imputación desaparece.
- CA9: con documentos en el archivador responde 409 `EXPENSE_HAS_DOCUMENTS`. Un destino personal, con otra moneda o que está saldando cuentas, 422 `SHARE_TARGET_INVALID`. Uno a la espera de borrarse (RF-NUC-28), 404, también si se cierra a la vez.

**RF-GAS-09 · Estado del hogar aplicado en servidor · MVP**
Crear, editar y borrar gastos, materializar recurrentes e importar exigen hogar `ACTIVE`. En `SETTLING` solo se permiten lecturas, exportación y liquidaciones. En `ARCHIVED` solo lectura (norma del núcleo).
- CA1: `POST`, `PATCH` y `DELETE` de gastos en un hogar `SETTLING` devuelven 409 `HOUSEHOLD_NOT_WRITABLE` (killbill solo lo comprobaba al crear, kb02 R-31).
- CA2: en `SETTLING` se puede crear y confirmar una liquidación.
- CA3: en `ARCHIVED` no se puede confirmar una liquidación; hay que reabrir el hogar (cambio respecto a killbill, que lo permitía, kb02 RN-47).
- CA4: los clientes no ofrecen escribir lo que el servidor va a rechazar: con el hogar en `SETTLING` o `ARCHIVED` no hay «Nuevo gasto», «Editar» ni «Borrar», y si se llega al alta, la edición o la revisión de un ticket (por la URL o por un enlace guardado) no se pinta el formulario: un aviso lo explica y solo deja volver. (NUEVO, 2026-12-20; antes el formulario dejaba rellenar y el error llegaba al guardar)

### 3.2 Pagador y reparto

**RF-GAS-10 · Pagador · MVP**
Cada gasto tiene un único pagador, cualquier miembro activo del hogar, con o sin cuenta. Por defecto, quien registra.
- CA1: se puede registrar un gasto pagado por otra persona.
- CA2: un pagador que luego abandona el hogar conserva su entrada en el asiento (kb02 RN-28).

**RF-GAS-11 · Participantes y reparto a partes iguales (`EQUAL`) · MVP**
El reparto se hace entre una **lista explícita de participantes** (NUEVO: killbill repartía siempre entre todos los activos, kb02 RN-08). Por defecto, los miembros marcados «incluir en el reparto por defecto» (RF-GAS-18).
- CA1: 100 céntimos entre 3 → 34/33/33; 2067 entre 2 → 1034/1033; 1 entre 2 → 1/0 (casos de regresión de killbill).
- CA2: en un hogar de 5 se puede repartir a partes iguales entre 3; los otros 2 no tienen fila de parte.
- CA3: con un solo participante, toda la cantidad es suya.

**RF-GAS-12 · Importes exactos (`CUSTOM`) · MVP**
Un importe por participante en céntimos. Admite 0. No es obligatorio incluir a todos.
- CA1: si la suma no es el total → 422 `SPLIT_SUM_MISMATCH`; la interfaz muestra «Faltan X» o «Te pasas X».
- CA2: importes negativos, no enteros o `memberId` repetidos → 422 (killbill no validaba enteros ni duplicados, kb02 R-09).
- CA3: un `memberId` que no es miembro activo → 422 `SPLIT_MEMBER_INVALID`.

**RF-GAS-13 · Porcentajes (`PERCENT`) · MVP**
Porcentaje por participante, guardado en puntos básicos (10000 = 100 %). En killbill existía solo en la interfaz y se guardaba como `CUSTOM` (kb02 RN-15); ahora es una estrategia persistida (NUEVO) para poder reeditarla.
- CA1: deben sumar exactamente 10000; si no, 422 `SPLIT_PERCENT_MISMATCH`.
- CA2: 1000 céntimos al 33,33 / 33,33 / 33,34 % → 333/333/334.

**RF-GAS-14 · Pesos o participaciones (`SHARES`) · MVP · NUEVO**
Un peso entero ≥ 1 por participante (por ejemplo adulto 2, menor 1). Cada parte es proporcional a su peso.
- CA1: 1000 céntimos con pesos 2/2/1 → 400/400/200.
- CA2: los pesos por defecto salen del perfil de cada miembro (RF-GAS-18).

**RF-GAS-15 · Favor para alguien (`EXCLUSIVE`) · MVP**
Todo el gasto es de un único beneficiario; el pagador no tiene fila de parte (kb02 RN-10).
- CA1: paga A 1000 con beneficiario B → asiento A +1000, B −1000.
- CA2: sin beneficiario → 422.

**RF-GAS-16 · Céntimo sobrante determinista · MVP**
Toda división usa `allocate` (mayor resto). Los empates se resuelven por el **orden canónico de miembros**: `joinedAt` ascendente y, a igualdad, `memberId` ascendente (kb02 RN-04, RN-05). Es parte del contrato: cambiarlo desplaza céntimos.
- CA1: para partes iguales el resultado coincide con el de killbill (los céntimos sobrantes van a los primeros miembros). **Desempate**: killbill ordena por `joinedAt` y, a igualdad, por `userId` (`src/lib/membership.ts`); fogarr, por `joinedAt` y, a igualdad, por `memberId`, que no conserva el orden de `userId`. La coincidencia se garantiza en la **migración**, no cambiando la regla: `07-migracion-desde-killbill.md` §4.3 detecta los hogares con `joinedAt` empatados y separa los empates 1 ms en el orden de killbill (aviso `A-JOINEDAT-TIE`, verificación V-5), de modo que en datos migrados el desempate por `memberId` nunca llega a aplicarse. En hogares creados en fogarr, `joinedAt` tiene precisión de milisegundo y el desempate por `memberId` es simplemente una regla estable; no hay comportamiento de killbill que conservar. Responde a la confirmación que pedía `01-nucleo.md` §8.2.
- CA2: una misma entrada produce siempre la misma salida, con independencia de quién pague o registre.
- CA3: propiedad probada con datos generados: Σ partes = importe, para 1 a 20 participantes.
- CA4: **sesgo conocido y aceptado**. En `EQUAL`, `SHARES` y `PERCENT` el empate de restos se resuelve SIEMPRE por el orden canónico, sin rotar entre gastos: con pesos iguales, los céntimos que sobran van siempre a los primeros miembros por antigüedad (en `EQUAL` entre N participantes, los `total mod N` primeros llevan un céntimo más). El sesgo está acotado: en un gasto, a cada miembro se le atribuye menos de 1 céntimo de más frente a su parte exacta, así que tras G gastos con empate la desviación del saldo de un miembro es menor que G céntimos (en un hogar con 30 gastos al mes repartidos entre 3, menos de 3,60 € al año en el peor caso, casi siempre bastante menos porque muchos importes dividen exacto). Se mantiene a propósito: es lo que hacía killbill y conservarlo es lo que permite que los gastos migrados y los recalculados en fogarr den las mismas partes (CA1, RF-GAS-59 CA4); rotar el desempate (por gasto, por fecha o por saldo) haría que la parte dependiera de algo más que de la entrada (CA2) y movería céntimos en todo recálculo de un gasto existente. Su impacto es de céntimos y el saldo de cada uno es visible y liquidable. Si algún día se cambia, es un cambio de contrato con propuesta propia y no afecta a los gastos ya guardados hasta que se recalculen. (NUEVO, 2026-12-11, decisión D6)

**RF-GAS-17 · Recalcular al cambiar el importe · MVP**
Si se edita el importe sin enviar reparto, se reaplica la estrategia persistida (kb02 RN-18, RN-19):
`EQUAL` entre los mismos participantes; `PERCENT` y `SHARES` con sus valores guardados; `EXCLUSIVE` al mismo beneficiario; `ITEMIZED` desde las líneas guardadas; `CUSTOM` reescalado proporcional **desde lo tecleado** (anexo A.4). Las tres estrategias con valores guardan lo tecleado por parte en `inputValue`: puntos básicos en `PERCENT`, peso en `SHARES` y céntimos en `CUSTOM`. En `CUSTOM` lo tecleado no cambia al reescalar, así que tras un recálculo puede diferir de la parte; solo se sustituye cuando se envía un reparto nuevo. (CAMBIADO, 2026-12-11: antes `CUSTOM` reescalaba desde las partes guardadas y lo redondeado se perdía; `docs/cambios/2026-12-11-gastos-custom-recuerda-lo-tecleado.md`)
- CA1: `CUSTOM` 1000/1000/1000 a un total de 1000 → 334/333/333.
- CA2: si el beneficiario de un `EXCLUSIVE` ya no es miembro activo, la edición exige elegir reparto (422 `SPLIT_REQUIRED`); killbill caía en silencio a `EQUAL`.
- CA3: los gastos existentes no se recalculan cuando entra o sale un miembro (kb01 CL-08).
- CA4: recalcular A → B → A sin enviar reparto devuelve exactamente el reparto de origen en todas las estrategias, también en `CUSTOM`: 3,33 / 3,33 / 3,34 → 0,01 → 10,00 vuelve a 3,33 / 3,33 / 3,34 (antes quedaba 0 / 0 / 10,00). (NUEVO, 2026-12-11)
- CA5: un gasto `CUSTOM` guardado sin lo tecleado (anterior a la revisión 24 de la API o importado de killbill) reescala desde sus partes, como antes, y esas partes quedan guardadas como lo tecleado. (NUEVO, 2026-12-11)

**RF-GAS-18 · Miembros sin cuenta y perfil de reparto · MVP · NUEVO**
Los miembros sin cuenta (niños, una persona mayor) pueden ser participantes, beneficiarios y pagadores. Cada miembro tiene un perfil de reparto en el módulo: «incluir en el reparto por defecto» (por defecto sí para miembros con cuenta, no para miembros sin cuenta) y peso por defecto (1).
- CA1: en un hogar de 2 adultos y 1 niño sin cuenta, un gasto nuevo se reparte por defecto entre los 2 adultos.
- CA2: se puede añadir al niño como participante de un gasto concreto; su saldo aparece en la pantalla de saldos.
- CA3: un `ADMIN` puede registrar y confirmar liquidaciones en nombre de un miembro sin cuenta (RF-GAS-41).
- CA4: mientras no haya tutores (RF-GAS-19, v1), si en el reparto participa con parte mayor que cero un miembro sin cuenta, el editor de reparto de la web y de la aplicación avisa de que su parte quedará como deuda suya y ofrece, a un toque, «Repartir por pesos entre los adultos» (`SHARES` solo entre los miembros con cuenta que participan o, si no participa ninguno, entre todos los activos con cuenta; cada uno con el peso ya tecleado o el de su perfil) y «Quitar a …» (misma estrategia, sin los miembros sin cuenta; solo si queda alguien). El aviso no bloquea el guardado y el servidor no cambia. fogarr no distingue a un niño de otro miembro sin cuenta: el aviso sale por cualquiera de ellos. La detección es `accountlessHint` del dominio compartido. (NUEVO, 2026-12-11, decisión D8; `docs/cambios/2026-12-11-gastos-aviso-miembros-sin-cuenta.md`)

**RF-GAS-19 · Tutores económicos · v1 · NUEVO**
Existe en el servidor y en la web (revisión 51; `docs/cambios/2026-12-20-gastos-dinero-entre-personas.md`). Un miembro activo sin cuenta puede tener uno o varios tutores, miembros activos con cuenta; los fijan `OWNER` y `ADMIN` en los ajustes de Gastos. Su parte sigue contando como consumo suyo (analítica), pero en el libro mayor se carga a sus tutores a partes iguales.
- CA1: niño con tutores A y B, parte de 1000 → en el asiento A y B reciben −500 cada uno y el niño 0.
- CA2: un miembro con tutores no aparece como deudor en el plan de pagos.
- CA3: cada asiento guarda la atribución usada, de modo que cambiar los tutores no altera asientos anteriores (`expenses_split_charge`). Al editar un gasto, quien ya participaba conserva los tutores de entonces; quien entra, los de ahora.
- CA4: lo que el miembro ya debiera lo asumen sus tutores al nombrarlos, a partes iguales, con un asiento propio (`expenses_guardian_transfer`); si había declarado un pago, se asume solo lo que falta. Los pagos y saldos anteriores no cambian, y cambiar después los tutores no vuelve a moverlo. Cada deuda asumida recuerda el gasto o el pago del que sale: corregirlo, borrarlo o anularlo devuelve lo asumido de más a quien lo asumió, y deshacer la corrección deja los mismos saldos. Excepción: quitar al menor del reparto de un gasto y volver a ponerlo es una entrada nueva, que asumen los tutores de ese momento (CA3). Al menor nunca se le debe más de lo que él ha puesto. Un saldo a su favor es siempre suyo.
- CA5: un tutor que sale del hogar deja de contar para los gastos nuevos. Si no queda ninguno, o el miembro pasa a tener cuenta, vuelve a responder de su parte. Límite conocido: quien sale y vuelve mientras Gastos está desactivado sigue siendo tutor hasta que alguien lo quite.
- CA6: los saldos dicen de quién se responde y cuánto (`guardianMemberIds`, `assumed`), y el gasto, a quién se cargó cada parte (`chargedTo`).

**RF-GAS-20 · Reparto predeterminado del hogar · MVP · NUEVO**
Ajuste del módulo por hogar: `EQUAL` (por defecto) o `SHARES`, sobre los miembros con «incluir por defecto». Lo usan el alta rápida, la importación, los recurrentes con participantes «todos» y los gastos creados por otros módulos.
- CA1: cambiar el ajuste afecta solo a los gastos nuevos.

### 3.3 Ticket y OCR

**RF-GAS-21 · Capturar y subir la foto una sola vez · MVP**
«Escanear ticket» abre la cámara trasera: en la web, `<input accept="image/*" capture="environment">` (como killbill); en la aplicación, la cámara del sistema, con la alternativa «Elegir de la galería». En edición la web permite además la galería. El cliente reescala y comprime antes de subir (norma del núcleo: lado mayor 2560 px, JPEG) y sube la imagen **una vez** como adjunto. **El JPEG es solo el formato de transporte**: el servidor lo recodifica y el adjunto **almacenado** es siempre WebP calidad 82, sin metadatos (`03-tenancy-y-seguridad.md` §7, punto 4), igual que los tickets migrados (`07-migracion-desde-killbill.md` §6). El OCR trabaja sobre ese adjunto, siempre en el servidor (en killbill la imagen viajaba dos veces y sin comprimir, kb03 RN-03, RN-65).
- CA1: una foto de 12 MB de un móvil actual se sube sin error tras la compresión en cliente.
- CA2: si la subida falla, se informa y no se pierde lo tecleado.
- CA3: un escaneo abandonado no deja ficheros: el núcleo purga el adjunto sin enlace a las 24 h.
- CA4: en la aplicación, una foto HEIC se convierte a JPEG antes de subir; sin conexión, la foto queda en la cola unida a su gasto como «Ticket pendiente» (RF-GAS-75 CA2). (NUEVO)
- CA5 (v1, mejora): la aplicación ofrece una pantalla de cámara propia, con vista previa, enfoque, linterna, guía de encuadre y repetir. No es requisito del MVP (decisión del 2026-12-20); si es condición para apagar killbill sigue sin decidirse (`00-vision-y-alcance.md` §10). (NUEVO)

**RF-GAS-22 · Extracción con cadena de proveedores configurable · MVP**
El servidor envía la imagen normalizada (el adjunto almacenado, **WebP**; killbill enviaba el JPEG o PNG original) a los proveedores de `FOGARR_OCR_PROVIDER`, en orden, pasando al siguiente ante **cualquier** fallo (kb03 RN-14 a RN-17). Proveedores: `gemini`, `openrouter`, `openai-compatible` (NUEVO: URL base configurable, sirve para modelos locales) y `none`.
- CA1: si el primero responde bien, no se llama al segundo.
- CA2: error HTTP, tiempo agotado, respuesta vacía, JSON no reparable, forma inválida o «total sin líneas» en el primero hacen que se pruebe el segundo.
- CA3: cada proveedor tiene tiempo máximo (por defecto 30 s, `FOGARR_OCR_TIMEOUT_MS`) y la petición es cancelable (NUEVO; killbill no tenía límite, kb03 RN-15). La cadena entera tiene un presupuesto de 55 s (la lectura es síncrona y el cliente espera hasta 60 s): un proveedor que empieza tarde recibe solo el tiempo que queda. La respuesta de un proveedor se corta a 1 MiB y no se siguen redirecciones.
- CA4: se registra el fallo con proveedor, código y los primeros 300 caracteres del cuerpo, sin contenido del ticket (lección del incidente `34c8f8a`). El cuerpo solo se registra cuando es el de un ERROR HTTP del proveedor, y antes del recorte se le quitan las claves configuradas, las cabeceras `Bearer`, las URL `data:` y las cadenas largas en base64; de una respuesta correcta que no se entiende no se registra nada de su contenido.
- CA5: la clave de Gemini viaja en cabecera, no en la URL (corrige kb03 §11.14). A OpenRouter se le exige `data_collection: "deny"`.
- CA6: **formato enviado** (NUEVO). `gemini` y `openrouter` reciben el WebP almacenado (`image/webp`). `openai-compatible` recibe por defecto una **conversión a JPEG** (calidad 90, hecha en memoria con `sharp`, sin tocar el adjunto), porque no todos los servidores locales aceptan WebP; `FOGARR_OCR_IMAGE_FORMAT=webp|jpeg` fuerza el formato para todos los proveedores. El `mimeType` de la petición corresponde siempre a los bytes enviados.

**RF-GAS-23 · Esquema y validación de la respuesta · MVP**
La respuesta del modelo es entrada no fiable: se valida con zod contra el esquema de §5.4 antes de mostrarla.
- CA1: se eliminan vallas de Markdown y se repara el JSON truncado tras la última línea completa (kb03 RN-24, RN-25); el resultado reparado se marca `PARTIAL` y la interfaz avisa «Pueden faltar productos» (NUEVO: en killbill era silencioso).
- CA2: una línea con `quantity`, `unitPrice` o `total` no numéricos invalida la respuesta de ese proveedor.
- CA3: total > 0 sin líneas = fallo de ese proveedor (kb03 RN-28).
- CA4: sin líneas y total 0 = `EMPTY`: la interfaz dice «No parece un ticket» y no rellena nada (killbill mostraba «Recibo detectado» con 0,00 €).
- CA5: la categoría sugerida solo se acepta si pertenece al conjunto efectivo del hogar; la lista de claves se envía al modelo como `enum` (NUEVO; killbill ofrecía 7 fijas, kb03 RN-23).
- CA6: los importes del modelo (decimales) se convierten a céntimos en el servidor; a partir de ahí toda la API trabaja en céntimos.

**RF-GAS-24 · Confirmación por el usuario · MVP**
Tras un escaneo correcto se muestra «Ticket detectado»: tienda, fecha leída, número de productos, las 8 primeras líneas, «…y N más», total del ticket y suma de líneas. Botones «Usar estos datos» y «Descartar» (kb03 RN-35, RN-36).
- CA1: «Descartar» deja el formulario intacto.
- CA2: «Usar estos datos» rellena importe, líneas, categoría sugerida (con insignia «Auto» hasta que el usuario la cambie), fecha (NUEVO) y la descripción y el comercio (RF-GAS-01 CA8) con la tienda, cada uno **solo si estaba vacío** (kb03 RN-32).
- CA3: en edición también hay confirmación (killbill sobrescribía directamente, kb03 §6.3).

**RF-GAS-25 · Desglose editable · MVP**
Las líneas se pueden corregir (descripción, cantidad, precio unitario, total), borrar y añadir. Se admiten líneas de importe negativo para descuentos, tanto leídas como tecleadas (NUEVO: killbill no permitía teclearlas, kb03 RN-39).
- CA1: al cambiar cantidad o precio, `total = cantidad × precio` redondeado al céntimo; un total leído que no cuadra se respeta mientras no se toque la línea.
- CA2: el importe que propone una lectura del ticket es el **total impreso**; si el ticket no trae total, la suma de líneas (kb03 RN-37 proponía siempre la suma). Si el total impreso no coincide con la suma, el importe se queda en el total y la diferencia se prorratea según RF-GAS-27; si coincide (o no hay total), el importe sigue a la suma de líneas mientras se corrigen, hasta que el usuario fije otro importe (y entonces se aplica RF-GAS-27). La regla es una función pura del dominio (`proposedAmountFromScan`) que usan la web y la aplicación. (Cambiado el 2026-12-11, decisión D18.)
- CA3: guardar con lista de líneas vacía elimina el desglose (en killbill era imposible, kb03 §11.21).
- CA4: el prompt pide que los descuentos lleguen como líneas negativas (NUEVO).

**RF-GAS-26 · Reparto por líneas para N miembros (`ITEMIZED`) · MVP**
Cada línea se asigna a **un subconjunto** de participantes; sin asignar = común a todos los participantes del gasto. Las líneas con los mismos asignados forman un grupo y el total del grupo se divide a partes iguales entre sus asignados (un único redondeo por grupo, no por línea; anexo A.3). Hay un único cálculo, en servidor y en céntimos; la vista previa del cliente usa la misma función pura (en killbill solo funcionaba con 2 miembros y había cuatro implementaciones, kb03 RN-40, §11.7).
- CA1: miembros `[m1, m2]`, común 1774 + línea de m2 718, importe 2492 → `[887, 1605]`; común 1000 + 300 de m1 + 500 de m2 → `[800, 1000]`; todo de m2 (1500) → `[0, 1500]` (regresión de killbill, kb03 RN-54).
- CA2: en un hogar de 4, una línea de 900 asignada a 3 personas suma 300 a cada una y 0 a la cuarta.
- CA3: el gasto se guarda con estrategia `ITEMIZED` (en killbill la web guardaba `CUSTOM`).
- CA4: asignar una línea a quien no es participante devuelve 422 `RECEIPT_ASSIGNEE_INVALID` con cualquier estrategia de reparto (killbill lo anulaba en silencio y cargaba el importe al primer miembro, kb03 RN-52). La regla vive en el dominio y la aplican también la vista previa y la comprobación del borrador de los clientes; el editor de reparto quita de las líneas a quien deja de participar (al desmarcarlo o al cambiar de estrategia), así que los clientes no envían asignaciones inválidas.
- CA5: acciones rápidas en móvil: «Solo yo», «Todos» y selección múltiple de líneas para asignarlas de una vez (NUEVO).
- CA6: sin ninguna línea asignada, el resultado es idéntico a `EQUAL` sobre el importe del gasto, haya o no diferencia con la suma de líneas (p. ej., 20 líneas comunes de 1,01 € entre dos → `[1010, 1010]`). Los gastos guardados antes de esta regla conservan sus partes; solo cambian si se vuelven a calcular (al editar el importe o las líneas).
- CA7: en el formulario (web y aplicación), asignar a mano una línea a alguien (tocar a una persona, «Solo yo» o «Asignar a…») pasa el reparto a «Por líneas» si aún no lo era, igual que «Usar estos datos» (§6.2); dejar líneas en «Común» no lo cambia. Después se puede elegir otra estrategia a mano. (NUEVO, 2026-12-18; `docs/cambios/2026-12-18-gastos-asignar-lineas-pasa-a-por-lineas.md`)

**RF-GAS-27 · Diferencia entre líneas e importe · MVP · NUEVO**
Si el importe del gasto no coincide con la suma de líneas (impuestos, propina, descuento global, redondeo), la diferencia se **prorratea** entre los participantes en proporción a su subtotal por líneas. killbill la cargaba entera al primer miembro y podía dejar partes negativas (kb02 R-06, RN-14).
- CA1: la interfaz muestra ambos valores («Suma de líneas 25,40 € · Importe 24,20 € · Diferencia −1,20 €») y nunca infla el importe en silencio.
- CA2: subtotales 1000 y 3000 con importe 3600 → partes 900 y 2700.
- CA3: si alguna parte resultase negativa → 422 `SPLIT_NEGATIVE`. Ninguna parte guardada por fogarr es negativa.
- CA4: la diferencia se prorratea entre los grupos de líneas con los mismos asignados, en proporción a su total; si algún grupo suma menos de 0 (un descuento asignado), entre los participantes, en proporción a su subtotal; si la suma de líneas es ≤ 0 o algún subtotal es negativo, se reparte a partes iguales entre todos los participantes (se suma al grupo común).

**RF-GAS-28 · Fallos del OCR y reintento · MVP**
Un fallo nunca bloquea el alta manual. Los mensajes distinguen la causa (killbill daba uno genérico, kb03 §6.2): imagen no válida o demasiado grande, límite de uso alcanzado (con el tiempo de espera), servicio de IA no disponible, OCR no configurado, sin conexión.
- CA1: «Reintentar» lanza un escaneo nuevo sobre el mismo adjunto, sin volver a subir la imagen.
- CA2: el indicador de progreso es indeterminado (killbill mostraba un porcentaje falso).
- CA3: cerrar la pantalla de escaneo cancela la petición. Una lectura cancelada no guarda nada (el servidor responde 409 `SCAN_CANCELLED`, que el cliente ya no espera), pero sí ha consumido cuota si llegó a un proveedor.

**RF-GAS-29 · Límites de uso del OCR · MVP**
Por usuario: 10 escaneos cada 5 minutos (kb03 RN-09). Por hogar: 100 al día (NUEVO para todos los hogares; killbill solo limitaba a invitados, 50 al día). Contadores persistentes del núcleo; configurables por variables de entorno.
- CA1: superar el límite devuelve 429 con `Retry-After` (y `data.retryAfterSeconds` y `data.scope`, `user` o `household`).
- CA2: solo consume cuota un escaneo que llega a llamar a un proveedor (killbill contaba antes de validar, kb03 RN-11).
- CA3: los límites sobreviven a un reinicio.

**RF-GAS-30 · Trazabilidad de escaneos · MVP (registro) / v1 (salud) · NUEVO**
Cada escaneo guarda proveedor y modelo que respondieron, intentos fallidos, duración, estado y resultado validado; la respuesta original se borra pasados 30 días, como dice CA1b.
- CA1: en el detalle del gasto, un administrador ve con qué proveedor se leyó el ticket. Una lectura (`receipts.getScan`) solo la ve quien la hizo o un administrador; para los demás responde 404.
- CA1b: la respuesta original se borra a los 30 días: el trabajo diario `expenses.receiptScans.purge` recorre los hogares con Gastos activado, también los archivados, y además cada lectura purga las de su hogar. Con el módulo desactivado no se purga hasta que se reactive (límite conocido: los trabajos de hogar no visitan módulos desactivados).
- CA2 (v1): si el primer proveedor de la cadena falla en 5 lecturas seguidas del hogar, aunque otro las salve, `OWNER` y `ADMIN` reciben un aviso. Es uno por racha: las siguientes que fallen no lo repiten, y si vuelve a funcionar y a fallar otras 5, hay otro. Cambiar de primer proveedor empieza la cuenta. Si la racha dura más de 90 días, que es lo que se conservan los avisos, se avisa otra vez. (Precisado, 2026-12-24)

**RF-GAS-31 · OCR desactivable · MVP**
Con `FOGARR_OCR_PROVIDER=none` (valor por defecto) el botón de escaneo se sustituye por «Adjuntar foto del ticket» y el alta manual, el desglose a mano y el reparto por líneas funcionan igual.
- CA1: sin ningún proveedor configurado el servidor arranca y se pueden crear gastos con líneas tecleadas, en la web y en la aplicación.

**RF-GAS-32 · Un solo componente de ticket para alta y edición · MVP**
Alta y edición comparten componente, mensajes, confirmación, reintento y cálculo (killbill divergía en siete puntos, kb03 §11.8).
- CA1: sustituir el ticket en edición enlaza el nuevo adjunto y desenlaza el anterior.
- CA2: quitar el ticket no borra las líneas salvo que el usuario lo pida.
- CA3: borrar en el núcleo la foto de un ticket la suelta de su gasto (§9, `core.attachment.deleted`). Si el módulo estaba desactivado, se hace al reactivarlo; reactivarlo otra vez no cambia nada. (NUEVO, 2026-12-22)

**RF-GAS-33 · Consulta del desglose · MVP**
Lectura de líneas en céntimos, ordenadas por posición, con sus asignados. Permitida a cualquier miembro con lectura, incluidos invitados y hogares archivados (kb03 §5.3).
- CA1: un gasto sin desglose devuelve lista vacía con 200.

### 3.4 Saldos y libro mayor

**RF-GAS-34 · Libro mayor de partida doble · MVP**
Cada gasto y cada liquidación confirmada publican una transacción de suma cero en la misma transacción de base de datos que el hecho que la origina (kb02 RN-27 a RN-33).
- CA1: entrada de cada persona en un gasto = (importe si es el pagador) − (su parte); las entradas a cero se omiten. Paga m1 1000, partes 400/600 → m1 +600, m2 −600.
- CA2: una transacción cuyas entradas no sumen cero lanza excepción y revierte todo.
- CA3: publicar es idempotente por `dedupeKey` (`expense:<id>`, `settlement:<id>:confirm`, `settlement:<id>:void`); editar un gasto reemplaza sus entradas.
- CA4: las personas del asiento son pagador ∪ titulares de partes, sigan o no en el hogar.
- CA5: test de equivalencia automático: los saldos del libro coinciden con la fórmula directa Σ pagado − Σ partes ± liquidaciones confirmadas (en killbill era un script manual, kb02 R-15).
- CA6: editar o borrar un gasto deja en su entrada de actividad, en `changes.balanceByMember`, la aportación del gasto al saldo de cada miembro cuya aportación cambia, antes (`from`) y después (`to`), por id de miembro y en céntimos (el delta es `to − from`; borrar lleva todo a 0). Se anota también cuando cambian las partes sin cambiar la estrategia. Sin nombres. El asiento se sigue reemplazando (CA3): un libro de solo inserción con asientos de ajuste es futuro, sin fecha (decisión del 2026-12-20). (NUEVO, 2026-12-10)
- CA7: la base de datos respalda las invariantes 1 y 2 de §4.4 aunque un camino se salte el servicio: al confirmar la transacción (no sentencia a sentencia) rechaza un gasto cuyas partes no sumen su importe (también uno sin partes) y un asiento cuyas entradas no sumen cero o que no tenga entradas; el origen del asiento es exacto (`EXPENSE` ⇔ `expenseId`; `SETTLEMENT` y `SETTLEMENT_VOID` ⇔ `settlementId`) y una cuenta con entradas no se puede borrar. La orden `fogarr verify-ledger [--household <id>]` regenera el libro de cada hogar desde las partes y las liquidaciones con las mismas funciones que publican los asientos, lo compara con el guardado sin escribir nada y sale con código distinto de cero si hay alguna diferencia (de partes, de asientos que faltan, sobran, no cuadran o difieren). (NUEVO, 2026-12-11)

**RF-GAS-35 · Saldos por miembro · MVP**
Saldo = suma de sus entradas. Positivo = le deben; negativo = debe. Fuente única: el libro mayor.
- CA1: la suma de todos los saldos de un hogar es exactamente cero.
- CA2: un ex miembro con saldo distinto de cero sigue apareciendo, marcado «ex miembro» (NUEVO; killbill lo ocultaba y la suma visible dejaba de ser cero, kb02 R-16).
- CA3: cero es cero: no hay banda muerta de ±1 céntimo (se descarta kb02 RN-36).
- CA4: junto a cada saldo se muestra lo pendiente de confirmar («Debes 30,00 € · 30,00 € pendientes de confirmación») (NUEVO, evita pagos dobles, kb02 R-23).

**RF-GAS-36 · Plan de pagos simplificado para N miembros · MVP · NUEVO**
El hogar ve un único plan «quién paga a quién», igual para todos, calculado con el algoritmo del anexo A.6 sobre los saldos **proyectados** (saldo corregido con las liquidaciones pendientes). killbill solo mostraba a cada usuario sus propias deudas (kb02 RN-37).
- CA1: saldos B +40, C +10, A −50 → A paga 40 a B y 10 a C.
- CA2: con N miembros con saldo distinto de cero, el plan tiene como máximo N − 1 pagos.
- CA3: una deuda de 1 céntimo aparece en el plan.
- CA4: el plan es determinista: mismos saldos, mismo plan.
- CA5: «Mis deudas» es el subconjunto del plan en el que quien consulta es el deudor.

### 3.5 Liquidaciones

**RF-GAS-37 · Declarar un pago · MVP**
Modelo de saldo corrido: una liquidación es un pago a cuenta que reduce la deuda neta, no salda gastos concretos (kb02 §1); puede enlazarse con uno, solo para informar (RF-GAS-79). El deudor declara un pago a otro miembro con importe (> 0), fecha y método (`CASH`, `BIZUM`, `TRANSFER`, `OTHER`). Nace `PENDING` y no mueve el saldo. La fecha, por defecto hoy en la zona del hogar, sigue la regla de los gastos (no más de un día en el futuro, 422 `INVALID_DATE`). El método debe estar activo en el hogar (ajuste `settlementMethods`, al menos uno; 422 `INVALID_METHOD`); por defecto, `CASH` si está activo y, si no, el primero activo. Nota opcional (≤ 500). Las dos partes pueden ser ex miembros con saldo; un miembro de otro hogar, 422 `SETTLEMENT_MEMBER_INVALID`.
- CA1: el importe propuesto es el del plan, pero se puede pagar de más o de menos (kb02 RN-41).
- CA2: no se puede liquidar con uno mismo (422 `SETTLEMENT_SELF`).
- CA3: la respuesta devuelve la liquidación creada con su `id` (killbill no lo devolvía, kb02 R-22).
- CA4: si la API falla, la interfaz lo muestra y no navega (corrige kb02 R-28).
- CA5: importe 0 → 422. Se descartan los «puntos de control» de 0 € (kb02 R-26).
- CA6: el alta acepta un `id` generado en el cliente (cuid2), como los gastos (RF-GAS-01 CA6) pero sin huella: se compara con la liquidación guardada. Si ya existe en el hogar una liquidación con ese `id` y el mismo contenido explícito (receptor, importe y, si se envían, deudor, fecha, método y nota), se devuelve la existente sin escribir nada (ni otra fila, ni otro asiento, ni otro aviso); con otro contenido, o si el `id` ya lo usa otro hogar, 409 `CONFLICT` con `data.reason = "settlement-id-reused"`; un `id` que no es cuid2, 422 `INVALID_ID`. Web y aplicación generan el `id` al abrir «Pagar» o «Me han pagado» y lo reutilizan en cada reintento: reenviar «Me han pagado» tras perder la respuesta no descuenta el pago dos veces; la ruta sigue sin ser `offline`. (NUEVO)

**RF-GAS-38 · Confirmar o rechazar · MVP**
Solo el receptor confirma o rechaza. `PENDING → CONFIRMED | REJECTED`. Al confirmar se publica el asiento (deudor +importe, receptor −importe).
- CA1: confirma quien no es el receptor → 403.
- CA2: dos confirmaciones simultáneas: una gana y la otra recibe 409 `SETTLEMENT_NOT_PENDING`; la transición bloquea la fila y actualiza con la condición del estado de partida (corrige kb02 R-19).
- CA3: el rechazo admite un motivo (≤ 500, NUEVO) y avisa al deudor.
- CA4: solo las `CONFIRMED` afectan al saldo.
- CA5: confirmar y rechazar aceptan `expectedUpdatedAt`, la versión (`updatedAt`) que el receptor tenía delante; si la liquidación ha cambiado desde entonces, 409 `SETTLEMENT_CONFLICT` (con `data.updatedAt`) y no cambia nada: nadie confirma un importe que no ha visto. Si ya no está pendiente, manda 409 `SETTLEMENT_NOT_PENDING`. Web y aplicación envían siempre la versión que pintan y, ante el 409, vuelven a leer el pago y lo explican. Sin el campo, como antes. (NUEVO)

**RF-GAS-39 · Editar o cancelar una pendiente · MVP**
Mientras está `PENDING` se pueden cambiar importe y método (como en killbill, `PATCH /api/settle/[id]`) y **la fecha** (NUEVO: en killbill no era editable), o cancelarla (`CANCELLED`, NUEVO; killbill no permitía cancelar, kb02 R-24).

Quién puede (G): en killbill lo autoriza ser el **deudor** (`fromUserId`), que allí es siempre quien la declara. En fogarr un tercero puede registrar el pago (RF-GAS-41), así que «creador» y «deudor» dejan de coincidir. Regla: pueden editar o cancelar una pendiente **el deudor** (`fromMemberId`) y **quien la registró** (`createdByMemberId`), y además cualquier miembro con `expenses.settlement.manage` (`ADMIN`+). El receptor no la edita: la confirma o la rechaza (RF-GAS-38).
- CA1: editar una liquidación resuelta → 409 `SETTLEMENT_NOT_PENDING`.
- CA2: un `ADMIN` registra un pago de Ana a Luis; Ana (deudora) puede corregir el importe o cancelarlo, el `ADMIN` también, Luis no (403).
- CA3: en una liquidación migrada de killbill, `createdByMemberId` = deudor (`07-migracion-desde-killbill.md` §4.8), así que el comportamiento es el de killbill.
- CA4: editar acepta `expectedUpdatedAt` con la misma regla que RF-GAS-38 CA5 (409 `SETTLEMENT_CONFLICT` si otro la cambió entretanto; la web ofrece «Volver a cargar»). Una edición que cambia algo vuelve a avisar al receptor («Pago corregido», §8.4), con un aviso por versión; una edición sin cambios no crea versión ni aviso. (NUEVO)

**RF-GAS-40 · Anular una confirmada · MVP (antes v1; adelantado con las liquidaciones, 2026-12-10) · NUEVO**
El receptor o un `ADMIN` anula una liquidación confirmada por error: pasa a `VOIDED` y se publica un asiento inverso `settlement:<id>:void`. `resolvedByMemberId` y `resolvedAt` pasan a ser los de la anulación; quién la confirmó queda en la actividad.
- CA1: tras anular, los saldos son los de antes de confirmar y ambos asientos quedan en el historial.
- CA2: anular una que no está `CONFIRMED` → 409 `SETTLEMENT_NOT_CONFIRMED`.

**RF-GAS-41 · Pagos registrados por el receptor o por un administrador · MVP · NUEVO**
- Si quien registra es el **receptor** («Me han pagado»), nace `CONFIRMED`.
- Un `ADMIN` puede registrar un pago entre otros dos miembros. Queda `PENDING` hasta que el receptor confirme, salvo que el receptor no tenga cuenta: entonces nace `CONFIRMED`.
- Un `ADMIN` puede confirmar en nombre de un miembro sin cuenta o de un ex miembro.
- Si el `ADMIN` es el propio deudor y el receptor no puede actuar, el pago nace `PENDING` (nadie confirma de oficio un pago propio); después puede confirmarlo él mismo en nombre del receptor, y queda registrado quién lo hizo.
- CA1: toda liquidación guarda quién la registró y quién la resolvió, visibles en el detalle.

**RF-GAS-42 · Cerrar para liquidar · v1 (antes MVP; `0008`, punto 3)**
Existe en el servidor y en la web (revisión 51; `docs/cambios/2026-12-20-gastos-dinero-entre-personas.md`). Cuando el núcleo pasa el hogar a `SETTLING`, Gastos crea en `PENDING` las liquidaciones del **plan completo** (killbill solo creaba las de quien pulsaba, kb02 R-30). Idempotente: no duplica una pendiente con el mismo deudor, receptor e importe. Que nazcan `PENDING`, y no como propuestas que el deudor deba declarar, está confirmado (2026-12-20).
- CA1: en un hogar de 4 con tres deudores se crean las liquidaciones de los tres.
- CA2: relanzarlo no crea duplicados.
- CA3: cada deudor recibe una notificación con lo que debe pagar.
- CA4: el plan descuenta los pagos ya declarados. La liquidación lleva `origin: CLOSING` y las pantallas no dicen que alguien haya pagado, sino que toca pagar; la confirma quien cobra.
- CA5: volver a `ACTIVE` no cancela las propuestas. En un hogar a la espera de borrarse no se propone nada; si se recupera, se propone entonces.
- CA6: registrar a mano un pago descuenta las propuestas pendientes de esa misma pareja: la que queda cubierta se cancela y la que no, baja su importe. La deuda no se descuenta dos veces.

**RF-GAS-43 · Historial y detalle de liquidaciones · MVP**
Lista por fecha descendente y detalle con importe, estado, de/para, fecha, método, quién registró y quién resolvió.
- CA1: el detalle no muestra «gastos cubiertos» (resto del modelo antiguo de killbill). Solo enlaza el gasto si el pago se registró para él (RF-GAS-79).

**RF-GAS-79 · Pagar un gasto concreto · v1 · NUEVO (2027-01-01)**
Desde el detalle de un gasto, quien responde de una parte pulsa «Pagar mi parte» y quien lo pagó, «Me han pagado» (un `ADMIN`, «Registrar pago»). Es una liquidación como las demás, con el gasto enlazado (`expenseId`). El enlace solo informa: el saldo y el plan se calculan igual (RF-GAS-34 a RF-GAS-36).
- CA1: propone lo que queda de la parte y, como mucho, lo que esa persona debe en total, ya compensado con lo que pagó ella. Se puede cambiar; quién paga y quién cobra quedan fijos. El diálogo dice la deuda total y pide comprobar que el gasto no esté ya saldado de otra forma. Con un importe mayor que esa deuda, avisa de que el saldo cambiará de lado, sin impedirlo; «Saldos» avisa igual.
- CA2: el detalle del gasto dice, junto a la parte de cada uno, los pagos enlazados: «Pagado» si la cubren, «Pagado, con 53,23 € de más», «200,00 € en pagos de este gasto» o lo que esté por confirmar. Nunca lo que «falta»: el resto puede estar compensado. Se calcula al leer con los `CONFIRMED` y `PENDING`; los rechazados, cancelados y anulados no cuentan.
- CA3: cobra quien pagó el gasto y paga quien responde de una parte (los tutores, por la del menor, RF-GAS-19). Si no, o si el gasto es de otro hogar, 422 `SETTLEMENT_EXPENSE_INVALID`.
- CA4: editar el gasto no toca el pago. Si cambia quien lo pagó, los pagos al anterior dejan de contar en el gasto. Borrarlo deja el pago sin enlace y el saldo lo sigue contando; si había uno por confirmar, se avisa antes.
- CA5: un pago sin enlazar no marca ningún gasto. Sin pagos enlazados no se dice «sin pagar», y a quien no debe nada en total no se le ofrece pagar.
- CA6: el pago dice de qué gasto es en el historial, en su detalle y en los avisos al otro («… por «Alquiler»»).
- CA7: el enlace se pone al registrar el pago y no se cambia después; para corregirlo se cancela o se anula.

### 3.6 Categorías y etiquetas

**RF-GAS-44 · Categorías en tres niveles · MVP**
Niveles: **sistema** (globales, sembradas en cada arranque), **hogar** (personalizadas del hogar) y **personal** (las personalizadas del hogar `PERSONAL` de cada usuario). El conjunto efectivo de un hogar es sistema ∪ personalizadas del hogar; una personalizada con la misma `key` sustituye a la de sistema (solo puede darse en datos migrados: la API no deja crear una `key` de sistema, RF-GAS-45 CA2); orden `(sortOrder, key)` (kb05 RN-01, RN-02).
- CA1: categorías de sistema: las 8 de killbill (`shopping`, `food`, `rent`, `utilities`, `transport`, `entertainment`, `health`, `other`) con su icono y color, más `pets`, `vehicle` y `home` (NUEVO, para los costes de otros módulos).
- CA2: las de sistema usan `sortOrder` en múltiplos de 100 para que las personalizadas no se intercalen (corrige kb05 §8.1.10).
- CA3: el nombre de las de sistema se traduce con `expenses.systemCategory.<key>`; no hay columnas `label`/`labelEn` para ellas.
- CA4: una instalación recién arrancada puede crear gastos sin ningún paso manual (en killbill dependía del *seed*, kb01 R-18).

**RF-GAS-45 · Gestionar categorías personalizadas · MVP**
Crear, editar (solo aspecto: nombre, emoji, icono, color), reordenar y duplicar (kb05 RN-05 a RN-07, RN-10).
- CA1: nombre obligatorio ≤ 40; `key` generada del nombre (`^[a-z0-9][a-z0-9_-]{0,39}$`), inmutable; emoji de exactamente un grafema; icono del registro cerrado de nombres lucide (incluye todos los del registro de killbill); color de la paleta cerrada de 20, que es **la de killbill** (`src/lib/category-colors.ts`), guardado en minúsculas. Contrastado el 2026-12-10: la paleta del MVP no coincidía en 12 de los 20 colores y al registro le faltaban 12 iconos de killbill; `pets`, `vehicle` y `home` pasan a `#eab308`, `#0ea5e9` y `#84cc16`.
- CA2: `key` reservada (las de sistema) → 422 `RESERVED_KEY`; duplicada en el hogar → 409 `DUPLICATE_KEY`.
- CA3: editar una de sistema → 403 `SYSTEM_CATEGORY`.
- CA4: duplicar crea «<nombre> (copia)» con `key` `<key>-copia`, `-copia-2`…; se puede duplicar una de sistema.
- CA5: reordenar exige enviar exactamente los identificadores de las personalizadas del hogar.

**RF-GAS-46 · Borrar categoría con reasignación · MVP**
Exige una categoría destino distinta y visible en el hogar; en una transacción se reapuntan gastos, series y presupuestos (kb05 RN-08, RN-09).
- CA1: sin destino → 422 `REASSIGN_REQUIRED`; el destino es la propia categoría → 422 `REASSIGN_SELF`; el destino no existe o no es visible en el hogar → 422 `TARGET_NOT_FOUND`; borrar una de sistema → 403 `SYSTEM_CATEGORY`.
- CA2: si el destino ya tiene un presupuesto que solapa con uno de la categoría borrada → 409 `BUDGET_CONFLICT` sin cambios; nunca se suman ni se pisan importes. «Solapa» = las dos reglas comparten al menos un mes, pasado, presente o futuro.
- CA3: un borrado que se cruza con un presupuesto fijado a la vez en el destino se serializa con él: o el borrado ve ese presupuesto (409 `BUDGET_CONFLICT`) o el presupuesto ve las reglas ya movidas y las sustituye; fijar a la vez el presupuesto de la categoría que se borra responde 404 tras el borrado. (NUEVO, 2026-12-11)

**RF-GAS-47 · Etiquetas · MVP**
Etiquetas de color por hogar: crear, listar, renombrar y cambiar color (NUEVO), borrar (se quita de todos los gastos, con confirmación), asociar a gastos, crear al vuelo desde el formulario.
- CA1: nombre 1–40, único en el hogar sin distinguir mayúsculas; duplicado → 409 `DUPLICATE_TAG` (killbill devolvía 500, kb01 R-07).
- CA2: solo se pueden asociar etiquetas del mismo hogar que el gasto (corrige la fuga de kb05 §8.1.5).
- CA3: se puede filtrar el listado por etiqueta (NUEVO).

### 3.7 Presupuestos y recurrentes

**RF-GAS-48 · Presupuesto mensual por categoría · MVP**
Límite mensual por categoría y hogar. Muestra gastado, límite y porcentaje con semáforo: > 100 % rojo, ≥ 80 % ámbar, resto verde; barra recortada al 100 % (kb05 RN-19). No disponible en hogares `EPHEMERAL` (política del núcleo; en killbill la regla existía pero no se aplicaba).
- CA1: gastado = suma del **importe total** de los gastos del mes de esa categoría en el hogar (kb05 RN-18), con el mes calculado en la zona horaria del hogar.
- CA2: importe ≤ 0 → 422.
- CA3: API y pantalla usan céntimos de extremo a extremo (corrige el ×100 de kb05 §8.1.1).
- CA4: lista «Sin presupuesto» con el resto de categorías y botón para fijarlo.

**RF-GAS-49 · Presupuesto persistente, selector de mes y borrado · MVP · NUEVO**
El presupuesto es una regla vigente desde un mes hasta que se cambie o se borre (en killbill había que volver a fijarlo cada día 1 y no se podía borrar, kb05 §8.1.2, §8.1.3).
- CA1: un presupuesto fijado en diciembre sigue visible en enero sin hacer nada.
- CA2: cambiar el importe en marzo no altera lo mostrado para febrero.
- CA3: se puede consultar cualquier mes pasado.
- CA4: borrar cierra la regla a partir del mes en curso; los meses anteriores conservan su histórico. Los cambios programados para meses futuros se van con ella. Sin presupuesto vigente ni futuro → 404.
- CA5: un presupuesto se fija desde el mes en curso (por defecto) o desde uno posterior (`fromMonth`); un mes pasado, o un mes mal escrito → 422 `INVALID_MONTH`. Los meses pasados son histórico y no se reescriben. *Confirmado por el mantenedor (2026-12-18).*
- CA6: las reglas de una categoría nunca se solapan: las escrituras simultáneas de presupuestos de una misma categoría (fijar, quitar, borrar la categoría) se aplican de una en una, serializadas por hogar y categoría. (NUEVO, 2026-12-11)

**RF-GAS-50 · Consumo por miembro y avisos · v1 · NUEVO**
Existe en el servidor y en la web (revisión 52; `docs/cambios/2026-12-24-gastos-comodidad.md`).
- CA1: cada presupuesto puede desplegar el consumo por miembro (suma de las partes de cada uno, que suman lo gastado). La parte de un menor con tutores es suya. En el hogar personal no se despliega.
- CA2: al alcanzar el 80 % y el 100 % se notifica una vez por mes, categoría y umbral a los miembros con cuenta que ven los presupuestos, también a quien apuntó el gasto. Un gasto que pasa los dos umbrales a la vez da un solo aviso, el del mayor. Solo cuenta el mes en curso (en la zona del hogar) al procesar el cambio: lo alcanzado en el último minuto del mes puede no avisar y solo avisa un hogar `ACTIVE`. Vale para cualquier gasto que cuente (a mano, de una serie, importado, de otro módulo, pasado a compartido) y para bajar el límite; si lo gastado baja y vuelve a subir, no se repite.
- CA3: un repaso diario (`expenses.budgets.sweep`, 09:00) avisa de lo que se alcanzó sin ningún cambio ese día, como un gasto apuntado con fecha del mes siguiente. (NUEVO, 2026-12-24)

**RF-GAS-51 · Gastos recurrentes · MVP**
Un gasto puede marcarse como recurrente (semanal, mensual, anual) desde su formulario. La serie guarda el contenido y la regla; un trabajo planificado crea cada ocurrencia con su fecha programada (killbill dependía de que alguien abriese el panel, kb05 RN-29). No disponible en `EPHEMERAL`.
- CA1: una serie mensual creada el día 7 genera un gasto el día 7 de cada mes aunque nadie abra fogarr.
- CA2: una serie anclada al día 31 genera 28/29 feb, 31 mar, 30 abr… sin deriva (corrige kb05 RN-28).
- CA3: dos ejecuciones simultáneas no duplican: cada ocurrencia se reclama con actualización condicional y hay unicidad `(householdId, seriesId, occurrenceDate)`.
- CA4: si el servidor estuvo parado, se crean las ocurrencias atrasadas con su fecha, máximo 60 por serie y ejecución.
- CA5: cada ocurrencia copia de la serie descripción, importe, categoría, pagador, reparto, notas y etiquetas; no copia ticket ni líneas. Publica su asiento en la misma transacción; si el reparto no cuadra se revierte la ocurrencia.
- CA6: con reparto «todos» (`EQUAL` o `SHARES` sin lista), cada ocurrencia se reparte entre los miembros vigentes (NUEVO; killbill copiaba siempre las partes originales). Es «todos» el gasto recurrente que se crea **sin** `split` (el reparto predeterminado del hogar); con `split`, la serie guarda esa lista y sus valores. Un gasto «Por líneas» da una serie `CUSTOM` con los importes de sus partes (la serie no copia líneas).
- CA7: no se materializa en hogares que no estén `ACTIVE` (corrige kb05 §8.1.7); al volver a `ACTIVE` se recupera lo atrasado.
- CA8: quitar la recurrencia o borrar la serie la deja `ENDED`; nunca se borra físicamente y las ocurrencias creadas se conservan. Se hace con `recurring.end` o con `recurrence: null` al editar cualquiera de sus gastos; exige `expenses.recurring.manage`. Terminar una serie ya terminada no falla.
- CA9: la serie nace con el gasto (`recurrence: { unit, every? }` al crearlo, o al editar un gasto sin serie viva; con una serie viva y otra regla → 409 `ALREADY_RECURRING`). El gasto es su primera ocurrencia y su fecha, el ancla. Si esa fecha es pasada, el trabajo crea las ocurrencias intermedias como atrasadas (CA4).
- CA10: «hoy» es el día en la zona horaria del hogar. Si quien paga, o alguien de la lista del reparto, ya no es miembro activo (o «todos» no deja a nadie), la ocurrencia **no se crea**: la serie no avanza, queda marcada con el motivo (`failureCode`: `PAYER_LEFT`, `PARTICIPANT_LEFT`, `NO_PARTICIPANTS`, `SPLIT_INVALID`) y se reintenta en cada ejecución; cuando deja de fallar recupera lo atrasado. Los administradores reciben un aviso (CA13). *Confirmado por el mantenedor (2026-12-18).*
- CA11: el trabajo actúa como **sistema**: la actividad de cada ocurrencia lleva `actorKind: "system"`, sin miembro. El gasto figura como registrado por quien creó la serie (`createdByMemberId`), que puede editarlo y borrarlo como propio. *Confirmado por el mantenedor (2026-12-18).*
- CA12: además de editarla (RF-GAS-52), una serie se puede sustituir con «Terminar y crear otra igual» (decisión D9, 2026-12-11), que permite mover la próxima fecha, desde la lista de series y desde el detalle de cualquiera de sus gastos mientras esté viva. Abre el formulario de alta precargado con la serie: descripción, importe, categoría, pagador, reparto, notas, etiquetas y regla, y como **primera fecha** la próxima pendiente (`nextRunDate`), que es la primera que la serie NO ha creado. Quien ya no es miembro no se precarga: el pagador pasa a quien abre el formulario y los participantes que salieron se quitan del reparto, con un aviso. Al guardar, `recurring.recreate` termina la serie (CA8) y crea la nueva en **una sola transacción**; si se cancela, no cambia nada. La nueva no crea gasto al nacer: su primera ocurrencia es la primera fecha y la crea el trabajo (si ya ha pasado, en su siguiente pasada, con las atrasadas, CA4). Si la nueva conserva la periodicidad y su primera fecha es una que la antigua tenía programada, conserva también su día de anclaje (anexo A.7): una serie del 31 sustituida desde su fecha de febrero (28 o 29) sigue creando el 31 de marzo, el 30 de abril…, no pasa a ser del 28. La primera fecha no puede ser anterior a la próxima pendiente de la antigua (duplicaría ocurrencias) ni pasar de un año desde esa fecha o desde hoy, la posterior (422 `INVALID_START_DATE`; el año, *confirmado por el mantenedor el 2026-12-18*). La transacción bloquea la serie antes de leer su próxima fecha: si el trabajo crea a la vez la ocurrencia pendiente, la crea una serie o la otra, nunca las dos. Una serie que aún crea killbill tampoco (409 `SERIES_AWAITS_IMPORT`, RF-GAS-59 CA6). Una serie terminada no se sustituye (409 `SERIES_ENDED`, también el segundo envío de una doble pulsación). Exige `expenses.recurring.manage` y `expenses.expense.create`. Sin lista de participantes, la nueva es «todos» (CA6) con la estrategia predeterminada del hogar; no admite `ITEMIZED`. Conserva la fecha de fin si aún cabe alguna ocurrencia y, desde una serie en pausa, propone la primera fecha de hoy en adelante. Solo en la web, como el resto de la gestión de series (§6). (NUEVO, 2026-12-11)
- CA13: cuando una serie queda marcada (CA10), los miembros `OWNER` y `ADMIN` con cuenta reciben el aviso «Gasto recurrente sin crear» (`expenses.recurring.failed`, §8.4), solo dentro de fogarr: ni push ni correo. Llega **una vez por fallo**: los reintentos del trabajo, cada hora, no lo repiten mientras la serie siga marcada con el mismo motivo. Hay un aviso nuevo si cambia el motivo o si la serie vuelve a fallar después de haber creado una ocurrencia. La marca y el aviso se guardan en la misma transacción. Prueba: con una serie cuyo pagador ha salido del hogar, tres ejecuciones seguidas dejan un solo aviso por administrador y ninguno a los demás miembros. Las series que ya estaban marcadas cuando se instala la versión que trae este aviso también avisan, **una vez**. (NUEVO, 2026-12-20, adelantado de v1)

**RF-GAS-52 · Gestión de series · v1 · NUEVO**
Pantalla de series con próxima fecha, pausa y reanudación, fecha de fin, cada N periodos y edición del contenido para las ocurrencias futuras. Existe en el servidor y en la web (revisión 52; `docs/cambios/2026-12-24-gastos-comodidad.md`). Exige `expenses.recurring.manage`.
- CA1: una serie pausada no genera ocurrencias ni las recupera al reanudar: sigue en su primera fecha programada de hoy en adelante. Si al pausarla ya había gastos sin crear, tampoco se crearán, y la confirmación lo dice. Pausar o reanudar dos veces no falla ni deja rastro doble. En una serie que aún crea killbill (RF-GAS-59 CA6), la pausa no para a killbill y la confirmación lo dice.
- CA2: las próximas ocurrencias de las series activas aparecen en el calendario del hogar, de hoy en adelante y con su importe. Las que aún crea killbill (RF-GAS-59 CA6) salen como «… (lo crea killbill)» y sin importe, que puede no ser el de allí.
- CA3: editar cambia solo lo que la serie aún no ha creado, también lo atrasado que no pudo crear (RF-GAS-51 CA10); los gastos ya creados y sus asientos no cambian. La próxima fecha no se mueve; si cambia cada cuánto se repite, la regla nueva se cuenta desde ella y conserva el día del mes (una del 31 sigue siendo del 31, también al pasar de meses a años); al pasar a semanas ese día se pierde. El primer gasto de la serie sigue siendo el primero para RF-GAS-08 CA5. (NUEVO, 2026-12-24)
- CA4: la fecha de fin es la última en la que puede haber gasto y no puede ser anterior a la próxima (422 `INVALID_END_DATE`). Pasada, la serie termina sola; una pausada cuya fecha de fin ya pasó no se reanuda hasta cambiarla (409 `SERIES_PAST_END`). (NUEVO, 2026-12-24)
- CA5: si la serie cambió desde que se abrió (otra persona, o el trabajo que crea sus gastos), guardar responde 409 `SERIES_CONFLICT` y el formulario conserva lo tecleado. (NUEVO, 2026-12-24)

### 3.8 Importación, exportación, analítica y panel

**RF-GAS-53 · Importación de CSV bancario · MVP**
El CSV se analiza en el navegador con un analizador propio del dominio compartido (`domain/bank-csv.ts`, sin `papaparse`: la entrada no es fiable y los límites son del proyecto); el servidor recibe solo filas normalizadas (kb05 RN-39 a RN-48). Mapeo de columnas (fecha, importe, concepto), formato de fecha `DMY|YMD|MDY`, separador decimal, signo que marca gasto; autodetección por cabeceras; el mapeo se recuerda en el dispositivo. Vista previa con casillas para excluir filas.
- CA1: validación todo o nada: máximo 2000 filas; fecha `YYYY-MM-DD` **real** (31/02 se rechaza; killbill lo aceptaba); importe entero > 0; concepto no vacío; categoría del conjunto efectivo.
- CA2: reimportar el mismo fichero crea 0 gastos (`{ created: 0, skipped: n, reincluded: 0 }`). Cuentan como ya importadas las huellas de los gastos del hogar y las de `expenses_import_tombstone`: las lápidas `MOVED` (gastos que se importaron aquí y después se pasaron a un hogar compartido, RF-GAS-08 CA7) y las `DELETED` (gastos importados y después borrados, RF-GAS-05 CA6). Antes de importar, la vista previa pregunta al servidor (`imports.preview`, con las mismas huellas que la importación) y marca cada fila como nueva, «Ya importado» o «Borrado antes». Las filas «Ya importado» salen desmarcadas y sin casilla activa, y no cuentan en «N de M a importar» ni las incluye «Marcar todas»: el servidor las saltaría igualmente (2026-12-20). Las filas «Borrado antes» salen desmarcadas y «Marcar todas» no las incluye: solo se importan si se marcan una a una, y entonces viajan con `includeDeleted`. Con esa marca, el gasto vuelve con la MISMA huella y su lápida desaparece en la misma transacción, así que reimportar otra vez no lo duplica y borrarlo de nuevo vuelve a dejar la lápida. `includeDeleted` no vale para una lápida `MOVED` ni para una huella que ya lleva un gasto del hogar. Limitación conocida: la huella de las filas idénticas de un mismo fichero lleva `|n` según su orden entre las filas ENVIADAS (CA3), así que desmarcar una de ellas puede cambiar la huella de las siguientes; el resultado nunca duplica, pero la vista previa puede no coincidir con lo que se salta. (Ampliado el 2026-12-11)
- CA3: dos movimientos idénticos el mismo día dentro de un mismo fichero se importan los dos (NUEVO; killbill los colapsaba, kb01 CL-14).
- CA4: reimportar en fogarr un extracto ya importado en killbill no duplica (la huella es compatible, §4.2). La huella se calcula con el concepto **tal como llega, solo recortado y en minúsculas, sin colapsar los espacios internos** (como killbill); el concepto que se guarda sí los colapsa. Queda una incompatibilidad conocida y aceptada: un concepto con caracteres de control o de más de 200 caracteres no da la misma huella que en killbill (fogarr lo limpia antes, CA7), y ese movimiento se duplicaría. **Segunda incompatibilidad conocida y aceptada (sufijo `|n`)**: las filas idénticas de un mismo fichero (misma fecha, importe y concepto recortado y en minúsculas) llevan en fogarr `|n` en la huella a partir de la segunda (CA3, §4.2), y killbill las colapsaba en una (kb01 CL-14); al reimportar en fogarr un extracto ya importado en killbill, la primera de cada grupo se salta y la segunda y siguientes se crean (killbill solo había guardado una). Se acepta porque es lo que hace correcto CA3 (dos cafés iguales el mismo día son dos gastos) y porque no hay forma de saber, desde la huella de killbill, cuántas filas colapsó. Para que no pase inadvertido, la vista previa de la web marca cada fila idéntica a otra del mismo fichero («Idéntica a otra fila del fichero») y dice cuántas hay, con la explicación; no las desmarca: decide quien importa. Las detecta una función pura del dominio (`repeatedBankRowLines`, `domain/bank-csv.ts`) con la misma clave que la huella. (Corregido el 2026-12-10: antes la huella colapsaba los espacios y un concepto con espacios dobles se duplicaba. Sufijo `|n` y aviso, 2026-12-11, decisión D11.)
- CA5: el destino es el hogar actual (NUEVO: killbill solo importaba a personal). En el hogar personal el comportamiento es el de killbill; en un hogar compartido, pagador = quien importa y reparto predeterminado.
- CA6: se puede fijar la categoría por fila en la vista previa (NUEVO; la API de killbill lo admitía, su interfaz no).
- CA7: el fichero es entrada no fiable. Límites en el cliente: 2 MiB, 10 000 filas, 50 columnas y 2000 caracteres por celda; se rechaza antes de analizarlo si los pasa o si contiene bytes nulos. Codificaciones: UTF-8 con o sin BOM, UTF-16 con BOM y, si no es UTF-8 válido, Windows-1252. Separadores `;`, `,` y tabulador; comillas y saltos de línea dentro de un campo según RFC 4180; decimales con coma o con punto, con o sin separador de miles; los importes se convierten a céntimos enteros sin pasar por coma flotante. Una fila que no se entiende (fecha, importe, sin concepto, ingreso) NO aborta la lectura: la vista previa la enseña con su motivo y sin casilla. El concepto se limpia de caracteres de control (pasan a espacio) y se recorta a 200 caracteres; los espacios internos se conservan hasta el servidor por la huella (CA4). (NUEVO)
- CA8: el servidor vuelve a validarlo todo: una fecha a más de un día en el futuro se rechaza igual que en RF-GAS-02; 422 `IMPORT_ROW_INVALID` lleva `data.row` (índice de la fila) y `data.reason`, nunca el contenido. Hay un límite de 20 importaciones por usuario cada 10 minutos (429 con `Retry-After`). La importación deja UNA entrada en la actividad (`expenses.import.completed`, con el número de gastos creados, sin conceptos ni importes) y ninguna si no crea nada; los gastos importados no emiten `expenses.expense.created`. Nada del contenido llega a los registros. (NUEVO; valores confirmados el 2026-12-18)

**RF-GAS-54 · Exportación CSV · MVP**
Descarga de los gastos del hogar con filtro de fechas (kb05 RN-50 a RN-53).
- CA1: columnas `fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas` (paridad) más `etiquetas` y una columna `parte_<miembro>` por participante (NUEVO). Al final, siempre, `comercio`, `direccion_comercio`, `nif_comercio`, `numero_ticket` y `hora_compra`, vacías si no se saben (NUEVO, 2026-12-31).
- CA2: la fecha es la fecha civil del gasto (killbill la sacaba en UTC y podía diferir un día).
- CA3: toda celda que empiece por `=`, `+`, `-`, `@`, tabulador o retorno lleva `'` delante; comillas según RFC 4180.
- CA4: opciones: incluir liquidaciones, BOM para Excel (NUEVO). Funciona también en el hogar personal (NUEVO) y en hogares archivados.
- CA5: formato: UTF-8, separador `,`, decimales con punto y dos cifras, fin de línea CRLF, de la fecha más reciente a la más antigua. Van entre comillas las celdas con coma, punto y coma, comillas, tabulador o salto de línea. `mi_parte` es la de quien exporta (`0.00` si no participa). Hay una columna `parte_<nombre>` por cada miembro con parte en algún gasto exportado, en el orden canónico de miembros; vacía donde no participa. Con liquidaciones, se añaden al final las `CONFIRMED` del rango (categoría «Liquidación», `pagado_por` el deudor) y una columna `tipo` (`gasto` o `liquidacion`) detrás de las partes. (NUEVO)
- CA6: la respuesta es una descarga (`Content-Disposition: attachment; filename="fogarr-gastos-<hoy>.csv"`, sin datos del usuario en el nombre; `Cache-Control: no-store`; `X-Content-Type-Options: nosniff`) y está acotada: con más de 50 000 gastos en el rango responde 422 `EXPORT_TOO_LARGE` y hay que estrechar las fechas. Exige `expenses.export.run` también con el hogar archivado. (NUEVO; valores confirmados el 2026-12-18)

**RF-GAS-55 · Analítica · MVP (paridad) / v1 (CA2)**
Página de solo lectura con agregación en servidor (kb05 RN-54): gasto mensual de los últimos 6 meses (total y mi parte), desglose por categoría, evolución de mi saldo, tarjetas (total del mes, media mensual, categoría principal, número de gastos), top 5 gastos y top 15 productos de tickets de los últimos 3 meses (agrupados por descripción normalizada: total, unidades, precio medio).
- CA1: «mi parte» de un gasto sin parte mía es 0 (killbill asumía partes iguales, kb05 §8.3).
- CA2: selector de rango (3, 6 o 12 meses, o desde un mes hasta otro, 24 como mucho) y vista por miembro, los dos en la dirección de la página; disponible también en el hogar personal, sin elegir miembro (NUEVO). El top de productos no sigue el rango.
- CA3: la evolución del saldo se calcula acumulando entradas del libro por fecha, no recalculando todo en cada punto.
- CA4: definiciones. «Gasto del mes» es la suma del importe TOTAL de los gastos cuya fecha civil cae en el mes (la misma que el resumen del listado y lo gastado de los presupuestos); el mes en curso es el de «hoy» en la zona del hogar. El desglose por categoría y el top 5 abarcan el rango entero; las tarjetas «total del mes», «categoría principal» y «número de gastos», el último mes del rango; la media mensual divide el total del rango entre sus meses. El top de productos abarca el mes en curso y los dos anteriores y no cuenta las líneas de descuento. La API admite ya `from`, `to` (meses, 24 como mucho) y `memberId`; la web enseña de partida los últimos 6 meses y la parte de quien mira. (NUEVO)
- CA5: en la web cada gráfico es un SVG sin estilos en línea, con texto alternativo y una tabla con las mismas cifras. (NUEVO)

**RF-GAS-56 · Widgets del panel del hogar · MVP**
Gastos aporta al panel: «Tu saldo» (con lista de saldos si hay más de dos miembros), «Pagos por confirmar» (con botones confirmar y rechazar), «Resumen del mes» (total, categoría principal, variación respecto al mes anterior) y «Recientes» (los 10 últimos gastos, en la web y en la aplicación; las liquidaciones pendientes no entran, porque ya están en «Pagos por confirmar») (CAMBIO, 2026-12-11).
- CA1: «Recientes» es una cronología simple; se descartan los dos criterios de corte «desde la última liquidación» de killbill (kb02 R-27).
- CA5: «Tu saldo» enseña el saldo REAL de quien mira (el del libro) con lo pendiente de confirmar al lado, como RF-GAS-35 CA4: con una deuda de 40 € y un pago declarado de 40 € sin confirmar, «Debes 40,00 € · 40,00 € pendientes de confirmación». No mezcla ese saldo con el plan (RF-GAS-36), que sale de los saldos proyectados: el plan se ve en la pantalla de saldos. Con más de dos miembros en los saldos (ex miembros con saldo incluidos), añade el saldo de cada uno con su pendiente. La frase sale de una función pura del paquete del módulo (`domain/balance-summary.ts`), la misma en el widget de la web, en el de la aplicación y en el inicio de Gastos de la aplicación. (NUEVO, 2026-12-11)
- CA2: en el hogar personal no se muestran saldo ni pagos.
- CA4: «Resumen del mes» sale de la ruta de la analítica (`analytics.summary`) y exige `expenses.analytics.read`: coincide siempre con ella. La variación es el tanto por ciento entero respecto al total del mes anterior; sin gastos el mes anterior, se dice que no hay con qué comparar. (NUEVO)
- CA3: los cuatro widgets existen en el panel de la web y en el de la aplicación. Se declaran en `descriptor.dashboard` y cada cliente aporta su componente; los datos salen de rutas normales del contrato mediante *hooks* compartidos, igual en los dos clientes (la web no tiene ninguna vía de lectura distinta de la API). No hay widgets de pantalla de inicio del sistema operativo en v1. (NUEVO)

### 3.9 Integración y plataforma

**RF-GAS-57 · Proveedor de costes («gasto asociado») · v1 · NUEVO**
Gastos implementa el puerto `CostProvider` del núcleo según el contrato de §8.1. Es v1 y no MVP: killbill no lo tiene y el servicio de costes del núcleo (RF-NUC-125 a 129) se construye en la fase 6a, antes que los módulos que originan costes (`00-vision-y-alcance.md` §8). En el MVP se dejan ya las columnas `origin*` de `expenses_expense`, para no migrar después.
- CA1: un coste registrado en Vehículos con Gastos activo crea un gasto con procedencia visible y enlace «Ajustar reparto».
- CA2: editar importe, fecha o pagador del gasto actualiza el coste de origen; borrarlo lo deja `DETACHED`.
- CA3: con Gastos desactivado, los demás módulos siguen totalizando costes.
- CA4: al gasto solo se enlazan la factura o el ticket del origen (`costReceiptRoles`), nunca sus demás adjuntos.
- CA5: un cambio de importe, fecha o pagador que el gasto no admite se impide y no guarda nada, tampoco en el módulo de origen (RF-NUC-128).

**RF-GAS-58 · Herramientas MCP · v1 (fase 6a; antes: MVP el núcleo de paridad y v1 el resto; `0008`, punto 3, y `0014`)**
Catálogo de §5.6. Las herramientas llaman a los servicios del módulo, exigen `householdId` explícito y usan importes en céntimos enteros (RF-NUC-144).
- CA1: un agente puede crear un gasto con líneas de ticket asignadas y la imagen adjunta (en killbill no podía, kb03 §5.6).
- CA2: crear una liquidación devuelve su `id`, de modo que se puede encadenar la confirmación.
- CA3: una prueba de integración ejecuta cada herramienta de extremo a extremo (en killbill solo se comprobaba el registro).
- CA4: el alta y la edición aceptan los datos de la compra (RF-GAS-01 CA8), sin foto ni lectura: el agente puede haber leído él el ticket. Su descripción pide no inventar lo que no se lee y no enviar números de tarjeta. (NUEVO, 2026-12-31)

**RF-GAS-59 · Migración desde killbill · MVP**
`fogarr import-killbill` migra los datos de gastos según el anexo C.
- CA1: para cada espacio, el saldo de cada miembro en fogarr coincide al céntimo con el de killbill y la suma es cero; si no, la importación se revierte.
- CA2: relanzar la importación no duplica nada ni pisa lo que se haya cambiado en fogarr de la contraseña (anexo C, apartado 7), los miembros y sus papeles, el perfil, el hogar, las categorías, las etiquetas, las listas y las series recurrentes, ni devuelve lo borrado, tampoco cuentas y hogares, ni un gasto personal ya pasado a compartido (anexo C, tabla de 8.3). Los demás gastos, las liquidaciones y los presupuestos siguen llegando de killbill. El gasto de una serie que hubieran creado los dos (antes de CA6) queda una sola vez.
- CA3: `--dry-run` informa de partes negativas, gastos cuyas partes no suman el importe, categorías personales en gastos compartidos, etiquetas duplicadas, liquidaciones de 0 € y tickets sin fichero, sin escribir.
- CA4: un gasto migrado se puede editar y su primer recálculo no mueve saldos que nadie ha tocado: solo queda `ITEMIZED` si el reparto por líneas reproduce sus partes de killbill (si no, `CUSTOM` con aviso en el informe), y los identificadores migrados que un cliente puede enviar caben en los del contrato (anexo C, 3.1 y 4.5).
- CA5: la foto de cada ticket de killbill se copia a un adjunto del núcleo con rol `receipt`, normalizada como cualquier subida. Las instancias de una serie que comparten foto comparten adjunto. Relanzar no duplica adjuntos ni enlaces y completa los ficheros que falten. Cada gasto con ticket queda enlazado o figura como ausente en el informe (V-6; anexo C, apartado 6).
- CA6: hasta el cambio definitivo, los gastos de las series importadas los crea **solo killbill**, en hogares compartidos y personales, y llegan con cada importación: fogarr no crea ninguno, aunque la serie se edite aquí. La serie lleva `awaitsImport`, que no es un estado; la web dice «La crea killbill hasta el cambio definitivo» y no llama «próxima» a una fecha pasada. `fogarr import-killbill --finalize` importa por última vez y, solo si todo va bien, activa las series y sella: lo que tocara desde entonces lo crea el trabajo con su fecha, una vez y sin huecos. Las que killbill ya no creaba quedan en pausa. Las series creadas en fogarr no esperan nunca. (NUEVO, 2026-12-24)

**RF-GAS-60 · Notificaciones · MVP (pagos y serie sin crear, dentro de fogarr) / v1 (el resto) · NUEVO**
Mediante el servicio del núcleo: gasto nuevo que afecta a otra persona, pago declarado (al receptor), pago confirmado o rechazado (al deudor), liquidaciones propuestas al cerrar el hogar, umbrales de presupuesto, serie que no pudo materializarse (RF-GAS-51 CA10 y CA13), proveedor de OCR degradado.
Los tres avisos de pagos (declarado, confirmado y rechazado), dentro de fogarr, se adelantaron al MVP con las liquidaciones (`docs/cambios/2026-12-10-gastos-liquidaciones.md`; confirmado el 2026-12-18). El de la serie que no pudo materializarse entra también en el MVP, dentro de fogarr y para `OWNER` y `ADMIN` (decisión del 2026-12-20). Los dos de la lectura en segundo plano (`expenses.receiptScan.*`, §6.6) llegaron con la aplicación. Los demás tipos y canales existen desde la revisión 52.
- CA1: los miembros sin cuenta no reciben nada. En v1, cada usuario puede silenciar cada tipo (RF-NUC-94).
- CA2 (v1): cada tipo llega por los canales del núcleo: dentro de fogarr (web y aplicación), push nativo a los dispositivos emparejados del destinatario y correo según preferencias. La web no tiene push de navegador. El texto del aviso push de cada tipo está en §8.4; con el contenido genérico por defecto no viajan nombres ni importes.
- CA3: tocar el aviso abre la ruta de destino, la misma en web y en aplicación.
- CA4: una serie que no puede crear su ocurrencia avisa una sola vez por fallo a `OWNER` y `ADMIN` (RF-GAS-51 CA13). (NUEVO, 2026-12-20)
- CA5: quien apunta un gasto avisa a quien lo paga o tiene parte en él, propia o como tutor, salvo a sí mismo: `expenses.expense.created`. Vale para la web, MCP, el coste de otro módulo y pasar a compartido; no para una importación, una edición ni un borrado; las ocurrencias de una serie, CA6. Repetir el alta no lo repite, y borrar el gasto cancela el push, el correo y el Telegram que no hayan salido. Tiene fila propia en las preferencias (RF-NUC-94). (NUEVO, 2026-12-31)
- CA6: cada gasto que crea una serie avisa a quien lo paga o tiene parte en él, también a quien creó la serie: ese día no lo ha apuntado nadie. Dice el total y la parte de quien lo recibe, sumado lo que asume como tutor; si es todo suyo, solo el total. Es el mismo tipo y la misma fila de preferencias que CA5, con su texto (§8.4). Sale de fogarr desde las 09:00 del hogar, aunque el gasto se cree de madrugada; en la bandeja está desde el principio. Si una pasada crea varias ocurrencias atrasadas de una serie, solo avisa la última. (NUEVO, 2027-01-01)

**RF-GAS-61 · Exportación y borrado del hogar · v1**
Implementa `providers.export`: un JSON con todas las entidades del módulo (importes en céntimos) y referencias a adjuntos. No salen las respuestas del lector de tickets, las huellas de importación ni los hashes internos. El borrado del hogar (RF-NUC-28) está por construir.

**RF-GAS-62 · Búsqueda global · v1**
Implementa `providers.search` sobre descripción de gastos, comercio, dirección, número de ticket y nombres de líneas de ticket. El resultado es el gasto, una vez, con su categoría de subtítulo y sin importes; «ver más» abre la lista con el mismo texto y las mismas coincidencias (RF-GAS-07).

**RF-GAS-75 · Captura sin conexión en la aplicación · v1 · NUEVO**
Figuraba como futuro; la arquitectura de clientes lo convierte en requisito (`05-clientes-y-api.md` §6: Gastos es de nivel `queue`). Solo en la aplicación: se puede apuntar un gasto rápido, con la foto de su ticket, sin cobertura. La foto va siempre unida a un gasto: no se encola un ticket suelto. Detalle en §6.6.
- CA1: sin conexión, un gasto rápido se guarda en la cola de escrituras, aparece en la cronología como «Pendiente de enviar» y se envía solo al recuperar la conexión. Aunque el envío se reintente, se crea un único gasto (`id` de cliente e `Idempotency-Key`).
- CA2: sin conexión, la foto de un ticket (en el alta o desde el detalle de un gasto) queda en la cola unida a su gasto como «Ticket pendiente», con su foto local a la vista. Al recuperar la conexión llega DESPUÉS del gasto, una sola vez, y se vincula a él (`expenses.setReceipt`, §5.2). Al recuperar la conexión, si la instancia tiene OCR, el servidor lee la foto en segundo plano y avisa a quien la hizo con «Ticket listo para revisar»; tocar el aviso abre la revisión del gasto con esa lectura (§6.6, pasos 2 a 5). Sin OCR, la foto queda como ticket del gasto, sin lectura.
- CA3: si el servidor rechaza una operación encolada (categoría borrada, hogar que ya no admite escrituras, miembro que ya no pertenece), pasa a la pantalla «Pendientes» con «Reintentar» y «Descartar». Nada se pierde ni se descarta en silencio. «Editar», que reabre el formulario con los datos, queda para una entrega v1 posterior (decisión del 2026-12-20): hoy no existe.
- CA4: el gasto conserva la fecha civil elegida al crearlo, no la del envío.
- CA5: editar y borrar gastos, declarar, confirmar, rechazar o cancelar liquidaciones y gestionar presupuestos, categorías y etiquetas exigen conexión.
- CA6: la web no encola: sin conexión conserva el formulario y permite reintentar (RF-GAS-21 CA2).
- CA7: una lectura que esperaba cuando se desactivó el módulo se reanuda al reactivarlo, con las reglas y los avisos de CA2. Si entretanto se borró la foto, se cierra sin leer. (NUEVO, 2026-12-22)

**Futuro (sin detalle en esta pasada)**
- RF-GAS-70 Multimoneda con tipo de cambio por gasto.
- RF-GAS-71 Varios pagadores en un mismo gasto.
- RF-GAS-72 Asignación de una línea por unidades o por porcentaje (hoy: a partes iguales entre sus asignados).
- RF-GAS-73 OCR de facturas en PDF y de varias fotos para un ticket largo.
- RF-GAS-74 Reglas de autocategorización por concepto en la importación; importación de ingresos.
- La captura sin conexión (RF-GAS-75) ya no es futuro (véase arriba). Sigue siéndolo ampliar la cola a ediciones y borrados y vaciarla con la aplicación cerrada.
- RF-GAS-76 Presupuestos por miembro y periodos distintos del mes.
- RF-GAS-77 OCR asíncrono (trabajo en segundo plano en el servidor con aviso push al terminar).
- RF-GAS-78 Deshacer una importación completa.

---

## 4. Modelo de datos

Migraciones SQL en `apps/server/migrations/expenses/`. Convenciones de `02-arquitectura-modular.md` §5: toda tabla lleva `id` (cuid; `expenses_expense` y `expenses_receipt_scan` aceptan además un `id` generado por el cliente, porque sus altas son `offline: true`, §5), `householdId` NOT NULL con `onDelete: Cascade` e índice que empieza por `householdId`, `createdAt`, `updatedAt` (no se repiten abajo). Importes `Int` en céntimos. Fechas civiles `@db.Date`; instantes `@db.Timestamptz(3)`. Única excepción a `householdId NOT NULL`: las categorías de sistema. Las migraciones siguen `04-convenciones.md` (apartado 5) y `docs/decisiones/0005-capa-de-datos-kysely.md`. Los tipos de columna y los listados de este apartado conservan la notación de Prisma con la que se redactó la especificación (`String?`, `@db.Date`, `model … { }`, `onDelete`): se leen como descripción de las tablas, no como ficheros que existan. Donde dice «SQL manual» es SQL que va en la migración, junto a su tabla. Las claves ajenas entre tablas de hogar son compuestas, `(householdId, <id>)` → `(householdId, id)`. Excepción: `expenses_expense.categoryId` es una clave simple, porque las categorías de sistema no tienen hogar.

### 4.1 Enumerados

| Enumerado (tipo de PostgreSQL) | Valores |
|---|---|
| `ExpenseSplitStrategy` (`expenses_split_strategy`) | `EQUAL`, `CUSTOM`, `EXCLUSIVE`, `ITEMIZED`, `PERCENT`, `SHARES` |
| `ExpenseSettlementStatus` (`expenses_settlement_status`) | `PENDING`, `CONFIRMED`, `REJECTED`, `CANCELLED`, `VOIDED` |
| `ExpenseSettlementMethod` (`expenses_settlement_method`) | `CASH`, `BIZUM`, `TRANSFER`, `OTHER` |
| `ExpenseLedgerKind` (`expenses_ledger_kind`) | `EXPENSE`, `SETTLEMENT`, `SETTLEMENT_VOID` |
| `ExpenseRecurringUnit` (`expenses_recurring_unit`) | `WEEK`, `MONTH`, `YEAR` |
| `ExpenseRecurringStatus` (`expenses_recurring_status`) | `ACTIVE`, `PAUSED`, `ENDED` |
| `ExpenseReceiptScanStatus` (`expenses_receipt_scan_status`) | `SUCCEEDED`, `PARTIAL`, `EMPTY`, `FAILED` |

Los cuatro primeros valores de `ExpenseSplitStrategy` y los tres primeros de estado y método conservan el nombre de killbill.

### 4.2 Tablas

**`expenses_expense`** (modelo `Expense`)

| Campo | Tipo | Restricciones y notas |
|---|---|---|
| `description` | String | 1–200 |
| `amountCents` | Int | `CHECK (amountCents > 0)` |
| `currency` | String | Copia de `Household.currency` al crear |
| `date` | Date | Fecha civil del gasto |
| `categoryId` | String | FK `expenses_category`, `Restrict` (el borrado de categoría reasigna antes) |
| `paidByMemberId` | String | FK `core_member`, `Restrict` |
| `createdByMemberId` | String? | FK `core_member`, `SetNull` |
| `splitStrategy` | `ExpenseSplitStrategy` | NOT NULL |
| `notes` | String? | ≤ 2000 |
| `seriesId` | String? | FK `expenses_recurring_series`, `SetNull` |
| `occurrenceDate` | Date? | Fecha programada si es ocurrencia de una serie |
| `importFingerprint` | String? | sha256 de fila importada |
| `clientInputHash` | String? | sha256 (hex) de la entrada de un alta con `id` de cliente (sin `id` ni hogar, claves ordenadas); nulo en el resto y en los anteriores al 2026-12-11. No sale en la API (RF-GAS-01 CA6) |
| `originModule`, `originType`, `originId` | String? | `EntityRef` de procedencia (costes); los tres o ninguno |
| `merchantName`, `merchantAddress`, `merchantTaxId`, `receiptNumber`, `purchaseTime` | String? | Datos de la compra (RF-GAS-01 CA8), con CHECK de longitud y de `HH:MM` |
| `purchaseSearch` | String? | Derivada de comercio, dirección y número, para buscar. No sale en la API |

Índices: `(householdId, date DESC, id DESC)`, `(householdId, categoryId, date)`, `(householdId, paidByMemberId)`, `(householdId, seriesId)`, `(householdId, originModule, originType, originId)`. Únicos: `(householdId, importFingerprint)`, `(householdId, seriesId, occurrenceDate)`.
Huella de importación: `sha256("<ámbito>|<dateISO>|<amountCents>|<descripción recortada y en minúsculas>")`, añadiendo `|<n>` solo para la segunda y siguientes filas idénticas de un mismo lote (n ≥ 1). `<ámbito>` es el `userId` en hogares `PERSONAL` (compatible con killbill) y el `householdId` en el resto.

**`expenses_import_tombstone`** (modelo `ExpenseImportTombstone`) — NUEVO: `importFingerprint`, `movedExpenseId` (sin FK: el gasto ya está en otro hogar), `reason` (`MOVED` | `DELETED`, por defecto `MOVED`). Único `(householdId, importFingerprint)`. Con `MOVED`, guarda en el hogar `PERSONAL` la huella de un gasto importado que se pasó a un hogar compartido (RF-GAS-08 CA7), para que reimportar el extracto no lo duplique; la migración la rellena para los gastos de killbill importados y después compartidos (`07-migracion-desde-killbill.md` §4.5). Con `DELETED` (y `movedExpenseId` `NULL`), guarda la huella de un gasto importado y borrado en ese hogar (RF-GAS-05 CA6); la importación la quita si la fila llega con `includeDeleted` (RF-GAS-53 CA2).

**`expenses_split`** (modelo `ExpenseSplit`) — una fila por participante

| Campo | Tipo | Notas |
|---|---|---|
| `expenseId` | String | FK, `Cascade` |
| `memberId` | String | FK `core_member`, `Restrict` (en killbill era `Cascade`, kb01 R-02) |
| `amountCents` | Int | `CHECK (amountCents >= 0)` |
| `inputValue` | Int? | Valor introducido: puntos básicos (`PERCENT`), peso (`SHARES`) o céntimos tecleados (`CUSTOM`, base de su reescalado; nulo en los guardados antes de la revisión 24); nulo en el resto |

Único `(expenseId, memberId)`. Índice `(householdId, memberId)`.

**`expenses_receipt_line_item`** (modelo `ReceiptLineItem`)

| Campo | Tipo | Notas |
|---|---|---|
| `expenseId` | String | FK, `Cascade` |
| `position` | Int | Orden en el ticket |
| `description` | String | ≤ 200 |
| `quantity` | Decimal(10,3) | Por defecto 1; admite fracciones (productos al peso). No interviene en cálculos de dinero |
| `unitPriceCents` | Int | Con signo |
| `totalCents` | Int | Con signo (descuentos). No se impone `total = cantidad × precio` |

Índice `(householdId, expenseId, position)`. Al editar, las líneas se reemplazan enteras (kb03 RN-62).

**`expenses_receipt_line_assignee`** (modelo `ReceiptLineAssignee`) — NUEVO: `lineItemId` (FK, `Cascade`), `memberId` (FK `core_member`, `Restrict`). Único `(lineItemId, memberId)`. Sin filas = línea común.

**`expenses_receipt_scan`** (modelo `ReceiptScan`) — NUEVO

| Campo | Tipo | Notas |
|---|---|---|
| `attachmentId` | String | Identificador de adjunto del núcleo (sin FK entre propietarios; se valida con el servicio) |
| `expenseId` | String? | FK, `SetNull`; se rellena al guardar el gasto |
| `status` | `ExpenseReceiptScanStatus` | |
| `failureCode` | String? | `PROVIDER_ERROR`, `TIMEOUT`, `INVALID_RESPONSE` |
| `provider`, `model` | String? | Los que produjeron el resultado |
| `attempts` | Json | `[{ provider, model, ok, errorCode, durationMs }]` |
| `durationMs` | Int | |
| `result` | Json? | Resultado validado, en céntimos |
| `rawResponse` | String? | Texto original; pasados 30 días se anula en la siguiente lectura del hogar (RF-GAS-30 CA1b) |
| `createdByMemberId` | String? | `SetNull` |

**`expenses_receipt_scan_request`** — petición de lectura en segundo plano (§6.6; migración `0008`)

| Campo | Tipo | Notas |
|---|---|---|
| `expenseId` | String | FK compuesta, `Cascade` |
| `attachmentId` | String | La foto que se pidió leer; único con `(householdId, expenseId, attachmentId)` |
| `requestedByMemberId` | String? | Quien hizo la foto (recibe el aviso y la revisión); `SetNull` |
| `status` | String | `PENDING`, `READING`, `DONE`, `SKIPPED` |
| `skipReason` | String? | Obligatorio con `SKIPPED` (`TICKET_CHANGED`, `RATE_LIMITED`, `OCR_NOT_CONFIGURED`, …) |
| `scanId` | String? | La lectura guardada; FK compuesta, `SetNull` |
| `attempts` | Int | Reclamaciones del trabajo |
| `claimedAt`, `reviewedAt` | Timestamptz? | Reclamación del trabajo (se recupera a los 2 min) y cierre de la revisión (guardar o «Descartar») |

**`expenses_category`** (modelo `ExpenseCategory`)

| Campo | Tipo | Notas |
|---|---|---|
| `householdId` | String? | Nulo solo si `isSystem` |
| `isSystem` | Boolean | `CHECK ((householdId IS NULL) = isSystem)` |
| `key` | String | Inmutable |
| `name` | String? | Nulo en las de sistema (se traducen); 1–40 en personalizadas |
| `emoji` | String | Un grafema |
| `icon` | String | Nombre lucide del registro cerrado |
| `hex` | String | `#rrggbb` de la paleta cerrada |
| `sortOrder` | Int | Sistema: 100, 200…; personalizadas: máximo del hogar + 1 |

Índices únicos parciales (SQL manual): `(key) WHERE householdId IS NULL` y `(householdId, key) WHERE householdId IS NOT NULL`. Se descartan `color`, `bgColor` y `labelEn`.

**`expenses_tag`** (modelo `ExpenseTag`): `name` (1–40), `nameNormalized`, `color` (por defecto `#8b5cf6`). Único `(householdId, nameNormalized)`.
**`expenses_expense_tag`** (modelo `ExpenseTagLink`): `expenseId`, `tagId` (ambas `Cascade`). Único `(expenseId, tagId)`.

**`expenses_budget`** (modelo `ExpenseBudget`)

| Campo | Tipo | Notas |
|---|---|---|
| `categoryId` | String | FK, `Restrict` |
| `amountCents` | Int | `CHECK (amountCents > 0)` |
| `validFrom` | Date | Día 1 del primer mes de vigencia |
| `validTo` | Date? | Día 1 del primer mes sin vigencia (intervalo semiabierto); nulo = indefinido |
| `createdByMemberId` | String? | `SetNull` |

Único `(householdId, categoryId, validFrom)`. `validFrom` y `validTo` son siempre día 1 (`CHECK`). El servicio garantiza que las reglas de una misma categoría no se solapan. Cambiar el importe cierra la regla vigente (`validTo` = mes desde el que vale el nuevo) y crea otra; si la regla vigente empezó ese mismo mes, se cambia su importe.

**`expenses_recurring_series`** (modelo `ExpenseRecurringSeries`)

| Campo | Tipo | Notas |
|---|---|---|
| `description`, `amountCents`, `categoryId`, `paidByMemberId`, `splitStrategy`, `notes` | | Contenido de cada ocurrencia. `amountCents > 0`; `paidByMemberId` `Restrict`; `categoryId` `Restrict` |
| `allParticipants` | Boolean | `true` = participantes por defecto vigentes en cada ocurrencia (solo `EQUAL` y `SHARES`) |
| `tagIds` | String[] | Validados contra las etiquetas del hogar |
| `unit` | `ExpenseRecurringUnit` | |
| `every` | Int | ≥ 1, por defecto 1 |
| `anchorDay` | Int? | Día del mes de anclaje (1–31) para `MONTH` y `YEAR`; las fechas se calculan desde `startDate` llevadas a este día (recortado a fin de mes). Es el día de `startDate`, salvo en una serie que sustituye a otra desde una fecha recortada (RF-GAS-51 CA12) |
| `startDate` | Date | Fecha de la primera ocurrencia |
| `endDate` | Date? | |
| `nextRunDate` | Date | |
| `status` | `ExpenseRecurringStatus` | |
| `failureCode`, `failedAt` | String?, DateTime? | Por qué no se pudo crear la ocurrencia pendiente y desde cuándo (RF-GAS-51 CA10); los dos o ninguno; se limpian al crearla o al terminar la serie |
| `awaitsImport` | Boolean | Sus gastos los crea killbill (RF-GAS-59 CA6). La pone el importador y la quita `--finalize`; por defecto `false` |
| `failureNotifiedAt` | DateTime? | Cuándo se avisó del último fallo (RF-GAS-51 CA13). Nula en una serie ya marcada antes de que existiera el aviso: la siguiente pasada del trabajo avisa una vez. Solo cuenta mientras haya `failureCode` |
| `createdByMemberId` | String? | `SetNull` |

Índice `(householdId, status, nextRunDate)`. `every` entre 1 y 99; `splitStrategy` nunca es `ITEMIZED`.
**`expenses_recurring_split`**: `seriesId` (`Cascade`), `memberId` (`Restrict`), `amountCents?`, `inputValue?`. Único `(seriesId, memberId)`. Vacía si `allParticipants`.

**`expenses_settlement`** (modelo `ExpenseSettlement`)

| Campo | Tipo | Notas |
|---|---|---|
| `fromMemberId`, `toMemberId` | String | FK `core_member`, `Restrict`; `CHECK (fromMemberId <> toMemberId)` |
| `amountCents` | Int | `CHECK (amountCents > 0)` |
| `currency` | String | |
| `date` | Date | Fecha del pago |
| `method` | `ExpenseSettlementMethod` | Por defecto `CASH` |
| `status` | `ExpenseSettlementStatus` | Por defecto `PENDING` |
| `note`, `rejectionReason` | String? | ≤ 500 |
| `expenseId` | String? | Gasto que se paga (RF-GAS-79); FK compuesta, `SetNull`. Índice `(householdId, expenseId)` |
| `createdByMemberId`, `resolvedByMemberId` | String? | `SetNull` |
| `resolvedAt` | Timestamptz? | Obligatorio salvo en `PENDING` (`CHECK`) |
| `origin` | String | `DECLARED` (por defecto) o `CLOSING` (RF-GAS-42); `CHECK` |

Índices: `(householdId, date DESC, id DESC)`, `(householdId, status)`, `(householdId, toMemberId, status)`.

**Libro mayor**

- `expenses_ledger_account` (modelo `ExpenseLedgerAccount`): `memberId` (`Restrict`). Único `(householdId, memberId)`. Se crea bajo demanda.
- `expenses_ledger_transaction` (modelo `ExpenseLedgerTransaction`): `kind`, `dedupeKey`, `amountCents` (magnitud, informativa), `postedDate` (fecha del gasto o de la liquidación), `expenseId?` y `settlementId?` (ambas `Cascade`), `attribution Json?` (sin uso: los tutores aplicados están en `expenses_split_charge`). Único `(householdId, dedupeKey)`. `CHECK ((kind = 'EXPENSE') = (expenseId IS NOT NULL))` y `CHECK ((kind IN ('SETTLEMENT', 'SETTLEMENT_VOID')) = (settlementId IS NOT NULL))`.
- `expenses_ledger_entry` (modelo `ExpenseLedgerEntry`): `transactionId` (`Cascade`), `accountId` (`Restrict`: una cuenta con entradas no se borra; borrar el hogar se lleva las dos en la misma cascada), `amountCents` con signo (+ le deben, − debe). Único `(transactionId, accountId)`. Índice `(householdId, accountId)`.

**Perfil de reparto**

- `expenses_member_profile` (modelo `ExpenseMemberProfile`): `memberId` (único, `Cascade`), `includeInDefaultSplit` Boolean, `defaultShares` Int (≥ 1, por defecto 1). Se crea bajo demanda, al cambiar el perfil de un miembro; mientras no hay fila valen los valores por defecto de RF-GAS-18.
- `expenses_member_guardian`: `dependentMemberId`, `guardianMemberId` (ambas `Restrict`). Único `(householdId, dependentMemberId, guardianMemberId)`; `CHECK` de que son distintos.
- `expenses_split_charge`: `expenseId` (`Cascade`), `dependentMemberId`, `guardianMemberId` (ambas `Restrict`), `amountCents` ≥ 0. Lo que se cargó a cada tutor en ese gasto. Único `(householdId, expenseId, dependentMemberId, guardianMemberId)`.
- `expenses_guardian_transfer`: `dependentMemberId`, `guardianMemberId` (ambas `Restrict`), `amountCents` ≠ 0 (positivo, el tutor asume deuda; negativo, se le devuelve), `date`, `debtId`, `opens`, `supportId`, `supportCents`, `triggerId?`, `triggerCents`, `seq`. Su asiento es `guardian-transfer:<id>`, de tipo `GUARDIAN_TRANSFER`.

**`expenses_budget_alert`**: `categoryId` (`Cascade`), `month` (día 1), `percent`. Umbral ya avisado (RF-GAS-50 CA2). Único `(householdId, categoryId, month, percent)`.

**`expenses_shared_expense`**: `expenseId` (el que tenía en el hogar personal), `targetHouseholdId`, `targetExpenseId`, sin claves foráneas porque son de otro hogar. Único `(householdId, expenseId)`. Rastro de RF-GAS-08.

### 4.3 Relación con el núcleo

- Claves ajenas solo a `core_household` y `core_member`. Nunca `userId`.
- Imagen del ticket: adjunto del núcleo enlazado al gasto con `EntityRef { moduleId: "expenses", entityType: "expense", entityId }` y `role: "receipt"`. No existe `receiptUrl`.
- Entidades declaradas en el descriptor, con su `href` (relativo a `/h/{householdId}`, válido en web y aplicación): `expense` → `/expenses/{id}` (admite adjuntos; no admite recordatorios; no origina costes), `settlement` → `/expenses/settlements/{id}`, `recurringSeries` → `/expenses/recurring`, `budget` → `/expenses/budgets`, `category` → `/expenses/categories`. El manifiesto de servidor aporta un resolutor por cada una.
- Ajustes del módulo por hogar (`core_household_module.settings`): `{ defaultSplitStrategy: "EQUAL" | "SHARES", settlementMethods: ExpenseSettlementMethod[], costCategoryMap: Record<string, string> }`.

### 4.4 Invariantes

1. Σ `expenses_split.amountCents` de un gasto = `amountCents` del gasto.
2. Σ `expenses_ledger_entry.amountCents` de una transacción = 0; por tanto Σ saldos de un hogar = 0.
3. Todo gasto de un hogar con más de un implicado tiene exactamente una transacción `expense:<id>`; toda liquidación `CONFIRMED` tiene `settlement:<id>:confirm`; toda `VOIDED` tiene además `settlement:<id>:void`. Si todas las entradas serían cero no se crea transacción.
4. Todo `memberId` referenciado pertenece al hogar de la fila.
5. Σ `expenses_split_charge.amountCents` de un miembro en un gasto = su parte. La comprueban el servicio y `fogarr verify-ledger`.

Las invariantes 1 y 2 las comprueba también PostgreSQL con disparadores de restricción diferidos (`DEFERRABLE INITIALLY DEFERRED`, migración `expenses/0010_ledger_invariants`): se evalúan al COMMIT, una vez por gasto o asiento tocado, de modo que borrar y volver a escribir partes o entradas dentro de la transacción sigue siendo válido, y un gasto o asiento borrado no se comprueba. No revisan las filas anteriores a la migración: para eso está `fogarr verify-ledger` (RF-GAS-34 CA7), que también comprueba la invariante 3.

---

## 5. API y servicios

La API es el **contrato** que consumen por igual la web y la aplicación (`05-clientes-y-api.md` §2). La parte de Gastos (`expensesContract`) se define en `packages/modules/expenses/src/contract/index.ts` con oRPC en modo *contract-first* y los esquemas zod de `domain/types.ts`; el servidor la implementa en `apps/server/src/modules/expenses/api/router.ts` con manejadores de una línea que llaman a los servicios. Desaparece `defineRoute`. La web es una SPA: lee y escribe por la misma API que la aplicación, con los mismos *hooks* (§5.7); no existe ninguna otra vía de datos.

Normas comunes a todas las rutas del módulo:

- **Rutas**: bajo `/api/v1/households/{householdId}/expenses`; las tablas dan la ruta relativa a ese prefijo. Siguiendo la convención `<moduleId>/<recurso-plural>`, el recurso «gasto» es `/expenses` (ruta completa `/api/v1/households/{householdId}/expenses/expenses`).
- **Procedimiento**: `contract.expenses.<recurso>.<acción>`; es también el `operationId` de OpenAPI y la clave de consulta de TanStack Query.
- **Metadatos**: todas las rutas llevan `module: "expenses"`, el permiso de la tabla y `since: 1` (nacen con la primera revisión publicada del contrato). Lo que se añada después llevará su `since` y la aplicación lo comprobará con `useServerSupports` antes de usarlo. Cuando la tabla indica dos permisos, el metadato `permission` lleva el menos exigente y el servicio comprueba el otro según el recurso concreto.
- **`offline: true`** (aceptan `Idempotency-Key` y podrían encolarse): solo `contract.expenses.expenses.create`, `contract.expenses.receipts.scan` y `contract.expenses.expenses.setReceipt` (revisión 19). Las dos primeras aceptan un `id` generado por el cliente; las tres, la cabecera `Idempotency-Key`; `setReceipt` es además repetible por sí misma (compara con el ticket esperado). La aplicación encola la primera y la última (§6.6); `receipts.scan` la llama siempre con conexión, y la marca solo hace que repetirla no vuelva a leer. Ninguna otra ruta del módulo se puede encolar.
- **Entrada**: un único objeto zod que reúne parámetros de ruta (siempre `householdId`), de consulta y cuerpo.
- **Salida**: el recurso se devuelve **directamente**, sin envoltorio; las colecciones como `{ items, nextCursor }`; las acciones sin resultado, 204. Los borrados de gastos, categorías y etiquetas devuelven `{ id }` con 200, como los del núcleo (`core.attachments.remove`), para que el cliente sepa qué quitar de su caché.
- **Errores**: formato de oRPC (`{ defined, code, status, message, data }`). Los códigos propios citados en §3 y en las tablas se declaran con `.errors()` en cada procedimiento; el cliente traduce `errors.<CODE>` y, si no conoce el código, muestra `message`, que el servidor devuelve en el idioma del usuario.
- **Enumerados de salida abiertos** (`openEnum`): estrategia de reparto, estado y método de liquidación, estado y código de fallo de escaneo, estado y unidad de serie. Un cliente antiguo que reciba un valor que no conoce lo muestra como «no disponible en esta versión» y ofrece abrir el gasto en la web; no falla.
- **Importes y fechas**: **céntimos enteros** y fechas civiles `YYYY-MM-DD` en toda la API (se elimina la mezcla euros/céntimos de killbill, kb01 R-14).
- **Texto compuesto por el servidor**: `splitSummary`, el título de la procedencia de un gasto y el `name` de las categorías de sistema viajan ya traducidos (junto a la `key` estable), para que una aplicación antigua no dependa de claves que no tiene.
- **Compatibilidad**: dentro de `/api/v1` solo cambios aditivos; todo cambio de este contrato sube `API_REVISION` y pasa `pnpm api:check`.
- Los servicios devuelven los tipos de salida del contrato, nunca filas de la base de datos; los usan igual la API y MCP (la web no llama a los servicios: pasa siempre por la API).

### 5.1 Descriptor y manifiestos (resumen)

El módulo se reparte en cuatro sitios (`02-arquitectura-modular.md` §3): paquete compartido (descriptor, contrato de API y dominio, *hooks* y textos), servidor, web y aplicación.

**Descriptor compartido** (`packages/modules/expenses/src/descriptor.ts`, solo datos; lo importan servidor, web y aplicación):

- `id: "expenses"`, icono `Receipt`, `version: 1`, `defaultEnabled` en `PERSONAL`, `HOME`, `GROUP`, `EPHEMERAL`; `allowedHouseholdTypes`: todos; `routes: { basePath: "/expenses", apiBasePath: "/expenses" }`.
- Navegación: `expenses.home` (`/expenses`, `primary`, orden 10; es la pestaña de Gastos en la aplicación). Secundarias en ambos clientes: saldos y presupuestos. Secundarias con `clients: ["web"]`: recurrentes, analítica, categorías, etiquetas, importar, ajustes.
- Permisos: §7. Entidades con su `href`: §4.3. Eventos emitidos con su esquema zod: §9. Ajustes (`settings`): esquema y valores por defecto de §4.3.
- `dashboard`: `expenses.balance`, `expenses.pendingSettlements`, `expenses.monthSummary` (tamaño `small`) y `expenses.recent` (`wide`), con órdenes 10 a 13 (RF-GAS-56).
- `offline: { level: "queue" }`. Gastos no es de nivel `replica`: no llama a `recordChange` ni aporta `SyncProvider`.

**Manifiesto de servidor** (`apps/server/src/modules/expenses/manifest.ts`):

- `tables`: todas las tablas de §4.2. `router`: la implementación del contrato. `resolvers`: uno por entidad.
- Eventos consumidos: §9.
- Trabajos: `expenses.recurring.materialize` (cada hora, en el minuto 5; recorre con `forEachHousehold` los hogares `ACTIVE` con el módulo activado y cada uno compara con «hoy» en su zona horaria; existe), `expenses.receiptScans.purge` (04:20) y `expenses.budgets.sweep` (09:00, RF-GAS-50 CA3).
- Proveedores: `costs`, `calendar` (próximas ocurrencias de series, `kind: "expenses.recurring"`), `search`, `mcp`, `export`.
- `seed`: categorías de sistema (*upsert* por `key`).

**Clientes**: la web registra sus cuatro widgets y los cargadores de sus mensajes en `apps/web/src/modules/expenses/manifest.ts` (`WebModuleManifest`; los componentes, en `widgets/`, se cargan bajo demanda) y monta sus páginas con ficheros de ruta finos en `apps/web/src/routes`; la aplicación, en `apps/mobile/src/modules/expenses/manifest.ts` (`MobileModuleManifest`, sin `replica`). La web tiene siempre todos los módulos del servidor, porque se distribuye en la misma imagen. Mientras Gastos no esté en el registro de la aplicación (antes de la fase 4, §10.3), la aplicación lo lista en «Más» y lo abre en la web.

### 5.2 Gastos

| Procedimiento (`contract.expenses.…`) | Método y ruta | Permiso | Entrada | Salida y errores propios |
|---|---|---|---|---|
| `expenses.list` | `GET /expenses` | `expenses.expense.read` | `cursor`, `limit`, `q`, `categoryIds`, `tagIds`, `paidByMemberId`, `from`, `to`, `originModule`, `hasReceipt`, `include=settlements` | `{ items, nextCursor, summary { count, totalCents } }` (cronología paginada) |
| `expenses.create` (**`offline: true`**) | `POST /expenses` | `expenses.expense.create` | Cuerpo de abajo, con `id` opcional de cliente; cabecera `Idempotency-Key` | 201 gasto completo. 422 de validación; 409 `HOUSEHOLD_NOT_WRITABLE` |
| `expenses.get` | `GET /expenses/{expenseId}` | `expenses.expense.read` | — | Gasto con partes, líneas, asignados, etiquetas, adjuntos, procedencia resuelta |
| `expenses.update` | `PATCH /expenses/{expenseId}` | `expenses.expense.updateOwn` (el servicio exige `.update` si el gasto es de otro miembro) | Campos opcionales del alta + `expectedUpdatedAt` | Gasto. 409 `EXPENSE_CONFLICT` |
| `expenses.setReceipt` (**`offline: true`**, revisión 19) | `PUT /expenses/{expenseId}/receipt` | `expenses.expense.updateOwn` (`.update` si el gasto es de otro miembro) | `{ attachmentId, replacesAttachmentId, scanInBackground? }` (`scanInBackground`, revisión 20: leer la foto en segundo plano y avisar, §6.6; solo la envía la cola con una foto sin leer hecha sin conexión o cuyo envío tuvo que esperar): el adjunto nuevo y el que el cliente creía que tenía el gasto (`null`: ninguno); cabecera `Idempotency-Key` | Gasto. Si el ticket ya es `attachmentId`, lo devuelve sin cambiar nada (repetible). 409 `RECEIPT_CONFLICT` (`data.receiptAttachmentId`) si tiene otro distinto del esperado; 422 `RECEIPT_ATTACHMENT_INVALID`; 409 `HOUSEHOLD_NOT_WRITABLE`. Lo usa la cola de la aplicación para el ticket que llega después de su gasto (§6.6) |
| `expenses.remove` | `DELETE /expenses/{expenseId}` | `expenses.expense.deleteOwn` (el servicio exige `.delete` si el gasto es de otro miembro) | — | `{ id }` |
| `expenses.receiptLines` | `GET /expenses/{expenseId}/receipt-lines` | `expenses.expense.read` | — | `{ items }`: líneas en céntimos con asignados |
| `expenses.share` | `POST /expenses/{expenseId}/share` | `expenses.expense.update` en origen (metadato) y `expenses.expense.create` en destino (servicio) | `{ targetHouseholdId, split?, paidByMemberId?, categoryId?, expectedUpdatedAt? }` | `{ householdId, expense, discardedTags }`. 409 `EXPENSE_ALREADY_SHARED` (`data: { targetHouseholdId, expenseId }`), `EXPENSE_HAS_DOCUMENTS`, `EXPENSE_CONFLICT`; 422 `CATEGORY_REQUIRED`, `SHARE_TARGET_INVALID` |
| `expenses.previewSplit` (v1) | `POST /expenses/split-preview` | `expenses.expense.read` | `{ amountCents, split, receipt? }` | Partes calculadas, sin guardar. La web y la aplicación no la necesitan (calculan la vista previa con la función de dominio compartida); existe para terceros |

Cuerpo de alta:

```json
{
  "description": "Mercadona",
  "amountCents": 2492,
  "date": "2026-12-07",
  "categoryId": "…",
  "paidByMemberId": "…",
  "notes": null,
  "tagIds": ["…"],
  "split": {
    "strategy": "ITEMIZED",
    "participants": [{ "memberId": "m1" }, { "memberId": "m2" }]
  },
  "receipt": {
    "attachmentId": "…",
    "scanId": "…",
    "lines": [
      { "description": "LECHE", "quantity": "1", "unitPriceCents": 120, "totalCents": 120, "assigneeMemberIds": [] },
      { "description": "CERVEZA", "quantity": "6", "unitPriceCents": 99, "totalCents": 594, "assigneeMemberIds": ["m2"] }
    ]
  },
  "recurrence": { "unit": "MONTH", "every": 1 }
}
```

- `id` (opcional, no aparece en el ejemplo): cuid2 generado por el cliente con `createId()` de `@fogarr/core/lib/ids`. El servidor valida el formato y lo usa; si ya existe en el hogar con el mismo contenido devuelve el gasto existente (RF-GAS-01 CA6). Las líneas y las partes no llevan identificador de cliente.
- `split` omitido = reparto predeterminado del hogar. `participants[].value`: céntimos (`CUSTOM`), puntos básicos (`PERCENT`), peso (`SHARES`); sin valor en `EQUAL`, `ITEMIZED` y `EXCLUSIVE` (un único participante = beneficiario).
- `receipt.lines` se puede enviar con cualquier estrategia; solo `ITEMIZED` las usa para repartir. En `PATCH`, `receipt.lines: []` vacía el desglose y `receipt.attachmentId: null` quita la imagen.
- `purchase` (opcional, revisión 60): `{ merchantName?, merchantAddress?, merchantTaxId?, receiptNumber?, purchaseTime? }`. En `PATCH`, lo que no se envía no cambia y `null` lo quita.
- `recurrence` crea la serie con este gasto como primera ocurrencia; en `PATCH`, `recurrence: null` la termina.

### 5.3 Liquidaciones y saldos

| Procedimiento (`contract.expenses.…`) | Método y ruta | Permiso | Entrada | Notas |
|---|---|---|---|---|
| `balances.get` | `GET /balances` | `expenses.balance.read` | — | `{ currency, members: [{ memberId, displayName, status, hasAccount, balanceCents, pendingOutCents, pendingInCents, projectedCents, guardianMemberIds?, assumed? }], plan: [{ fromMemberId, toMemberId, amountCents }], myDebts }`. Miembros, libro y pagos pendientes se leen en UNA instantánea (transacción `REPEATABLE READ` de solo lectura). Si el libro no cuadra (Σ saldos ≠ 0, §4.4), 500 `LEDGER_INCONSISTENT` en vez de un plan |
| `settlements.list` | `GET /settlements` | `expenses.settlement.read` | `cursor`, `limit`, `status` (lista, OR) | `{ items, nextCursor }`; cada liquidación trae `can: { update, cancel, confirm, reject, void }` para quien consulta |
| `settlements.create` | `POST /settlements` | `expenses.settlement.create` | `{ id?, fromMemberId?, toMemberId, amountCents, date?, method?, note? }` | `fromMemberId` por defecto = yo. Distinto de mí y de «yo como receptor» exige `expenses.settlement.manage`. `id` de cliente (revisión 21): reenviar la misma alta devuelve la existente; 409 `CONFLICT` si el `id` ya es de otra cosa (RF-GAS-37 CA6) |
| `settlements.get` | `GET /settlements/{id}` | `expenses.settlement.read` | — | |
| `settlements.update` | `PATCH /settlements/{id}` | `expenses.settlement.create` (el deudor, quien la registró o `manage`: RF-GAS-39) | `{ amountCents?, date?, method?, note?, expectedUpdatedAt? }` | 409 `SETTLEMENT_NOT_PENDING`; 409 `SETTLEMENT_CONFLICT` si cambió desde `expectedUpdatedAt` (RF-GAS-39 CA4) |
| `settlements.confirm` | `POST /settlements/{id}/confirm` | `expenses.settlement.confirm` | `{ expectedUpdatedAt? }` | Solo el receptor, o `manage` si el receptor no puede actuar. 409 `SETTLEMENT_CONFLICT` si cambió desde `expectedUpdatedAt` (RF-GAS-38 CA5) |
| `settlements.reject` | `POST /settlements/{id}/reject` | `expenses.settlement.confirm` | `{ reason?, expectedUpdatedAt? }` | Igual que `confirm` con la versión |
| `settlements.cancel` | `POST /settlements/{id}/cancel` | `expenses.settlement.create` | — | El deudor, quien la registró o `manage` (RF-GAS-39) |
| `settlements.void` | `POST /settlements/{id}/void` | `expenses.settlement.confirm` (el servicio admite además `.manage`) | — | |

Ninguna de estas rutas es `offline: true`: declarar, confirmar o anular un pago tiene efectos que las dos partes deben ver al momento (`05-clientes-y-api.md` §6.4, regla 5). Las acciones son de intención (`confirm`, `reject`, `cancel`), no de alternancia. Los reintentos con conexión no duplican nada gracias al `id` de cliente del alta (RF-GAS-37 CA6) y a la versión (`expectedUpdatedAt`) de `update`, `confirm` y `reject` (RF-GAS-38 CA5, RF-GAS-39 CA4); la cabecera `Idempotency-Key` no se usa en estas rutas.

### 5.4 Ticket y OCR

| Procedimiento (`contract.expenses.…`) | Método y ruta | Permiso | Entrada | Notas |
|---|---|---|---|---|
| `receipts.scan` (**`offline: true`**) | `POST /receipt-scans` | `expenses.receipt.scan` | `{ id?, attachmentId }`; cabecera `Idempotency-Key` | 201 con el escaneo, **también si falla** (`status: "FAILED"` + `failureCode`). 404 adjunto ajeno; 422 `ATTACHMENT_NOT_IMAGE`; 409 `OCR_NOT_CONFIGURED`; 429. Repetirla con la misma clave devuelve el mismo escaneo sin volver a llamar al proveedor ni consumir cuota |
| `receipts.getScan` | `GET /receipt-scans/{scanId}` | `expenses.receipt.scan` | — | |
| `receipts.dismissReview` (revisión 20) | `POST /receipt-scans/{scanId}/dismiss` | `expenses.receipt.scan` | — | «Descartar» la lectura hecha en segundo plano (§6.6): deja de pedir revisión. Solo para quien hizo la foto (404 para los demás); repetible |
| `receipts.ocrStatus` | `GET /ocr-status` | `expenses.expense.read` | — | `{ enabled, providers: ["gemini", "openrouter"] }` sin secretos |

La imagen se sube antes con la ruta del núcleo `POST /api/v1/households/{id}/attachments` (flujo en dos pasos de `05-clientes-y-api.md` §2.5: los procedimientos del módulo nunca reciben ficheros). La web la envía como `FormData` con el cliente tipado; la aplicación, con `uploadAttachment()` del núcleo de la aplicación, por URI y sin cargarla en memoria. El OCR ocurre siempre en el servidor: la aplicación no hace OCR en el dispositivo en v1. La llamada al proveedor es síncrona dentro de la petición, con tiempo máximo por proveedor y global de 60 s; los dos clientes deben esperar ese tiempo sin cortar la petición.

Resultado del escaneo (el recurso se devuelve directamente):

```json
{
  "id": "…", "status": "SUCCEEDED", "provider": "gemini", "model": "gemini-flash-latest",
  "store": "MERCADONA", "date": "2026-12-07", "suggestedCategoryId": "…",
  "lines": [{ "description": "LECHE", "quantity": "1", "unitPriceCents": 120, "totalCents": 120 }],
  "totalCents": 120, "linesTotalCents": 120, "mismatchCents": 0
}
```

**Interfaz de proveedor** (`apps/server/src/modules/expenses/server/ocr/`; solo servidor):

```ts
export interface ReceiptOcrProvider {
  id: "gemini" | "openrouter" | "openai-compatible";
  isConfigured(): boolean;
  extract(input: { image: Buffer; mimeType: string; prompt: string; schema: JsonSchema; signal: AbortSignal }): Promise<string>; // texto bruto
}
```

**Esquema exigido al modelo** (se parte del de killbill, kb03 RN-21; NUEVO: `date`, `unitPrice` en lugar de `price`, `category` como `enum`):

```json
{
  "type": "object",
  "properties": {
    "store": { "type": "string" },
    "date": { "type": "string", "description": "YYYY-MM-DD o cadena vacía si no se lee" },
    "category": { "type": "string", "enum": ["<claves del conjunto efectivo del hogar>"] },
    "items": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "description": { "type": "string" },
          "quantity": { "type": "number" },
          "unitPrice": { "type": "number" },
          "total": { "type": "number" }
        },
        "required": ["description", "quantity", "unitPrice", "total"],
        "additionalProperties": false
      }
    },
    "total": { "type": "number" }
  },
  "required": ["store", "date", "category", "items", "total"],
  "additionalProperties": false
}
```

- A Gemini se le envía sin ninguna clave `additionalProperties` (su `responseSchema` responde 400 si la ve); a OpenRouter y a `openai-compatible`, completo y con `strict: true` (kb03 RN-22). Hay un test por proveedor que fija la forma enviada.
- Parámetros: temperatura 0,1; 8192 tokens de salida; salida JSON forzada.
- Prompt: el de killbill (kb03 RN-20) en el idioma del hogar, con tres cambios: lista de categorías del hogar, «devuelve los descuentos y promociones como líneas con total negativo» y «devuelve la fecha del ticket».

**Validación** (zod, tras quitar vallas y reparar truncado): `store` y `date` tolerantes (no válidos → vacío/nulo); `items[].description` cadena recortada a 200; `quantity` finito, ≤ 0 → 1; `unitPrice` y `total` finitos, convertidos con `toCents`; `total` raíz finito; máximo 300 líneas; `category` fuera del conjunto → nula. No se exige que las líneas sumen el total: se informa `mismatchCents`.

**Variables de entorno** (las de `03-tenancy-y-seguridad.md` §6: `FOGARR_OCR_PROVIDER`, `FOGARR_GEMINI_API_KEY`, `FOGARR_GEMINI_MODEL`, `FOGARR_OPENROUTER_API_KEY`, `FOGARR_OPENROUTER_MODEL`, `FOGARR_OCR_BASE_URL`, `FOGARR_OCR_API_KEY`, `FOGARR_OCR_MODEL`). Valores por defecto de modelo: `gemini-flash-latest` y `xiaomi/mimo-v2.6-flash` (los de killbill). Tres variables más, ya en esa tabla: `FOGARR_OCR_TIMEOUT_MS` (30000), `FOGARR_OCR_USER_LIMIT` (`10/5m`), `FOGARR_OCR_HOUSEHOLD_LIMIT` (`100/24h`). Un proveedor de la lista sin su configuración impide arrancar.

### 5.5 Resto de recursos

| Recurso | Procedimientos (`contract.expenses.…`) | Rutas | Permiso de escritura |
|---|---|---|---|
| Categorías | `categories.list`, `.create`, `.update`, `.reorder`, `.duplicate`, `.remove` | `GET /categories` (conjunto efectivo con `editable`; las de sistema traen `key` y `name` ya traducido), `POST`, `PATCH /{id}`, `PUT /categories/order`, `POST /{id}/duplicate`, `DELETE /{id}` con `{ reassignTo }` en el cuerpo (como los demás `DELETE` con parámetros del contrato; el manejador no lee la consulta en un `DELETE`) | `expenses.category.manage` |
| Etiquetas | `tags.list`, `.create`, `.update`, `.remove` | `GET /tags`, `POST`, `PATCH /{id}`, `DELETE /{id}` | `expenses.tag.manage` |
| Presupuestos | `budgets.list`, `.set`, `.remove` | `GET /budgets?month=YYYY-MM` (sin `month`, el mes en curso) → `{ items: [{ budget, spentCents, percentage, status, members }], month, currentMonth, unbudgeted: [{ categoryId, spentCents }] }` (`status`: `OK`, `WARNING`, `OVER`, enumerado abierto; `members`: `[{ memberId, shareCents }]`, revisión 52), `PUT /budgets/{categoryId}` `{ amountCents, fromMonth? }` → el presupuesto, `DELETE /budgets/{categoryId}` → `{ id }` | `expenses.budget.manage` |
| Recurrentes | `recurring.list`, `.get`, `.update`, `.pause`, `.resume`, `.end`, `.recreate` | `GET /recurring`, `GET /{id}`, `PUT /{id}` (contenido y regla completos, con `expectedUpdatedAt`), `POST /{id}/pause`, `/resume`, `/end`, `POST /{id}/recreate` `{ description, amountCents, categoryId?, paidByMemberId?, notes?, tagIds?, split?, unit, every?, startDate? }` → 201 `{ ended, created }` (RF-GAS-51 CA12, revisión 26; 422 `INVALID_START_DATE`, 409 `SERIES_ENDED`; exige además `expenses.expense.create`). `update`, `pause` y `resume`, revisión 52 (RF-GAS-52). Una serie se crea desde el gasto (§5.2: `recurrence`) o sustituyendo a otra (`recreate`) | `expenses.recurring.manage` |
| Vista previa de la importación | `imports.preview` | `POST /imports/preview` `{ rows: [{ date, amountCents, description }] }` (hasta 10 000) → `{ rows: [{ status: NEW \| IMPORTED \| DELETED \| INVALID }] }`, en el orden enviado; no escribe nada (revisión 25). 409 `HOUSEHOLD_NOT_WRITABLE`; 429 | `expenses.import.run` |
| Importación | `imports.create` | `POST /imports` `{ rows: [{ date, amountCents, description, categoryId?, includeDeleted? }], defaultCategoryId }` → `{ created, skipped, reincluded }` (`includeDeleted` y `reincluded`, revisión 25). Errores: 422 `IMPORT_EMPTY`, `IMPORT_TOO_MANY_ROWS`, `IMPORT_ROW_INVALID` (`data: { row, reason }`), `INVALID_CATEGORY`; 429 | `expenses.import.run` |
| Exportación | `exports.csv` | `GET /export.csv?from&to&includeSettlements&bom` (salida `text/csv`, declarada como fichero en el contrato). Errores: 422 `INVALID_DATE`, 422 `EXPORT_TOO_LARGE` | `expenses.export.run` (lo exige el servicio, también con el hogar archivado; la ruta declara `expenses.expense.read`) |
| Analítica | `analytics.summary`, `analytics.topProducts` | `GET /analytics/summary?from&to&memberId` (`from` y `to` son meses `YYYY-MM`; 422 `INVALID_MONTH`), `GET /analytics/top-products?months=3` (de 1 a 12) | `expenses.analytics.read` |
| Perfiles y ajustes | `memberProfiles.list`, `.get`, `.set`, `.setGuardians`; `settings.get`, `.set` | `GET /member-profiles` (miembros activos en orden canónico), `GET/PUT /member-profiles/{memberId}`, `PUT /member-profiles/{memberId}/guardians`, `GET/PUT /settings` (leer vale con `expenses.expense.read`; el formulario de alta los necesita) | `expenses.settings.manage` |

Las listas de esta tabla se devuelven como `{ items, nextCursor }` (con `nextCursor: null` cuando no se paginan). Ninguna de estas rutas es `offline: true`. Todas están en el contrato y cualquier cliente puede llamarlas, aunque en v1 varias solo tengan pantalla en la web (§6).

Códigos de error de categorías: los de killbill (`INVALID_LABEL`, `INVALID_KEY`, `RESERVED_KEY`, `INVALID_EMOJI`, `INVALID_ICON`, `INVALID_COLOR`, `DUPLICATE_KEY`, `SYSTEM_CATEGORY`, `NOTHING_TO_UPDATE`, `INVALID_ORDER`, `REASSIGN_REQUIRED`, `REASSIGN_SELF`, `TARGET_NOT_FOUND`, `BUDGET_CONFLICT`).

### 5.6 Herramientas MCP

Todo el catálogo es **v1** y se construye en la fase 6a (`0008`, punto 3; `0014`). En la tabla, «v1 (paridad)» marca las herramientas que ya existían en killbill.

Nombre `expenses_<verbo>_<objeto>`. Todas reciben `householdId`. Los importes son enteros en céntimos, en campos acabados en `Cents`; la respuesta añade a cada uno su texto en `…Formatted`, en la moneda del hogar.

MCP es un **segundo adaptador sobre los mismos servicios**, no un cliente de la API HTTP: las herramientas viven en `apps/server/src/modules/expenses/mcp/tools.ts`, llaman a los servicios con un `HouseholdContext` (`actor.kind = "api"`, clave de API personal) y reutilizan los esquemas zod de `@fogarr/module-expenses`. No participan en el versionado de `/api/v1` (sus cambios se anotan en el `CHANGELOG.md`) y la aplicación no las usa.

| Herramienta | Equivalente en killbill | Prioridad | Notas |
|---|---|---|---|
| `expenses_list_expenses` | `list_expenses` | v1 (paridad) | Mismos filtros que la API |
| `expenses_get_expense` | — | v1 · NUEVO | Con partes, líneas y etiquetas |
| `expenses_create_expense` | `create_expense` | v1 (paridad) | Acepta `date`, `split` (seis estrategias), `receipt: { attachmentId, scanId, lines }` (el ticket va anidado, con asignados por línea), `tagIds`, `recurrence` |
| `expenses_update_expense` | `update_expense` | v1 (paridad) | |
| `expenses_delete_expense` | `delete_expense` | v1 (paridad) | |
| `expenses_get_balances` | `get_balance` | v1 (paridad) | Saldos, pendientes y plan completo |
| `expenses_create_settlement` | `create_settlement` | v1 (paridad) | Devuelve el `id`. Admite `expenseId` (RF-GAS-79) |
| `expenses_resolve_settlement` | `confirm_settlement` | v1 (paridad) | `action`: `confirm` \| `reject` \| `cancel` |
| `expenses_list_settlements` | — | v1 · NUEVO | |
| `expenses_get_receipt_lines` | `get_expense_receipt_breakdown` | v1 (paridad) | |
| `expenses_scan_receipt` | `parse_receipt` | v1 (paridad) | `imageBase64` + `mimeType`; sube el adjunto, lanza el OCR y devuelve `attachmentId`, `scanId` y el resultado. Si la lectura no llega a hacerse (cuota agotada, cancelada), la foto subida se borra |
| `expenses_list_budgets` | `get_budgets` | v1 (paridad) | `month` opcional |
| `expenses_list_categories` | `get_categories` | v1 (paridad) | Conjunto efectivo del hogar indicado |
| `expenses_list_tags` | — | v1 · NUEVO | |
| `expenses_list_recurring` | — | v1 · NUEVO | |
| `expenses_set_recurring_status` | `seriesId`, `action` (`pause`, `resume`) | v1 · NUEVO | Pausa o reanuda (RF-GAS-52) |

`ping` y `list_spaces` pasan al núcleo; las cinco herramientas de listas, al módulo `lists`.

**Recursos y *prompts*.** killbill registra 2 recursos y 3 *prompts* (`src/mcp/resources-prompts.ts`). El registrador MCP del núcleo admite que los módulos registren ambos (`01-nucleo.md` RF-NUC-146, v1), así que se portan todos, sin condición, en v1:

| En killbill | Tipo | Destino en fogarr | Dueño |
|---|---|---|---|
| `spaces` (`kb://spaces`) | Recurso | `fogarr://households` | Núcleo (RF-NUC-146) |
| `budget-summary` (`kb://budget-summary`) | Recurso | `fogarr://households/{householdId}/expenses/budget-summary` | Gastos |
| `monthly_report` | *Prompt* | `expenses_monthly_report` | Gastos |
| `settle_up_guide` | *Prompt* | `expenses_settle_up_guide` | Gastos |
| `shopping_trip` | *Prompt* | `lists_shopping_trip` | Listas (`03-listas.md` §5.3) |

### 5.7 *Hooks* compartidos y reglas que se ejecutan en los clientes

Viven en `packages/modules/expenses/src/client/` (sin JSX ni estilos). La web y la aplicación los importan tal cual y solo pintan lo que devuelven; el cliente de la API lo obtienen con `useExpensesApi()` (`useApiSlice<typeof expensesContract>("expenses")`). Las mutaciones invalidan o actualizan la caché dentro del *hook*.

| *Hook* | Qué resuelve |
|---|---|
| `useExpenseDraft` | Campos del alta y de la edición (descripción, importe, fecha, categoría, pagador, notas, etiquetas), el importe que sigue a la suma de líneas (RF-GAS-25 CA2) y «Usar estos datos» de una lectura (`proposedAmountFromScan`). La validación (`checkExpenseDraft`), la entrada de la API (`expenseCreateInput`, `expenseUpdateInput`) y el ticket (`receiptSubmission`) son funciones puras de `domain/expense-draft` y `domain/receipt-draft`; el envío (mutación en la web, cola de escrituras en la aplicación) lo hace cada cliente |
| `useExpenseFormKey` | Clave del formulario de edición y «Volver a cargar» tras un 409 `EXPENSE_CONFLICT` (RF-GAS-04 CA5): la clave solo cambia al volver a cargar, no con cada lectura nueva del gasto |
| `useSplitEditor` | Participantes, estrategia y valores; devuelve `{ parts, remainderCents, setStrategy, setPart, isValid, toInput }` calculados con las funciones de `domain/` (las mismas que usa el servidor): es la vista previa «Parte de cada uno» y los mensajes «Faltan X» / «Te pasas X» |
| `useReceiptReview` | Del resultado del escaneo al desglose: confirmación «Usar estos datos» / «Descartar», edición de líneas, asignación a personas, selección múltiple, suma de líneas, diferencia con el importe y su prorrateo (RF-GAS-24 a RF-GAS-27, RF-GAS-32) |
| `useReceiptScan` | Orquesta subir el adjunto → `receipts.scan` → estados (`subiendo`, `leyendo`, resultado, fallo con su causa), cancelación y «Reintentar» sobre el mismo adjunto. La captura de la imagen no está aquí: la aporta cada cliente (§6.2) |
| `useExpenses`, `useExpense` | Cronología paginada con filtros y detalle |
| `useBalances`, `useSettlements`, `useSettlementActions` | Saldos, plan, historial y las acciones de declarar, confirmar, rechazar, cancelar y anular |
| `useBudgets`, `useCategories`, `useTags`, `useExpenseSettings` | Lecturas y mutaciones del resto de recursos |

Reglas de `domain/` que se ejecutan **también en los clientes** (mismo código, mismos tests): `allocate` y las seis estrategias (anexo A.1 a A.4), el reparto por líneas con prorrateo (A.3), el cálculo `total = cantidad × precio` de una línea, las validaciones de suma de `CUSTOM` y `PERCENT` y la normalización de filas del CSV bancario (solo web). El libro mayor, los saldos, el plan de pagos, la materialización de series y el OCR se ejecutan **solo en el servidor**; los clientes muestran lo que devuelve la API.

### 5.8 Dónde vive el código del módulo

| Qué | Sitio |
|---|---|
| Descriptor | `packages/modules/expenses/src/descriptor.ts` |
| Lógica pura, esquemas zod de entrada y salida, tests portados de killbill | `packages/modules/expenses/src/domain/` (los casos, como vectores JSON de referencia en `domain/__vectors__/`, §10.2) |
| Contrato de API | `packages/modules/expenses/src/contract/index.ts` |
| *Hooks* compartidos (§5.7) | `packages/modules/expenses/src/client/` |
| Textos (`es`, `gl`, `en`; raíz `expenses`; lo exclusivo de un cliente bajo `expenses.web.*` o `expenses.app.*`) | `packages/modules/expenses/src/i18n/` |
| Servicios, repositorios, libro mayor, OCR, trabajos, proveedores, manejadores de eventos | `apps/server/src/modules/expenses/server/` |
| Implementación del contrato | `apps/server/src/modules/expenses/api/router.ts` |
| Herramientas MCP | `apps/server/src/modules/expenses/mcp/` |
| Páginas, componentes y widgets web | `apps/web/src/modules/expenses/` (`pages/`, `components/`, `widgets/`, `manifest.ts`) |
| Ficheros de ruta de la web (finos: guardas, validación de los parámetros de búsqueda y precarga) | `apps/web/src/routes/` (bajo `/h/$householdId/expenses`) |
| Pantallas, componentes y widgets de la aplicación | `apps/mobile/src/modules/expenses/` (`screens/`, `components/`, `widgets/`, `manifest.ts`) |
| Migraciones SQL y datos de sistema | `apps/server/migrations/expenses/`, `apps/server/src/modules/expenses/seed.ts` |
| Migración desde killbill | `apps/server/scripts/import-killbill/` |

Ninguna pantalla contiene reglas: si al escribir la versión de la aplicación de una pantalla hay que copiar un cálculo o una validación de la versión web, ese código se mueve a `domain/` o a `client/`.

---

## 6. Pantallas y flujos

Gastos tiene pantallas en los dos clientes, con **la misma jerarquía de rutas**: un enlace, una notificación o el `href` de una entidad valen para la web y para la aplicación. El comportamiento (validación, cálculo, estados) sale de los *hooks* compartidos de §5.7; cada cliente solo aporta la vista.

- **Web** (`apps/web/src/modules/expenses`): completa. Primero móvil (360 px) y también escritorio, objetivos táctiles ≥ 44 px, modo oscuro. La interfaz de killbill es su referencia de comportamiento, pero su código no se copia (`01-stack.md` §5). Los filtros, las pestañas y los cursores viven en los parámetros de búsqueda de la URL, validados con esquemas zod del paquete del módulo; el `loader` de la ruta puede precargar la consulta del *hook* compartido, sin ninguna regla.
- **Aplicación** (`apps/mobile/src/modules/expenses`): nativa, para el uso diario de bolsillo (capturar, repartir, consultar, saldar). Objetivos táctiles ≥ 44 pt, modo oscuro, tamaño de letra del sistema, listas largas con `@shopify/flash-list`. Las rutas `solo web` muestran la pantalla estándar «Abrir en la web», que abre esa misma ruta del servidor en el navegador del sistema.
- En ambos: textos por claves i18n compartidas. Vocabulario neutro: «Común», «A partes iguales»; nada de «pareja», «½» ni «50/50».

| Ruta (bajo `/h/{householdId}`) | Pantalla | Clientes |
|---|---|---|
| `/expenses` | Inicio del módulo: saldo, pagos por confirmar, resumen del mes, cronología con filtros (en la web, plegados: RF-GAS-07 CA5). Botón flotante «Nuevo gasto». En la aplicación, además, los gastos pendientes de enviar, con su ticket (§6.6) | web + app |
| `/expenses/new` | Alta en una sola página (§6.1). `?household=personal` preselecciona el hogar personal (RF-GAS-03 CA3); `?scan=1`, adonde lleva «Escanear ticket» del botón «+» (RF-NUC-66), abre el alta con el botón de escanear a la vista y con el foco | web + app (`?scan=1`, solo web) |
| `/expenses/{expenseId}` y `/edit` | Detalle y edición | web + app |
| `/expenses/balances` | Saldos de todos, plan de pagos, «Pagar» y «Me han pagado» | web + app |
| `/expenses/settlements`, `/settlements/{id}` | Historial y detalle | web + app |
| `/expenses/budgets` | Presupuestos con selector de mes. En la aplicación, **solo lectura** en el MVP: consumo frente a presupuesto por categoría y «Sin presupuesto», sin fijar, cambiar ni quitar (RF-GAS-48 CA4 y RF-GAS-49 CA4 y CA5 solo en la web); quien puede gestionarlos tiene «Cambiar en la web» | web + app (app: solo lectura) |
| `/expenses/recurring` | Series: lista con próxima fecha, «Editar», «Pausar» o «Reanudar» (RF-GAS-52), «Terminar» (RF-GAS-51 CA8) y «Terminar y crear otra igual» (CA12) | solo web |
| `/expenses/recurring/{seriesId}/edit` | Editar una serie: el formulario con su contenido, cada cuánto se repite y su fecha de fin (RF-GAS-52) | solo web |
| `/expenses/recurring/{seriesId}/recreate` | «Terminar y crear otra igual»: el formulario de alta (§6.1) precargado con la serie, con «Primera fecha» en lugar de la fecha del gasto y sin ticket (RF-GAS-51 CA12) | solo web |
| `/expenses/analytics` | Analítica | solo web |
| `/expenses/categories`, `/expenses/tags` | Gestión. Crear una etiqueta al vuelo desde el formulario de gasto sí está en los dos clientes | solo web |
| `/expenses/import` | Asistente de importación CSV | solo web |
| `/expenses/export` | Exportación CSV (RF-GAS-54): fechas, opciones y enlace de descarga | solo web |
| `/expenses/settings` | Reparto predeterminado, perfiles de miembros, tutores, métodos de pago | solo web |

Diferencias entre la web y la aplicación:

| Aspecto | Web | Aplicación |
|---|---|---|
| Captura del ticket | `<input type="file" accept="image/*" capture="environment">`; reescalado en `canvas` | Cámara del sistema o «Elegir de la galería» (`expo-image-picker`); preparación con `expo-image-manipulator` (convierte HEIC). Pide el permiso de cámara la primera vez, con texto justificado. Una pantalla de cámara propia es una mejora v1 (RF-GAS-21 CA5) |
| Notificaciones | Campana y panel dentro de fogarr; correo si hay SMTP. Sin push de navegador | Las mismas dentro de la aplicación, más **push nativo** (§8.4). Tocar un aviso abre su ruta |
| Sin conexión | No funciona sin conexión (no hay *service worker*). El formulario conserva lo tecleado y permite reintentar | Nivel `queue` (§6.6): consulta de lo ya visto y gasto rápido en cola, con la foto de su ticket |
| Widgets del panel | Componentes web registrados en el manifiesto de la web (`apps/web/src/modules/expenses/manifest.ts`) | Componentes nativos registrados en el manifiesto de la aplicación. Mismos cuatro widgets y mismos datos |
| Tiempo real del saldo (v1) | `EventSource` | Solo con la aplicación en primer plano; en segundo plano, el aviso push |
| Tablas y gráficas de escritorio | Sí (analítica, importación, exportación) | No: «Abrir en la web» |
| Acceso | Sesión web (cookie de sesión del mismo origen) | Dispositivo emparejado (§7). Sin pantalla de usuario y contraseña |

### 6.1 Alta de gasto

El alta (y la edición, que es el mismo formulario, RF-GAS-32) es **una sola página**, sin pasos, en la web y también en la aplicación (una sola pantalla con controles nativos). Lo que se rellena casi siempre va arriba y lo opcional, al final. (CAMBIADO, 2026-12-11, decisión D19: antes describía un alta en dos pasos, «Importe» y «Detalles», con teclado numérico propio, que no se construyó.)

1. **Datos del gasto**: descripción, importe (el teclado numérico del sistema, `inputMode="decimal"`; dos decimales, coma o punto), fecha (hoy por defecto; en la aplicación, «Hoy» y «Ayer» a un toque) y «¿Quién pagó?». El hogar es el de la ruta: se cambia con el selector de hogares de la cabecera, no dentro del formulario.
2. **Ticket**: «Escanear ticket» abre la cámara del sistema (o la galería) y sigue el flujo de §6.2 dentro de la misma página; «Usar estos datos» rellena importe, descripción, categoría y fecha y abre el desglose en modo «Por líneas».
3. **Categoría**: cuadrícula de emoji y nombre (RF-GAS-44); la que propone el OCR se marca como sugerida.
4. **Reparto**: participantes y modo: «A partes iguales», «Importes», «Porcentajes», «Pesos», «Favor para alguien» y «Por líneas» (si hay desglose). Siempre visible debajo: «Parte de cada uno» en vivo, calculada con la misma función de dominio que usa el servidor. Mensajes «Faltan X» / «Te pasas X». Si participa un miembro sin cuenta, un aviso que no bloquea propone repartir por pesos entre los adultos o quitarlo (RF-GAS-18 CA4).
5. **Más opciones**: recurrencia, etiquetas (con alta de etiqueta al vuelo) y notas.
6. **Guardar**: una petición. Vuelve al inicio del módulo con el gasto arriba.

CE-04 (`00-vision-y-alcance.md`) se mide sobre esta página: desde «Nuevo gasto» hasta guardar un ticket de 10 líneas con líneas asignadas (`apps/web/e2e/expenses/receipt-taps.spec.ts`).

### 6.2 Flujo del ticket (CU-1)

1. «Escanear ticket» → cámara trasera → foto. En la web, el selector de cámara del navegador; en la aplicación, la cámara del sistema o la galería.
2. Compresión en cliente → subida del adjunto → `contract.expenses.receipts.scan` (`POST /receipt-scans`). Pantalla completa con la miniatura y un indicador indeterminado «Leyendo el ticket…»; se puede cancelar. En la aplicación sin conexión, el flujo se detiene aquí y la foto queda en la cola, unida a su gasto (§6.6).
3. **Éxito** → hoja «Ticket detectado»: tienda, fecha, «N productos», 8 primeras líneas, total. Avisos si procede: «Pueden faltar productos» (`PARTIAL`), «Las líneas suman X y el ticket dice Y».
4. «Usar estos datos» → rellena el formulario de §6.1 (en la misma página) y abre el desglose en modo «Por líneas».
5. **Revisión de líneas**: cada línea es una fila con descripción, cantidad × precio, total y una tira de avatares; tocar un avatar asigna o quita a esa persona; sin ninguno = «Común». Edición de la línea al tocarla. Acciones: «+ Línea», «+ Descuento», selección múltiple → «Asignar a…», «Solo yo», «Todos».
6. Pie fijo: suma de líneas, importe, diferencia (con «Se reparte en proporción») y la parte de cada persona.
7. Guardar.

Con dos miembros el flujo se reduce a tocar «Yo», «la otra persona» o dejar «Común», como en killbill.

Los pasos 3 a 7 son idénticos en los dos clientes porque los gobiernan `useReceiptReview` y `useSplitEditor`; en la aplicación las hojas son nativas y la revisión de líneas es una lista virtualizada.

### 6.3 Fallos

Aviso en línea bajo el botón de escaneo con la causa concreta y «Reintentar» (mismo adjunto). El usuario puede seguir a mano en cualquier momento; la foto ya subida queda como ticket adjunto aunque el OCR falle. Sin conexión, la web muestra «Sin conexión» y conserva el formulario; en la aplicación se sigue a mano y la foto se guarda en la cola con el gasto (§6.6). Si el usuario deniega el permiso de cámara en la aplicación, se ofrece la galería y un enlace a los ajustes del sistema.

### 6.4 Saldar (CU-4)

1. `/expenses/balances`: lista de miembros con saldo y pendientes; debajo, el plan «A paga 40,00 € a B».
2. En mis filas del plan, «Pagar» → importe (el del plan), fecha, método → queda «Pendiente de confirmación».
3. El receptor ve «A dice que te ha pagado 40,00 €» en el panel, en la campana y en esta pantalla: «Confirmar» o «Rechazar» (con motivo opcional). Si tiene la aplicación, recibe además un aviso push que abre el detalle de la liquidación.
4. «Me han pagado» registra un pago recibido ya confirmado.
5. Si el pago cambió mientras se miraba (otro lo editó), «Confirmar», «Rechazar» o «Guardar cambios» no se aplican: el pago se vuelve a leer y se avisa de que hay que revisarlo (RF-GAS-38 CA5, RF-GAS-39 CA4).
6. Para pagar solo un gasto (el alquiler), en su detalle: «Pagar mi parte» o «Me han pagado» (RF-GAS-79).

Sin deudas: «Todo en orden».

Saldar exige conexión en los dos clientes. Sin conexión, la aplicación muestra el último saldo y el último plan conocidos con la marca «Sin conexión · actualizado hace…» y desactiva «Pagar», «Me han pagado», «Confirmar» y «Rechazar».

### 6.5 Otras

- **Presupuestos**: cabecera con mes y flechas; lista con icono, porcentaje, barra, gastado y límite; edición en línea; «Sin presupuesto» al final.
- **Categorías**: lista con las de sistema y las personalizadas; editor con nombre, emoji, icono y muestrario de 20 colores; borrar abre un diálogo que obliga a elegir destino.
- **Importación**: fichero → mapeo (autodetectado o recordado) → categoría por defecto → vista previa con contador «X de Y a importar» → resultado «N añadidos · M omitidos».
- **Detalle de gasto**: botón «Pasar a un hogar compartido» solo en el hogar personal.
- Categorías, importación, analítica, series y ajustes son `solo web`: en la aplicación, sus entradas de navegación no se pintan (`clients: ["web"]`) y un enlace directo a esas rutas abre «Abrir en la web».

### 6.6 Comportamiento sin conexión (solo la aplicación)

Gastos es de nivel **`queue`** (`05-clientes-y-api.md` §6): se puede consultar lo ya visto y encolar dos acciones concretas: un gasto y la foto de su ticket. La web no tiene modo sin conexión.

**Qué se ve sin conexión** (caché de consultas persistida en el dispositivo, máximo 7 días, con la marca «Sin conexión · actualizado hace 2 h»): el inicio del módulo con el último saldo y la cronología ya cargada, el detalle de los gastos visitados, saldos y plan, liquidaciones, presupuestos del mes consultado y las imágenes de ticket ya abiertas. Para poder apuntar sin conexión, al abrir Gastos con conexión la aplicación precarga miembros, perfiles de reparto, categorías, etiquetas, ajustes del módulo y estado del OCR del hogar; si nunca se cargaron, el alta sin conexión no se ofrece y se explica por qué.

**Qué se puede encolar** (los procedimientos `offline: true`):

| Acción | Procedimiento | Qué lleva | Cómo se ve mientras espera |
|---|---|---|---|
| Gasto rápido | `contract.expenses.expenses.create` | `id` de cliente, importe, descripción, fecha civil elegida, categoría, pagador, reparto (cualquier estrategia; la vista previa usa la función de dominio), notas y etiquetas existentes. Su foto, si la hay, es la acción siguiente | En la cronología, arriba, marcado «Pendiente de enviar». **No** se suma al saldo mostrado: el saldo es siempre el último que devolvió el servidor |
| Foto del ticket de un gasto | Subida del núcleo con destino `expenses.receipt` → `contract.expenses.expenses.setReceipt` | La foto local, el gasto y el ticket que tenía (`replacesAttachmentId`). En un alta se encola detrás de ella | La foto local en el detalle («Ticket pendiente de enviar») y una marca en la cronología; en «Pendientes» como «Ticket de «…»» |

No se encolan: un ticket sin gasto, recurrencia, etiquetas nuevas, edición y borrado de gastos, «pasar a un hogar compartido», nada de liquidaciones, presupuestos, categorías ni ajustes. Esos controles aparecen desactivados con «Necesitas conexión».

**Ticket en cola, paso a paso** (ejemplo obligatorio de `05-clientes-y-api.md` §6.5):

1. Sin cobertura, en el alta de un gasto o en su detalle, se hace la foto y se guarda. La foto preparada queda en el almacenamiento de la aplicación y entra en la cola, detrás del alta si el gasto es nuevo.
2. Al recuperar la conexión (o al volver a primer plano o abrir la aplicación), la cola envía el gasto y después sube la foto con su `Idempotency-Key` y la vincula con `expenses.setReceipt` y `scanInBackground: true` (revisión 20). Lo mismo si la foto se hizo con conexión según el sistema pero su envío no salió a la primera (servidor inalcanzable, poca cobertura): la aplicación lo decide al enviar. El servidor responde sin esperar al OCR: si tiene OCR configurado y esa foto no se ha leído, anota una petición de lectura (una por gasto y foto; repetir la llamada no anota otra) y la lee en un trabajo de la cola de trabajos del servidor, nunca dentro de la petición, con la misma cuota por miembro y por hogar que `receipts.scan` y reintentos acotados.
3. Con el resultado guardado, el servidor avisa SOLO a quien hizo la foto con «Ticket listo para revisar» (dentro de fogarr y push, §8.4). Tocar el aviso, o «Ticket leído: revisar» en el detalle del gasto, abre la revisión: la edición del gasto en el paso «Ticket detectado» (§6.2, paso 3) con la lectura guardada, sin volver a llamar al proveedor; «Usar estos datos» y guardar (con `expectedUpdatedAt`) o «Descartar» la cierran.
4. Si la lectura vuelve `FAILED` o `EMPTY`, o la cuota está agotada, se avisa una vez con «No se ha podido leer el ticket», que abre el detalle del gasto: desde allí se puede «Leer ticket» con conexión o seguir a mano (la foto queda como ticket). Si la instancia no tiene OCR, no se lanza nada y la foto queda como ticket del gasto. Si antes de leerla el ticket del gasto cambió, el gasto se borró o quien hizo la foto ya no es miembro, no se lee ni se avisa.
5. El gasto existe desde que llega (paso 2); la lectura solo cambia el gasto cuando el usuario la revisa y guarda. La foto se hace siempre dentro de un alta o desde el detalle de un gasto: no hay tickets en cola sin gasto (retirado el 2026-12-20).

**Conflictos y rechazos**

- Reenviar no duplica: el alta lleva `id` de cliente e `Idempotency-Key`, y `setReceipt` con el mismo adjunto no cambia nada. El único conflicto posible es que otra persona haya cambiado entretanto el ticket del gasto (409 `RECEIPT_CONFLICT`).
- El servidor valida contra el estado del momento del envío. Si rechaza con un 4xx no transitorio (`INVALID_CATEGORY` porque la categoría se borró, `SPLIT_MEMBER_INVALID` porque un participante ya no es miembro, `HOUSEHOLD_NOT_WRITABLE` porque el hogar pasó a `SETTLING` o `ARCHIVED`, 403 por cambio de permisos), la operación pasa a `FAILED`, desaparece de la cronología y queda en «Pendientes» con «Reintentar» y «Descartar» («Editar», más adelante: RF-GAS-75 CA3).
- Si el servidor responde 404 al hogar (el usuario ya no es miembro), la aplicación borra lo local de ese hogar y descarta sus pendientes (norma del núcleo).
- La fecha del gasto es la que eligió el usuario al crearlo; `createdAt` es el instante en que llega al servidor.
- Tras vaciar la cola se invalidan la cronología, los saldos y los widgets.
- Al desvincular o revocar el dispositivo se borran la caché, la cola y las fotos pendientes de Gastos junto con el resto de datos locales.

**Estado en la aplicación (2026-12-10, `docs/cambios/2026-12-10-app-gastos.md` y `2026-12-10-app-gastos-ticket.md`).** El alta va siempre por la cola, también con conexión, con su `id` de cliente; la cronología pinta arriba las altas `PENDING` y `SENDING` y deja de pintar las `FAILED`, que se avisan en el inicio de Gastos y se ven en «Pendientes» con el texto del error del módulo, con «Reintentar» y «Descartar» pero aún sin «Editar». La precarga incluye el estado del OCR. El ticket: la foto (cámara del sistema o galería; sin pantalla de cámara propia) se hace en el alta o en el detalle. Con conexión y OCR se sube por la cola, se espera y se lee (§6.2); sin conexión, o si no se lee, la foto NO entra sola: va como «Foto del ticket de un gasto» (tabla de arriba), detrás del alta, y `setReceipt` la vincula al llegar (una sola vez: la subida repite el mismo adjunto con su clave y `setReceipt` con el mismo adjunto no cambia nada). Si el gasto no llegó al servidor, la foto queda `FAILED` (`RECEIPT_EXPENSE_MISSING`); si otra persona cambió el ticket entretanto, `FAILED` con `RECEIPT_CONFLICT`. La lectura al volver la conexión es la de los pasos 2 a 5 de arriba (`docs/cambios/2026-12-10-gastos-ocr-al-volver.md`): solo la piden las fotos sin leer hechas SIN conexión o cuyo envío no salió a la primera (la cola marca `waited` la escritura que falló de forma pasajera o quedó detrás de otra de su hogar, y la decisión se toma al enviar `setReceipt`: el sistema puede decir «conectado» con el servidor inalcanzable); con conexión y envío a la primera, la foto se lee y se espera como antes. Las imágenes se piden con la credencial en la cabecera y se guardan en la caché del dispositivo (se ven sin conexión una vez abiertas). Los pagos (declarar, confirmar, rechazar, cancelar) y la edición y el borrado de gastos exigen conexión, como dice esta sección; un gasto `ITEMIZED` se edita en la aplicación.

---

## 7. Permisos por rol

Orden de roles: `OWNER > ADMIN > MEMBER > LIMITED > GUEST`. Sin matriz editable en v1. El rol `GUEST` está aplazado con los hogares efímeros (§3): las filas con mínimo `GUEST` no cambian, pero mientras tanto ningún miembro tiene ese rol. `LIMITED` necesita además acceso concedido al módulo.

| Permiso | Rol mínimo | Notas |
|---|---|---|
| `expenses.expense.read` | GUEST | |
| `expenses.expense.create` | GUEST | |
| `expenses.expense.updateOwn`, `expenses.expense.deleteOwn` | GUEST (`ownOnly`) | Solo gastos creados por el propio miembro |
| `expenses.expense.update`, `expenses.expense.delete` | MEMBER | Cualquier gasto del hogar (paridad con killbill, kb02 RN-50) |
| `expenses.receipt.scan` | GUEST | Sujeto al límite por hogar |
| `expenses.balance.read` | GUEST | |
| `expenses.settlement.read` | GUEST | |
| `expenses.settlement.create` | GUEST | Como deudor o como receptor propios |
| `expenses.settlement.confirm` | GUEST | El servicio exige ser el receptor |
| `expenses.settlement.manage` | ADMIN | Entre terceros, en nombre de miembros sin cuenta o ex miembros, anular |
| `expenses.category.read`, `expenses.tag.read` | GUEST | |
| `expenses.category.manage` | ADMIN | Paridad (kb05 RN-11) |
| `expenses.tag.manage` | MEMBER | |
| `expenses.budget.read`, `expenses.recurring.read`, `expenses.analytics.read` | LIMITED | |
| `expenses.budget.manage`, `expenses.recurring.manage` | MEMBER | killbill no comprobaba nada (kb05 §8.1.4) |
| `expenses.import.run`, `expenses.export.run` | MEMBER | |
| `expenses.settings.manage` | ADMIN | Reparto predeterminado, perfiles, tutores |

Reglas del servicio además del permiso:

- Un `LIMITED` con acceso `WRITE` actúa como `GUEST` sobre gastos: crea y toca solo los suyos.
- Estado del hogar: RF-GAS-09.
- En el hogar `PERSONAL` el usuario es `OWNER` y lo puede todo.
- Un ex miembro pierde todo acceso aunque figure como autor o pagador (kb02 RN-51).

Vía de acceso (la resuelve el núcleo con `resolveActor`; Gastos no la distingue):

- Los permisos son **los mismos** se llegue con la sesión web (cookie), con la credencial de un dispositivo emparejado (aplicación) o con una clave de API (MCP y scripts). Los servicios del módulo no saben por dónde entró la llamada.
- La aplicación no tiene inicio de sesión propio: se empareja con el servidor desde `/pair` o con el código QR de `/account/devices` (núcleo). Un dispositivo es del usuario, no del hogar: ve Gastos de todos sus hogares, incluido el personal. Al revocarlo se borran sus datos locales de Gastos.
- Los **invitados** (`GUEST`, hogares `EPHEMERAL`; aplazados sin fecha) no pueden emparejar dispositivos: usan Gastos solo en la web, incluida la captura de tickets con la cámara del navegador.
- Los permisos efectivos llegan a los clientes con el hogar y se usan solo para ocultar o desactivar controles (`useCan("expenses.settlement.manage")`); la comprobación real ocurre siempre en el servidor.

---

## 8. Integración con otros módulos y servicios del núcleo

### 8.1 Contrato de «gasto asociado»

Los módulos de origen **no llaman a Gastos**: llaman a `@/core/costs`. Este apartado fija lo que Gastos garantiza como único `CostProvider` y lo que los módulos de origen deben asumir.

**Lo que hace el módulo de origen**

1. Declara su entidad con `costable: true` y muestra en su formulario el componente del núcleo `<CostField />` (importe, fecha, pagador, casilla «Añadir a Gastos»), que existe en la web y en la aplicación con la misma lógica (`useCostField`).
2. Al guardar, llama a `recordCost(ctx, { source, subject, amountCents, date, description, paidByMemberId?, categoryHint?, createExpense? })`, dentro de su transacción y con los adjuntos ya enlazados a su entidad: el núcleo deduce cuáles son la factura o el ticket por `costReceiptRoles`. Es idempotente por `source`. Si cambia un coste ya enlazado, puede recibir `COST_LOCKED_*` (RF-NUC-128): no lo captura y lo declara en su contrato.
3. Pinta `<CostBadge />` (estado y enlace «Ajustar reparto») y, si quiere, totales con `sumCostsBySubject`.
4. Al borrar su entidad llama a `removeCost`.
5. Si necesita reaccionar, consume `core.cost.updated` y `core.cost.detached`. **Nunca** importa nada de `expenses` ni lee sus tablas.

**Lo que garantiza Gastos**

| Operación del puerto | Comportamiento |
|---|---|
| `create(ctx, cost, attachmentIds)` | Crea un gasto normal: `description`, `amountCents`, `date` del coste; pagador = `cost.paidByMemberId` o el miembro del contexto; reparto = el predeterminado del hogar (RF-GAS-20); categoría según `categoryHint`; `origin*` = `cost.source`; la factura o el ticket, y ningún otro adjunto, enlazados también al gasto con `role: "receipt"`. Publica el asiento. Devuelve `providerRefId = expense.id`. Idempotente: si ya existe un gasto con ese `origin*`, lo devuelve |
| `update(ctx, providerRefId, changes)` | Actualiza solo lo que cambia (importe, fecha, descripción o pagador). El reparto se recalcula según la estrategia persistida (RF-GAS-17), de modo que un reparto ajustado a mano no se pierde; si no se puede recalcular, el gasto no admite el cambio y se impide (RF-NUC-128) |
| `remove(ctx, providerRefId, opts?)` | Borra el gasto salvo que esté liquidado (hay en el hogar un pago confirmado después de crearse el gasto), que el hogar o el permiso del miembro no lo admitan, que se pida conservarlo, que el coste estuviera desenlazado o que Gastos esté desactivado: entonces lo conserva, sin procedencia |
| `release(ctx, source)` | Vacía la procedencia del gasto de ese origen; vale también con Gastos desactivado |
| `claim(ctx, providerRefId)` | Para imputar un gasto ya creado (RF-NUC-174): lo bloquea y lo devuelve con las reglas de editarlo (404, `ForbiddenError` o `HOUSEHOLD_NOT_WRITABLE`), sin cambiarlo |
| `describe(ctx, ids)` | `{ providerRefId, href, editHref, settled, splitSummary }`; `splitSummary` es un texto corto traducido («A partes iguales entre 3») |
| `editHref` de `describe` | `/h/{householdId}/expenses/{id}/edit`, o nulo si quien mira no puede editar el gasto (pantalla `web + app`: el enlace «Ajustar reparto» funciona en los dos clientes) |

- **«Liquidado»** (para `remove` y `describe`): en el modelo de saldo corrido no hay vínculo gasto–liquidación, así que se define como «existe en el hogar una liquidación `CONFIRMED` resuelta después de crearse el gasto». En hogares de un solo miembro nunca lo está.
- **Categoría**: `categoryHint` se resuelve así: `costCategoryMap[hint]` de los ajustes del hogar → categoría del conjunto efectivo con `key = hint` → `other`. Sugerencias admitidas: cualquier clave de sistema; las esperadas de los otros módulos son `pets`, `vehicle` y `home`.
- **Sincronización inversa**: editar importe, fecha o pagador de un gasto con procedencia, o borrarlo, actualiza el coste **en la misma transacción** (`syncFromProvider`). A los módulos de origen se les avisa con `core.cost.updated` o `core.cost.detached`. Con gasto enlazado, **la fuente de verdad del importe es el gasto**.
- **Hogar no escribible o sin permiso**: si el hogar está `SETTLING` o `ARCHIVED`, `create` lanza `PolicyError HOUSEHOLD_NOT_WRITABLE`; si el miembro del contexto no puede crear gastos, `ForbiddenError`. En ambos casos el núcleo guarda el coste como `UNLINKED`, devuelve un aviso (`warning: { code: "COST_NOT_LINKED", reason }`) y **el módulo de origen no falla**: la intervención o el repostaje se guardan igual (regla de `02-arquitectura-modular.md` §6.8 y `01-nucleo.md` RF-NUC-129). Cualquier otro error del proveedor sí se propaga y revierte.
- **Gastos desactivado**: del puerto solo se invoca `release`; nada más de este módulo se ejecuta.
- **«Pasar a Gastos»** de costes antiguos (acción del núcleo) usa el mismo `create`.
- En el detalle del gasto, la procedencia se pinta con `resolveEntities()` («Viene de: Revisión anual · Seat León»); Gastos no sabe qué es un vehículo. El servicio la resuelve en el servidor y la devuelve en la salida del gasto con el título ya traducido y su `href`, de modo que web y aplicación la pintan igual.
- **Gasto imputado** (RF-NUC-174): `origin*` queda vacío, porque el gasto no viene de ningún módulo; el origen del coste es el gasto (`expenses`, `expense`, id). La salida del gasto lleva `allocation`, con lo mismo que `origin` o solo `moduleId` si quien mira no ve la entidad. Editarlo avisa al núcleo igual, y además copia el concepto; borrarlo borra su coste en la misma transacción.
- El reparto fino y el OCR sobre una factura adjunta se hacen siempre en la pantalla de Gastos.

### 8.2 Servicios del núcleo

| Servicio | Uso |
|---|---|
| **Hogares y miembros** | `getMembers` (con inactivos, para pintar ex miembros), `assertMembersBelong` en toda entrada con `memberId`, `getModuleSettings` |
| **Adjuntos** | Ticket: `upload` (ruta del núcleo) → `link(…, role "receipt")` al guardar → `unlink` al sustituir o borrar. El OCR lee con `openStream`. Componentes `<AttachmentUploader capture />` y `<AttachmentGallery />`, en web y en aplicación (en esta, cámara del sistema o galería y cola de subida). La aplicación descarga la imagen con la cabecera `Authorization` y caché en disco |
| **Recordatorios** | No se usan en esta pasada: las series se materializan con un trabajo propio y un pago pendiente se comunica por notificación |
| **Notificaciones** | Tipos `expenses.expense.created`, `expenses.settlement.requested`, `.confirmed`, `.rejected`, `expenses.settlement.proposed`, `expenses.budget.thresholdReached`, `expenses.recurring.failed`, `expenses.ocr.degraded` (RF-GAS-60) y `expenses.receiptScan.ready` / `.failed` (§6.6). Canales, destino y texto del aviso push: §8.4. Gastos nunca llama al servicio push directamente |
| **Calendario** | `providers.calendar`: próximas ocurrencias de series activas dentro del rango (`kind: "expenses.recurring"`). Los gastos pasados no se aportan |
| **Actividad** | Automática para los eventos con `audit: true` (§9); `<ActivityTimeline />` en el detalle del gasto y de la liquidación. No sustituye al libro mayor |
| **Costes** | §8.1 |
| **Trabajos** | `expenses.recurring.materialize`, `expenses.receiptScans.purge`; la lectura en segundo plano (§6.6) es la entrega de `expenses.receiptScan.requested` al propio módulo (`event.expenses.receiptScan.requested.expenses`) |
| **Tiempo real** | `publish` en el tema `expenses.balance.<householdId>` tras cada cambio de saldo, para refrescar el widget (v1). Los clientes se suscriben con `useLiveTopic`; la aplicación, solo en primer plano |
| **Sincronización** | No se usa: Gastos es de nivel `queue`, no `replica`. No llama a `recordChange` ni aporta `SyncProvider` |
| **Idempotencia** | `Idempotency-Key` (tabla del núcleo `core_idempotency_key`) en `expenses.create`, `receipts.scan` y `expenses.setReceipt` |
| **Dispositivos** | No se usan desde el módulo |
| **Límite de peticiones** | Contadores de OCR e importación |
| **Búsqueda, exportación, MCP** | Proveedores de RF-GAS-58, 61 y 62 |
| **Panel** | Widgets declarados en `descriptor.dashboard`, con un componente por cliente (RF-GAS-56) |

### 8.3 Relación con Listas

Ninguna dependencia. killbill retiró el puente lista→gasto y fogarr no lo recupera (posible mejora futura mediante eventos).

### 8.4 Notificaciones y texto del aviso push

Gastos llama a `notify()` del núcleo con `titleKey`, `bodyKey`, `params` y `ref`. El núcleo traduce en el servidor al idioma de cada destinatario, guarda la notificación (visible en la web y en la aplicación), la envía como push nativo a los dispositivos emparejados del destinatario y, según preferencias, por correo. El destino es el `href` de la entidad referida, válido en ambos clientes.

Con el valor por defecto `FOGARR_PUSH_CONTENT=generic`, **todos** los avisos push de este módulo llevan el título «Gastos» y el cuerpo «Tienes un aviso nuevo»: sin nombres, sin importes, sin descripciones. El texto real se obtiene del servidor al abrir la aplicación o tocar el aviso. Solo con `FOGARR_PUSH_CONTENT=full` viaja el texto de esta tabla (que es también el de la notificación dentro de fogarr):

| Tipo | Destinatario | Título | Cuerpo | Ruta de destino |
|---|---|---|---|---|
| `expenses.expense.created` (RF-GAS-60 CA5) | Quien paga o tiene parte, salvo quien lo apunta | «Gasto nuevo» | «{nombre} ha apuntado {importe} en «{descripción}»» | `/expenses/{expenseId}` |
| `expenses.expense.created` (de una serie, RF-GAS-60 CA6) | Quien paga o tiene parte; push, correo y Telegram, desde las 09:00 | «Gasto recurrente apuntado» | «{importe} en «{descripción}». Tu parte: {parte}»; si es todo suyo, sin la parte | `/expenses/{expenseId}` |
| `expenses.settlement.requested` | Receptor | «Pago por confirmar» | «{nombre} dice que te ha pagado {importe}» | `/expenses/settlements/{id}` |
| `expenses.settlement.requested` (al editar una pendiente, RF-GAS-39 CA4) | Receptor | «Pago corregido» | «{nombre} ha corregido el pago que dice haberte hecho: ahora son {importe}» ({nombre} es el deudor) | `/expenses/settlements/{id}` |
| `expenses.settlement.confirmed` | Deudor | «Pago confirmado» | «{nombre} ha confirmado tu pago de {importe}» | `/expenses/settlements/{id}` |
| `expenses.settlement.rejected` | Deudor | «Pago rechazado» | «{nombre} ha rechazado tu pago de {importe}» (el motivo no viaja en el aviso) | `/expenses/settlements/{id}` |
| `expenses.settlement.requested`, `.confirmed` y `.rejected` de un pago enlazado (RF-GAS-79) | Los mismos | Los mismos | El mismo texto con «por «{gasto}»» | `/expenses/settlements/{id}` |
| `expenses.settlement.proposed` | Cada deudor | «Toca saldar cuentas» | «Debes {importe} a {nombre} en {hogar}» | `/expenses/settlements/{id}` |
| `expenses.budget.thresholdReached` | Miembros con acceso al módulo | «Presupuesto al {umbral} %» | «{categoría}: {gastado} de {límite} en {mes}» | `/expenses/budgets` |
| `expenses.recurring.failed` (RF-GAS-51 CA13) | `OWNER` y `ADMIN` del hogar; solo dentro de fogarr | «Gasto recurrente sin crear» | «No se pudo crear «{descripción}». Revisa quién lo paga y entre quiénes se reparte» | `/expenses/recurring` (`solo web`: la aplicación la abre en la web; **por construir** en ella: hoy, al tocar el aviso, busca un gasto que no existe) |
| `expenses.ocr.degraded` | `OWNER` y `ADMIN` del hogar | «El OCR está fallando» | «El proveedor principal de lectura de tickets lleva 5 fallos seguidos» | Sin entidad: abre las notificaciones del hogar |
| `expenses.receiptScan.ready` | Quien hizo la foto (§6.6) | «Ticket listo para revisar» | «Ya se ha leído el ticket de «{descripción}». Revísalo antes de usar sus datos.» | `/expenses/{expenseId}/review` |
| `expenses.receiptScan.failed` | Quien hizo la foto (§6.6) | «No se ha podido leer el ticket» | «El ticket de «{descripción}» no se ha podido leer. Puedes volver a leerlo desde el gasto o seguir a mano.» | `/expenses/{expenseId}` |

Existen todos. Salen dentro de fogarr, por push y por correo según las preferencias de cada persona (RF-NUC-94), salvo `expenses.recurring.failed`, solo dentro de fogarr. `expenses.recurring.failed` da un aviso por fallo (`dedupeKey` `expenses.recurring:<seriesId>:failed:<failedAt>`; `failedAt` solo cambia con un fallo nuevo o un motivo distinto). Quien hace la acción no se avisa a sí mismo, salvo en los presupuestos; un miembro sin cuenta no recibe nada. Editar una pendiente avisa otra vez al receptor (un aviso por versión: `dedupeKey` `expenses.settlement:<id>:requested:<updatedAt>`); cancelar y anular no avisan a nadie: quedan en la actividad. El importe viaja ya formateado en la moneda de la liquidación y el idioma del hogar.

Ningún aviso, ni en modo `full`, contiene líneas de ticket, comercio, importes leídos ni notas de un gasto: los de la lectura en segundo plano solo llevan la descripción que escribió el usuario.

---

## 9. Eventos

### Emitidos

Todos dentro de la transacción de la escritura (`emit(ctx, …, { tx })`; se entregan tras confirmarla: `02-arquitectura-modular.md` §6.11), con esquema zod en el descriptor (`events`). El bus de eventos existe solo en el servidor; los clientes se enteran por la API, el tiempo real y las notificaciones.

| Evento | Payload | Auditoría |
|---|---|---|
| `expenses.expense.created` | `{ expenseId, amountCents, paidByMemberId, seriesId?, origin? }` | sí |
| `expenses.expense.updated` | `{ expenseId }` + `changes` | sí |
| `expenses.expense.deleted` | `{ expenseId, amountCents, origin? }` | sí |
| `expenses.expense.shared` | `{ expenseId, targetHouseholdId }`, solo en el hogar personal | sí |
| `expenses.memberProfile.guardiansChanged` | `{ memberId }` + `changes` | sí |
| `expenses.settlement.requested` | `{ settlementId, fromMemberId, toMemberId, amountCents }` | sí |
| `expenses.settlement.updated` | `{ settlementId }` + `changes` | sí |
| `expenses.settlement.confirmed` / `.rejected` / `.cancelled` / `.voided` | `{ settlementId }` + `changes` (el estado) | sí |
| `expenses.budget.changed` | `{ categoryId }` + `changes` (`amountCents`) | sí |
| `expenses.category.deleted` | `{ categoryId, reassignedToId }` | sí |
| `expenses.recurringSeries.created` / `.updated` / `.ended` | `{ seriesId }` (`.updated`: editada, pausada o reanudada) | sí |
| `expenses.receiptScan.completed` | `{ scanId, status, provider }` | no |
| `expenses.receiptScan.requested` | `{ requestId }` (lo consume el propio módulo: es el trabajo que lee la foto en segundo plano, §6.6) | no |
| `expenses.import.completed` | `{ created, skipped }` | sí |

Ningún payload ni resumen de actividad contiene el contenido de un ticket.

### Consumidos

| Evento | Reacción |
|---|---|
| `core.household.statusChanged` | A `SETTLING`: crear las liquidaciones del plan (RF-GAS-42). A `ACTIVE`: nada (el trabajo de recurrentes recupera lo atrasado) |
| `core.member.left` | Notificar a los `ADMIN` si su saldo no es cero. Las series en las que paga o participa no se tocan aquí: las marca el trabajo cuando les toca (RF-GAS-51 CA10) |
| `core.attachment.deleted` | Si el adjunto borrado era el ticket de un gasto, poner su `receiptAttachmentId` a `null` (y su `updatedAt` al instante de la entrega), de modo que el filtro «con ticket» (RF-GAS-07) deje de contarlo salvo que tenga desglose; el desglose no se toca (como al quitar el ticket, RF-GAS-32 CA2). Una lectura en segundo plano pendiente de esa foto se cierra sin leer (`ATTACHMENT_MISSING`). Sin actividad ni aviso. Idempotente: repetirla no cambia nada, y no actúa si el adjunto sigue vivo |
| `expenses.receiptScan.requested` (propio) | Leer en segundo plano la foto llegada por la cola, guardar la lectura y avisar (§6.6). Idempotente: la petición se reclama con una actualización condicional y una lectura hecha no se repite |

Los manejadores son idempotentes. Los perfiles de reparto no necesitan ninguno: sin fila valen los valores por defecto (§4.2). De esta tabla solo existen `core.attachment.deleted` y el propio `expenses.receiptScan.requested`, que no construyen un contexto de miembro: trabajan con el `EventDelivery` del núcleo (sin permisos), como un trabajo de hogar (`docs/decisiones/0012-trabajos-de-hogar.md`). El trabajo de recurrentes no los necesita (recorre los hogares `ACTIVE` y, si un miembro salió, aplica RF-GAS-51 CA10 cuando le toca a la serie, no al salir el miembro).

---

## 10. Requisitos no funcionales

### 10.1 Calidad

- **Exactitud**: importes siempre `Int` en céntimos; prohibido `Float`/`Decimal` para dinero. Toda división con `allocate`. Las cuatro invariantes de §4.4 se comprueban en la misma transacción.
- **Una sola implementación** de cada algoritmo, en `packages/modules/expenses/src/domain/` (pura: sin acceso a la base de datos, sin red, sin dependencia de plataforma, reloj por parámetro), usada por los servicios, por la vista previa de la web y de la aplicación y por MCP. La vista previa de cualquier cliente da exactamente el resultado que guardará el servidor.
- **Paridad entre clientes**: una pantalla `web + app` se comporta igual en los dos porque su lógica está en un *hook* compartido probado una sola vez (§5.7). Gastos no se da por terminado solo con la web (§10.3).
- **Compatibilidad de la API**: la aplicación de la tienda puede ser más nueva o más antigua que el servidor. El contrato de Gastos solo cambia de forma aditiva; los clientes ignoran campos que no conocen y tratan los enumerados de salida como abiertos (§5).
- **Concurrencia**: confirmaciones, reclamación de ocurrencias y deduplicación con actualizaciones condicionales y claves únicas; nunca leer-modificar-escribir.
- **Rendimiento** (hogar con 10 000 gastos, en un mini-PC): listado paginado p95 < 300 ms; saldos p95 < 150 ms (agregación sobre el libro); alta de gasto p95 < 400 ms sin OCR. Sin consultas que carguen todos los gastos en memoria.
- **OCR**: tiempo máximo por proveedor configurable; la petición entera no supera 60 s; un fallo del OCR nunca impide crear el gasto.
- **Privacidad**: las imágenes de tickets no son públicas; los registros no contienen descripciones de líneas ni importes con nombres; la respuesta original del modelo se elimina pasados 30 días, en la siguiente lectura del hogar (RF-GAS-30 CA1b); sin proveedor de OCR configurado ningún dato de Gastos sale de la instancia; con `openai-compatible` todo puede quedarse en la red local. Los avisos push pasan por un servicio externo (Expo, Google, Apple): por defecto llevan contenido genérico, sin nombres ni importes (§8.4), y con `FOGARR_PUSH=off` no se envían. La aplicación no registra respuestas de la API; su caché, su cola y las fotos pendientes se borran al desvincular el dispositivo.
- **Seguridad**: toda entrada pasa por zod; todo identificador se valida contra el hogar; la respuesta del modelo se trata como no fiable; el CSV exportado está protegido contra inyección de fórmulas.
- **i18n**: `es` completo, `gl` y `en` con la misma estructura, en `packages/modules/expenses/src/i18n/` (una clave se escribe una vez y la usan web y aplicación); ningún texto en el código ni en los *hooks*; errores por `code`. Lo que compone el servidor (notificaciones, resúmenes de actividad, `splitSummary`, nombres de categorías de sistema) llega ya traducido.
- **Accesibilidad**: el editor de reparto y la revisión de líneas son utilizables con teclado y lector de pantalla en la web y con VoiceOver y TalkBack en la aplicación (etiquetas de accesibilidad en avatares y controles sin texto); el semáforo de presupuestos no depende solo del color.
- **Resiliencia móvil**: `Idempotency-Key` en altas; en la web el formulario conserva su estado si falla la red; en la aplicación, el gasto rápido y el ticket se encolan y sobreviven a cerrar la aplicación o reiniciar el teléfono (§6.6).
- **Aplicación**: el flujo de captura (de pulsar «Escanear ticket» a tener la foto lista para subir) no bloquea la interfaz; la foto se prepara a 2560 px de lado mayor antes de subir; la cronología usa lista virtualizada.

### 10.2 Pruebas obligatorias

1. **Unitarias de dominio** (en `packages/modules/expenses/src/domain/`; se ejecutan una vez y valen para servidor, web y aplicación): se portan los tests de killbill (`finance`, `splits`, `splits-lines`, `splits.check-constraints` adaptado a «nunca negativo», `ledger`, `recurring`, `receipt`, `receipt-ocr-ai`, `bank-csv`, `csv`, `category-crud`, `category-read`) y se añaden casos con 3, 4 y 5 miembros, `PERCENT`, `SHARES`, líneas con varios asignados, prorrateo de la diferencia, plan de pagos y tutores. `currency` se porta a `@fogarr/core` (`packages/core/src/lib/money.test.ts`), porque el formateo y la conversión a céntimos viven allí. `ocr_parser` no se porta: es código muerto en killbill (solo lo importa su propio test). **Esta lista es la única fuente** de qué tests de killbill se portan; `00-vision-y-alcance.md` CE-06 remite a ella. Qué prueba o vector de fogarr cubre cada caso de esa lista, y qué diferencias son intencionadas, lo recoge la tabla de correspondencia [`docs/killbill/correspondencia-pruebas.md`](../killbill/correspondencia-pruebas.md) (no normativa: si discrepa, manda esta lista). Caso obligatorio del plan de pagos, que fija la diferencia con killbill (Anexo A.6): con saldos `{A: −70, B: −30, C: +60, D: +30, E: +10}` fogarr da **tres** pagos (B→D 30 por el emparejamiento exacto previo; después A→C 60 y A→E 10), mientras que el voraz simple de killbill da **cuatro** (A→C 60, A→D 10, B→D 20, B→E 10); con saldos `{A: −50, B: −30, C: +30, D: +50}` los dos algoritmos dan lo mismo (A→D 50, B→C 30). El test comprueba el resultado de fogarr y conserva el de killbill como referencia documentada. Los casos (entrada y salida esperada) se guardan como **vectores JSON de referencia** en `packages/modules/expenses/src/domain/__vectors__/*.json` (`04-convenciones.md` §4): los ejecutan las pruebas de dominio y sirven de oráculo a la migración desde killbill (punto 8), en especial el paso a céntimos de las líneas de ticket.
2. **Propiedades con datos generados**: Σ partes = importe; Σ saldos = 0; libro = fórmula directa; plan ≤ N − 1 pagos y deja todos los saldos a cero.
3. **Integración** (rutas probadas a través del cliente tipado del contrato, en memoria con `app.request` sobre la aplicación Hono, sin abrir un puerto): aislamiento con `expectTenantIsolation()`; por cada ruta de escritura, rol insuficiente (403) y módulo desactivado (404); hogar `SETTLING` (409); carrera de doble confirmación; doble materialización; serie que no puede crear su ocurrencia (un solo aviso tras varias ejecuciones, RF-GAS-51 CA13); reimportación.
4. ***Hooks* compartidos y componentes**: `useSplitEditor`, `useReceiptReview`, `useExpenseDraft`, `useExpenseFormKey` y `useReceiptScan` con un cliente de API simulado (son la prueba principal del editor de reparto y de la revisión de ticket); componentes web con interacción no trivial (Vitest + Testing Library, en `apps/web/src/modules/expenses/**/*.test.tsx`); pantallas de la aplicación con `jest-expo`, que comprueban solo que usan el *hook* y pintan sus estados.
5. **Extremo a extremo web** (Playwright, en `apps/web/e2e/expenses/`, viewport móvil y de escritorio, contra el servidor compilado sirviendo la web compilada): alta con ticket (OCR sustituido por un doble) y reparto por líneas entre 3; liquidar y confirmar; presupuesto; coste desde otro módulo. killbill no tenía ninguna prueba del flujo de ticket.
6. **Proveedores de OCR**: un test por proveedor de la forma de la petición, **incluido el formato de imagen enviado** (WebP a `gemini` y `openrouter`, JPEG convertido a `openai-compatible`, y el efecto de `FOGARR_OCR_IMAGE_FORMAT`; RF-GAS-22 CA6); conmutación ante cada tipo de fallo; reparación de truncado.
7. **MCP**: ejecución real de cada herramienta contra los servicios.
8. **Migración**: importación de una copia de killbill con verificación de saldos, contrastada con los vectores de referencia del punto 1.
9. **Contrato**: toda ruta de Gastos declara `module`, `permission` y `since`, y su permiso existe en el descriptor; `pnpm api:check` no detecta cambios incompatibles.
10. **Sin conexión**: `expenses.create` y `receipts.scan` ejecutadas dos veces con la misma `Idempotency-Key` producen un único efecto (un gasto, un escaneo y una sola llamada al proveedor; lo garantiza el servidor aunque la aplicación no encole `receipts.scan`); `expenses.create` con un `id` de cliente ya usado y el mismo contenido devuelve el existente; una creación encolada contra una categoría borrada o un hogar `SETTLING` acaba en «Pendientes» (prueba del núcleo de la aplicación con el cliente simulado).
11. **Dispositivo real** (lista de comprobación manual de cada versión de la aplicación, en un Android y un iPhone): fotografiar un ticket y repartirlo; gasto rápido en modo avión con la foto de su ticket, que llega y se lee al volver la conexión; recibir y abrir el aviso push de un pago por confirmar.

### 10.3 Orden de entrega

Sigue `05-clientes-y-api.md` §8, con el orden de fases de `0014` (la 5, de publicación en tiendas, va después de la 6). Dentro del módulo el orden de trabajo es: `domain/` con sus tests → esquemas y contrato → servicios e implementación de la API → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

| Fase de la arquitectura | Qué se entrega de Gastos | Criterio de salida |
|---|---|---|
| 2 · Web + Gastos + Listas + migración | Paquete `@fogarr/module-expenses` completo (dominio, contrato, *hooks*, textos), servidor, web con todos los requisitos **MVP** y `fogarr import-killbill`, probado en migraciones de ensayo | La web de fogarr alcanza la paridad con killbill, que sigue en producción. No depende de las tiendas |
| 3 · Carcasa de la aplicación | Nada propio. Gastos aparece en «Más» y se abre en la web | — |
| 4 · Listas y Gastos en la aplicación | Pantallas `web + app` de §6, widgets nativos, cámara del sistema o galería, avisos push y captura sin conexión (RF-GAS-75) | Un ticket fotografiado sin cobertura se procesa al volver la conexión, en un dispositivo real. Cerrar esta fase es necesario para apagar killbill, pero no basta: el corte es un hito propio, sin fecha (`0014`) |
| 6a · Núcleo para los módulos | Las herramientas MCP (RF-GAS-58) y el proveedor de costes (RF-GAS-57), con el servidor MCP y el servicio de costes del núcleo | Un agente crea un gasto con desglose, y un coste registrado en el núcleo crea su gasto |
| Posteriores | Requisitos **v1** restantes, entre ellos la pantalla de cámara propia (RF-GAS-21 CA5); cada pantalla `web + app` nueva se entrega en los dos clientes | — |

Definición de «terminado» para Gastos: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.

---

## 11. Preguntas abiertas para el usuario

1. **Alcance del corte MVP**. *Resuelta (`0008`, punto 3):* se quedan en el MVP la importación CSV, la exportación y la analítica (con el alcance de killbill); bajan a v1 «pasar a compartido» (RF-GAS-08), «cerrar para liquidar» (RF-GAS-42) y las herramientas MCP (RF-GAS-58). El proveedor de costes (RF-GAS-57) sigue en v1. *Ampliada (2026-12-20):* RF-GAS-58 y RF-GAS-57 se construyen en la fase 6a (`0014`).
2. **Menores y miembros sin cuenta**. *Resuelta (2026-12-09):* fuera del reparto por defecto; se añaden a mano o por pesos. Los tutores (RF-GAS-19) no entran en el MVP; siguen en v1 (confirmado el 2026-12-20) y ya existen. Texto original: por defecto quedan fuera del reparto y se añaden a mano o por pesos. ¿Te sirve, o prefieres directamente los tutores (RF-GAS-19) en el MVP?
3. **Diferencia entre líneas e importe**. *Resuelta (2026-12-09):* se prorratea en proporción. Texto original: se prorratea en proporción (RF-GAS-27) en vez de cargarla a una persona. ¿De acuerdo, o prefieres repartirla a partes iguales?
4. **Liquidaciones de 0 € y «Archivar historial»**. *Resuelta (`0008`, punto 5):* se descartan, junto con la lista de «actividad reciente sin pagar»; no se migran y el importador las lista en su informe (`A-SETTLEMENT-ZERO`).
5. **Quién puede tocar gastos ajenos**. *Resuelta (2026-12-09):* cualquier `MEMBER`, siempre que quede trazabilidad (registro de actividad: quién y qué cambió). Texto original: se conserva que cualquier `MEMBER` edite y borre cualquier gasto del hogar. ¿Lo restringimos al autor y a los administradores?
6. **Quién gestiona categorías y presupuestos**. *Resuelta (2026-12-10):* categorías solo `ADMIN`; presupuestos y etiquetas, cualquier `MEMBER`. Texto original: categorías solo `ADMIN` (como hoy), presupuestos cualquier `MEMBER`. ¿Correcto?
7. **Salida de un miembro con saldo pendiente**. *Resuelta (2026-12-09):* se permite y queda visible como «ex miembro». Texto original: se permite y queda visible como «ex miembro». ¿Prefieres impedir la salida hasta saldar?
8. **Presupuestos migrados**. *Resuelta (2026-12-18):* así. Texto original: propuesta: el último mes de cada categoría pasa a ser regla indefinida solo si es el mes de la migración o el anterior; el resto queda como histórico. ¿Vale? *Implementado así (aviso `A-BUDGET-SKIPPED` en el informe).*
9. **Partes negativas en datos antiguos**. *Resuelta (2026-12-18):* así. Texto original: fogarr no las admite. Si la importación en seco encuentra alguna, habría que corregir ese gasto en killbill antes de migrar. ¿Aceptable? *Implementado así (bloqueante `B-SPLIT-NEGATIVE`).*
10. **OCR síncrono**. *Resuelta (2026-12-10):* síncrono, esperando en pantalla; RF-GAS-77 no entra en el MVP. Texto original: la lectura ocurre dentro de la petición (hasta 60 s). ¿Te basta, o quieres poder salir de fogarr y recibir un aviso push cuando termine (RF-GAS-77)?
11. **Categorías nuevas de sistema** `pets`, `vehicle` y `home`. *Resuelta (2026-12-18):* en todos los hogares. Texto original: aparecerán en todos los hogares, también en los que no usen esos módulos. ¿Bien, o solo al activar cada módulo?
12. **Límite de OCR por hogar**. *Resuelta (2026-12-10):* 100 al día por hogar y 10 cada 5 minutos por usuario. Texto original: límite por hogar (100 al día) y por usuario (10 cada 5 minutos): ¿valores razonables para una instalación con claves de pago propias?
13. **Métodos de pago**. *Resuelta (2026-12-10):* `CASH`, `BIZUM`, `TRANSFER`, `OTHER`; no falta ninguno. Texto original: `CASH`, `BIZUM`, `TRANSFER`, `OTHER`, activables por hogar. ¿Falta alguno?
14. *Resuelta (no era para el usuario).* El núcleo ofrece `attachments.copyToHousehold` para pasar el ticket de un hogar a otro del mismo usuario (RF-GAS-08 CA6; `01-nucleo.md` RF-NUC-78), `recordCost` deja el coste `UNLINKED` con aviso si el proveedor rechaza con `PolicyError` o `ForbiddenError` (§8.1; `01-nucleo.md` RF-NUC-129) y el registrador MCP admite recursos y *prompts* (§5.6; RF-NUC-146).
15. **Qué pantallas quieres en el móvil**. *Resuelta (2026-12-18):* las que hay; no se añade ninguna. Texto original: en la aplicación están el inicio, el alta con ticket, el detalle y la edición, los saldos, las liquidaciones y los presupuestos. Analítica, series recurrentes, categorías, etiquetas, importación, exportación y ajustes quedan `solo web` (se abren en el navegador). ¿Echas en falta alguna en la aplicación, por ejemplo la analítica?
16. **Qué se puede hacer sin cobertura**. *Resuelta (2026-12-18):* suficiente. Texto original: solo apuntar un gasto rápido y fotografiar un ticket para leerlo después. Editar, borrar y saldar exigen conexión. ¿Suficiente?
17. **Texto de los avisos push**. *Resuelta (`0008`, punto 7):* activos con contenido genérico por defecto: el aviso dice solo «Gastos · Tienes un aviso nuevo» y el detalle se ve al abrir.
18. **Tickets en cola y purga de 24 h** (también para el núcleo). *Resuelta (2026-12-18):* se mantiene la purga a las 24 h. Texto original: un ticket subido desde la cola que nadie revisa en 24 h pierde su adjunto por la purga de adjuntos sin enlace. Alternativa: que el escaneo mantenga vivo el adjunto (enlazándolo a la entidad `receiptScan`) hasta que se guarde o se descarte, con una purga propia más larga. ¿Compensa?
19. **Invitados y aplicación**. *Sin objeto por ahora (`0008`, punto 4):* los hogares efímeros con invitados están aplazados sin fecha; la pregunta vuelve si se retoman.
20. **Cámara propia en la aplicación**. *Resuelta en lo que toca a Gastos (2026-12-20):* no es requisito del MVP; se usa la cámara del sistema o la galería y la pantalla propia es una mejora v1 (RF-GAS-21 CA5). Si es condición para apagar killbill sigue abierta en `00-vision-y-alcance.md` §10.
21. **Serie recurrente que falla**. *Resuelta (2026-12-20):* el aviso a los administradores pasa al MVP, solo dentro de fogarr (RF-GAS-51 CA13).
22. **Libro mayor de solo inserción**. *Resuelta (2026-12-20):* futuro, sin fecha; el asiento se sigue reemplazando (RF-GAS-34 CA6).
23. **Ticket en cola sin gasto y «Editar» en «Pendientes»**. *Resuelta (2026-12-20):* el primero se retira; el segundo queda en v1 (RF-GAS-75 CA3).
24. **Vista «Mis gastos» que junte varios hogares**. *Abierta:* hoy cada pantalla muestra un solo hogar (anexo B). ¿Hace falta?

---

## Anexo A · Algoritmos

Todo en céntimos. «Orden canónico» = miembros por `joinedAt` ascendente y `memberId` ascendente.

**A.1 `allocate(total, pesos)`** — mayor resto: `base[i] = floor(total · peso[i] / Σpesos)`; los céntimos que faltan se dan de uno en uno a los mayores restos; empates por orden canónico, siempre el mismo y sin rotar entre gastos (sesgo acotado y aceptado: RF-GAS-16 CA4). Para totales negativos se reparte el valor absoluto y se cambia el signo.

**A.2 Estrategias**

```
EQUAL(total, P)      = allocate(total, [1…1])            # P en orden canónico
SHARES(total, P, w)  = allocate(total, w)
PERCENT(total, P, p) = allocate(total, p)                # Σp = 10000
CUSTOM(total, P, v)  = v                                  # exige Σv = total
EXCLUSIVE(total, b)  = { b: total }
```

**A.3 `ITEMIZED(total, líneas, P)`**

```
para cada línea L:
  A = asignados(L) si no está vacío, si no P          # asignada a todo P = común
  si A ⊄ P: error RECEIPT_ASSIGNEE_INVALID
  T[A] += L.totalCents                                # un grupo por conjunto de asignados
diff = total − Σ T
si diff ≠ 0:
  si Σ T > 0 y todo T[g] ≥ 0: T += allocate(diff, T)  # prorrateo entre grupos (RF-GAS-27)
  si no, si Σ T > 0 y todo sub ≥ 0: extra = allocate(diff, sub)   # prorrateo entre participantes
  si no:                       T[P] += diff            # a partes iguales
para cada grupo g (en orden canónico de sus miembros):
  parte[g] += allocate(T[g], [1…1] sobre g)           # g en orden canónico
parte += extra                                        # solo en el segundo caso
# sub = las partes de los grupos SIN la diferencia (subtotal de cada participante)
si alguna parte < 0: error SPLIT_NEGATIVE
```

Prorratear entre grupos en proporción a su total es, en valores exactos, prorratear entre participantes en proporción a su subtotal; solo cambia dónde cae el redondeo. Sin ninguna línea asignada hay un único grupo, P, con `T[P] = total`, así que el resultado es **idéntico** a `EQUAL` (RF-GAS-26 CA6). Los grupos se comparan miembro a miembro en orden canónico (el más corto primero si uno contiene al otro); el orden solo decide empates de `allocate(diff, T)`.

**A.4 Reescalado de `CUSTOM`** al cambiar el importe: `allocate(nuevoTotal, tecleado)`, con `tecleado` = el `inputValue` de cada parte, que no cambia. Si alguna parte no lo tiene (gasto anterior a la revisión 24), `tecleado` = las partes guardadas; si suman 0, `EQUAL`, y las partes iguales pasan a ser lo tecleado. Como lo tecleado suma el importe con que se tecleó, `allocate(A, tecleado) = tecleado` y A → B → A es la identidad (RF-GAS-17 CA4).

**A.5 Entradas del asiento de un gasto**

```
para u en {pagador} ∪ titulares de partes:
  parte[u] = split[u]                      # con tutores (v1): la parte de un dependiente
                                           # se reasigna con allocate a sus tutores
  delta = (total si u es pagador, si no 0) − parte[u]
  si delta ≠ 0: emitir (u, delta)
exigir Σ delta = 0
```

Liquidación confirmada: deudor `+importe`, receptor `−importe`. Anulación: lo inverso.

**A.6 Plan de pagos del hogar**

```
proyectado[u] = saldo[u] + Σ pendientes que u ha declarado − Σ pendientes que u va a recibir
deudores   = proyectado < 0, de mayor a menor deuda; empate por orden canónico
acreedores = proyectado > 0, de mayor a menor crédito; empate por orden canónico
paso previo: mientras exista un deudor y un acreedor con el mismo importe exacto,
             emparejarlos (un solo pago cancela a los dos)
voraz: tomar el mayor deudor d y el mayor acreedor a
       x = min(|d|, a); emitir (d → a, x); restar; retirar a quien quede en 0
```

Produce como máximo N − 1 pagos. Hallar el mínimo absoluto es un problema NP-difícil; el voraz con paso previo es suficiente para un hogar. **Diferencia con killbill**: `resolveMyDebts` (`src/lib/finance.ts`) es el voraz **simple** (mayor deudor contra mayor acreedor), con banda muerta de 1 céntimo y devolviendo solo las deudas de quien consulta. fogarr añade el emparejamiento exacto previo (**NUEVO**), quita la banda muerta y devuelve el plan de todo el hogar. Por el paso previo, el plan de fogarr puede no coincidir con el que killbill muestra hoy para los mismos saldos (nunca tiene más pagos); los saldos son idénticos. Un caso de prueba fija la diferencia (§10.2, punto 1). Miembros con tutores no participan (su saldo es 0).

**A.7 Avance de una serie**: siguiente fecha = `addToPlainDate(fechaAncla, n · every · unidad)` con recorte al último día del mes, calculada siempre desde el ancla original (sin deriva).

---

## Anexo B · Matriz de paridad con killbill

Estado: **C** se conserva · **G** se generaliza o mejora · **D** se descarta.

### Gastos y reparto

| Función de killbill | Requisito de fogarr | Estado |
|---|---|---|
| Crear gasto compartido con descripción, importe, categoría, pagador, notas | RF-GAS-01 | C |
| Fecha del gasto = instante de alta, no editable | RF-GAS-02 | G: fecha civil informable y editable |
| Gasto personal privado, sin partes ni asiento | RF-GAS-03 | G: vive en el hogar `PERSONAL` |
| Editar y borrar gasto; cualquier miembro activo sobre cualquier gasto | RF-GAS-04, 05, §7 | C |
| Editar desde la web degrada la estrategia a `CUSTOM` | RF-GAS-04 | D: defecto; el cliente envía la estrategia |
| Listado mezclado con liquidaciones, filtros en cliente | RF-GAS-07 | G: en servidor, paginado, más filtros |
| Promocionar personal a compartido, irreversible | RF-GAS-08 | G (v1; fuera del MVP por `0008`): se eligen reparto y pagador; se revisa la categoría |
| Bloqueo en `SETTLING`/`ARCHIVED` solo en la interfaz y al crear | RF-GAS-09 | G: aplicado en servidor |
| Pagador cualquiera; inválido ignorado al crear | RF-GAS-10 | G: siempre validado |
| `EQUAL` entre todos los miembros activos | RF-GAS-11 | G: participantes explícitos |
| `CUSTOM` por importes | RF-GAS-12 | C (más validaciones) |
| Porcentajes enteros solo en la interfaz | RF-GAS-13 | G: estrategia persistida, puntos básicos |
| — | RF-GAS-14 pesos | NUEVO |
| `EXCLUSIVE` «favor para alguien» | RF-GAS-15 | C |
| Céntimo sobrante a los primeros miembros por `joinedAt` (desempate por `userId`) | RF-GAS-16 | C: el desempate pasa a `memberId`; la migración conserva el orden de killbill (`07` §4.3) |
| Recalcular según estrategia persistida; reescalado proporcional | RF-GAS-17 | C |
| `splitWithPartner`, heurísticas de dos miembros | — | D: restos retirados |
| Límite de importe solo en la interfaz | RF-GAS-01 | G: también en servidor |

### Ticket y OCR

| Función de killbill | Requisito de fogarr | Estado |
|---|---|---|
| Foto con cámara trasera | RF-GAS-21 | C en la web; G en la aplicación (cámara del sistema o galería; pantalla propia, v1) |
| Imagen sin comprimir (JPEG o PNG original), enviada dos veces, límite 8 MB; el OCR recibe el original | RF-GAS-21, RF-GAS-22 CA6 | G: compresión en cliente, una subida, límite del núcleo; se almacena en WebP y el OCR recibe WebP (JPEG convertido para `openai-compatible`) |
| Gemini → OpenRouter, un intento, cualquier fallo conmuta | RF-GAS-22 | G: lista configurable, proveedor compatible con OpenAI, tiempo máximo |
| Prompt y esquema JSON; sin `additionalProperties` para Gemini | RF-GAS-23, §5.4 | G: añade fecha, categorías del hogar y descuentos |
| Vallas de Markdown, reparación de truncado, «total sin líneas = fallo» | RF-GAS-23 | C (truncado ahora avisado) |
| Pantalla «Recibo detectado» con usar o descartar | RF-GAS-24 | C (también en edición) |
| Desglose editable; importe = suma de líneas | RF-GAS-25 | C (más líneas negativas a mano y vaciado); D: el importe propuesto es el total impreso y, sin él, la suma |
| Asignar líneas ½ / Yo / otro, solo con 2 miembros, calculado en cliente | RF-GAS-26 | G: subconjunto de N miembros, calculado en servidor, `ITEMIZED` real |
| Diferencia líneas/importe al primer miembro; partes negativas posibles | RF-GAS-27 | D la regla; sustituida por prorrateo sin negativos |
| Mensaje de error genérico y «Reintentar» reenviando el fichero | RF-GAS-28 | G: causas diferenciadas, reintento sin resubir |
| Progreso con porcentaje ficticio | RF-GAS-28 | D |
| Límite 10/5 min por usuario; 50/día por espacio para invitados; en memoria | RF-GAS-29 | G: persistente, por hogar para todos |
| OCR sin trazabilidad | RF-GAS-30 | NUEVO |
| OCR obligatorio de facto | RF-GAS-31 | G: desactivable |
| Alta y edición con comportamientos distintos | RF-GAS-32 | D: un solo componente |
| `GET …/receipt-lines` | RF-GAS-33 | C |
| Imagen en `public/uploads`, pública, huérfana al borrar | RF-GAS-06, §8.2 | D: adjuntos autenticados del núcleo |
| `receiptUrl` como cadena libre sin validar | §4.3 | D |
| `ocr_parser.ts` (expresiones regulares) | — | D: código muerto |

### Saldos y liquidaciones

| Función de killbill | Requisito de fogarr | Estado |
|---|---|---|
| Libro mayor de suma cero, idempotente, en la misma transacción | RF-GAS-34 | C |
| Saldo = suma de entradas; solo miembros activos | RF-GAS-35 | G: incluye ex miembros con saldo |
| Doble motor de saldos y conciliación manual | RF-GAS-34 CA5 | D: un motor y un test automático |
| «A quién debo»: voraz simple, solo mis deudas | RF-GAS-36, Anexo A.6 | G: plan global del hogar, con emparejamiento exacto previo (NUEVO); el plan puede diferir del de killbill con los mismos saldos |
| Banda muerta de ±1 céntimo | RF-GAS-35 CA3 | D |
| Liquidación declarada por el deudor, `PENDING` | RF-GAS-37 | C |
| Importe libre respecto a la deuda | RF-GAS-37 CA1 | C |
| Confirmar o rechazar solo el receptor; estados finales | RF-GAS-38 | C (con motivo y control de carrera) |
| Editar importe y método de una pendiente; solo el deudor (`fromUserId`) | RF-GAS-39 | G: también la fecha (NUEVO); pueden el deudor, quien la registró y `ADMIN`+ |
| Sin cancelación ni anulación | RF-GAS-39, 40 | NUEVO |
| — | RF-GAS-41 pagos por receptor o administrador | NUEVO |
| Métodos `CASH`, `BIZUM`, `TRANSFER` | RF-GAS-37 | G: añade `OTHER`, activables por hogar |
| Liquidación de 0 € «Archivar historial» | — | D: artificio; descarte confirmado por el usuario (`0008`, punto 5) |
| «Actividad reciente sin pagar» y cortes por última liquidación | RF-GAS-56 CA1 | D: dos criterios incoherentes |
| «Cerrar para liquidar»: solo las deudas de quien pulsa | RF-GAS-42 | G (v1; fuera del MVP por `0008`): plan completo |
| Liquidar y confirmar en espacios archivados | RF-GAS-09 | D: archivado es solo lectura en todo fogarr |
| Historial y detalle; «Gastos cubiertos» | RF-GAS-43 | C sin «gastos cubiertos» (D, `settlementId` obsoleto) |
| Pendientes no descontadas de la deuda mostrada | RF-GAS-35 CA4 | G |

### Categorías, etiquetas, presupuestos, recurrentes

| Función de killbill | Requisito de fogarr | Estado |
|---|---|---|
| Tres capas sistema / espacio / personal, resolución por `key` | RF-GAS-44 | C (lo personal es el hogar personal) |
| 8 categorías de sistema | RF-GAS-44 | G: + `pets`, `vehicle`, `home` |
| CRUD con emoji, icono lucide, paleta cerrada, reordenar, duplicar | RF-GAS-45 | C |
| Borrado con reasignación y 409 por presupuestos | RF-GAS-46 | C |
| Columnas `color`, `bgColor`, `labelEn` | — | D: muertas; i18n por clave |
| Etiquetas: crear, listar, borrar, asociar | RF-GAS-47 | G: editar, unicidad, filtro, en el alta |
| Presupuesto mensual por categoría, común y personal, semáforo | RF-GAS-48 | C |
| Solo el mes en curso; no se renueva; no se borra | RF-GAS-49 | G |
| `Budget.periodType` `WEEK`/`YEAR`/`CUSTOM` sin uso | RF-GAS-76 | D ahora; futuro |
| Recurrente semanal/mensual/anual desde el gasto | RF-GAS-51 | C |
| Materialización al abrir el panel; `POST /api/expenses/recurring` | RF-GAS-51 | D el mecanismo; trabajo planificado |
| Reclamación condicional, máximo 60, fecha programada | RF-GAS-51 | C |
| Deriva de fin de mes | RF-GAS-51 CA2 | D: defecto |
| Plantilla + serie con datos duplicados | §4.2 | G: la serie es la única fuente |
| Sin pantalla de series | RF-GAS-52 | NUEVO |

### Importación, exportación, analítica, MCP

| Función de killbill | Requisito de fogarr | Estado |
|---|---|---|
| Importación CSV en cliente, mapeo con memoria, vista previa | RF-GAS-53 | C |
| Solo a gastos personales | RF-GAS-53 CA5 | G: al hogar actual |
| Huella que colapsa movimientos idénticos | RF-GAS-53 CA3 | G |
| Exportación CSV de compartidos con `mi_parte` | RF-GAS-54 | G: fechas, etiquetas, columna por miembro, personal |
| Protección contra inyección de fórmulas | RF-GAS-54 CA3 | C |
| Analítica: 6 meses, categorías, saldo, top 5, top 15 productos | RF-GAS-55 | G: servidor, rango, por miembro, personal |
| Panel: saldo, confirmar pagos, resumen del mes, recientes | RF-GAS-56 | C (widgets, en web y en aplicación) |
| Vista conjunta de gastos personales y compartidos: listado y panel con tres lentes («Todo», «Común» y «Personal») | — | D (pérdida aceptada en el MVP, decisión D15 del 2026-12-11): en fogarr lo personal vive en su propio hogar `PERSONAL` (RF-GAS-03) y cada pantalla de Gastos muestra un solo hogar; para ver lo personal se cambia de hogar con el selector. No hay vista «Mis gastos» que junte varios hogares; si hace falta, será un requisito nuevo (v1 o posterior), sin fecha |
| Solo web adaptable; sin aplicación en tiendas, sin push y sin uso sin conexión | §6, §6.6, §8.4, RF-GAS-75 | NUEVO: aplicación de Android e iOS con cámara del sistema, avisos push y captura sin conexión |
| MCP: 7 herramientas de gastos y liquidaciones, 3 de consulta, `parse_receipt` | RF-GAS-58 | G (v1; fuera del MVP por `0008`): hogar explícito, líneas y adjunto en el alta |
| MCP por HTTP interno a `localhost` | RF-GAS-58 | D (v1): llamada directa a servicios |
| Token MCP no revocable con acceso total | Núcleo | D: claves de API del núcleo |
| `ping`, `list_spaces`; herramientas de listas | Núcleo / `lists` | Fuera de este módulo |
| MCP: 2 recursos (`spaces`, `budget-summary`) y 3 *prompts* (`monthly_report`, `settle_up_guide`, `shopping_trip`) | §5.6, `01-nucleo.md` RF-NUC-146, `03-listas.md` §5.3 | G (v1): `spaces` → núcleo (`fogarr://households`); `budget-summary`, `monthly_report` y `settle_up_guide` → Gastos; `shopping_trip` → Listas |
| Purga de espacios archivados por *cron* externo | Núcleo | Fuera de este módulo |
| Divisa `currency`/`minorUnit` decorativa | §4.2 | G: moneda del hogar, usada al formatear |

---

## Anexo C · Migración desde killbill

**Resumen no normativo.** La única fuente normativa de la migración es `07-migracion-desde-killbill.md` (apartados 3, 4.4 a 4.12, 6 y 8): reglas de transformación campo a campo, control previo, verificación e informe. Este módulo fija solo el **modelo de destino** (§4.2). Si este resumen y `07` discrepan, manda `07`; si `07` usa una columna que no existe en §4.2, es un error de `07`.

Lo que Gastos aporta a `apps/server/scripts/import-killbill/` y lo que un lector de este módulo debe saber:

- **Funciones de dominio reutilizadas** (nunca reimplementadas en la herramienta): la función de asientos (regenera el libro), `normalizeTagName`, el reparto `EQUAL` por orden canónico (para materializar gastos sin partes) y la fórmula de saldos (verificación).
- **Partes**: se copian tal cual, sin recalcular. Las negativas bloquean la importación (pregunta 9). Los gastos personales reciben una parte por el total (`07` §4.6).
- **`splitStrategy`**: se infiere siempre a partir de líneas y partes; el valor guardado en killbill no es fiable (kb03 §11.5). Solo afecta a recálculos futuros (RF-GAS-17). Regla e informe de cambios: `07` §4.5.
- **Categoría nula** → `other`. Categorías y etiquetas de otro ámbito se clonan en el hogar del gasto (`07` §3.5); las etiquetas se fusionan por `nameNormalized` en todos los hogares (`07` §4.12).
- **Líneas de ticket**: `lineTotal` → `totalCents`; `assignedToId` → una fila de `expenses_receipt_line_assignee` (`07` §4.7).
- **Liquidaciones**: las tres de killbill por nombre; `createdByMemberId` = deudor; `resolvedAt = updatedAt` y `resolvedByMemberId` = receptor en las resueltas. **Las de importe 0 no se migran** (`CHECK (amountCents > 0)`, RF-GAS-37 CA5): se listan en el informe con `A-SETTLEMENT-ZERO` (`07` §4.8; descarte confirmado en `0008`, punto 5).
- **Presupuestos**: cada fila mensual pasa a ser una regla de un mes; la más reciente de cada categoría queda indefinida solo si es del mes de la migración o del anterior (`07` §4.10; pregunta 8).
- **Series**: contenido y partes tomados del gasto plantilla; `interval` → `unit` + `every = 1`; `isActive` → `status`; sin plantilla → `ENDED` (`07` §4.11).
- **Libro mayor**: no se copia; se regenera y se compara al céntimo con el de killbill, incluidos ex miembros (`07` §4.9 y §8.6, V-1 y V-2). Si falla, la importación entera se revierte.
- **Orden canónico**: la migración deshace los empates de `joinedAt` para que el orden de fogarr coincida con el de killbill (`07` §4.3; RF-GAS-16).
- **Tickets**: `receiptUrl` → adjunto del núcleo con `role: "receipt"` (`07` §6). No hay datos de OCR que migrar.
