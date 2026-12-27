# 07 · Migración desde killbill

> Plan de migración de datos de killbill a fogarr. No sigue el formato de módulo.
> Normativa aplicable: `docs/arquitectura/01-stack.md` (§4, §5, §6), `02-arquitectura-modular.md` (§2), `03-tenancy-y-seguridad.md` (§2, §5, §7, §8.5), `04-convenciones.md` (§5, §7, §8) y `05-clientes-y-api.md` (§2, §4, §6, §8.1), en su revisión 3 (`docs/decisiones/0003-servidor-hono-y-web-vite.md`). Origen descrito en `docs/killbill/01..06` y en `prisma/schema.prisma` de killbill.
>
> **Quién manda en qué (revisión 3).** El **modelo de destino** (tablas, columnas, tipos y restricciones) lo fijan las especificaciones de módulo: `01-nucleo.md` §4, `02-gastos.md` §4.2 y `03-listas.md` §4. Las **reglas de transformación** (qué fila de killbill acaba en qué fila de fogarr y con qué valores) las fija **este documento**, que es la única fuente normativa de la migración: el anexo C de `02-gastos.md`, el §4.8 de `03-listas.md` y el §8.4 de `01-nucleo.md` son resúmenes que remiten aquí. Si un nombre de columna de este documento no coincide con el de la especificación del módulo, es un error de este documento y se corrige aquí.
>
> Marcas: **[S]** supuesto que no depende de otra especificación y sigue pendiente de confirmar (lista en el apartado 11) · **NUEVO** comportamiento que no existe en killbill.
>
> **Revisión 2 (web + Android + iOS).** La migración es una operación **solo de servidor**: no añade procedimientos al contrato `/api/v1` ni pantallas a la web o a la aplicación móvil. Lo que la nueva arquitectura cambia para este documento (rutas de código del monorepo, ausencia de PWA y de Web Push, emparejamiento de dispositivos, sincronización de la aplicación) está recogido en cada apartado y resumido en el apartado 12.
>
> **Cambio de servidor (decisión 0003).** El servidor pasa a ser un proceso Node con Hono y la web, una SPA de React + Vite (`apps/web`) que ese mismo servidor sirve como ficheros estáticos. Para la migración no cambia ninguna regla de transformación, verificación ni paso del corte con efecto sobre los datos: cambia **cómo se empaqueta y se ejecuta la herramienta** (CLI compilada con esbuild, sin `tsx` en el contenedor, y `mysql2` solo en la imagen `importer`; apartados 8.1 y 9) y cómo se prueba la lectura por la API (8.6). La web sigue autenticándose con la cookie de sesión del mismo origen y la aplicación, con su credencial de dispositivo.
>
> **Decisiones de alcance (`docs/decisiones/0008-decisiones-de-alcance.md`, 2026-12-08).** Cambian tres cosas de este documento. (1) **El corte ya no se hace con la web sola**: killbill sigue en producción hasta el final de la fase 4 (aplicación con Listas y Gastos) y la migración definitiva se ejecuta entonces; antes solo hay migraciones de ensayo (apartados 9 y 12). (2) **Los hogares efímeros con invitados quedan aplazados sin fecha**: los espacios `EPHEMERAL` de killbill se migran como hogares `GROUP` archivados (4.1 y 4.3). (3) **Las liquidaciones de 0 € y «Archivar historial» se descartan**, confirmado por el usuario: no se migran y se listan en el informe (4.8). Además, el servidor MCP baja a v1.
>
> **Revisión del 2026-12-20 ([`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md)).** Sustituye al punto (1) anterior en el momento: **el corte es un hito propio, sin fecha ni fase** (apartado 9). Exige, entre otras cosas, la exportación por hogar (RF-NUC-134), que usa la marcha atrás (9.6). La réplica de Listas con `/sync` (RF-NUC-161), en la que se apoya 4.13, dejó de ser condición el 2026-12-25: sigue pendiente, sin bloquear. El servidor MCP se construye en la fase 6a: puede existir ya o no el día del corte, que no lo espera (5 y 9.5).

## 1. Objetivo y principios

fogarr sustituye a killbill. La migración se considera correcta solo si:

1. **Ningún saldo cambia.** El saldo de cada miembro en cada espacio es idéntico, al céntimo, antes y después.
2. **No se pierde historia económica**: gastos, partes, líneas de ticket, liquidaciones, presupuestos, series recurrentes, etiquetas y categorías.
3. **Los tickets fotografiados siguen viéndose** desde su gasto.
4. **Nadie cambia de contraseña.**
5. **killbill no se toca**: la herramienta solo lee del origen. La marcha atrás consiste en volver a encender killbill.

Principios de diseño:

| Principio | Consecuencia |
|---|---|
| Las partes (`Split`) persistidas son la verdad contable | Se copian tal cual. **Nunca** se recalculan a partir de `splitStrategy` ni de las líneas de ticket |
| El libro mayor es derivable | No se copia: se regenera en destino y se usa como prueba de paridad |
| Identificadores conservados | Toda fila migrada conserva su `id`; las filas nuevas llevan identificador determinista (apartado 3.1). Es lo que hace idempotente la importación |
| Las credenciales efímeras no se migran | Invitaciones y sesiones se reemiten. Los tokens MCP se sustituyen por claves de API cuando exista el servidor MCP (v1, fase 6a). Los enlaces de invitado no se reemiten: la entrada de invitados está aplazada |
| Anomalía contable = parada | Un dato que impide garantizar la paridad detiene la importación antes de escribir nada |
| Sin efectos secundarios | La importación no emite eventos, no envía notificaciones (ni dentro de la aplicación, ni push, ni correo) y no encola trabajos |
| Solo servidor | La herramienta es un comando de la CLI del servidor. No pasa por `/api/v1`, no cambia el contrato ni `API_REVISION` y no existe como pantalla en ningún cliente. Los datos migrados se ven igual en la web y en la aplicación porque ambas leen la misma API |

## 2. Alcance

| Se migra | No se migra (detalle y motivo en el apartado 5) |
|---|---|
| `User`, `Couple`, `Membership` | `InviteCode`, `GroupInvite`, `Couple.code`, `Membership.guestTokenHash` |
| `Category` (personalizadas; las de sistema se mapean), `Tag`, `ExpenseTag` | `Account`, `LedgerTransaction`, `LedgerEntry` (se regeneran) |
| `Expense`, `Split`, `ReceiptLineItem` (su `assignedToId` pasa a `expenses_receipt_line_assignee`) | Sesiones JWT y tokens MCP |
| `Settlement` (salvo las de importe 0, apartado 4.8) | `User.pin`, `Category.color`/`bgColor`/`labelEn`, `minorUnit`, `Expense.settlementId` |
| `Budget` (mensuales), `RecurringSeries` (con sus partes en `expenses_recurring_split`) | Ficheros huérfanos de `public/uploads` |
| `ShoppingList`, `ShoppingListItem` (la siembra de `lists_item_history` está aplazada: 4.13 y 8.7) | Configuración (`JWT_SECRET`, claves de OCR): se reconfigura a mano (apartado 9.2) |
| Imágenes de ticket referenciadas por `Expense.receiptUrl` | Datos de OCR (killbill no los persiste) |

## 3. Reglas generales de transformación

### 3.1 Identificadores

| Fila de destino | Identificador |
|---|---|
| Migrada uno a uno | El `id` de killbill sin cambios (cuid; las `Membership` del *backfill* de la fase 1 tienen un SHA-224 de 56 caracteres hexadecimales, válido como cadena) |
| Hogar personal de un usuario | `p_<userId>` |
| Miembro del usuario en su hogar personal | `pm_<userId>` |
| Miembro sintético (usuario referenciado en un espacio sin fila `Membership`) | `mx_<coupleId>_<userId>` |
| Categoría o etiqueta clonada en otro hogar (apartado 3.5) | `<idOriginal>_<householdId>` |
| Adjunto de ticket | `kb_` + los 40 primeros caracteres hexadecimales de `sha256("<householdId>/<nombreDeFichero>")` (43 caracteres siempre; uno por fichero y hogar, apartado 6) |
| Cuenta de credenciales (`core_account`) | `cred_<userId>` |
| Parte materializada de un gasto sin partes o personal (apartado 4.6) | `sp_<expenseId>_<memberId>` |
| Asignado de una línea de ticket (`expenses_receipt_line_assignee`) | `la_<lineItemId>` (killbill solo admite un asignado por línea) |
| Parte de una serie recurrente (`expenses_recurring_split`) | `rs_<seriesId>_<memberId>` |
| Huella de un gasto importado y después compartido (`expenses_import_tombstone`) | `it_<expenseId>` |
| Entrada del historial de artículos (`lists_item_history`) | `lh_<householdId>_<16 primeros hex de sha256(normalizedName)>` |

Ninguna fila creada por la importación usa identificadores aleatorios: relanzarla produce exactamente las mismas claves.

**Requisito sobre el contrato de la API.** Los identificadores migrados no son todos cuid: hay cuid de la primera generación, hashes hexadecimales de 56 caracteres y claves deterministas con guiones bajos (`p_…`, `pm_…`, `mx_…`, `sp_…`, `la_…`, `rs_…`, `it_…`, `lh_…`, `kb_…`, `cred_…`). Los esquemas zod del contrato (`packages/*/src/contract`) tratan todo identificador de un recurso **existente** (parámetros de ruta, referencias en el cuerpo, salidas) como cadena opaca no vacía de hasta **64** caracteres. Por eso ninguna clave que la herramienta compone y que un cliente pueda enviar como entrada puede pasar de 64: con los cuid de 25 caracteres de killbill, las más largas son la de un miembro sintético (`mx_<coupleId>_<userId>`, 54) y la de una categoría o etiqueta clonada en un hogar personal (`<idOriginal>_p_<userId>`, 53); la de una `Membership` del *backfill* tiene 56, y la del adjunto de ticket, que dependía de la longitud del nombre del fichero (`kb_<uuid>_<householdId>` llegaba a 67), lleva un hash de longitud fija. Las claves internas que ninguna ruta recibe (`sp_…`, `rs_…`, `la_…`) pueden ser más largas. La validación estricta de formato cuid2 de `04-convenciones.md` §2 se aplica solo al `id` que genera el cliente en las creaciones `offline: true`. De lo contrario, la web y la aplicación recibirían 422 al abrir un hogar personal o un gasto migrado (riesgo R-19).

### 3.2 De usuario a miembro

En killbill los datos apuntan a `User`; en fogarr, a `Member` **del hogar de la fila**. Función única de la herramienta:

```ts
memberOf(householdId: string, userId: string): string   // devuelve memberId; lanza si no puede resolver
```

Resolución, en orden: (1) `Membership` con ese `(groupId, userId)` → su `id`; (2) hogar personal del usuario → `pm_<userId>`; (3) no existe pertenencia pero una fila contable lo referencia → se crea un miembro sintético `mx_...` con `status = REMOVED`, `role = MEMBER`, `joinedAt` = fecha de la fila más antigua que lo referencia, y se anota como aviso `A-MEMBER-SYNTH`. Para columnas de autoría o asignación (borrado `SetNull`) el caso (3) no crea miembro: la columna queda a `NULL`.

### 3.3 De ámbito «grupo XOR personal» a hogar

killbill usa pares de columnas anulables (`coupleId`/`groupId` y `ownerId`). fogarr exige `householdId NOT NULL`:

| Origen | `householdId` de destino |
|---|---|
| Columna de grupo informada | Ese `Couple.id` |
| Columna de grupo `NULL` y `ownerId` informado | `p_<ownerId>` (hogar personal) |
| Ambas informadas (violación del XOR, posible porque no hay `CHECK`) | Gana el grupo. Aviso `A-XOR-BOTH` |
| Ninguna informada y no es categoría de sistema | Fila huérfana: no se migra si nadie la referencia (aviso `A-XOR-NONE`); si la referencian, se clona en el hogar de cada referencia |
| `ownerId` de un usuario invitado (`isGuest = true`), que no tiene hogar personal | Bloqueante `B-GUEST-PERSONAL` (apartado 4.1) |

Esta tabla es la **única regla** para las violaciones del XOR y vale para todas las entidades con el par de columnas (categorías, etiquetas, presupuestos, series, gastos y listas). `03-listas.md` §4.8 remite a ella: una lista con las dos columnas informadas va al hogar del grupo; una lista sin ninguna no la referencia nadie, así que se omite con `A-XOR-NONE` y sus elementos con ella.

La visibilidad `PERSONAL`/`SHARED` de `Expense` desaparece como columna: se traduce en el hogar de destino. Si `visibility` y `coupleId` se contradicen (`SHARED` sin espacio o `PERSONAL` con espacio), decide `coupleId` y se anota `A-VISIBILITY`.

### 3.4 Importes, moneda, fechas y texto

- **Importes**: ya son enteros en céntimos; se copian sin operar. Solo cambia el nombre (`amount` → `amountCents`).
- **Moneda**: `currency` se conserva; `minorUnit` se descarta. Control previo bloqueante: toda fila debe tener `currency = 'EUR'` y `minorUnit = 2` (en killbill ningún código escribe otro valor).
- **Instantes** (`createdAt`, `updatedAt`, `joinedAt`, `checkedAt`, `archivedAt`…): `DATETIME(3)` de MySQL sin zona, escrito por Prisma en UTC → `timestamptz(3)` interpretándolo como UTC. La herramienta abre la conexión MySQL con `timezone: "Z"` y `dateStrings: true` para que el controlador no aplique la zona de la máquina.
- **Fechas civiles** (`Expense.date`, `Settlement.date`, `RecurringSeries.nextRunDate`, periodos de `Budget`): instante UTC → fecha civil en la zona indicada con `--timezone` (por defecto `Europe/Madrid`), como fija `04-convenciones.md` §8.5. El informe incluye el histograma de horas UTC de `Expense.date` para detectar cambios de día inesperados (apartado 10, R-06).
- **Texto**: `utf8mb4` → UTF-8 sin transformación. Se eliminan los bytes `NUL` si aparecen (PostgreSQL no los admite) con aviso `A-NUL`.
- **Tablas sin `updatedAt`** (`Couple`, `User`, `LedgerEntry`): `updatedAt = createdAt`.

### 3.5 Referencias que cruzan hogares

En killbill un gasto compartido puede apuntar a una categoría o etiqueta personal de su dueño (rarezas R-15 y R-34 de la documentación de killbill). En fogarr sería una referencia entre hogares, prohibida. Regla: si la categoría o etiqueta referenciada no es de sistema y pertenece a otro hogar, se busca en el hogar del gasto una con la misma `key` (categoría) o el mismo `nameNormalized` (etiqueta, apartado 4.12); si no existe, **se clona** allí con identificador determinista y se repunta la referencia. Aviso `A-CROSS-REF` con el recuento. Lo mismo se aplica a `Budget.categoryId` y `RecurringSeries.categoryId`.

## 4. Mapa entidad a entidad y campo a campo

### 4.1 `Couple` → `core_household`

| killbill | fogarr | Transformación |
|---|---|---|
| `id` | `id` | Igual |
| `name` | `name` | Si es `NULL`: «Mi hogar» (`HOME`), «Mi grupo» (`GROUP`), «Mi viaje» (espacio `EPHEMERAL` de origen) |
| `type` | `type` | `COUPLE` → `HOME`; `GROUP` → `GROUP`; `EPHEMERAL` → `GROUP`, archivado (véase «Espacios efímeros» abajo); `INDIVIDUAL` no debería existir como fila (bloqueante `B-SPACE-INDIVIDUAL` si aparece) |
| `status` | `status` | Igual (`ACTIVE`, `SETTLING`, `ARCHIVED`). Un espacio `EPHEMERAL` de origen queda siempre `ARCHIVED` |
| `archivedAt`, `expiresAt`, `createdAt` | ídem | Instantes. En un espacio `EPHEMERAL` de origen: `archivedAt` es el de origen o, si era `NULL`, el instante de la importación; `expiresAt` queda a `NULL` |
| `createdById` | `createdByUserId` | Igual |
| `code` | — | No se migra |
| — | `timezone` | `--timezone` (por defecto `Europe/Madrid`) |
| — | `currency`, `locale` | `EUR`, `es` |
| — | `updatedAt` | `createdAt` |
| — | `syncRevision` | Valor inicial del esquema en una instancia vacía. Si la instancia ya tenía dispositivos emparejados, véase 8.3 («Réplicas de la aplicación») |

Además, por cada hogar se insertan las filas de `core_household_module` según `defaultEnabled[type]` de la política del núcleo (un `HOME` recibe todos los módulos; un `GROUP`, los suyos, también cuando procede de un espacio efímero).

**Espacios efímeros** (decisión `0008`, punto 4). fogarr no crea hogares `EPHEMERAL` ni miembros `GUEST` mientras esa función siga aplazada, así que la migración tampoco los crea. Cada espacio `EPHEMERAL` de killbill, esté como esté en el origen, se migra como un hogar `GROUP` en estado `ARCHIVED`: conserva `id`, nombre, miembros, gastos, partes, liquidaciones y tickets, y sus saldos entran en la verificación como los de cualquier otro hogar. `expiresAt` no se conserva (la restricción `CHECK` solo lo admite en `EPHEMERAL`); su valor de origen se anota en el informe. Sus invitados pasan a `LIMITED` (4.3). Cada hogar convertido se lista con el aviso `A-EPHEMERAL-ARCHIVED` (hogar, estado y `expiresAt` de origen, saldos pendientes), para que el usuario sepa cuáles quedaron de solo lectura con deudas abiertas; un `OWNER` puede reabrirlo después como un `GROUP` normal (`01-nucleo.md` RF-NUC-25). Si en el origen hay más de un espacio `COUPLE`, todos pasan a `HOME` (decisión abierta 2 de `03-tenancy-y-seguridad.md`); el informe los lista para que el usuario desactive módulos o los archive.

**Hogares personales (no existen en el origen).** Por cada `User` con `isGuest = false` se crea un hogar `PERSONAL` (`id = p_<userId>`, `name = "Personal"`, `status = ACTIVE`, `createdByUserId = userId`, `createdAt = User.createdAt`) con un único miembro `pm_<userId>` de rol `OWNER`, y sus módulos por defecto. Recibe los gastos, categorías, etiquetas, presupuestos, series y listas personales del usuario.

**Invitados con datos personales.** Un usuario con `isGuest = true` no recibe hogar personal (`01-nucleo.md` RF-NUC-20). Si alguna fila con `ownerId` informado y sin columna de grupo pertenece a un invitado (lista, etiqueta, categoría, presupuesto, serie o gasto personal), no tiene destino: bloqueante `B-GUEST-PERSONAL`, con la lista de filas. Se espera cero casos, porque la interfaz de killbill no ofrece lo personal a los invitados; si aparece alguno se resuelve en killbill (convirtiendo al invitado en cuenta o borrando esos datos) y se repite la simulación. Un invitado que se convierte en cuenta **después**, ya en fogarr, recibe su hogar `PERSONAL` en ese momento (`01-nucleo.md` RF-NUC-52, hoy en prioridad «futuro»: mientras siga aplazado, un invitado migrado conserva su historial pero no puede entrar).

### 4.2 `User` → `core_user` + `core_account`

| killbill | fogarr | Transformación |
|---|---|---|
| `id` | `core_user.id` | Igual |
| `name` | `name` | Igual |
| `email` | `email` | En minúsculas y sin espacios. Colisión tras normalizar → bloqueante `B-EMAIL-DUP`. Un usuario sin correo (posible en invitados) no recibe cuenta de credenciales ni puede entrar: aviso `A-NO-EMAIL` |
| `isAdmin` | `isInstanceAdmin` | Igual al crear la cuenta. Reimportar no la cambia: desde entonces lo decide `/admin/users` (RF-NUC-18) |
| `isGuest`, `upgradedAt`, `createdAt` | ídem | Igual |
| `avatar` | `core_member.avatar` de **cada** miembro del usuario | El emoji vive en el miembro; `core_user.image` queda a `NULL`. Un avatar que no es un emoji (ruta de imagen en `/uploads`) **no se migra**: el miembro queda sin avatar y se anota `A-AVATAR-IMAGE`; pasarlo a adjunto queda con la fase 6 (8.7) |
| `password` | `core_account.password` | Apartado 7 |
| `pin` | — | No se migra (ningún código de killbill lo lee) |
| — | `emailVerified` | `true` (confirmado el 2026-12-20): la cuenta ya se usaba; evita exigir una verificación para la que puede no haber SMTP |
| — | `locale` | `NULL` (se resuelve por la cadena habitual) |

Si no queda ningún usuario con `isInstanceAdmin = true`, bloqueante `B-NO-ADMIN`.

### 4.3 `Membership` → `core_member`

| killbill | fogarr | Transformación |
|---|---|---|
| `id` | `id` | Igual |
| `groupId` | `householdId` | Igual |
| `userId` | `userId` | Igual |
| — | `displayName` | `User.name` |
| — | `avatar` | `User.avatar` |
| `role` | `role` | `OWNER`/`ADMIN`/`MEMBER` iguales. `GUEST` pasa siempre a `LIMITED` con aviso `A-GUEST-ROLE`: ningún hogar de destino es `EPHEMERAL` (4.1), único tipo que admitiría ese rol |
| `status` | `status` | Igual. **Se migran también `LEFT` y `REMOVED`**: la contabilidad histórica los referencia |
| `leftAt`, `createdAt`, `updatedAt` | ídem | Exactos |
| `joinedAt` | `joinedAt` | Exacto, salvo empates dentro de un mismo hogar (véase «Orden canónico» abajo) |
| `guestTokenHash` | — | `NULL`: no se migra ni se regenera (apartado 5) |

**Orden canónico (desempate).** El céntimo sobrante de un reparto va a los primeros miembros en orden canónico. killbill ordena por `joinedAt` ascendente y, a igualdad, por `userId` (`src/lib/membership.ts`); fogarr, por `joinedAt` y, a igualdad, por `Member.id` (`01-nucleo.md` RF-NUC-30, `02-gastos.md` RF-GAS-16). `Member.id` es el `Membership.id`, que en las filas del *backfill* es un hash y **no** conserva el orden de `userId`; y el *backfill* fijó `joinedAt = User.createdAt`, de modo que los empates son posibles. Regla: en cada hogar, la herramienta ordena todas las pertenencias (activas o no) por `(joinedAt, userId)`, que es el orden de killbill, y recorre la lista; si un `joinedAt` no es estrictamente posterior al migrado para la fila anterior, lo sustituye por el de la fila anterior **más 1 ms**. El resultado es una secuencia estrictamente creciente cuyo orden por `(joinedAt, Member.id)` coincide con el de killbill, sin tocar la regla de desempate de fogarr. Cada fila ajustada se anota en el aviso `A-JOINEDAT-TIE` (hogar, miembro, milisegundos añadidos). Sin empates no se altera nada. Los miembros de los hogares personales no se ven afectados (un solo miembro).

Controles: un hogar `ACTIVE` sin miembros activos se migra y se anota (`A-EMPTY-SPACE`); un hogar sin `OWNER` activo recibe como `OWNER` a su miembro activo más antiguo (`A-OWNER-PROMOTED`), porque fogarr exige al menos uno.

### 4.4 `Category` → `expenses_category`

| killbill | fogarr | Transformación |
|---|---|---|
| Filas de sistema (`isSystem`, sin grupo ni dueño) | — | **No se copian.** Se mapean por `key` a las categorías de sistema que siembra el módulo de Gastos. Si falta una `key` en destino → bloqueante `B-SYSCAT-MISSING` |
| `id`, `key`, `emoji`, `icon`, `hex`, `sortOrder`, `createdAt`, `updatedAt` | ídem | Igual. La paleta y el registro de iconos de fogarr contienen los de killbill (`02-gastos.md` RF-GAS-45 CA1); un icono o un color que aun así no estén en ellos (datos escritos a mano en la base de datos) se copian sin cambiar y se anotan con `A-CATEGORY-STYLE`: se ven igual y solo se piden de la paleta al editar la categoría |
| `label` | `name` | Texto del usuario, recortado a 40 caracteres (aviso `A-TRUNCATED` si se recorta) |
| `labelEn` | — | Se descarta en personalizadas (fogarr solo traduce las de sistema). El informe cuenta las que tenían `labelEn ≠ label` |
| `color`, `bgColor` | — | Se descartan (clases Tailwind; fogarr pinta con `hex`) |
| `groupId` / `ownerId` | `householdId` | Regla 3.3 |
| `isSystem` | `isSystem` | `false` en todas las migradas |

Destino: `02-gastos.md` §4.2. Dos categorías personalizadas con la misma `key` en un mismo hogar de destino (posible tras un clon de 3.5 o una violación del XOR) violarían el índice único `(householdId, key)`: se conserva la más antigua, se repuntan las referencias de las demás y se anota `A-CATEGORY-MERGED`.

### 4.5 `Expense` → `expenses_expense`

Destino: `02-gastos.md` §4.2.

| killbill | fogarr | Transformación |
|---|---|---|
| `id` | `id` | Igual |
| `coupleId` / `ownerId` + `visibility` | `householdId` | Regla 3.3 |
| `description`, `notes` | ídem | Igual |
| `amount` | `amountCents` | Igual. Debe ser > 0 (`CHECK` de destino): un gasto con importe ≤ 0 es bloqueante `B-EXPENSE-AMOUNT` |
| `date` | `date` (fecha civil) | Regla 3.4 |
| `categoryId` | `categoryId` (NOT NULL) | **`NULL` → categoría de sistema `other`** (recuento en el informe). Categoría de sistema → id de destino por `key`; personalizada → mismo id (o clon, regla 3.5) |
| `paidById` | `paidByMemberId` | `memberOf(householdId, paidById)` |
| `createdById` | `createdByMemberId` | Miembro del hogar o `NULL` |
| `ownerId` | — | En gastos compartidos se descarta (el «libro» es el hogar). En personales decide el hogar. Si un personal tiene `paidById ≠ ownerId`, el pagador pasa a ser el dueño y se anota `A-PERSONAL-PAYER` (no afecta a saldos: un hogar de uno no tiene deudas) |
| `splitStrategy` | `splitStrategy` (NOT NULL) | **Se infiere siempre**; el valor guardado no es fiable (`docs/killbill/03-tickets-ocr.md` §11.5). Véase «Estrategia de reparto» |
| `receiptUrl` | — | Se convierte en adjunto enlazado (apartado 6) |
| `seriesId` | `seriesId` | Igual (conserva el linaje) |
| — | `occurrenceDate` | Si `seriesId` no es nulo: la fecha civil del gasto. Si dos gastos de la misma serie caen en la misma fecha, el más antiguo la conserva y los demás quedan a `NULL` (único `(seriesId, occurrenceDate)`), con aviso `A-OCCURRENCE-DUP`. Sin serie: `NULL` |
| `settlementId` | — | No se migra: resto de un modelo anterior que ya no se rellena. El informe cuenta los no nulos |
| `importFingerprint` | `importFingerprint` | Véase «Huella de importación bancaria» |
| `currency` | `currency` | La moneda del hogar (`EUR`; `B-CURRENCY` garantiza que coincide) |
| `minorUnit` | — | Se descarta |
| `createdAt`, `updatedAt` | ídem | Igual |
| — | `originModule`, `originType`, `originId` | `NULL` (ningún gasto migrado procede de otro módulo) |

**Estrategia de reparto.** `02-gastos.md` RF-GAS-17 recalcula las partes con la estrategia persistida cuando cambia el importe, así que la etiqueta migrada decide el comportamiento de ediciones futuras. Se calcula a partir de las líneas y de las partes **de origen**, con la primera regla que se cumpla:

1. Gasto personal → `EQUAL` (una sola parte, apartado 4.6).
2. Alguna línea de ticket con `assignedToId` → `ITEMIZED`, **solo si** el reparto por líneas de fogarr (`computeItemizedSplit` del dominio, el mismo cálculo que hace el servidor al recalcular: participantes = titulares de las partes en orden canónico de destino, líneas y asignados tal como quedan en 4.7) reproduce **exactamente** las partes de origen. Si no las reproduce, o si el dominio rechaza el desglose (parte negativa, asignado sin parte, más de 300 líneas…), el gasto queda `CUSTOM`, conserva sus líneas y sus asignados, y se anota `A-ITEMIZED-AS-CUSTOM` con las partes de origen y las que daría fogarr. Motivo: `RF-GAS-17` recalcula un gasto `ITEMIZED` desde sus líneas en cuanto cambia su importe o su desglose; si killbill repartió con otra regla (por ejemplo, la diferencia entre el importe y las líneas a partes iguales), la primera edición movería saldos que nadie ha tocado (400 / 1000 pasaría a 350 / 1050 por cambiar un céntimo). Como `CUSTOM`, la misma edición reparte solo la diferencia en proporción a las partes.
3. Una única parte, por el importe total, a nombre de alguien que no es el pagador, y valor guardado `EXCLUSIVE` → `EXCLUSIVE`.
4. Las partes coinciden con un reparto a partes iguales del importe entre sus titulares (resto por orden canónico) → `EQUAL`. Incluye los gastos sin partes que se materializan (4.6).
5. En otro caso → `CUSTOM`.

Es solo una etiqueta: **ninguna parte se recalcula** al migrar. El informe de simulación lista, con recuento e identificadores, los gastos cuya estrategia inferida difiere del valor guardado no nulo (aviso `A-STRATEGY-CHANGED`; un `ITEMIZED` de killbill que queda `CUSTOM` por la regla 2 lleva este aviso además de `A-ITEMIZED-AS-CUSTOM`) y, aparte, el recuento de los que tenían `NULL`. La comprobación de la regla 2 se hace al final del plan, cuando el orden canónico de destino es definitivo (los miembros sintéticos fijan ahí su `joinedAt`).

**Huella de importación bancaria.** La fórmula de fogarr (`02-gastos.md` §4.2) usa como ámbito el `userId` en los hogares `PERSONAL`, que es exactamente la de killbill (`fingerprint()` de `src/app/api/expenses/import/route.ts`: `sha256("<userId>|<dateISO>|<amountCents>|<descripción recortada y en minúsculas>")`). Por tanto:

- Gasto en un hogar `PERSONAL`: la huella **se copia tal cual**. Reimportar un extracto antiguo sigue sin duplicar.
- Gasto importado y después compartido (queda en un hogar no personal, donde el ámbito de fogarr es el `householdId`): la huella guardada no corresponde a la fórmula de destino y no se puede recalcular con seguridad (la fecha de la fila del CSV no se conserva). En el gasto queda a `NULL`. Para conservar la deduplicación de killbill (que busca la huella entre **todos** los gastos del dueño, compartidos incluidos), la huella se guarda en `expenses_import_tombstone` del hogar personal del dueño (`02-gastos.md` §4.2, RF-GAS-08 CA7): `id = it_<expenseId>`, `householdId = p_<ownerId>`, `importFingerprint`, `movedExpenseId = <expenseId>`, `reason = MOVED` (el valor por defecto; `DELETED` es solo de los gastos importados y borrados en fogarr, `02-gastos.md` RF-GAS-05 CA6). Si el gasto no tiene `ownerId` o su dueño es un invitado sin hogar personal, no hay dónde guardarla: aviso `A-FINGERPRINT`.
- Dos gastos del mismo hogar de destino con la misma huella (no debería ocurrir: killbill ya la deduplica por usuario): el más antiguo la conserva, el resto queda a `NULL`, con aviso `A-FINGERPRINT`.

### 4.6 `Split` → `expenses_split`

| killbill | fogarr | Transformación |
|---|---|---|
| `id`, `expenseId`, `createdAt`, `updatedAt` | ídem | Igual |
| — | `householdId` | El del gasto |
| `userId` | `memberId` | `memberOf(householdId, userId)` |
| `amount` | `amountCents` | **Copia literal.** Los ceros son legítimos |
| — | `inputValue` | `NULL` (killbill no guarda porcentajes ni pesos) |

Casos especiales:

- **Gasto compartido sin ninguna parte** (dato antiguo). killbill lo reparte al vuelo a partes iguales entre los miembros **activos actuales**, por orden canónico (`joinedAt` ascendente y, a igualdad, `userId` ascendente), dando los céntimos sobrantes a los primeros. La herramienta **materializa** esas partes en destino con esa misma regla y el estado de pertenencia del momento de la importación, con identificador `sp_<expenseId>_<memberId>` y `splitStrategy = EQUAL`. El saldo resultante es el que killbill muestra hoy y deja de depender de quién entre o salga después. Aviso `A-SPLIT-MATERIALIZED` con la lista de gastos.
- **Gasto personal**: killbill no guarda partes. fogarr exige que las partes de todo gasto sumen su importe (`02-gastos.md` §4.4, invariante 1), así que se crea **una única parte por el total** a nombre del dueño (`sp_<expenseId>_pm_<userId>`), con estrategia `EQUAL`. No se genera asiento (un solo implicado) y el saldo del hogar personal es cero.
- **Parte negativa** (defecto conocido del reparto por líneas) → bloqueante `B-SPLIT-NEGATIVE`. `expenses_split` tiene `CHECK (amountCents >= 0)`.
- **Dos partes del mismo usuario en un gasto** (el destino tiene único `(expenseId, memberId)`) → bloqueante `B-SPLIT-DUP`.
- **Suma de partes distinta del importe** → bloqueante `B-SPLIT-SUM`.

Los dos últimos se corrigen editando el gasto en killbill antes de congelarlo; se espera que su número sea cero o muy bajo. No se «arreglan» en la herramienta porque cualquier ajuste automático cambiaría un saldo.

### 4.7 `ReceiptLineItem` → `expenses_receipt_line_item` y `expenses_receipt_line_assignee`

Destino: `02-gastos.md` §4.2.

| killbill | fogarr | Transformación |
|---|---|---|
| `id`, `expenseId`, `description`, `position`, `createdAt`, `updatedAt` | ídem | Igual (`description` recortada a 200 caracteres, aviso `A-TRUNCATED`) |
| — | `householdId` | El del gasto |
| `quantity` (`Float`) | `quantity` (`Decimal(10,3)`) | Conversión exacta a tres decimales (géneros a peso). fogarr prohíbe `Float` |
| `unitPrice` | `unitPriceCents` | Igual |
| `lineTotal` | `totalCents` | Igual; puede ser negativo (descuentos y promociones) |
| `assignedToId` | **Una fila en `expenses_receipt_line_assignee`** | `id = la_<lineItemId>`, `householdId` = el del gasto, `lineItemId` = id de la línea, `memberId = memberOf(householdId, assignedToId)`. `NULL` en origen → ninguna fila (línea común). Si el usuario asignado no tiene pertenencia en el hogar, tampoco se crea fila y se anota `A-LINE-ASSIGNEE` (la columna es de asignación, no contable: no se crea miembro sintético). Tampoco si su miembro no tiene parte en el gasto: fogarr solo admite asignar una línea a quien participa (`02-gastos.md` RF-GAS-26 CA4) y con esa fila cualquier recálculo del gasto respondería `RECEIPT_ASSIGNEE_INVALID`; mismo aviso, con el motivo |

No se exige que la suma de líneas coincida con el importe del gasto: en killbill tampoco coincide siempre (impuestos, redondeos, importe corregido a mano). El informe da el recuento de gastos con diferencia. `expenses_receipt_scan` queda vacía: killbill no persiste datos de OCR.

### 4.8 `Settlement` → `expenses_settlement`

Destino: `02-gastos.md` §4.2.

| killbill | fogarr | Transformación |
|---|---|---|
| `id`, `coupleId` → `householdId` | ídem | Igual |
| `fromUserId` | `fromMemberId` | `memberOf` |
| `toUserId` | `toMemberId` | `memberOf` |
| `amount` | `amountCents` | Igual. **Las de importe 0 no se migran** (véase abajo). Importe negativo → bloqueante `B-SETTLEMENT-AMOUNT` |
| `status` | `status` | Igual (`PENDING`, `CONFIRMED`, `REJECTED`). Se migran las tres; solo `CONFIRMED` mueve saldo. `CANCELLED` y `VOIDED` no existen en killbill |
| `method` | `method` | Igual (`CASH`, `BIZUM`, `TRANSFER`) |
| `date` | `date` (fecha civil) | Regla 3.4 |
| `currency`, `createdAt`, `updatedAt` | ídem | Igual |
| `minorUnit` | — | Se descarta |
| — | `createdByMemberId` | `fromMemberId`: en killbill siempre declara el deudor |
| — | `resolvedAt` | `updatedAt` si el estado es `CONFIRMED` o `REJECTED`; `NULL` si es `PENDING` |
| — | `resolvedByMemberId` | `toMemberId` si el estado es `CONFIRMED` o `REJECTED` (solo el receptor resuelve); `NULL` si es `PENDING` |
| — | `note`, `rejectionReason` | `NULL` |

**Liquidaciones de importe 0.** killbill las admite (`src/app/api/settle/route.ts` acepta `amount === 0` como «punto de control» para archivar el historial), así que pueden existir en producción. fogarr las descarta como concepto (`02-gastos.md` RF-GAS-37 CA5) y `expenses_settlement` tiene `CHECK (amountCents > 0)`. **No se migran**: no mueven ningún saldo, de modo que la paridad no cambia. Cada una se lista en el informe con el aviso `A-SETTLEMENT-ZERO` (hogar, fecha, estado, deudor y receptor) y cuenta como «omitida con motivo» en V-3. Una liquidación con deudor y receptor iguales (`CHECK (fromMemberId <> toMemberId)` en destino) se trata igual si su importe es 0 y es bloqueante `B-SETTLEMENT-SELF` si no lo es.

Una liquidación `PENDING` sigue pendiente tras la migración y se podrá confirmar, rechazar o cancelar en fogarr.

### 4.9 Libro mayor: `Account`, `LedgerTransaction`, `LedgerEntry`

**No se copian.** Tras importar gastos, partes y liquidaciones, la herramienta llama a la función de asientos del módulo de Gastos (portada de `ledger.ts` a `packages/modules/expenses/src/domain/`, la misma que usan el servidor, la web y la aplicación) para generar un asiento por gasto compartido (`dedupeKey = expense:<id>`) y uno por liquidación confirmada (`settlement:<id>:confirm`). Motivos:

- El libro de fogarr se indexa por `memberId` y lleva `householdId`; copiarlo exigiría la misma reescritura que regenerarlo.
- Regenerarlo con el código de destino y comparar con el de origen es la prueba de paridad más fuerte disponible (apartado 8): valida a la vez los datos y el portado de la lógica.

Los asientos del origen se **leen** para la verificación.

### 4.10 `Budget` → `expenses_budget`

Destino: `02-gastos.md` §4.2. En killbill cada fila es un periodo concreto (un mes, rango semiabierto `[periodStart, periodEnd)`), que hay que volver a fijar cada mes; en fogarr un presupuesto es una **regla** vigente desde `validFrom` hasta `validTo` (nulo = indefinida), y las reglas de una misma categoría no se solapan (RF-GAS-49).

| killbill | fogarr | Transformación |
|---|---|---|
| `id` | `id` | Igual |
| `amount` | `amountCents` | Igual. Importe ≤ 0 (`CHECK (amountCents > 0)` en destino): no se migra, aviso `A-BUDGET-SKIPPED` |
| `coupleId` / `ownerId` | `householdId` | Regla 3.3 |
| `categoryId` | `categoryId` | Como en gastos (regla 3.5 si cruza hogares) |
| `periodStart` | `validFrom` | Día 1 del mes civil de `periodStart` (regla 3.4) |
| `periodEnd` | `validTo` | Día 1 del mes siguiente a `validFrom`, **también cuando `periodEnd` es nulo**: cada fila mensual queda cerrada a su mes. Excepción: la regla vigente (véase abajo) |
| `periodType` | — | Se descarta. Solo se migran las filas `MONTH`; las `WEEK`, `YEAR` y `CUSTOM` (ningún código de killbill las crea, RF-GAS-76) no se migran, aviso `A-BUDGET-SKIPPED` |
| `currency`, `minorUnit` | — | Se descartan (la moneda es la del hogar) |
| — | `createdByMemberId` | `NULL` (killbill no guarda el autor) |
| `createdAt`, `updatedAt` | ídem | Igual |

Reglas:

1. **Histórico**: cada fila mensual se convierte en una regla de un mes exacto. Así un mes pasado muestra en fogarr el mismo límite que mostraba en killbill, y los meses en que no se fijó presupuesto siguen sin él.
2. **Regla vigente** (propuesta de la pregunta 8 de `02-gastos.md`, confirmada el 2026-12-18): para cada par (hogar, categoría), si la fila más reciente corresponde al **mes civil de la migración o al anterior**, se migra con `validTo = NULL` y pasa a ser la regla indefinida. Si es más antigua, queda cerrada como el resto: ese presupuesto ya no se estaba usando.
3. **Colisiones**: dos filas que acaben con el mismo `(householdId, categoryId, validFrom)` (posible tras un clon de categoría o una violación del XOR): se conserva la de `updatedAt` más reciente y la otra se omite con `A-BUDGET-SKIPPED`. Con la regla 1 no hay solapes entre reglas de una categoría.
4. Un presupuesto de un espacio `EPHEMERAL` de origen se migra como los demás: su hogar de destino es `GROUP` (4.1), que sí admite presupuestos. Queda de solo lectura, porque el hogar se migra archivado.

El informe lista las reglas que quedan indefinidas, para que el usuario las revise tras el corte.

### 4.11 `RecurringSeries` → `expenses_recurring_series` y `expenses_recurring_split`

Destino: `02-gastos.md` §4.2. En killbill la serie apunta a un **gasto plantilla** (`templateId`) del que copia el contenido en cada ejecución y guarda datos duplicados; en fogarr **la serie es la única fuente** y no existe plantilla. El gasto plantilla se migra como un gasto normal (apartado 4.5) y su contenido se vuelca en la serie.

| killbill | fogarr | Transformación |
|---|---|---|
| `id`, `createdAt`, `updatedAt` | ídem | Igual |
| `coupleId` / `ownerId` + `visibility` | `householdId` | Regla 3.3 |
| Gasto plantilla: `description`, `amount`, `notes`, `categoryId`, `paidById` | `description`, `amountCents`, `notes`, `categoryId`, `paidByMemberId` | Del **gasto plantilla** ya transformado (4.5). Sin plantilla, de las columnas homónimas de la serie. `categoryId` nulo → `other` |
| Estrategia inferida del gasto plantilla | `splitStrategy` | La de 4.5. `ITEMIZED` no es aplicable a una serie: pasa a `CUSTOM` con los importes de las partes de la plantilla. Sin plantilla o serie personal: `EQUAL` |
| Partes del gasto plantilla | `allParticipants` y filas de `expenses_recurring_split` | `allParticipants = true` (sin filas) si la estrategia es `EQUAL` y los titulares de las partes son exactamente los miembros activos del hogar en el momento de importar, y siempre en series personales o sin plantilla. En otro caso `false` y una fila por parte: `id = rs_<seriesId>_<memberId>`, `householdId`, `seriesId`, `memberId`, `amountCents` = importe de la parte, `inputValue = NULL` |
| Etiquetas del gasto plantilla | `tagIds` | Identificadores de destino (tras fusiones y clones de 4.12); `[]` sin plantilla |
| `interval` | `unit` + `every` | `weekly` → `WEEK`, `monthly` → `MONTH`, `yearly` → `YEAR`; `every = 1` |
| `isActive` | `status` | `true` con plantilla → `ACTIVE`. `false`, o sin plantilla → `ENDED`. `PAUSED` no se usa |
| `nextRunDate` | `nextRunDate` (fecha civil) | Regla 3.4 |
| — | `anchorDay` | Día del mes de `nextRunDate` para `MONTH` y `YEAR`; `NULL` para `WEEK`. NUEVO en fogarr; killbill no lo guarda y por eso deriva a fin de mes |
| — | `startDate` | Fecha civil del gasto plantilla; sin plantilla, la del gasto más antiguo con ese `seriesId`; sin ninguno, `nextRunDate` |
| — | `endDate` | `NULL` |
| `ownerId` | `createdByMemberId` | Miembro del hogar o `NULL` |
| `templateId`, `splitStrategy`, `currency`, `minorUnit` | — | No se migran: `templateId` no tiene destino (el linaje vive en `Expense.seriesId`), la estrategia guardada no es fiable y la moneda es la del hogar |

Se migran **todas** las series, activas e inactivas, para no perder el linaje de `Expense.seriesId`. Una serie activa sin plantilla (`templateId` nulo) no puede materializar: se migra como `ENDED` con aviso `A-SERIES-NO-TEMPLATE`. Una serie con un pagador sin pertenencia en el hogar se migra también como `ENDED` (el pagador se resuelve con `memberOf`, que crea el miembro sintético) y con el mismo aviso. Una serie **sin plantilla y con importe ≤ 0** no puede migrarse ni como `ENDED` (el `CHECK` de destino exige `amountCents > 0`): se omite, con el mismo aviso; sus gastos conservan `seriesId` como texto, sin serie a la que apuntar (precisado el 2026-12-10 al implementar).

`awaitsImport` queda a `true`: fogarr no crea sus gastos hasta el cambio definitivo (8.3). Entonces, una serie `ACTIVE` con `nextRunDate` vencida genera los pendientes en la primera ejecución del trabajo `expenses.recurring.materialize`. **killbill debe estar parado** para que no los genere también (apartado 9).

### 4.12 `Tag` y `ExpenseTag` → `expenses_tag`, `expenses_expense_tag`

Destino: `02-gastos.md` §4.2.

| killbill | fogarr | Transformación |
|---|---|---|
| `Tag.id`, `color`, `createdAt`, `updatedAt` | ídem | Igual |
| `Tag.name` | `name`, `nameNormalized` | `name` recortado de espacios y a 40 caracteres; `nameNormalized` calculado con **la misma función** que usa el módulo en producción (`normalizeTagName` de `packages/modules/expenses/src/domain/`), nunca con una reimplementación en la herramienta. Esa función pasa a minúsculas y NFC, pero **no quita tildes**: «Café» y «cafe» son etiquetas distintas en fogarr y no se fusionan |
| `Tag.coupleId` / `ownerId` | `householdId` | Regla 3.3 |
| `ExpenseTag (expenseId, tagId)` | ídem + `householdId` | El hogar del gasto; si la etiqueta es de otro hogar, regla 3.5 |

**Fusión por nombre normalizado.** `expenses_tag` tiene único `(householdId, nameNormalized)`. En killbill la unicidad `(name, coupleId)` depende de la colación de MySQL (`utf8mb4_unicode_ci`, que ya ignora mayúsculas, tildes y espacios finales: en un espacio compartido no puede haber duplicados) y no protege nada cuando `coupleId` es `NULL` (etiquetas personales), así que en un hogar personal pueden coincidir dos etiquetas que solo difieren en mayúsculas o espacios, y un clon de la regla 3.5 puede coincidir con una existente. Regla, aplicada a **todos** los hogares (compartidos y personales) después de resolver 3.3 y 3.5: se agrupan las etiquetas por `(householdId, nameNormalized)`; de cada grupo se conserva la más antigua (`createdAt`, después `id`), con su `name` y su `color`; los `ExpenseTag` y los `tagIds` de series de las demás se repuntan a ella y se eliminan los enlaces repetidos. Aviso `A-TAG-MERGED` con los grupos y sus nombres originales. La simulación (control previo) calcula y muestra estas fusiones sin escribir.

### 4.13 `ShoppingList` y `ShoppingListItem` → `lists_list`, `lists_item`, `lists_item_history`

Destino: `03-listas.md` §4.2, §4.3, §4.6 y §4.7.

| killbill | fogarr | Transformación |
|---|---|---|
| `ShoppingList.id`, `name`, `description`, `sortOrder`, `createdAt`, `updatedAt` | ídem en `lists_list` | Igual |
| `groupId` / `ownerId` | `householdId` | Regla 3.3 (incluidas sus violaciones del XOR): las listas personales van al hogar `PERSONAL` del usuario |
| — | `type` | `SHOPPING` (killbill solo tiene listas de la compra) |
| — | `visibility`, `ownerMemberId` | `HOUSEHOLD` y `NULL`, también en el hogar personal (tiene un solo miembro). Solo al crear la lista: al repetir la importación no se tocan (8.3) |
| — | `revision` | `0` al crearla; si repetir la importación cambia la lista o sus artículos, sube en uno |
| `createdById` | `createdByMemberId` | Miembro de ese usuario en el hogar de la lista, o `NULL` |
| `ShoppingListItem.id`, `listId`, `name`, `unit`, `note`, `checkedAt`, `sortOrder`, `createdAt`, `updatedAt` | ídem en **`lists_item`** | Igual |
| — | `householdId` | El de su lista |
| `quantity` (entero; con decimales desde la migración `20261006120000`) | `quantity` (`Decimal(10,3)`) | Se lee como texto y se redondea a tres decimales, sin pasar por `Float`. Un valor ≤ 0, mayor de 100 000 o que se queda en 0 al redondear pasa a `NULL` con aviso `A-ITEM-QUANTITY` |
| `aisle` | **`aisleKey`** | **Se traduce** con la tabla de `03-listas.md` §4.6 (`fruta_verdura` → `produce`, `lacteos` → `dairy_eggs`, `carne_pescado` → `meat_fish`, `panaderia` → `bakery`, `congelados` → `frozen`, `despensa` → `pantry`, `bebidas` → `beverages`, `drogueria` → `household_hygiene`, `otros` → `other`). Valor desconocido → `NULL` y aviso `A-AISLE-UNKNOWN` |
| `checked` | **`isChecked`** | Igual. Si es `false`, `checkedAt` y `checkedByMemberId` se dejan a `NULL` (`CHECK` de destino) |
| `checkedById` | `checkedByMemberId` | Miembro en el hogar de la lista, o `NULL` |
| — | `sectionId`, `assignedToMemberId`, `dueDate`, `url`, `estimatedPriceCents`, `createdByMemberId` | `NULL` (no existen en killbill) |
| — | `lists_item_history` | **Aplazado** (8.7): la tabla existe desde la API revisión 53 (`03-listas.md` §4.7), pero el importador no la escribe; cuando lo haga se sembrará con los nombres de los artículos migrados, por hogar: `type = SHOPPING`, `normalizedName` (función de dominio de Listas), `displayName` del más reciente, `aisleKey` del más reciente, `isAisleManual = false`, `useCount` = número de apariciones, `lastUsedAt` = `updatedAt` más reciente, `isHidden = false`. Identificador `lh_…` (3.1). Tope de 1000 filas por hogar: las de mayor `useCount` |

Listas es el único módulo de nivel `replica` sin conexión (`05-clientes-y-api.md` §6). La importación **no** escribe filas en `core_sync_change`: la primera sincronización de cada dispositivo (`GET …/sync?scope=lists` sin `since`) devuelve `reset: true` y una instantánea completa construida desde las tablas, que ya contienen las listas migradas. El caso de una instancia con dispositivos emparejados antes de importar está en 8.3.

## 5. Qué no se migra y por qué

| Dato | Motivo | Qué hace el usuario después |
|---|---|---|
| `InviteCode` (códigos de registro) | fogarr no tiene códigos de registro; el alta se rige por `FOGARR_REGISTRATION` e invitaciones a un hogar | Nada |
| `Couple.code` (código eterno para unirse) | Credencial sin caducidad ni revocación; fogarr solo admite enlaces con hash y caducidad | Emitir invitaciones nuevas |
| `GroupInvite` | Credencial efímera; el hash depende del formato de token de killbill | Emitir invitaciones nuevas |
| `Membership.guestTokenHash` | Ídem. El invitado y su historial sí se migran | Nada: la entrada de invitados está aplazada sin fecha y el enlace no se regenera |
| Sesiones (JWT) | fogarr usa sesiones en base de datos; `JWT_SECRET` no se traslada | Volver a iniciar sesión en la web, una vez |
| Dispositivos móviles | killbill no tiene aplicación nativa ni credenciales de dispositivo: no hay nada que copiar a `core_device` | En el corte, instalar la aplicación (TestFlight, prueba interna de Google Play o APK) y emparejarla desde `/account/devices` (código QR) o desde el propio móvil (apartado 12) |
| Acceso directo de killbill en la pantalla de inicio (PWA mínima: manifiesto sin *service worker*) | Vive en cada móvil, no en el servidor. La web de fogarr no lleva *service worker* ni se ofrece como PWA (`01-stack.md` §2) | Borrar el acceso directo antiguo; usar la aplicación y, para lo demás, la web desde el navegador |
| Suscripciones push | killbill no tiene notificaciones push | Nada. El *token* push se registra solo al emparejar la aplicación |
| **Tokens MCP** (`AccessToken` en las versiones recientes; antes, JWT sin registro) | Credenciales de killbill. La herramienta no lee esa tabla | Los agentes dejan de funcionar al apagar killbill. Si fogarr ya tiene servidor MCP (v1, fase 6a), en el corte; si no, cuando llegue: crear una clave de API `fgr_…` en `/account` y actualizar el agente; cambian también los nombres de las herramientas (`expenses_…`, `lists_…`) |
| Libro mayor | Derivable; se regenera y se compara (4.9) | Nada |
| `User.pin`, `User.tokenVersion` | Sin uso en fogarr | Nada |
| `AiProviderConfig` (clave del proveedor de lectura de tickets) | Es un secreto cifrado con una clave de killbill. No se lee | Configurar el proveedor en fogarr (`FOGARR_OCR_*`) |
| `Category.color`, `bgColor`, `labelEn`; `minorUnit` | Sin equivalente (clases Tailwind, patrón `label`/`labelEn` descartado, columna que nadie lee) | Nada |
| `Expense.settlementId` | Resto de un modelo retirado | Nada |
| Ficheros huérfanos de `public/uploads` | Ningún gasto los referencia (killbill no borra la imagen al quitar el ticket) | Nada; quedan en la copia de seguridad de killbill |
| Límites de uso del OCR en memoria, sesiones MCP en memoria | No persistidos | Nada |
| Actividad y notificaciones | killbill no tiene registro de actividad | Nada. La importación deja **una** entrada por hogar en `core_activity` («Datos importados desde killbill»; `actorKind = system`, `event = core.household.imported`, identificador `act_kb_<householdId>`). Es la única escritura de `core_activity` que no hace el bus de eventos (`01-nucleo.md` RF-NUC-110): la herramienta no emite eventos (8.3) y la escribe directamente |

## 6. Imágenes de tickets

**Origen.** `Expense.receiptUrl` contiene `/uploads/<uuid>.<ext>`; el fichero vive en el volumen `killbill_uploads` (`/app/public/uploads`; en las versiones recientes, `/app/uploads` o la carpeta de `UPLOAD_DIR`, y las fotos antiguas pueden seguir en la primera), se sirve como estático público y nunca se borra al borrar o sustituir un ticket.

**Destino.** Servicio de adjuntos del núcleo: fila en `core_attachment`, enlace en `core_attachment_link` con `ref = { moduleId: "expenses", entityType: "expense", entityId }` y `role = "receipt"`, y fichero en `${FOGARR_DATA_DIR}/attachments/<householdId>/<aaaa>/<mm>/<attachmentId>.<ext>` más miniatura. Deja de ser una URL pública: los dos clientes lo descargan por `GET /api/v1/households/{householdId}/attachments/{id}/content?variant=thumb|original`, la web con la cookie de sesión y la aplicación con la cabecera `Authorization` de su credencial de dispositivo. Un ticket migrado no se distingue de uno subido desde la cámara de la aplicación.

**Proceso por fichero.**

1. Tomar el nombre base de `receiptUrl`. Si no empieza por `/uploads/` o contiene separadores de ruta, no se sigue: aviso `A-RECEIPT-URL` (nunca se lee fuera del directorio `--uploads`).
2. Si el fichero no existe: el gasto se migra sin ticket, aviso `A-RECEIPT-MISSING`.
3. Validar por bytes mágicos (`image/jpeg`, `image/png`, `image/webp`) y calcular el sha256 del original (va al informe).
4. Pasarlo por **la misma canalización** que una subida normal (`sharp`: rotación EXIF, eliminación de metadatos, lado mayor 2560 px, WebP calidad 82, miniatura de 400 px; `03-tenancy-y-seguridad.md` §7). No se escribe una ruta alternativa que se salte la normalización. El adjunto almacenado es siempre WebP, venga de la migración o de un cliente que subió un JPEG (`02-gastos.md` RF-GAS-21).
5. Crear adjunto (`uploadedByMemberId` = creador del gasto o, en su defecto, pagador; `createdAt` = `Expense.createdAt`; `originalName` = nombre en killbill) y enlace **en la misma transacción**, para que el trabajo de purga de adjuntos sin enlace no lo elimine.
6. Si varios gastos del mismo hogar comparten fichero (instancias de una serie recurrente), hay un solo adjunto y varios enlaces.

Es una fase separada de la de base de datos, reanudable e idempotente: un adjunto cuyo identificador ya existe y cuyo fichero está en disco se salta.

**Precisado al implementar (2026-12-11).**

- La fase 6 va después del `COMMIT` de la fase 5 y solo en una importación real sin `--skip-uploads`.
- Cada fichero se procesa con su propia transacción. En ella se escriben la fila del adjunto, sus enlaces `receipt` y el puntero `expenses_expense.receiptAttachmentId` de cada gasto. El puntero lo usa el filtro «con ticket» de `02-gastos.md` RF-GAS-07.
- La fase no cambia el `updatedAt` del gasto. La carga (fase 3) no escribe `receiptAttachmentId`: al reimportar, el puntero se conserva.
- «Su fichero está en disco» quiere decir: el fichero original con el tamaño de la fila y su miniatura. Si falta alguno de los dos, se vuelve a normalizar y se rehace.
- Si varios gastos comparten el adjunto (paso 6), `createdAt` y `uploadedByMemberId` salen del gasto creado primero.
- Una imagen que pasa el paso 3 pero que la canalización rechaza (no se puede descodificar o supera los 50 megapíxeles) se anota como `A-RECEIPT-TYPE` y el gasto queda sin ticket.
- Un error de disco o de base de datos deja la fase incompleta (código `4`). Relanzar la misma orden continúa donde se quedó.
- La clave de almacenamiento de un adjunto admite el guion bajo de los identificadores de 3.1 (`p_<userId>`, `kb_<hash>`). Lo detalla `03-tenancy-y-seguridad.md` §7, punto 5.

**Volumen.** No se ha tenido acceso a producción; no se conoce el tamaño real. Cotas: killbill admite hasta 8 MB por imagen y la documentación menciona unos 146 gastos en una migración antigua, así que el orden esperado es de **decenas a pocos cientos de megabytes**. El modo simulación mide el dato exacto (ficheros referenciados, huérfanos, bytes de cada grupo). Requisitos que la herramienta comprueba antes de empezar: espacio libre en `FOGARR_DATA_DIR` ≥ 1,5 × bytes referenciados (la normalización suele reducir, pero se reserva margen; si no lo hay, bloqueante `B-DISK-SPACE` antes de escribir nada) y permiso de lectura sobre `--uploads`. Tiempo orientativo: en torno a 1 s por imagen en una Raspberry Pi 4.

**Originales.** La normalización recomprime. Los ficheros originales no se copian a fogarr; se conservan en la copia de seguridad del volumen de killbill, que no se borra hasta cerrar el periodo de observación (apartado 9.4).

## 7. Contraseñas

- killbill guarda `User.password` como hash **bcrypt de coste 10** (`$2a$`/`$2b$`). Se copia **sin tocar** a `core_account` (`id = cred_<userId>`, `userId`, `providerId = "credential"`, `accountId = userId`, `password = <hash>`).
- La función `verify` de fogarr detecta el prefijo `$2`, valida con `bcryptjs` y, tras un inicio de sesión correcto, **re-hashea a scrypt** (`03-tenancy-y-seguridad.md` §5). La migración no necesita conocer ninguna contraseña.
- La longitud mínima de 10 caracteres de fogarr se aplica al **cambiar** la contraseña, no al iniciar sesión con una migrada (confirmado el 2026-12-20): de lo contrario, un usuario con contraseña corta quedaría bloqueado.
- Usuarios sin hash: los invitados (`isGuest`) no tienen cuenta de credenciales, como en killbill. Un usuario no invitado sin contraseña se migra sin `core_account` y aparece en el informe (`A-NO-PASSWORD`); el administrador le genera un enlace de restablecimiento.
- Un hash que no empiece por `$2` es un bloqueante (`B-HASH-FORMAT`): indica un dato que nadie espera.
- **Repetir la importación respeta la contraseña cambiada en fogarr** (decisión del mantenedor, 2026-12-23):
  - Quien la cambió o la restableció en fogarr, o se puso allí la primera con un enlace, la conserva, aunque después cambie la de killbill.
  - A quien no la ha tocado en fogarr le sigue llegando la de killbill, también si allí ha cambiado desde la pasada anterior y aunque ya haya entrado en fogarr.
  - La señal es `core_account.updatedAt`. La herramienta escribe la fila con `updatedAt = createdAt`; cambiar o restablecer la contraseña mueve `updatedAt` y el re-hash a scrypt al entrar **no lo mueve**. Ninguna otra escritura de una fila `credential` puede moverlo. Se conserva la fila si su `id` no es `cred_<userId>`, o si su hash no es bcrypt y `updatedAt` ≠ `createdAt`.
  - Si no se puede saber, se conserva la de fogarr. Es el caso de quien entró con una versión anterior a este cambio, que movía `updatedAt` al re-hashear.
  - El informe dice cuántas se han conservado y de qué usuarios, por `id` (`A-PASSWORD-KEPT`).
- **La aplicación móvil no interviene**: no tiene pantalla de usuario y contraseña. El emparejamiento abre la web del servidor en el navegador del sistema (`/pair`) y es ahí donde se valida el hash bcrypt migrado y se re-hashea. Por tanto la primera entrada de cada usuario tras el corte es siempre por la web, y un usuario que no puede iniciar sesión en la web tampoco puede emparejar su móvil (R-09).
- 2FA, OIDC y credenciales de dispositivo no existen en killbill; nada que migrar.
- Los hashes no aparecen jamás en el informe ni en el registro.

## 8. Herramienta de importación

### 8.1 Forma

Comando de la CLI del servidor (`01-stack.md` §4), código en `apps/server/scripts/import-killbill/`, registrado como orden en `apps/server/scripts/cli.ts`; lectura con `mysql2`, escritura con `rootDb` (permitido en `apps/server/scripts/**`). No es un procedimiento del contrato ni una herramienta MCP, y no tiene pantalla en la web ni en la aplicación: solo se ejecuta dentro del contenedor (`docker compose exec app fogarr import-killbill …`). Reutiliza la lógica pura de `@fogarr/core` y de `@fogarr/module-expenses` (`domain/`) y los servicios de servidor de adjuntos; no importa nada de `client/`, de `apps/web` ni de `apps/mobile`, ni contiene React.

**Empaquetado e imagen** (`01-stack.md` §6):

- En el contenedor nada se ejecuta desde TypeScript: `fogarr <orden>` es `node /app/dist/cli.js <orden>`, el paquete que esbuild genera a partir de `scripts/cli.ts`. La herramienta forma parte de ese paquete y usa el mismo `node_modules` de producción que el servidor.
- **`mysql2` no va en la imagen normal.** La herramienta lo carga con una importación dinámica y solo lo incluye la imagen `importer` (objetivo `--target importer` de `docker/Dockerfile`: la imagen normal más `mysql2`). Todas las ejecuciones de `fogarr import-killbill` de este documento (ensayos, simulación, importación y sellado) se hacen con el servicio `app` levantado desde la imagen `importer` de **la misma versión** que la imagen normal; hecho el cambio definitivo (9.3, paso 8), el servicio vuelve a la imagen normal sin más cambio que la etiqueta, porque el esquema y los datos son los mismos. La imagen `importer` se publica junto a la normal, con la etiqueta `<versión>-importer` (decidido el 2026-12-20; la publicación está pendiente de construir).
- Si se lanza desde la imagen normal, la herramienta no encuentra `mysql2` y termina con el código `3` y un mensaje que indica usar la imagen `importer`, antes de abrir ninguna conexión.
- La orden es un proceso Node aparte del servidor, dentro del mismo contenedor: hereda el límite de montón por defecto de la imagen (`NODE_OPTIONS=--max-old-space-size=256`) y comparte con el servidor el `mem_limit` recomendado de 512 MB. Por eso lee el origen por lotes y procesa las imágenes de una en una (`sharp.concurrency(1)`, sin caché, como el resto del servidor). El ensayo (9.1) anota el pico de memoria; si no bastase, se sube `NODE_OPTIONS` solo para esa ejecución.

```
fogarr import-killbill \
  --source mysql://lector:***@host:3306/killbill   # o --source-file / FOGARR_IMPORT_SOURCE_FILE para no exponer la clave
  --uploads /import/uploads                         # copia o montaje de solo lectura del volumen killbill_uploads
  [--dry-run]                                       # modo simulación
  [--timezone Europe/Madrid]
  [--only-households id1,id2]                       # subconjunto para ensayos; nunca en el corte
  [--skip-uploads]                                  # solo base de datos
  [--accept-source-drift]                           # véase 8.5, control P-07
  [--report-dir /data/import-killbill]
  [--finalize [--skip-import]]                      # cambio definitivo: última importación, activa las series y sella (9.3, paso 8)
```

Códigos de salida: `0` correcto · `1` anomalías bloqueantes en el control previo (nada escrito) · `2` verificación fallida (transacción revertida) · `3` error de configuración o de conexión · `4` base de datos importada pero fase de ficheros incompleta (relanzar).

Conexión: la cadena `mysql://` admite las opciones de `mysql2` como parámetros (`?ssl=…`). Un MySQL 8 con `caching_sha2_password` y sin TLS exige `?allowPublicKeyRetrieval=true`; la herramienta no lo activa por su cuenta. Para un MySQL temporal de ensayo en la misma máquina es aceptable; contra cualquier otro, se usa TLS (confirmado por el mantenedor el 2026-12-18). La cadena nunca se registra: los mensajes de error se depuran de la cadena, de la clave y de cualquier URL `mysql://` o `postgres://`.

Requisitos previos: fogarr instalado con las migraciones y las semillas aplicadas (categorías de sistema) y el servidor **sin tráfico de usuarios**: ni sesiones web, ni agentes MCP, ni dispositivos móviles sincronizando (lo normal es que aún no haya ninguno emparejado; véase 8.3). El usuario de MySQL solo necesita `SELECT`.

### 8.2 Fases

| Fase | Qué hace | Escribe |
|---|---|---|
| 0. Conexión | Abre el origen en una transacción de solo lectura con instantánea coherente (`START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY`). Comprueba en `_prisma_migrations` que la versión de killbill es una de las que la herramienta conoce («Versiones de killbill», abajo); si no, código `3` | No |
| 1. Control previo | Ejecuta los controles de 8.5 sobre el origen y calcula los saldos de referencia | No |
| 2. Plan | Construye en memoria todas las filas de destino y los mapas `usuario → miembro` | No |
| 3. Carga | **Una única transacción PostgreSQL**, en orden: usuarios → cuentas → hogares y hogares personales → módulos por hogar → miembros → categorías → etiquetas → series y partes de serie → gastos → partes → líneas y asignados de línea → gasto-etiqueta → huellas de importación trasladadas → liquidaciones → presupuestos → listas → elementos → asientos regenerados. El historial de artículos (`lists_item_history`) está aplazado (4.13 y 8.7) | Sí |
| 4. Verificación | Dentro de la misma transacción (apartado 8.6). Si falla algo: `ROLLBACK` y código `2` | — |
| 5. Confirmación | `COMMIT` y registro del estado en `core_instance_setting` (clave `import.killbill`: huella del origen, fecha, versión de la herramienta, recuentos) | Sí |
| 6. Ficheros | Apartado 6, fichero a fichero | Sí |
| 7. Informe | Apartado 8.4 | Fichero |

**Versiones de killbill** (2026-12-24). Se admiten siete, desde `20260711130000_remove_list_bridge_add_aisle` hasta `20261124100000_add_access_tokens`, una a una (`KNOWN_KILLBILL_MIGRATIONS`). Se rechaza con código `3` una migración desconocida, sea o no la última; una sin terminar; y una intermedia que falte. De las seis posteriores a la primera, solo una cambia un dato que se importa: la cantidad de los artículos admite decimales (4.13). Las demás añaden índices, comprobaciones de ámbito y datos que no se leen (apartado 5). La prueba de integración importa con cada una.

El volumen esperado (cientos o pocos miles de filas) cabe con holgura en una sola transacción y en memoria; no hace falta trabajar por lotes.

### 8.3 Idempotencia y modo simulación

- **Idempotente por identificador**: cada fila se escribe con `upsert` por `id`. Relanzar sobre el mismo origen no cambia nada; el informe lo dice («0 filas creadas, 0 actualizadas»). Excepción: a quien haya entrado en fogarr sin cambiar su contraseña se le vuelve a escribir el hash bcrypt de killbill y cuenta como actualizado; entra con la misma contraseña.
- **Relanzar con un origen más reciente** (ensayo seguido de corte real): las filas existentes se actualizan con los valores del origen y se añaden las nuevas, salvo lo que manda fogarr (tabla del punto siguiente). Las filas importadas antes que ya no existen en el origen **no se borran**: se listan como aviso `A-STALE`. Para el corte definitivo se recomienda partir de una base de datos de fogarr vacía y evitar el caso.
- **Qué manda en cada dato al repetir la importación** (decisiones del mantenedor, 2026-12-23 y 2026-12-24). «Lo cambiado en fogarr» es campo a campo: lo que nadie ha tocado sigue llegando de killbill.

| Dato | Qué manda | Detalle |
|---|---|---|
| Contraseña | La cambiada en fogarr | Apartado 7 |
| Quién administra la instancia, cuenta desactivada, segundo factor, vínculo SSO | fogarr siempre | Una vez creada la cuenta, no se escriben (4.2) |
| Correo de la cuenta, y si está verificado | Lo cambiado en fogarr (RF-NUC-177) | Entra con él, no con el de killbill. Verificar el que ya tenía no es cambiarlo: lo importado nace verificado |
| Cuenta: nombre | Lo cambiado en fogarr | |
| Cuenta: imagen e idioma; miembro: color y preferencias («Primeros pasos») | fogarr siempre | killbill no los tiene |
| Miembro: nombre, emoji, papel, estado con su fecha de baja | Lo cambiado en fogarr | A quien se expulsó o salió en fogarr no se le devuelve el acceso; sus gastos nuevos de killbill se importan igual |
| Hogar: nombre, tipo, estado con su fecha de archivado, zona horaria, idioma | Lo cambiado en fogarr | |
| Hogar: icono, módulos activados, cuota de adjuntos | fogarr siempre | |
| Categoría propia: nombre, emoji, icono, color, orden | Lo cambiado en fogarr | |
| Categoría propia: archivada | fogarr siempre | |
| Categoría borrada en fogarr | No vuelve | Salvo que la use un gasto, una serie o un presupuesto importado: `A-CATEGORY-RETURNED` |
| Lista: **quién la ve** (privada o del hogar), archivada, icono, color | fogarr siempre | No se escribe nunca en una lista que ya existe, haya huella o no: en killbill no hay listas privadas |
| Lista: nombre, descripción, orden | Lo cambiado en fogarr | |
| Artículo: nombre, cantidad con su unidad, nota, pasillo, marca con quién y cuándo, orden | Lo cambiado en fogarr | |
| Artículo: asignación | fogarr siempre | |
| Lista o artículo borrado en fogarr | No vuelve | Con la lista se omiten sus artículos, también los añadidos después en killbill |
| Lista o artículo añadido en fogarr | Se queda | |
| Etiqueta: nombre y color | Lo cambiado en fogarr | El nombre es único en el hogar: una etiqueta nueva de killbill que se llame como otra de fogarr no se crea, y sus gastos llevan esa (`A-TAG-MERGED`), también si luego se renombra; si se borra, tampoco vuelve la de killbill |
| Etiqueta borrada en fogarr | No vuelve | Sus gastos y series llegan sin ella: `A-TAG-DROPPED` dice cuántos gastos y cuáles |
| Cuenta borrada en fogarr (RF-NUC-17) | No vuelve | Ni su hogar personal. Sus fichas se quedan como las dejó, sin cuenta, sin acceso y con el nombre que eligió. Sus gastos compartidos se importan a nombre de su ficha y cuadran. En un hogar nuevo de killbill, su ficha nace de baja y se llama «Antiguo miembro»; si allí no queda nadie más, el hogar no se importa (`A-HOUSEHOLD-ORPHAN`). `A-ACCOUNT-DELETED` |
| Hogar borrado en fogarr (RF-NUC-28) | No vuelve | Ni nada de lo suyo: `A-HOUSEHOLD-DELETED` |
| Hogar a la espera de borrarse en fogarr | No se toca | `A-HOUSEHOLD-REMOVAL`. Si se recupera, la siguiente importación sigue donde estaba |
| Gasto personal pasado a un hogar compartido en fogarr (RF-GAS-08) | No vuelve al personal | `A-EXPENSE-MOVED`. Su serie se queda en el personal, donde siguen llegando los gastos que cree killbill; de ella solo se siguen su próxima fecha y su final. Si se pasó con una versión anterior al 2026-12-24, la serie se fue con él: hay que terminarla en killbill. Si el hogar de destino también se importa, es un gasto hecho en fogarr y V-1 detiene la importación |
| Serie: nombre, notas, categoría, quién paga, etiquetas | Lo cambiado en fogarr | |
| Serie: importe con su forma de repartir y sus partes | Lo cambiado en fogarr | Un solo dato: nunca el importe de un lado con las partes del otro |
| Serie: cada cuánto, primera fecha, próxima fecha y fecha de fin | Lo cambiado en fogarr | Un solo dato. La próxima fecha es la primera que no tiene ya su gasto: con la regla de killbill, desde la suya; con la de fogarr, después del último que creó killbill |
| Serie: estado | Lo cambiado en fogarr | Una pausada o terminada en fogarr no revive. Si allí nadie lo tocó, terminarla en killbill la termina |
| Gasto de una serie que han creado los dos para la misma fecha (con una versión de fogarr anterior al 2026-12-24) | killbill | Queda uno, el suyo (`A-OCCURRENCE-REPLACED`). Si no coinciden importe, pagador o partes, o alguien tocó el de fogarr, no se importa nada: `B-OCCURRENCE`. El que solo ha creado fogarr se queda (`A-OCCURRENCE-EXTRA`) y, en un hogar compartido, detiene la importación (V-1) |
| Gastos, partes, líneas, liquidaciones y presupuestos | killbill siempre | Lo editado en fogarr se pisa. Un gasto o un pago hecho en fogarr en un hogar compartido importado detiene la importación (V-1) |
| Gasto compartido en killbill después de importarlo | killbill | Pasa al otro hogar con sus partes, y su serie con él (`A-EXPENSE-HOUSEHOLD`); de lo cambiado en esa serie solo se conserva la pausa o el final. Con una foto, un documento, un coste o un tutor puestos en fogarr, no se importa nada: `B-EXPENSE-HOUSEHOLD` |
| Fila borrada en killbill | Se queda en fogarr | `A-STALE` |

- **Cómo se sabe que algo se cambió en fogarr**:
  - La importación guarda en su estado (`import.killbill`, `baseline`) una huella de lo que deja en cada campo. Si el campo no coincide con ella, se cambió en fogarr, y desde entonces es de fogarr aunque un día vuelva a coincidir. Un cambio deshecho antes de la siguiente importación no se ve: cuenta como no tocado.
  - Lo borrado se sabe por los identificadores importados (`ids`), que guardan todas las versiones y nunca se pierden, tampoco con dos importaciones a la vez: la segunda espera a la primera. Si hay hogares ya importados y falta ese estado, no se importa nada (`B-STATE-MISSING`): lo borrado volvería, también una lista que hubiera sido privada.
  - Lo importado antes de guardar huellas, o la de ese campo (el correo, desde el 2026-12-25): si la fila no se ha escrito en fogarr desde la última importación (`updatedAt`), llega lo de killbill. Si se ha escrito, o la última importación fue parcial, no se puede saber qué campo cambió: se conserva lo de fogarr y se avisa (`A-KEPT-UNSURE`). El orden de las listas se conserva siempre en ese caso, porque reordenarlas no mueve `updatedAt`.
  - De una cuenta o un hogar borrados solo se sigue guardando su identificador: se quitan del estado las huellas de sus fichas y los identificadores de lo que contenían.
  - Si alguien borra una cuenta o un hogar, lo cierra o pasa un gasto a compartido mientras se prepara la importación, no se escribe nada y se pide relanzarla.
- **Un hogar no se queda sin `OWNER`** por juntar las bajas y los papeles de los dos lados (RF-NUC-35): si no quedaría ninguno, quienes lo son en fogarr siguen siéndolo (`A-OWNER-KEPT`) hasta que haya otro. Si allí ya no lo era nadie, vale el papel de killbill de quien esté activo; y si killbill solo tiene de propietario a quien borró su cuenta en fogarr, lo es quien lleve más tiempo en el hogar, con cuenta y mejor si puede entrar y no tiene el acceso limitado. A quien está de baja en fogarr no se le devuelve el acceso ni para esto: ese hogar se queda sin nadie activo.
- **Bajas que llegan de killbill**: como en cualquier baja, los artículos pendientes de esa persona quedan sin asignar y sus listas privadas, archivadas (`03-listas.md`, RF-LIS-15 CA4).
- **Asientos**: el asiento de un gasto del origen que deja de mover saldo se retira. El de una liquidación no: si sobra, es un pago confirmado o anulado en fogarr, y V-1 detiene la importación.
- **Instancia de destino no vacía**: se admite si no hay colisiones. Un usuario existente con el mismo correo y distinto `id` es bloqueante (`B-TARGET-USER`): la herramienta no fusiona identidades. Tampoco se escribe un correo que en fogarr sea ya de otra cuenta, salvo que esa persona conserve allí el suyo: entonces el de killbill no se usa y no hay colisión. No lo es si la cuenta importada se borró en fogarr y esa persona se registró de nuevo: no se importa ni se une a la nueva. Tampoco une a quien entró en un hogar importado por fogarr y después entra también en killbill: bloqueante `B-TARGET-MEMBER`. Una lista que en killbill esté ahora en otro hogar (killbill no lo permite desde su interfaz) también detiene la importación: `B-LIST-MOVED`. Y una categoría importada que se borró en fogarr y se volvió a crear allí con la misma clave: `B-TARGET-CATEGORY`. Recomendación: importar **antes** de pasar por `/setup`; el asistente queda desactivado porque ya habrá usuarios.
- **Los gastos recurrentes los crea solo killbill hasta el cambio definitivo** (decisión del 2026-12-24; `02-gastos.md`, RF-GAS-59 CA6). Toda serie importada lleva `awaitsImport` y el trabajo de fogarr no la toca. Las instalaciones que ya habían importado quedan igual al actualizar (migración `expenses/0016`).
- **Cambio definitivo (`--finalize`)**: con killbill parado, importa por última vez y, si termina con el código `0`, quita `awaitsImport` a todas las series y sella, en una transacción. Desde entonces no se importa más (código `3`), para que nadie sobrescriba datos ya modificados en fogarr; repetir la orden no hace nada (código `0`). Con cualquier fallo no se activa nada. Las series que alguien pausó en fogarr siguen en pausa, y las que killbill ya no creaba (las terminó o las borró) pasan a estarlo: el informe nombra las dos. No se hace con un hogar a la espera de borrarse (`B-HOUSEHOLD-REMOVAL`) ni con tickets por copiar (código `4`): después ya no llegarían. `--skip-import` hace lo mismo sin la última importación, para una instancia ya en uso que no pasaría V-1: exige que ya se haya importado y se pierde lo que killbill tenga de más.
- **Modo simulación (`--dry-run`)**: ejecuta las fases 0 a 4 completas contra el PostgreSQL real, **incluida la verificación de saldos**, y termina siempre en `ROLLBACK`. En la fase 6 solo analiza (existencia, tipo, tamaño, espacio libre) sin escribir. Genera el mismo informe, marcado como simulación. Es la herramienta de ensayo: se repite hasta que salga limpio.
- **Sin efectos secundarios**: no se llama a `emit`, no se crean notificaciones ni recordatorios, no se envía ningún aviso push (el trabajo `core.notifications.deliver` no se encola) y no se encolan trabajos. Los proveedores de costes y de calendario no se ven afectados.
- **Réplicas de la aplicación** NUEVO: la herramienta escribe con `rootDb`, sin pasar por `recordChanges` de `@/core/sync`, así que un dispositivo ya emparejado no se enteraría de los cambios por sincronización incremental. Regla: si al importar existe alguna fila en `core_device`, la herramienta lo anota como aviso `A-DEVICES-PAIRED` y, para cada hogar tocado, deja el estado de sincronización de modo que la siguiente llamada a `/sync` de cualquier dispositivo devuelva `reset: true` (`resetSyncLog` de `@/core/sync`: incrementa `syncRevision`, sube a ella el suelo `syncFloorRevision` y vacía el `core_sync_change` del hogar; RF-NUC-161). Las escrituras que esos dispositivos tuvieran en cola se envían después con normalidad. En el corte definitivo el caso no se da: se parte de una base de datos vacía y nadie ha emparejado todavía.

### 8.4 Informe

Dos ficheros en `<report-dir>/<fecha>/`: `report.json` (para comparar ejecuciones) y `report.md` (para leer), con permisos `0600`. Contenido:

1. Cabecera: versión de fogarr y de la herramienta, modo, huella del origen (última migración, recuento y `MAX(updatedAt)` por tabla), zona horaria, duración.
2. Recuentos por tabla: origen, migradas, creadas, actualizadas, omitidas con motivo.
3. Anomalías: código, gravedad, recuento e identificadores afectados.
4. Sumas de control (8.6) lado a lado.
5. **Saldos por hogar y miembro**: referencia de killbill, saldo en fogarr, diferencia.
6. Ficheros: referenciados, migrados, ausentes, huérfanos, bytes de origen y de destino.
7. Usuarios: con y sin contraseña en killbill, invitados, y los que conservan la contraseña de fogarr (recuento e identificadores). Debajo, qué se conserva de fogarr, por identificador y campo, sin nombres; los artículos, contados por lista (8.3).
8. Acciones manuales pendientes (invitaciones que reemitir, hogares que revisar —entre ellos los efímeros migrados como archivados—, usuarios que deben emparejar su móvil).
9. Lo que no se migra por decisión del usuario (`0008`): liquidaciones de 0 € (`A-SETTLEMENT-ZERO`) y la condición de efímero de los espacios (`A-EPHEMERAL-ARCHIVED`).

Por la norma de registro de `04-convenciones.md`, la salida por consola solo muestra agregados y códigos; los importes por persona están únicamente en el fichero de informe, que se identifica por `memberId` y nombre visible, sin correos.

### 8.5 Control previo (antes de escribir nada)

Bloqueantes: detienen la importación con código `1`.

| Código | Comprobación |
|---|---|
| `B-SPLIT-SUM` | En todo gasto compartido con partes, Σ `Split.amount` = `Expense.amount` |
| `B-SPLIT-NEGATIVE`, `B-SPLIT-DUP` | Ninguna parte negativa; ningún gasto con dos partes del mismo usuario |
| `B-EXPENSE-AMOUNT`, `B-SETTLEMENT-AMOUNT`, `B-SETTLEMENT-SELF` | Todo gasto con importe > 0; ninguna liquidación con importe negativo ni, con importe distinto de 0, con deudor y receptor iguales |
| `B-GUEST-PERSONAL` | Ningún dato personal (`ownerId` sin grupo) pertenece a un usuario invitado (4.1) |
| `B-CURRENCY` | Toda fila con `currency = 'EUR'` y `minorUnit = 2` |
| `B-EMAIL-DUP`, `B-TARGET-USER` | Sin colisiones de correo, ni en el origen ni contra el destino |
| `B-SYSCAT-MISSING` | Toda `key` de categoría de sistema usada existe en destino |
| `B-HASH-FORMAT`, `B-NO-ADMIN`, `B-SPACE-INDIVIDUAL` | Apartados 7, 4.2 y 4.1 |
| `B-FK` | Toda clave ajena contable (`paidById`, `Split.userId`, `fromUserId`, `toUserId`, `expenseId`) apunta a una fila existente |
| `B-LEDGER-DRIFT` (P-07) | En el origen, el saldo por fórmula y el saldo del libro mayor coinciden para cada miembro (definiciones en 8.6). Si no coinciden, killbill ya está descuadrado: se corrige allí con su `scripts/reconcile-ledger.ts` o se relanza con `--accept-source-drift`, que toma **la fórmula** como referencia y deja las diferencias en el informe |

Bloqueantes añadidos al implementar (2026-12-10): `B-AMOUNT-FORMAT` (un importe del origen no es un número entero de céntimos) y `B-ENUM` (un valor de enumerado que la herramienta no conoce). Añadido el 2026-12-11: `B-DISK-SPACE`, si no hay espacio libre para los tickets (apartado 6, «Volumen»). Solo se comprueba con `--uploads`. Añadidos el 2026-12-23: `B-TARGET-MEMBER`, `B-LIST-MOVED`, `B-TARGET-CATEGORY` y `B-STATE-MISSING` (8.3). Añadido el 2026-12-24: `B-OCCURRENCE` (8.3). `B-HOUSEHOLD-REMOVAL`, del 2026-12-23, se retiró el 2026-12-24: un hogar a la espera de borrarse se deja como está y lo demás se importa (`A-HOUSEHOLD-REMOVAL`); solo detiene `--finalize`. También del 2026-12-24, `B-EXPENSE-HOUSEHOLD` (8.3).

Avisos (no detienen): `A-AVATAR-IMAGE`, `A-NO-EMAIL`, `A-CATEGORY-STYLE`, `A-RECEIPT-TYPE` (añadidos al implementar: 4.2, 4.4 y 6), `A-MEMBER-SYNTH`, `A-XOR-BOTH`, `A-XOR-NONE`, `A-VISIBILITY`, `A-CROSS-REF`, `A-GUEST-ROLE`, `A-EPHEMERAL-ARCHIVED`, `A-EMPTY-SPACE`, `A-OWNER-PROMOTED`, `A-JOINEDAT-TIE`, `A-PERSONAL-PAYER`, `A-SPLIT-MATERIALIZED`, `A-STRATEGY-CHANGED`, `A-ITEMIZED-AS-CUSTOM` (4.5, regla 2), `A-OCCURRENCE-DUP`, `A-LINE-ASSIGNEE`, `A-SETTLEMENT-ZERO`, `A-BUDGET-SKIPPED`, `A-SERIES-NO-TEMPLATE`, `A-CATEGORY-MERGED`, `A-TAG-MERGED`, `A-POLICY` (reservado: ninguna regla de este documento lo produce), `A-FINGERPRINT`, `A-TRUNCATED`, `A-ITEM-QUANTITY`, `A-AISLE-UNKNOWN`, `A-RECEIPT-URL`, `A-RECEIPT-MISSING`, `A-NO-PASSWORD`, `A-PASSWORD-KEPT` (apartado 7), `A-MEMBER-KEPT`, `A-PROFILE-KEPT`, `A-HOUSEHOLD-KEPT`, `A-CATEGORY-KEPT`, `A-TAG-KEPT`, `A-TAG-DROPPED`, `A-LIST-KEPT`, `A-DELETED-KEPT`, `A-CATEGORY-RETURNED`, `A-KEPT-UNSURE`, `A-OWNER-KEPT`, `A-ACCOUNT-DELETED`, `A-HOUSEHOLD-DELETED`, `A-HOUSEHOLD-ORPHAN`, `A-HOUSEHOLD-REMOVAL`, `A-EXPENSE-MOVED`, `A-SERIES-KEPT`, `A-OCCURRENCE-REPLACED`, `A-OCCURRENCE-EXTRA` (8.3), `A-NUL`, `A-STALE`, `A-DEVICES-PAIRED`.

El control previo calcula además, sin escribir, todo lo que la carga va a decidir por su cuenta, para que la simulación lo muestre: empates de `joinedAt` y su ajuste (4.3), estrategias inferidas que cambian (4.5), fusiones de etiquetas y de categorías por clave normalizada en **todos** los hogares (4.4, 4.12), liquidaciones de 0 € omitidas (4.8) y presupuestos que quedan como regla indefinida (4.10).

### 8.6 Verificación

Todo se comprueba dentro de la transacción de carga; un solo fallo la revierte.

**V-1 · Saldos por miembro, al céntimo (criterio principal).** Para cada espacio de killbill y cada usuario con alguna pertenencia a él (activa o no), se calculan cuatro cifras:

| Cifra | Cálculo |
|---|---|
| `S_origen_fórmula` | Σ importes de gastos `SHARED` del espacio que pagó − Σ sus partes + Σ liquidaciones `CONFIRMED` que pagó − Σ liquidaciones `CONFIRMED` que recibió. Los gastos sin partes se reparten como en 4.6 |
| `S_origen_libro` | Σ `LedgerEntry.amount` de su `Account` en ese espacio (0 si no tiene cuenta). Es lo que killbill muestra en pantalla |
| `S_destino_libro` | Σ entradas del libro regenerado en fogarr para su `memberId` |
| `S_destino_fórmula` | La misma fórmula, calculada con el código de dominio de fogarr (`packages/modules/expenses/src/domain/`) sobre las tablas de destino |

Condición: las cuatro son **idénticas** (enteros, diferencia exactamente 0), salvo `S_origen_libro` cuando se usa `--accept-source-drift`. Se incluyen los miembros `LEFT` y `REMOVED`: killbill los oculta en pantalla, pero sus asientos existen y deben cuadrar.

**V-2 · Suma cero.** En cada hogar, Σ `S_destino_libro` de todos sus miembros = 0, y cada asiento individual suma 0.

**V-3 · Recuentos.** Por tabla: filas de origen = filas migradas + filas omitidas, y cada omisión tiene un motivo de los apartados 4 y 5. Filas creadas por la herramienta (hogares personales, miembros personales y sintéticos, partes materializadas, clones) contadas aparte y justificadas una a una. Lo borrado en fogarr (8.3) se cuenta aparte y tiene que seguir sin estar, también las cuentas y los hogares.

**V-4 · Sumas de control**, calculadas en origen y en destino con el mismo criterio:

| Suma | Agrupación |
|---|---|
| Σ `Expense.amount` y recuento | Por hogar de destino y por mes civil; total general |
| Σ `Split.amount` y recuento | Por hogar y por miembro |
| Σ `Settlement.amount` y recuento | Por hogar y por `status`. Las de importe 0 se cuentan aparte como omitidas: la suma no cambia y el recuento de destino es el de origen menos ellas |
| Σ `ReceiptLineItem.lineTotal` y recuento | Por gasto (se compara la huella del conjunto). Además: líneas con `assignedToId` en origen = filas de `expenses_receipt_line_assignee` + las anotadas en `A-LINE-ASSIGNEE` |
| Σ `Budget.amount` (filas migradas), Σ `amountCents` de series y recuento de `expenses_recurring_split` | Por hogar. El importe de una serie con plantilla es el del gasto plantilla. Sin las series cuyo importe se conserva de fogarr (8.3) |
| Huella de contenido | sha256 de las líneas `id|importe` ordenadas por `id`, por tabla contable. Detecta un importe cambiado aunque las sumas se compensen |
| Elementos de lista | Recuento total y de marcados por lista, solo de los importados: no cuentan los añadidos en fogarr, los borrados en fogarr ni los que ya no están en killbill. En los marcados no cuentan aquellos cuya marca es de fogarr (8.3) |

**V-5 · Integridad de destino.** Las partes guardadas de cada serie suman su importe. El orden canónico de los miembros de cada hogar en fogarr (`joinedAt`, `Member.id`) es el mismo que el de killbill (`joinedAt`, `userId`); ningún `(householdId, nameNormalized)` de etiqueta ni `(householdId, key)` de categoría se repite; toda columna `...MemberId` pertenece al hogar de su fila; toda categoría y etiqueta referenciada es de sistema o del mismo hogar; en todo gasto con partes, Σ partes = importe; todo hogar tiene al menos un `OWNER` activo, salvo el que no tiene a nadie activo en killbill o en fogarr; ninguna lista que fuera privada antes de cargar deja de serlo ni cambia de dueño; ningún modelo de módulo queda con `householdId` nulo.

**V-6 · Ficheros** (tras la fase 6): gastos con `receiptUrl` válido = enlaces `receipt` creados + ausentes informados; cada adjunto existe en disco con el tamaño registrado y su miniatura.

- Un gasto cuenta como enlazado si tiene el enlace y además su `receiptAttachmentId` apunta a ese adjunto.
- Cuentan como ausentes informados los gastos con `A-RECEIPT-MISSING` y los de un fichero anotado como `A-RECEIPT-TYPE`.
- V-6 se comprueba fuera de la transacción de carga, que ya está confirmada. Si falla, el código es `4` (relanzar), no `2`.

**V-7 · Acceso**: cada usuario con hash en origen tiene una fila `core_account` de credenciales, y solo una, sea la importada o la conservada de fogarr (apartado 7). Si no es la conservada, lleva el hash del origen. Un usuario sin hash en origen solo la tiene si se puso la contraseña en fogarr. La prueba real de inicio de sesión es manual (9.3, paso 7), porque la herramienta no conoce las contraseñas.

**Prueba automatizada de la propia herramienta.** `apps/server/scripts/import-killbill/` incluye un test de integración (Vitest, contra PostgreSQL real, sobre el código fuente y no sobre el paquete compilado; `mysql2` es dependencia **opcional** del servidor, `optionalDependencies`, como dice `AGENTS.md`) con un volcado MySQL de ejemplo que contiene, como mínimo: un espacio de dos, uno de cuatro con un miembro `LEFT` que pagó gastos, un espacio efímero activo con un invitado (que debe quedar como `GROUP` archivado, con el invitado en `LIMITED` y `A-EPHEMERAL-ARCHIVED`), un gasto antiguo sin partes, un importe impar a partes iguales, un ticket repartido por líneas con descuento negativo, otro cuyas partes de killbill no salen del reparto por líneas de fogarr (queda `CUSTOM` con `A-ITEMIZED-AS-CUSTOM`; la prueba edita después su importe por la API y comprueba que solo se reparte la diferencia), liquidaciones en los tres estados y una de importe 0 (que debe quedar omitida con `A-SETTLEMENT-ZERO`), un gasto compartido con categoría personal, un gasto sin categoría, un gasto cuyo `splitStrategy` guardado contradice sus partes, etiquetas duplicadas que solo difieren en mayúsculas y tildes (en un hogar compartido y en uno personal), dos miembros de un mismo espacio con `joinedAt` idéntico cuyos `Membership.id` ordenan al revés que sus `userId`, una serie mensual con plantilla repartida de forma desigual, presupuestos de varios meses de una misma categoría, una lista con pasillos de las nueve claves y un `receiptUrl` cuyo fichero falta. Para la fase 6 incluye además dos instancias de una serie que comparten la foto de su ticket (JPEG de más de 2560 px), un ticket PNG y un fichero que empieza como un JPEG pero no se puede descodificar. Las pruebas unitarias del plan usan además los vectores `domain/__vectors__/itemized.json` de Gastos como oráculo de la regla 2 de 4.5 y del paso de las líneas a céntimos (`02-gastos.md` §10.2, punto 8). El test comprueba V-1 a V-7 y la idempotencia: dos ejecuciones seguidas, la segunda sin cambios ni en la base de datos ni en los ficheros. También comprueba que relanzar rehace una miniatura borrada. Lo que el volcado no puede contener: etiquetas duplicadas en un hogar compartido (la colación de MySQL lo impide, 4.12; la fusión se prueba en las pruebas unitarias del plan).

**Lectura por la API** NUEVO. El mismo test, tras importar, lee cada hogar migrado por los procedimientos del contrato que usan la web y la aplicación, con el cliente tipado del contrato sobre `app.request` de la aplicación Hono (`createApp()`), en memoria y sin abrir un puerto, como el resto de pruebas de integración (`04-convenciones.md` §4) (hogares y miembros, lista de gastos, detalle de un gasto con ticket y líneas, saldos, liquidaciones, listas y elementos, lista y descarga del adjunto migrado, original y miniatura, y `GET …/sync?scope=lists` cuando exista `/sync`) y valida cada respuesta contra su esquema de salida. Comprueba así que ningún dato migrado (identificadores no cuid, nombres sustituidos, miembros `REMOVED`, valores de enumerado heredados) produce un 422 o una respuesta que un cliente no sepa mostrar. No sustituye a V-1…V-7 ni forma parte de la transacción de carga.

### 8.7 Estado de la implementación (2026-12-11)

Cambios: `docs/cambios/2026-12-10-importador-killbill.md` y `docs/cambios/2026-12-11-importador-tickets.md`. Guía del ensayo: `docs/ensayo-migracion-killbill.md`.

- **Hecho**:
  - fases 0 a 7 y el control previo completo (8.5);
  - el plan de 4.1 a 4.13 y la carga idempotente por `id`, con `A-STALE`;
  - V-1 a V-5 y V-7 dentro de la transacción;
  - la copia de los tickets a adjuntos (apartado 6, pasos 1 a 6) con `B-DISK-SPACE`, y V-6 tras ella;
  - el estado y el sellado en `core_instance_setting` (`import.killbill`);
  - el informe `report.json` y `report.md` (`0600`), y `--dry-run` siempre en `ROLLBACK`. En simulación, la fase 6 solo analiza: existencia, tipo por bytes mágicos, sha256, tamaño, huérfanos y espacio libre.
- **Aplazado**: los avatares con imagen (4.2), `lists_item_history` (4.13) y, en la lectura por la API, `/sync`, que no existe todavía.
- **Precisado**: `ITEMIZED` solo si el reparto por líneas reproduce las partes, y si no `CUSTOM` con `A-ITEMIZED-AS-CUSTOM` (4.5, regla 2; `docs/cambios/2026-12-10-importador-itemized-e-ids.md`); asignados de línea sin parte (4.7); identificador del adjunto de ticket con hash (3.1; el plan ya lo calcula para la fase 6); series sin plantilla con importe ≤ 0 (4.11); etiquetas y tildes (4.12); la entrada de actividad (5); las opciones de conexión (8.1); `mysql2` opcional (8.6).

## 9. Plan de corte

**Cuándo** (decisión [`0014`](../decisiones/0014-nucleo-amplio-y-hoja-de-ruta.md), punto 7). El corte es un **hito propio, sin fecha ni fase**: killbill no se apaga hasta que haya una versión final que satisfaga a quien lo usa. Condiciones mínimas, todas necesarias (las mismas que en `00-vision-y-alcance.md` §8 y `05-clientes-y-api.md` §8.1):

1. La fase 4 está terminada, sin contar la réplica de Listas.
2. Existe la exportación por hogar (RF-NUC-134).
3. Pasan las pruebas con Maestro de las pantallas de Listas y Gastos de la aplicación.
4. La migración definitiva cumple CE-01 y CE-02.
5. El usuario da su visto bueno expreso.

La réplica de Listas con `/sync` (RF-NUC-161 y RF-LIS-17) **ya no es condición** (decidido el 2026-12-25). Sigue pendiente, sin bloquear el corte, y tampoco lo bloquea la parte de CE-19 que la necesita.

Las condiciones 1 a 3 se comprueban antes de empezar 9.2; la 4, durante el día del corte (9.3), y la 5, antes del paso 8. Hasta entonces killbill sigue en producción y es la única fuente de verdad. La fase 2 se cierra con una migración **de ensayo** en verde (9.1), que no sustituye a killbill; la migración definitiva es la del día del corte. El corte no espera a la publicación en las tiendas (fase 5): la aplicación se instala por TestFlight, por la prueba interna de Google Play o con el APK.

### 9.1 Ensayos (desde la fase 2 y en los días previos al corte; killbill sigue en uso)

El primer `--dry-run` sobre una copia real se lanza **ya**, sin esperar a ninguna fase (decidido el 2026-12-20): dará el volumen real y los bloqueantes.

1. Volcar la base de datos de killbill (`mysqldump --single-transaction`) y copiar el volumen de subidas. Restaurar el volcado en un MySQL temporal: **los ensayos nunca se lanzan contra producción**.
2. Levantar fogarr en una dirección provisional con una base de datos vacía, con la imagen `importer` (8.1).
3. `fogarr import-killbill --dry-run` hasta que no queden bloqueantes. Los que aparezcan (`B-SPLIT-SUM`, `B-SPLIT-NEGATIVE`, `B-LEDGER-DRIFT`) se corrigen **en killbill**, desde su interfaz, y se repite con un volcado nuevo.
4. Una importación real de ensayo y una revisión manual con datos reales **en la web**, desde el ordenador y desde el navegador del móvil: saldos, historial, tickets, listas, y el flujo completo de fotografiar un ticket y repartirlo. En los ensayos de la fase 2 la aplicación aún no tiene Listas ni Gastos y la revisión es solo web. En los ensayos previos al corte es obligatorio además emparejar un dispositivo con el servidor de ensayo y repetir la revisión en la aplicación, incluida la lista de la compra sin conexión; al terminar se desvincula, porque la aplicación solo guarda un servidor.
5. Anotar la duración, que fija la ventana de corte (previsión: menos de 30 minutos en total), y el pico de memoria del proceso de importación (8.1).
6. Descartar la base de datos de ensayo.

**Ensayo del 2026-12-25.** Se hizo una importación de ensayo con datos reales: todas las verificaciones salieron correctas y repetirla no duplicó nada. Faltaban algunas fotos de tickets, que tampoco estaban en killbill.

### 9.2 Preparación

- Desplegar fogarr con la imagen `importer` de la versión que se va a usar (8.1) y configurarlo con su `.env` definitivo. Correspondencia de variables: `GEMINI_API_KEY` → `FOGARR_GEMINI_API_KEY`; `OPENROUTER_API_KEY` → `FOGARR_OPENROUTER_API_KEY`; `OPENROUTER_OCR_MODEL` → `FOGARR_OPENROUTER_MODEL`; `FOGARR_OCR_PROVIDER=gemini,openrouter`; `EPHEMERAL_SPACES_ENABLED` no se traslada: los hogares efímeros están aplazados y sus espacios se migran como `GROUP` archivados (4.1), así que `FOGARR_EPHEMERAL_ENABLED` se deja sin definir. `JWT_SECRET` **no** se reutiliza: `FOGARR_SECRET` es nuevo.
- `FOGARR_URL` debe valer ya **el dominio definitivo**: de él dependen las cookies, la comprobación de `Origin` y el código QR de emparejamiento (`fogarr://pair?server=<FOGARR_URL>&code=…`). Además, cada aplicación emparejada guarda la dirección del servidor: cambiarla después obliga a volver a emparejar todos los dispositivos.
- Decidir las variables de la aplicación móvil, sin equivalente en killbill: `FOGARR_DEVICE_PAIRING` (`on` por defecto), `FOGARR_PUSH` (`expo` por defecto; `off` si no se quiere ninguna llamada saliente) y `FOGARR_PUSH_CONTENT` (`generic` por defecto).
- Revisar el proxy inverso heredado de killbill: debe dejar pasar la cabecera `Authorization`, las respuestas en *streaming* (SSE) y cuerpos de hasta `FOGARR_MAX_UPLOAD_MB` (`03-tenancy-y-seguridad.md` §8.2). En killbill solo el punto MCP usaba `Authorization`, y no había SSE (las listas se refrescaban por sondeo). fogarr también sondea hasta que llegue el tiempo real por SSE (v1); la revisión se hace igualmente, para no repetirla entonces.
- Avisar a los usuarios: fecha, parada breve, tendrán que iniciar sesión otra vez **en la web** con la misma contraseña y borrar el acceso directo de killbill de la pantalla de inicio. Se les indica cómo instalar la aplicación de fogarr (TestFlight, prueba interna de Google Play o APK; la de las tiendas si ya está publicada) y cómo emparejarla tras el corte (apartado 12). Quien hubiera emparejado su móvil con un servidor de ensayo debe desvincularlo antes.
- Hacer capturas de la pantalla de saldos de killbill de cada espacio activo: es la comprobación humana del paso 7.

### 9.3 Día del corte

| Paso | Acción | Punto de control |
|---|---|---|
| 1. Congelar | Parar el contenedor de la aplicación killbill y dejar en marcha solo su MySQL. killbill no tiene modo de solo lectura **[S]**: parar la aplicación es la única congelación fiable (web, API y MCP a la vez) y evita que materialice gastos recurrentes durante la ventana | El dominio responde con una página de mantenimiento del proxy |
| 2. Copia final | `mysqldump --single-transaction` y `tar` del volumen `killbill_uploads`; guardar ambos fuera de la máquina y anotar su sha256 | Copias verificadas |
| 3. Simulación final | `fogarr import-killbill --dry-run` contra el MySQL congelado, sobre una base de datos fogarr vacía | Código `0`, sin bloqueantes |
| 4. Importación | El mismo comando sin `--dry-run` | Código `0`; V-1 a V-6 en verde |
| 5. Copia de fogarr | `fogarr backup --with-attachments` | Punto de restauración «recién migrado» |
| 6. Revisión del informe | Leer `report.md`: avisos, ficheros ausentes, acciones pendientes | Sin sorpresas respecto al ensayo |
| 7. Validación manual | Por la dirección provisional y **solo en la web** (ordenador y navegador del móvil): cada usuario inicia sesión con su contraseña; los saldos coinciden con las capturas; se abren tres tickets antiguos; se crea un gasto de prueba fotografiando un ticket y **se borra**; se marca un elemento de una lista. **No se empareja ninguna aplicación contra la dirección provisional**: quedaría apuntando a una dirección que va a desaparecer | Lista completa |
| 8. Cambio definitivo | La orden del paso 4 con `--finalize`: importa por última vez, activa los gastos recurrentes (8.3) y sella. Después, volver a levantar el servicio `app` con la imagen normal de la misma versión (8.1) | Código `0` y «Cambio definitivo HECHO». Con cualquier otro código no se ha activado nada: se corrige y se repite |
| 9. Redirigir el dominio | Apuntar el proxy inverso al contenedor de fogarr (apartado 9.5). Emitir invitaciones si hacen falta y, si fogarr ya tiene servidor MCP, que cada usuario con agentes cree su clave de API. Cada usuario empareja ahora la aplicación contra el dominio definitivo (`/account/devices` → «Añadir dispositivo») y se repite en ella la prueba del ticket y de la lista | El dominio sirve fogarr con TLS válido y `GET /api/v1/meta` responde `app: "fogarr"` desde fuera de la red local. **Punto de no retorno práctico**: desde aquí los usuarios escriben en fogarr |

### 9.4 Después

- **Observación de 30 días**: killbill permanece parado pero intacto (contenedores, base de datos y volúmenes). No se borra nada.
- Primera semana: revisar a diario que el trabajo de gastos recurrentes genera lo esperado (una vez, no dos) y que los saldos siguen siendo coherentes.
- La primera semana, comprobar en un dispositivo real de cada plataforma un ticket antiguo y una lista migrada sin conexión.
- Cuando la aplicación se publique en las tiendas (fase 5 de `05-clientes-y-api.md` §8.1, posterior a los módulos), no hay ninguna migración adicional de datos: los datos ya están en el servidor.
- Cerrado el periodo: archivar el volcado final y el `tar` de subidas (contienen las imágenes originales sin recomprimir) y eliminar el despliegue de killbill. Archivar el repositorio de killbill con una nota que remita a fogarr.

### 9.5 Redirección del dominio

- **Mismo dominio** (recomendado): los enlaces y marcadores siguen funcionando. Añadir en el proxy una redirección de las rutas antiguas de killbill a `/` (fogarr usa `/h/{householdId}/…`, la misma jerarquía en la web y en la aplicación; no hay equivalencia ruta a ruta). Ni killbill ni la web de fogarr registran *service worker*, así que no queda ninguna caché de aplicación que invalidar en los navegadores. El acceso directo de killbill en la pantalla de inicio (su PWA mínima) seguiría abriendo el dominio con el nombre y el icono antiguos: se pide a los usuarios **borrarlo**. La web de fogarr no se instala como PWA; el sustituto en el móvil es la aplicación de Android o iOS.
- **Dominio nuevo**: el antiguo responde con una redirección 301 al nuevo durante el periodo de observación. La redirección sirve a los navegadores, no a la aplicación: los dispositivos se emparejan siempre contra el dominio nuevo.
- **Cambio de dominio posterior al corte**: la web solo necesita `FOGARR_URL` nuevo; cada aplicación emparejada debe desvincularse y emparejarse otra vez (v1 admite un servidor por instalación y no sigue redirecciones de dominio). Es un motivo más para decidir el dominio antes del paso 9 (pregunta abierta 5).
- Las URL antiguas `/uploads/<uuid>.<ext>` **dejan de funcionar a propósito**: en fogarr los tickets exigen un actor autenticado (cookie en la web, credencial de dispositivo en la aplicación) y pertenencia al hogar.
- El punto MCP de killbill deja de responder. El de fogarr (v1, fase 6a) está también en `/api/mcp`, con clave nueva y herramientas con otros nombres; hasta que exista, esa ruta devuelve 404.
- La API interna de killbill (`/api/...` sin versión) desaparece; la de fogarr es `/api/v1` y es el contrato que consumen la web y la aplicación. No hay capa de compatibilidad con las rutas antiguas: killbill no tenía clientes externos salvo MCP.

### 9.6 Marcha atrás

| Momento | Procedimiento | Pérdida |
|---|---|---|
| Antes del paso 9 (fogarr aún no es público) | Arrancar el contenedor de killbill. Nada más: su base de datos no se ha tocado | Ninguna |
| Entre el paso 9 y el primer dato nuevo | Repuntar el proxy a killbill y arrancarlo | Ninguna |
| Volver a intentarlo tras el paso 8 | La instancia está sellada: restaurar la copia del paso 5, que aún no lo estaba, y repetir desde el paso 3 | Lo hecho en fogarr desde esa copia |
| Con datos nuevos en fogarr (primeras 48 h; decisión explícita del administrador) | Exportar cada hogar con datos nuevos desde fogarr (RF-NUC-134: ZIP con JSON, lo pide su `OWNER`), repuntar el proxy, arrancar killbill y **reintroducir a mano** en killbill lo creado desde el corte | Trabajo manual. No existe migración inversa y no se va a construir. RF-NUC-134 todavía no existe: por eso es condición del corte (apartado 9) |
| Pasadas 48 h | No se vuelve a killbill. Los problemas se corrigen en fogarr; un fallo de datos se resuelve restaurando la copia del paso 5 y relanzando, o con una migración correctiva | — |

Si ya hay aplicaciones emparejadas cuando se decide volver a killbill, quedan sin servidor: killbill no tiene API para ellas. Cada usuario pulsa «Desvincular este dispositivo» (los cambios que tuviera en cola sin enviar se pierden y deben contarse entre lo que se reintroduce a mano) y vuelve a la web de killbill. Si en lugar de volver a killbill se **restaura la copia del paso 5**, las credenciales de dispositivo emitidas después de esa copia dejan de existir: las aplicaciones reciben 401, borran sus datos locales y hay que emparejarlas de nuevo.

Criterios para activar la marcha atrás en las primeras 48 h: saldos que no cuadran con las capturas sin explicación, imposibilidad de iniciar sesión para algún usuario, o el flujo de ticket inutilizable **en la web**. Un fallo que solo afecte a la aplicación móvil no justifica la marcha atrás: la web es completa y se sigue usando mientras se corrige.

## 10. Riesgos

| # | Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|---|
| R-01 | El dominio de fogarr calcula distinto que killbill (regla del céntimo, orden de miembros) | Media | Alto | Las partes se copian, no se recalculan; V-1 compara cuatro cifras; los empates de `joinedAt` se deshacen para conservar el orden de killbill (4.3, V-5); tests portados de killbill con casos de 3, 4 y 5 miembros |
| R-02 | Datos de origen descuadrados (partes negativas, suma de partes ≠ importe, libro desviado) | Media | Alto | Bloqueantes del control previo; se corrige en killbill antes del corte, detectado en los ensayos |
| R-03 | Gastos antiguos sin partes cuyo efecto depende de quién es miembro hoy | Baja | Medio | Se materializan con la regla exacta de killbill; listados en el informe para revisión |
| R-04 | Usuario referenciado en un espacio sin pertenencia | Baja | Medio | Miembro sintético `REMOVED`; la suma cero se mantiene y se informa |
| R-05 | Referencias a categorías o etiquetas de otro ámbito | Media | Bajo | Clonado determinista en el hogar correcto (3.5) |
| R-06 | Fecha de un gasto desplazada un día por la conversión UTC → fecha civil | Media | Medio | Zona explícita; histograma de horas en el informe; suma de control por mes civil revisada en el ensayo; pregunta abierta 6 |
| R-07 | Ficheros de ticket ausentes, corruptos o ilegibles tras recomprimir | Media | Bajo | Informe de ausentes; originales conservados en la copia de killbill; revisión visual de una muestra en el paso 7 |
| R-08 | Poco disco o permisos incorrectos en `/data` | Baja | Medio | Comprobación previa de espacio y permisos; fase de ficheros reanudable |
| R-09 | Un usuario no puede iniciar sesión (bcrypt, contraseña corta, correo con mayúsculas) | Baja | Alto | Verificación bcrypt probada en test con hashes reales de coste 10; correos normalizados; sin longitud mínima al iniciar sesión; `fogarr user reset-password` como salida |
| R-10 | killbill sigue recibiendo escrituras durante el corte (web, MCP, materialización recurrente) | Media | Alto | La aplicación se **para**; lectura con instantánea coherente; huella del origen en el informe |
| R-11 | Gastos recurrentes duplicados o no generados tras el corte | Media | Medio | killbill parado; `nextRunDate` conservado; vigilancia la primera semana |
| R-12 | Este documento y las especificaciones de Gastos o Listas vuelven a divergir al evolucionar | Media | Medio | Reparto de autoridad de la cabecera (el modelo lo fijan los módulos, las reglas este documento); el test de la herramienta carga contra el esquema real, así que una columna inexistente o un `CHECK` violado rompen el CI |
| R-13 | El esquema de killbill cambia entre los ensayos y el corte | Baja | Medio | La herramienta comprueba la última migración; congelar el desarrollo de killbill desde el primer ensayo |
| R-14 | Relanzar la importación sobrescribe datos ya editados en fogarr | Baja | Alto | `--finalize` sella la instancia tras la última importación; para el corte se parte de base de datos vacía |
| R-15 | Acceso directo de killbill (PWA mínima) que sigue en la pantalla de inicio de los móviles | Media | Bajo | No hay *service worker* ni caché que invalidar: con el mismo dominio abre la web de fogarr. Instrucción de borrarlo y, cuando exista, instalar la aplicación |
| R-16 | Agentes MCP dejan de funcionar | Segura | Bajo | Previsto y aceptado: el corte no espera al servidor MCP de fogarr (v1, fase 6a). Cuando exista, clave de API nueva y revisión de la configuración |
| R-17 | Fuga de datos por el volcado o el informe | Baja | Alto | Usuario de MySQL de solo lectura; clave por fichero y no por argumento; informe con permisos `0600`; MySQL temporal y volcados de ensayo eliminados al terminar |
| R-18 | Todos los espacios `COUPLE` pasan a `HOME` con todos los módulos activos | Baja | Bajo | Listados en el informe; los módulos se desactivan por hogar |
| R-19 | Un dato migrado no pasa los esquemas del contrato (identificador que no es cuid, enumerado heredado, nombre nulo) y la web o la aplicación fallan al mostrarlo | Media | Alto | Identificadores como cadena opaca en el contrato (3.1); prueba de lectura por la API con validación de salida (8.6) |
| R-20 | El corte se hace con la aplicación instalada por canales de prueba (TestFlight, prueba interna de Google Play), antes de publicarla en las tiendas: las compilaciones de TestFlight caducan y hay que renovarlas | Media | Bajo | Decidido en `0008`, punto 6, y mantenido en `0014`: el corte no espera a las tiendas. La web de fogarr es completa y conserva la captura con `<input capture>`, igual que killbill, de modo que un problema con la compilación de prueba no deja a nadie sin servicio |
| R-21 | Dispositivos emparejados contra la dirección provisional o contra un dominio que luego cambia | Media | Medio | No se empareja antes del paso 9; `FOGARR_URL` definitivo desde la preparación; reemparejar es la única salida y se documenta |
| R-22 | Réplica local de Listas desfasada tras relanzar la importación con dispositivos ya emparejados | Baja | Medio | Reinicio forzado de la sincronización y aviso `A-DEVICES-PAIRED` (8.3); en el corte se parte de base de datos vacía |
| R-23 | El proxy inverso heredado de killbill elimina la cabecera `Authorization` o corta las respuestas en *streaming*: la web funciona pero la aplicación no empareja o, cuando exista el SSE (v1), no sincroniza en vivo | Media | Medio | Revisión del proxy en la preparación (9.2); comprobación de `/api/v1/meta` desde fuera en el paso 8 y emparejamiento de prueba en el paso 9 |
| R-24 | La importación se lanza desde la imagen normal (sin `mysql2`) o agota la memoria del contenedor (montón de 256 MB, `mem_limit` de 512 MB) con un volumen mayor del previsto | Baja | Bajo | Código `3` con mensaje claro antes de escribir nada; lectura por lotes e imágenes de una en una; pico de memoria medido en el ensayo; `NODE_OPTIONS` ampliable para esa ejecución (8.1) |

## 11. Supuestos y preguntas abiertas

Los supuestos sobre el modelo de Gastos y de Listas de la revisión anterior están resueltos: los nombres de tablas y columnas son los de `02-gastos.md` §4.2 y `03-listas.md` §4; todo gasto tiene partes, también en un hogar de un solo miembro (4.6); `Settlement.date` y los periodos de presupuesto son fechas civiles; `quantity` es `Decimal(10,3)`; y `expenses_split` no admite partes negativas.

Supuestos (los que siguen abiertos llevan **[S]** en el texto), ninguno sobre Gastos ni Listas:

1. killbill no tiene modo de mantenimiento ni de solo lectura (9.3).
2. El contrato de la API acepta como identificador de un recurso existente cualquier cadena opaca de hasta 64 caracteres, no solo cuid (3.1); las claves que compone la herramienta y que un cliente puede enviar caben en ese límite (decisión del 2026-12-10: se acorta el identificador del adjunto en lugar de ampliar el contrato). Debe confirmarlo `04-convenciones.md` §2.
3. `emailVerified = true` para usuarios migrados y longitud mínima de contraseña solo al cambiarla (4.2, 7). *Resuelta (2026-12-20):* sí a las dos.
4. `guestTokenHash` no se migra (apartado 5). El enlace del invitado no se regenera mientras la entrada de invitados siga aplazada (`0008`, punto 4).
5. *Resuelto (2026-12-20):* el mecanismo para forzar `reset: true` en `/sync` tras una importación con dispositivos emparejados (8.3) es `resetSyncLog` (RF-NUC-161).
6. La imagen `importer` se publica junto a la normal con la etiqueta `<versión>-importer`, de modo que la migración no obligue a construir la imagen en local (8.1). *Resuelta (2026-12-20):* así; la publica el flujo `server-release` desde la 0.1.1.

Preguntas para el usuario:

1. **Volumen real**: ¿cuántos espacios, usuarios, gastos y megabytes de `uploads` hay hoy? *Resuelta en el cómo (2026-12-20):* el primer `--dry-run` sobre una copia real se lanza ya (9.1). Hasta tener su resultado, las cifras de este documento son estimaciones.
2. **Espacios a migrar**. *Resuelta (2026-12-20):* todos, incluidos los archivados. Los efímeros (`0008`, punto 4) se migran como hogares `GROUP` archivados (4.1).
3. **Liquidaciones de importe 0** (puntos de control de «Archivar historial»). *Resuelta (`0008`, punto 5):* se descartan; **no se migran** ni existen en fogarr, y se listan en el informe (`A-SETTLEMENT-ZERO`). No cambian ningún saldo.
4. **Presupuestos**: cada mes de killbill se migra como histórico y el último de cada categoría pasa a ser regla indefinida solo si es del mes de la migración o del anterior (4.10; pregunta 8 de `02-gastos.md`). *Resuelta (2026-12-18):* así.
5. **Dominio**: ¿fogarr hereda el dominio de killbill o estrena uno? **Sigue abierta** (M-4); hay que decidirla antes de 9.2.
6. **Fechas**: ¿todos los usuarios han usado killbill desde la zona horaria de Madrid? Si no, la fecha civil de algunos gastos podría desplazarse un día. **Sigue abierta** (M-5).
7. **Imágenes originales**. *Resuelta (2026-12-20):* basta con conservarlas en la copia de killbill.
8. **Periodo de observación**. *Resuelta (2026-12-20):* 30 días con killbill parado e intacto y 48 h de ventana de marcha atrás.
9. **Momento del corte**. *Resuelta (2026-12-20, `0014`, que sustituye a `0008`, punto 6):* hito propio, sin fecha, con las condiciones del apartado 9.
10. **Palabras clave de pasillos** (`0013`, decisión 6). *Resuelta (2026-12-20):* copiadas tal cual de killbill.

## 12. Efecto en los clientes: web y aplicación móvil

La migración no tiene interfaz propia, pero sí consecuencias distintas en cada cliente.

| Aspecto | Web | Aplicación (Android e iOS) |
|---|---|---|
| Disponible en el corte | Sí, completa desde la fase 2 de `05-clientes-y-api.md` §8.1 | Sí: el corte exige la fase 4 terminada, sin contar la réplica de Listas (apartado 9). Se instala por TestFlight, por la prueba interna de Google Play o con el APK; las tiendas llegan en la fase 5 |
| Ejecutar o vigilar la importación | No hay pantalla; solo la CLI del servidor (imagen `importer`). El informe se lee en el servidor | No |
| Primer acceso tras el corte | Inicio de sesión con la contraseña de killbill (apartado 7) | Emparejamiento: QR desde `/account/devices` o flujo por navegador del sistema (`/pair`). La contraseña nunca se escribe en la aplicación |
| Credenciales | Sesión nueva en `core_session` (cookie de Better Auth del mismo origen) | Credencial de dispositivo nueva en `core_device`; nada heredado de killbill |
| Datos migrados | Completos | Los mismos, por la misma API. Las pantallas `solo web` (administración, importación de CSV, exportación) abren «Abrir en la web» |
| Tickets antiguos | Se ven desde el gasto (descarga con cookie) | Se ven desde el gasto (descarga con `Authorization`, caché en disco) |
| Fotografiar un ticket nuevo | `<input capture>`, como en killbill | Cámara del sistema o galería; si no hay cobertura, la foto queda en cola |
| Listas migradas sin conexión | No (la web requiere conexión, como killbill) | Con la réplica, la primera sincronización descarga la instantánea completa (4.13); mientras no exista, solo las listas que la aplicación haya precargado |
| Notificaciones | Dentro de la web y por correo. Sin push de navegador | Push nativo según `FOGARR_PUSH`. La importación no genera ninguna |
| Widgets del panel | Muestran los datos migrados sin paso adicional | Ídem |
| Acceso directo antiguo | Borrar el de killbill de la pantalla de inicio | La aplicación instalada lo sustituye |

Orden recomendado para cada usuario tras el corte: (1) iniciar sesión en la web con su contraseña de siempre; (2) comprobar sus saldos; (3) borrar el acceso directo de killbill; (4) instalar la aplicación (TestFlight, prueba interna de Google Play o APK; desde la fase 5, App Store, Google Play o el APK de GitHub Releases) y emparejarla con el QR de `/account/devices`.

La compatibilidad entre versiones de aplicación y servidor (`05-clientes-y-api.md` §3) no afecta a la migración: `import-killbill` se ejecuta una sola vez, contra la versión del servidor instalada, y sus datos quedan en el esquema normal, que la API expone igual a cualquier versión de la aplicación.
