# killbill — 01. Modelo de datos (comportamiento actual)

> Documento de ingeniería inversa. Describe el modelo de datos **tal y como está hoy** en killbill
> (`/Users/jeromo/Dev/killbill`, solo lectura) para poder reimplementarlo en fogarr sin volver a mirar el código.
>
> Fuentes contrastadas: `prisma/schema.prisma` (716 líneas), las 34 migraciones de `prisma/migrations/`,
> `prisma/seed.ts`, `src/types/index.ts`, `docs/data-model-phase1.md` y el código que escribe cada tabla
> (`src/lib/*.ts`, `src/app/api/**/route.ts`) más varios tests (`src/lib/*.test.ts`).
>
> Convención de este documento:
> - **[V]** = verificado leyendo código, migración o test.
> - **[S]** = suposición o inferencia razonable no comprobada línea a línea.
> - Las rutas de archivo son relativas a la raíz de killbill.

---

## 1. Resumen funcional

killbill es una aplicación de reparto de gastos. Su modelo de datos gira en torno a seis ideas:

1. **Espacio** (tabla `Couple`, nombre heredado): contenedor compartido de gastos. Tiene tipo
   (`COUPLE`, `GROUP`, `EPHEMERAL`; `INDIVIDUAL` es virtual y no genera filas) y ciclo de vida
   (`ACTIVE → SETTLING → ARCHIVED`).
2. **Pertenencia** (`Membership`): relación N:M usuario↔espacio con rol y estado. Es la **única**
   fuente de pertenencia; nunca se borra físicamente (baja = `LEFT`/`REMOVED`).
3. **Gasto** (`Expense`) con su reparto (`Split`, una fila por persona), sus líneas de ticket
   (`ReceiptLineItem`), etiquetas (`Tag`/`ExpenseTag`), categoría (`Category`) y, si es recurrente,
   su serie (`RecurringSeries`). Un gasto es **compartido** (pertenece a un espacio) o **personal**
   (pertenece solo a su dueño, sin espacio ni reparto).
4. **Liquidación** (`Settlement`): pago de un miembro a otro para saldar deuda; solo cuenta cuando el
   receptor la confirma.
5. **Libro mayor** (`Account`, `LedgerTransaction`, `LedgerEntry`): partida doble por espacio. Cada
   gasto compartido y cada liquidación confirmada generan una transacción de suma cero. Los saldos
   que ve el usuario se leen de aquí.
6. **Planificación**: presupuestos por categoría y periodo (`Budget`) y listas de la compra
   (`ShoppingList`, `ShoppingListItem`), ambos con ámbito de espacio o personal.

Además: códigos de invitación de registro (`InviteCode`) y enlaces de invitación a un espacio
(`GroupInvite`).

Motor: MySQL 8 / MariaDB con Prisma (`provider = "mysql"`, adaptador `@prisma/adapter-mariadb`,
pool de 10 conexiones) **[V]** `prisma/schema.prisma:6-8`, `src/lib/db.ts`.

Total: **19 modelos** y **11 enums** **[V]**. (`AGENTS.md` dice «nueve modelos»; está desactualizado.)

---

## 2. Convenciones físicas comunes

| Aspecto | Valor | Evidencia |
|---|---|---|
| Clave primaria | `String @id @default(cuid())` → `VARCHAR(191)`. Excepción: `ExpenseTag` (PK compuesta) | **[V]** schema |
| Excepción de formato de id | Las `Membership` creadas por el *backfill* de la fase 1 tienen id `SHA2(coupleId:userId, 224)` (56 hex), no cuid | **[V]** `20260704093000_phase1_group_membership` |
| Cadenas | Todas `VARCHAR(191)` (por defecto de Prisma en MySQL). No hay `TEXT`. Límite real de 191 caracteres en `description`, `notes`, `receiptUrl`, `name`… | **[V]** migraciones |
| Fechas | `DATETIME(3)` (milisegundos), sin zona horaria | **[V]** migraciones |
| Juego de caracteres | `utf8mb4` / `utf8mb4_unicode_ci` en todas las tablas; obligatorio para que las FK sean compatibles (error 3780 si no) | **[V]** `20260708170000_phase3_ledger` |
| Dinero | `INT` en **céntimos** (unidad menor). Nunca decimales | **[V]** `20260615000000_enforce_int_amounts`, `src/lib/currency.ts` |
| Divisa | Columnas `currency` (`'EUR'`) y `minorUnit` (`2`) en `Expense`, `Settlement`, `Budget`, `RecurringSeries`. **Ningún código las escribe ni las lee**: siempre valen el *default* | **[V]** comentario de `20260708220000_phase4_check_constraints` + `formatCurrency` fija `EUR` |
| `ON UPDATE` de las FK | Siempre `CASCADE` | **[V]** migraciones |
| Enums | Enums nativos de MySQL en columna | **[V]** `20260615000400_string_enums` |

Conversión euros↔céntimos **[V]** `src/lib/currency.ts`: `toCents(e) = Math.round(e * 100)`,
`toEuros(c) = c / 100`. La API HTTP recibe **euros en coma flotante** para importes de gasto,
liquidación y presupuesto, pero **céntimos enteros** en `customSplits[].amount` y en la importación CSV
(`amountCents`). Ver rareza R-14.

---

## 3. Enums

| Enum | Valores | Uso | Notas |
|---|---|---|---|
| `SpaceType` | `INDIVIDUAL`, `COUPLE`, `GROUP`, `EPHEMERAL` | `Couple.type` (default `COUPLE`) | `INDIVIDUAL` nunca se persiste: es el modo «solo gastos personales» **[V]** `src/app/api/spaces/route.ts` (`CREATABLE_TYPES`) |
| `SpaceStatus` | `ACTIVE`, `SETTLING`, `ARCHIVED` | `Couple.status` (default `ACTIVE`) | Transiciones en RN-14 |
| `InviteKind` | `MEMBER`, `GUEST` | `GroupInvite.kind` | `GUEST` solo en `EPHEMERAL` |
| `MembershipRole` | `OWNER`, `ADMIN`, `MEMBER`, `GUEST` | `Membership.role` (default `MEMBER`) | `GUEST` se añadió al final para que el `ALTER` fuese solo de metadatos; no reordenar |
| `MembershipStatus` | `ACTIVE`, `LEFT`, `REMOVED` | `Membership.status` (default `ACTIVE`) | `LEFT` = baja voluntaria, `REMOVED` = expulsión |
| `ExpenseVisibility` | `PERSONAL`, `SHARED` | `Expense.visibility`, `RecurringSeries.visibility` (default `SHARED`) | |
| `SplitStrategy` | `EQUAL`, `CUSTOM`, `EXCLUSIVE`, `ITEMIZED` | `Expense.splitStrategy`, `RecurringSeries.splitStrategy` (nullable) | `NULL` en gastos personales y en filas antiguas sin *backfill* |
| `SettlementStatus` | `PENDING`, `CONFIRMED`, `REJECTED` | `Settlement.status` (default `PENDING`) | |
| `SettlementMethod` | `CASH`, `BIZUM`, `TRANSFER` | `Settlement.method` (default `CASH`) | |
| `RecurringInterval` | `weekly`, `monthly`, `yearly` | `RecurringSeries.interval` | En minúsculas, a diferencia del resto |
| `BudgetPeriodType` | `MONTH`, `WEEK`, `YEAR`, `CUSTOM` | `Budget.periodType` (default `MONTH`) | Solo se escribe `MONTH` hoy **[V]** `src/app/api/budget/route.ts` |
| `LedgerTxnKind` | `EXPENSE`, `SETTLEMENT` | `LedgerTransaction.kind` | |

Enum **eliminado**: `ExpenseCategory` (`shopping`, `food`, `rent`, `utilities`, `transport`,
`entertainment`, `health`, `other`). Sobrevive como las 8 claves de las categorías de sistema
**[V]** `20260709100000_phase5_contract_drops`.

---

## 4. Entidades

Notación: `?` = admite `NULL`. «Borrado» = acción `ON DELETE` de la FK.

### 4.1 `Couple` (espacio)

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `name` | string | sí | | Nombre visible. La API pone por defecto «Mi pareja» / «Mi grupo» / «Mi viaje» |
| `code` | string | no | | Código clásico para unirse. 6 hex en mayúsculas (`randomBytes(3)`). **Único** |
| `createdAt` | datetime | no | now | |
| `type` | `SpaceType` | no | `COUPLE` | Se elige al crear; nunca se infiere del número de miembros |
| `status` | `SpaceStatus` | no | `ACTIVE` | |
| `archivedAt` | datetime | sí | | Se sella al pasar a `ARCHIVED`; se limpia al volver a `ACTIVE` |
| `expiresAt` | datetime | sí | | Solo `EPHEMERAL`: sugerencia de cierre, sin *cron* |
| `createdById` | FK `User` | sí | | Auditoría. Borrado: `SET NULL` |

Índices: `UNIQUE(code)`, `INDEX(status, expiresAt)`.
Sin `updatedAt`.

### 4.2 `User`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `name` | string | no | | Invitado anonimizado → «Invitado» |
| `email` | string | sí | | **Único**. `NULL` en invitados sombra |
| `pin` | string | sí | | Hash bcrypt. Solo lo escribe `prisma/seed.ts`; ningún código de `src/` lo lee **[V]** (grep) |
| `avatar` | string | sí | | Emoji o referencia (el *seed* usa «👑») |
| `password` | string | sí | | Hash bcrypt (coste 10). `NULL` en invitados |
| `isAdmin` | bool | no | false | Administrador de la instancia (gestiona `InviteCode`) |
| `createdAt` | datetime | no | now | |
| `isGuest` | bool | no | false | Usuario sombra creado al entrar por enlace `GUEST` |
| `upgradedAt` | datetime | sí | | Momento en que un invitado se convirtió en cuenta real (misma fila) |

Índices: `UNIQUE(email)`. Sin `updatedAt`.
Columnas históricas eliminadas: `groupId`, `activeGroupId`, `coupleId` (ver §8).

### 4.3 `Membership`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid (o SHA224 en filas de *backfill*) | no | | |
| `groupId` | FK `Couple` | no | | Borrado: `CASCADE` |
| `userId` | FK `User` | no | | Borrado: `CASCADE` |
| `role` | `MembershipRole` | no | `MEMBER` | |
| `status` | `MembershipStatus` | no | `ACTIVE` | |
| `guestTokenHash` | string | sí | | sha256 del enlace personal de recuperación del invitado. **Único** (múltiples `NULL` permitidos) |
| `joinedAt` | datetime | no | now | **Determina el orden de los miembros** (RN-04) |
| `leftAt` | datetime | sí | | Se sella en `LEFT`/`REMOVED`; se limpia al reingresar |
| `createdAt`, `updatedAt` | datetime | no | now / auto | |

Índices: `UNIQUE(groupId, userId)`, `UNIQUE(guestTokenHash)`, `INDEX(groupId)`, `INDEX(userId)`,
`INDEX(groupId, status)`.

### 4.4 `GroupInvite` (enlace de invitación a un espacio)

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `groupId` | FK `Couple` | no | | Borrado: `CASCADE` |
| `tokenHash` | string | no | | sha256 hex del token. **Único**. El token en claro (`base64url(randomBytes(32))`) no se guarda |
| `tokenPrefix` | string | no | | Primeros 8 caracteres del token, para listarlo en la interfaz |
| `kind` | `InviteKind` | no | | |
| `maxUses` | int | no | | |
| `usedCount` | int | no | 0 | Se incrementa con `updateMany` condicional (anticarrera) |
| `expiresAt` | datetime | no | | Obligatorio |
| `revokedAt` | datetime | sí | | |
| `createdById` | FK `User` | no | | Borrado: `RESTRICT` |
| `createdAt` | datetime | no | now | |

Índices: `UNIQUE(tokenHash)`, `INDEX(groupId)`, `INDEX(createdById)`.

### 4.5 `InviteCode` (invitación de registro en la instancia)

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `code` | string | no | | 8 hex en mayúsculas (`randomBytes(4)`). **Único** |
| `createdAt` | datetime | no | now | |
| `usedAt` | datetime | sí | | |
| `expiresAt` | datetime | sí | | La API lo fija a +7 días |
| `createdById` | FK `User` | no | | Borrado: `RESTRICT` |
| `usedById` | FK `User` | sí | | **Único** (un usuario canjea como mucho un código). Borrado: `SET NULL` |

### 4.6 `Category`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `key` | string | no | | *Slug* estable. Personalizadas: `^[a-z0-9][a-z0-9_-]{0,39}$` y no reservada |
| `label` | string | no | | Nombre en español (máx. 40 en personalizadas) |
| `labelEn` | string | no | | |
| `emoji` | string | no | | Exactamente un grafema |
| `icon` | string | no | | Nombre de componente de `lucide-react` (lista blanca) |
| `color` | string | no | | Clase Tailwind `text-*` |
| `bgColor` | string | no | | Clase Tailwind `bg-*` |
| `hex` | string | no | | Color hexadecimal (paleta cerrada, en minúsculas) |
| `sortOrder` | int | no | 0 | Personalizadas: `max + 1` de su ámbito |
| `isSystem` | bool | no | false | |
| `groupId` | FK `Couple` | sí | | Categoría de espacio. Borrado: `CASCADE` |
| `ownerId` | FK `User` | sí | | Categoría personal. Borrado: `CASCADE` |
| `createdAt`, `updatedAt` | datetime | no | | |

Índices: `UNIQUE(groupId, key)`, `UNIQUE(ownerId, key)`, `INDEX(groupId)`, `INDEX(ownerId)`.

Tres niveles: **sistema** (`isSystem=true`, `groupId=NULL`, `ownerId=NULL`), **espacio** (`groupId`),
**personal** (`ownerId`).

Categorías de sistema (sembradas por `prisma/seed.ts`, `sortOrder` = posición) **[V]**:

| key | label | labelEn | emoji | icon | color | bgColor | hex |
|---|---|---|---|---|---|---|---|
| `shopping` | Compras | shopping | 🛍️ | ShoppingBag | text-pink-400 | bg-pink-400/20 | #f472b6 |
| `food` | Comida | food | 🍕 | Coffee | text-orange-400 | bg-orange-400/20 | #fb923c |
| `rent` | Alquiler | rent | 🏠 | Home | text-blue-400 | bg-blue-400/20 | #60a5fa |
| `utilities` | Recibos | utilities | 💡 | Lightbulb | text-yellow-400 | bg-yellow-400/20 | #facc15 |
| `transport` | Transporte | transport | 🚗 | TramFront | text-green-400 | bg-green-400/20 | #4ade80 |
| `entertainment` | Ocio | entertainment | 🎬 | Clapperboard | text-purple-400 | bg-purple-400/20 | #c084fc |
| `health` | Salud | health | 💊 | Heart | text-red-400 | bg-red-400/20 | #f87171 |
| `other` | Otro | other | 📦 | Receipt | text-gray-400 | bg-gray-400/20 | #9ca3af |

### 4.7 `Expense`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `description` | string | no | | No vacía (validado en API) |
| `amount` | int | no | | Céntimos. `CHECK (amount > 0)` |
| `date` | datetime | no | now | Fecha económica. Ver R-09 |
| `categoryId` | FK `Category` | sí | | Borrado: `SET NULL`. La API siempre lo informa |
| `receiptUrl` | string | sí | | Ruta relativa `/uploads/<archivo>` |
| `visibility` | `ExpenseVisibility` | no | `SHARED` | |
| `splitStrategy` | `SplitStrategy` | sí | | |
| `notes` | string | sí | | |
| `importFingerprint` | string | sí | | sha256 de fila importada por CSV. **Único** |
| `paidById` | FK `User` | no | | Quién pagó. Borrado: **`RESTRICT`** |
| `createdById` | FK `User` | sí | | Autoría. Borrado: `SET NULL` |
| `ownerId` | FK `User` | no | | Dueño del «libro». Borrado: **`RESTRICT`** |
| `coupleId` | FK `Couple` | sí | | `NULL` en personales. Borrado: `CASCADE` |
| `settlementId` | FK `Settlement` | sí | | **Obsoleto** (R-05). Borrado: `SET NULL` |
| `seriesId` | FK `RecurringSeries` | sí | | Serie a la que pertenece (plantilla o instancia). Borrado: `SET NULL` |
| `currency` | string | no | `'EUR'` | No se usa |
| `minorUnit` | int | no | 2 | `CHECK (minorUnit >= 0)`. No se usa |
| `createdAt`, `updatedAt` | datetime | no | | |

Relaciones inversas: `splits`, `tags`, `lineItems`, `ledgerTransactions`, `templateForSeries` (0..1).

Índices: `UNIQUE(importFingerprint)`, `INDEX(coupleId)`, `INDEX(paidById)`, `INDEX(ownerId)`,
`INDEX(ownerId, visibility)`, `INDEX(categoryId)`, `INDEX(seriesId)`, `INDEX(createdById)`.

### 4.8 `Split`

| Campo | Tipo | Null | Descripción |
|---|---|---|---|
| `id` | cuid | no | |
| `amount` | int | no | Céntimos que le corresponden a `userId`. **Sin `CHECK`**: puede ser 0 e incluso negativo (R-01) |
| `expenseId` | FK `Expense` | no | Borrado: `CASCADE` |
| `userId` | FK `User` | no | Borrado: `CASCADE` (R-02) |
| `createdAt`, `updatedAt` | datetime | no | |

Índices: `UNIQUE(expenseId, userId)`, `INDEX(expenseId)`, `INDEX(userId)`.

### 4.9 `ReceiptLineItem`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `expenseId` | FK `Expense` | no | | Borrado: `CASCADE` |
| `description` | string | no | | Truncada a 191 caracteres al escribir |
| `quantity` | float (`DOUBLE`) | no | 1 | Puede ser fraccionaria (productos al peso) |
| `unitPrice` | int | no | | Céntimos |
| `lineTotal` | int | no | | Céntimos. **Puede ser negativo** (descuentos) |
| `position` | int | no | 0 | Orden en el ticket (índice del array recibido) |
| `assignedToId` | FK `User` | sí | | A quién se imputa el 100 % de la línea; `NULL` = común. Borrado: `SET NULL` |
| `createdAt`, `updatedAt` | datetime | no | | |

Índices: `INDEX(expenseId)`, `INDEX(assignedToId)`.

### 4.10 `RecurringSeries`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `description`, `amount`, `categoryId?`, `visibility`, `splitStrategy?`, `notes?` | | | | Copia de los valores de la plantilla (espejo) |
| `interval` | `RecurringInterval` | no | | |
| `nextRunDate` | datetime | no | | Próxima ocurrencia |
| `isActive` | bool | no | true | Desactivar en vez de borrar |
| `coupleId` | FK `Couple` | sí | | Borrado: `CASCADE` |
| `ownerId` | FK `User` | no | | Borrado: `CASCADE` |
| `paidById` | FK `User` | no | | Borrado: `CASCADE` |
| `currency`, `minorUnit` | | no | `'EUR'`, 2 | |
| `templateId` | FK `Expense` | sí | | Gasto plantilla. **Único**. Borrado: `SET NULL` |
| `createdAt`, `updatedAt` | datetime | no | | |

`categoryId` → `Category`, borrado `SET NULL`.
Índices: `UNIQUE(templateId)`, `INDEX(coupleId)`, `INDEX(ownerId)`, `INDEX(paidById)`,
`INDEX(categoryId)`, `INDEX(nextRunDate)`, `INDEX(isActive, nextRunDate)`.

### 4.11 `Settlement`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `date` | datetime | no | now | Fecha económica |
| `fromUserId` | FK `User` | no | | Deudor que paga. Borrado: **`RESTRICT`** |
| `toUserId` | FK `User` | no | | Acreedor que recibe. Borrado: **`RESTRICT`** |
| `coupleId` | FK `Couple` | no | | Borrado: `CASCADE` |
| `amount` | int | no | | Céntimos. `CHECK (amount >= 0)` — el 0 es legítimo (RN-21) |
| `status` | `SettlementStatus` | no | `PENDING` | |
| `method` | `SettlementMethod` | no | `CASH` | |
| `currency`, `minorUnit` | | no | `'EUR'`, 2 | `CHECK (minorUnit >= 0)` |
| `createdAt`, `updatedAt` | datetime | no | | |

Índices: `INDEX(coupleId)`, `INDEX(fromUserId)`, `INDEX(toUserId)`.

### 4.12 `Tag` y `ExpenseTag`

`Tag`: `id`, `name`, `color` (default `'#8b5cf6'`), `coupleId?` (FK `Couple`, `CASCADE`),
`ownerId?` (FK `User`, `CASCADE`), `createdAt`, `updatedAt`.
Índices: `UNIQUE(name, coupleId)`, `INDEX(coupleId)`, `INDEX(ownerId)`.

`ExpenseTag`: PK compuesta `(expenseId, tagId)`; ambas FK con borrado `CASCADE`. Sin más columnas.

### 4.13 Libro mayor: `Account`, `LedgerTransaction`, `LedgerEntry`

`Account` (cuenta de un usuario en un espacio):
`id`, `groupId` (FK `Couple`, `CASCADE`), `userId` (FK `User`, **`RESTRICT`**), `createdAt`, `updatedAt`.
Índices: `UNIQUE(groupId, userId)`, `INDEX(groupId)`, `INDEX(userId)`. Se crea de forma perezosa
(*upsert*) la primera vez que un usuario recibe un asiento.

`LedgerTransaction`:

| Campo | Tipo | Null | Descripción |
|---|---|---|---|
| `id` | cuid | no | |
| `groupId` | FK `Couple` | no | `CASCADE` |
| `kind` | `LedgerTxnKind` | no | |
| `dedupeKey` | string | no | **Único**. `expense:<expenseId>` o `settlement:<settlementId>:confirm` |
| `amount` | int | no | Magnitud bruta en céntimos (solo auditoría) |
| `postedAt` | datetime | no | `expense.date` o `settlement.date` |
| `expenseId` | FK `Expense` | sí | `CASCADE` |
| `settlementId` | FK `Settlement` | sí | `CASCADE` |
| `createdAt`, `updatedAt` | datetime | no | |

Índices: `UNIQUE(dedupeKey)`, `INDEX(groupId, kind)`, `INDEX(expenseId)`, `INDEX(settlementId)`.

`LedgerEntry`: `id`, `transactionId` (FK, `CASCADE`), `accountId` (FK `Account`, `CASCADE`),
`amount` (int con signo: **+ = al miembro le deben, − = el miembro debe**), `createdAt`.
Índices: `UNIQUE(transactionId, accountId)`, `INDEX(transactionId)`, `INDEX(accountId)`.

### 4.14 `Budget`

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `amount` | int | no | | Límite en céntimos. `CHECK (amount > 0)` |
| `periodStart` | datetime | no | | Inicio (incluido) |
| `periodEnd` | datetime | sí | | Fin (excluido). Intervalo semiabierto `[periodStart, periodEnd)` |
| `periodType` | `BudgetPeriodType` | no | `MONTH` | |
| `categoryId` | FK `Category` | no | | Borrado: **`RESTRICT`** |
| `coupleId` | FK `Couple` | sí | | Presupuesto compartido. `CASCADE` |
| `ownerId` | FK `User` | sí | | Presupuesto personal. `CASCADE` |
| `currency`, `minorUnit` | | no | `'EUR'`, 2 | `CHECK (minorUnit >= 0)` |
| `createdAt`, `updatedAt` | datetime | no | | |

Índices: `UNIQUE(categoryId, periodStart, coupleId)`, `UNIQUE(categoryId, periodStart, ownerId)`,
`INDEX(coupleId)`, `INDEX(ownerId)`, `INDEX(categoryId)`, `INDEX(periodStart)`.

### 4.15 `ShoppingList` y `ShoppingListItem`

`ShoppingList`:

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `name` | string | no | | Máx. 60 (validado en `src/lib/list-crud.ts`). **Sin unicidad** a propósito |
| `description` | string | sí | | Máx. 200 |
| `sortOrder` | int | no | 0 | |
| `groupId` | FK `Couple` | sí | | `CASCADE` |
| `ownerId` | FK `User` | sí | | `CASCADE` |
| `createdById` | FK `User` | sí | | `SET NULL` |
| `createdAt`, `updatedAt` | datetime | no | | |

Índices: `INDEX(groupId)`, `INDEX(ownerId)`.

`ShoppingListItem`:

| Campo | Tipo | Null | Default | Descripción |
|---|---|---|---|---|
| `id` | cuid | no | | |
| `listId` | FK `ShoppingList` | no | | `CASCADE` |
| `name` | string | no | | Máx. 80. **Sin unicidad** `(listId, name)` a propósito |
| `quantity` | int | sí | | Entero > 0 y ≤ 100000 |
| `unit` | string | sí | | Texto libre, máx. 20 |
| `note` | string | sí | | Máx. 200 |
| `aisle` | string | sí | | Clave de pasillo: `fruta_verdura`, `lacteos`, `carne_pescado`, `panaderia`, `congelados`, `despensa`, `bebidas`, `drogueria`, `otros` (`src/lib/aisles.ts`). Se autoasigna por nombre. No es enum en BD |
| `checked` | bool | no | false | |
| `checkedById` | FK `User` | sí | | `SET NULL` |
| `checkedAt` | datetime | sí | | |
| `sortOrder` | int | no | 0 | |
| `createdAt`, `updatedAt` | datetime | no | | |

Índices: `INDEX(listId)`, `INDEX(checkedById)`.

### 4.16 Tipos TypeScript de `src/types/index.ts`

Interfaces de cliente **heredadas** que ya no coinciden con el esquema **[V]**:

- `User { id, name, avatar?, color? }` — `color` no existe en BD.
- `Split { userId, amount }`.
- `ReceiptItem { description, quantity, price, total, assignedTo? }` — **importes en euros con decimales**;
  es la forma con la que el OCR y el cliente envían las líneas del ticket, y se convierte a
  `ReceiptLineItem` (céntimos) al guardar.
- `Expense { …, paidBy: string, category: string, receiptData?: ReceiptItem[], splits }` —
  `category` y `receiptData` ya no son columnas.
- `Balance { fromUser, toUser, amount }`.

Los tipos reales salen del cliente generado de Prisma (`src/generated/prisma`).

---

## 5. Mapa de relaciones y cascadas

### 5.1 Tabla completa de claves foráneas (estado final) **[V]**

| Tabla.columna | Referencia | ON DELETE |
|---|---|---|
| `Couple.createdById` | `User` | SET NULL |
| `GroupInvite.groupId` | `Couple` | CASCADE |
| `GroupInvite.createdById` | `User` | RESTRICT |
| `InviteCode.createdById` | `User` | RESTRICT |
| `InviteCode.usedById` | `User` | SET NULL |
| `Membership.groupId` | `Couple` | CASCADE |
| `Membership.userId` | `User` | CASCADE |
| `Category.groupId` | `Couple` | CASCADE |
| `Category.ownerId` | `User` | CASCADE |
| `Expense.categoryId` | `Category` | SET NULL |
| `Expense.paidById` | `User` | **RESTRICT** |
| `Expense.ownerId` | `User` | **RESTRICT** |
| `Expense.createdById` | `User` | SET NULL |
| `Expense.coupleId` | `Couple` | CASCADE |
| `Expense.settlementId` | `Settlement` | SET NULL |
| `Expense.seriesId` | `RecurringSeries` | SET NULL |
| `ReceiptLineItem.expenseId` | `Expense` | CASCADE |
| `ReceiptLineItem.assignedToId` | `User` | SET NULL |
| `RecurringSeries.categoryId` | `Category` | SET NULL |
| `RecurringSeries.coupleId` | `Couple` | CASCADE |
| `RecurringSeries.ownerId` | `User` | CASCADE |
| `RecurringSeries.paidById` | `User` | CASCADE |
| `RecurringSeries.templateId` | `Expense` | SET NULL |
| `Split.expenseId` | `Expense` | CASCADE |
| `Split.userId` | `User` | CASCADE |
| `Settlement.fromUserId` | `User` | **RESTRICT** |
| `Settlement.toUserId` | `User` | **RESTRICT** |
| `Settlement.coupleId` | `Couple` | CASCADE |
| `Tag.coupleId` | `Couple` | CASCADE |
| `Tag.ownerId` | `User` | CASCADE |
| `ExpenseTag.expenseId` | `Expense` | CASCADE |
| `ExpenseTag.tagId` | `Tag` | CASCADE |
| `Account.groupId` | `Couple` | CASCADE |
| `Account.userId` | `User` | **RESTRICT** |
| `LedgerTransaction.groupId` | `Couple` | CASCADE |
| `LedgerTransaction.expenseId` | `Expense` | CASCADE |
| `LedgerTransaction.settlementId` | `Settlement` | CASCADE |
| `LedgerEntry.transactionId` | `LedgerTransaction` | CASCADE |
| `LedgerEntry.accountId` | `Account` | CASCADE |
| `Budget.categoryId` | `Category` | **RESTRICT** |
| `Budget.coupleId` | `Couple` | CASCADE |
| `Budget.ownerId` | `User` | CASCADE |
| `ShoppingList.groupId` | `Couple` | CASCADE |
| `ShoppingList.ownerId` | `User` | CASCADE |
| `ShoppingList.createdById` | `User` | SET NULL |
| `ShoppingListItem.listId` | `ShoppingList` | CASCADE |
| `ShoppingListItem.checkedById` | `User` | SET NULL |

### 5.2 Lectura de las cascadas

- **Borrar un espacio (`Couple`)** arrastra todo lo suyo: pertenencias, invitaciones, categorías de
  espacio, gastos (y con ellos repartos, líneas, etiquetas asociadas y transacciones del libro),
  liquidaciones, series, etiquetas, presupuestos, cuentas y listas. Los usuarios no se tocan.
- **Borrar un usuario con actividad económica es imposible a nivel de BD**: lo bloquean
  `Expense.paidById`, `Expense.ownerId`, `Settlement.fromUserId`, `Settlement.toUserId`,
  `Account.userId` (más `GroupInvite.createdById` e `InviteCode.createdById`). La baja de una persona
  es siempre lógica: `Membership.status = LEFT | REMOVED` y, para invitados, anonimizar el nombre.
- **Borrar un gasto** elimina repartos, líneas, vínculos con etiquetas y su transacción de libro; si
  era plantilla, la serie queda con `templateId = NULL` (el código además la desactiva).
- **Borrar una categoría** está bloqueado si tiene presupuestos; el código reasigna antes gastos,
  series y presupuestos a una categoría destino.

### 5.3 Restricciones `CHECK` (no modeladas en `schema.prisma`) **[V]** `20260708220000_phase4_check_constraints`

| Nombre | Tabla | Condición |
|---|---|---|
| `chk_expense_amount_positive` | `Expense` | `amount > 0` |
| `chk_expense_minorunit_nonneg` | `Expense` | `minorUnit >= 0` |
| `chk_settlement_amount_nonneg` | `Settlement` | `amount >= 0` |
| `chk_settlement_minorunit_nonneg` | `Settlement` | `minorUnit >= 0` |
| `chk_budget_amount_positive` | `Budget` | `amount > 0` |
| `chk_budget_minorunit_nonneg` | `Budget` | `minorUnit >= 0` |

Solo se aplican en MySQL ≥ 8.0.16 y MariaDB ≥ 10.2.1. Prisma las ignora en la detección de *drift*.

**No existe** ninguna `CHECK` para: `Split.amount`, `RecurringSeries.amount`, el XOR de ámbito, la
coherencia `visibility`↔`coupleId`, ni `fromUserId <> toUserId`. Todo eso es convención de aplicación.

---

## 6. Reglas de negocio e invariantes

### Dinero

- **RN-01** — Todo importe persistido es un entero en céntimos; la conversión desde euros es
  `Math.round(euros * 100)`. **[V]** `src/lib/currency.ts`, `prisma/migrations/20260615000000_enforce_int_amounts`.
- **RN-02** — `Expense.amount > 0` y `Budget.amount > 0`; `Settlement.amount >= 0`. Garantizado por
  `CHECK` y validado antes en la API (400). **[V]** `20260708220000_phase4_check_constraints`,
  `src/app/api/expenses/route.ts`, `src/app/api/budget/route.ts`, `src/app/api/settle/route.ts`.
- **RN-03** — En un gasto compartido, la suma de sus `Split.amount` es igual a `Expense.amount`.
  Se garantiza por construcción (reparto con resto) o por validación (`customSplits` debe sumar
  exactamente el total, si no 400). No hay restricción en BD. **[V]** `src/lib/splits.ts`,
  `src/app/api/expenses/route.ts`.
- **RN-04** — Reparto del céntimo sobrante: `base = floor(total / n)`; el resto `total − base·n` se
  reparte de uno en uno a los **primeros** miembros según el orden `Membership.joinedAt ASC, userId ASC`.
  Ese orden es parte del contrato: cambiarlo desplaza céntimos. **[V]** `src/lib/splits.ts`,
  `src/lib/finance.ts`, `src/lib/membership.ts` (`getGroupMembers`).
- **RN-05** — Estrategias de reparto (`SplitStrategy`) **[V]** `src/app/api/expenses/route.ts`,
  `src/app/api/expenses/[id]/route.ts`:
  - `EQUAL`: una fila `Split` por miembro `ACTIVE`, a partes iguales (RN-04).
  - `CUSTOM`: filas enviadas por el cliente (céntimos); cada `userId` debe ser miembro activo, ningún
    importe negativo, suma exacta.
  - `EXCLUSIVE`: una única fila por el total para el beneficiario.
  - `ITEMIZED`: líneas comunes a partes iguales + líneas asignadas al 100 % a su persona; cualquier
    diferencia entre la suma de líneas y el total se ajusta sobre el **primer** miembro.
  - Precedencia al crear: personal → `customSplits` → `beneficiaryId` → ticket/igual.
- **RN-06** — Al editar un gasto sin nuevos datos de reparto, se recalcula según la estrategia
  **persistida**: `EXCLUSIVE` conserva al beneficiario (si ya no es miembro, cae a `EQUAL`);
  `ITEMIZED` recalcula desde las `ReceiptLineItem`; `CUSTOM` reescala proporcionalmente
  (`floor(amount·nuevo/antiguo)`, diferencia al primero); `NULL` se trata como `EQUAL`.
  **[V]** `src/app/api/expenses/[id]/route.ts`, `src/lib/splits.ts` (`rescaleSplits`).

### Ámbito y visibilidad

- **RN-07** — **XOR de ámbito** (por convención, sin `CHECK`): `Category`, `Tag`, `Budget` y
  `ShoppingList` pertenecen a un espacio (`groupId`/`coupleId` informado) **o** a una persona
  (`ownerId` informado), nunca a ambos. En `Category` existe un tercer caso: ambos `NULL` = sistema.
  **[V]** comentarios de `prisma/schema.prisma`, `src/lib/category-crud.ts` (`scopeOwnership`),
  `src/app/api/tags/route.ts`, `src/app/api/budget/route.ts`.
- **RN-08** — Coherencia de un gasto (por convención):
  - `PERSONAL` ⇒ `coupleId = NULL`, sin filas `Split`, `splitStrategy = NULL`,
    `paidById = ownerId = createdById` = creador, sin transacción de libro.
  - `SHARED` ⇒ `coupleId` informado, `Split` presentes, `paidById` miembro activo del espacio,
    `ownerId = createdById` = creador, exactamente una transacción de libro `expense:<id>`.
  **[V]** `src/app/api/expenses/route.ts`.
- **RN-09** — Un gasto personal puede **convertirse** en compartido (no al revés): se asigna
  `coupleId`, se generan repartos (`ITEMIZED` si alguna línea tiene asignado, si no `EQUAL`) y se
  contabiliza. Si ya es compartido → 409. **[V]** `src/app/api/expenses/[id]/share/route.ts`.
- **RN-10** — Resolución de categoría por clave, en tres capas: personalizada del contexto
  (`groupId` o, en su defecto, `ownerId`) → sistema. Una personalizada **eclipsa** a la de sistema con
  la misma clave en la lectura, pero al crear una personalizada no se permite usar ninguna de las 8
  claves reservadas. Clave desconocida ⇒ 400, nunca se normaliza a `other`.
  **[V]** `src/lib/category-db.ts`, `src/lib/category-keys.ts`, `src/lib/category-crud.ts`.
- **RN-11** — Borrar una categoría personalizada exige una categoría destino válida en el mismo
  contexto (de sistema o del mismo ámbito); se reasignan gastos, series y presupuestos en una
  transacción. Si el destino ya tiene presupuesto en el mismo periodo y ámbito ⇒ 409
  `BUDGET_CONFLICT` (no se suman ni se pisan importes). **[V]** `src/lib/category-crud.ts`.

### Espacios y pertenencia

- **RN-12** — Aforo por tipo, contado sobre pertenencias `ACTIVE`: `INDIVIDUAL` 1, `COUPLE` 2,
  `GROUP` 20, `EPHEMERAL` 20. **[V]** `src/lib/space-policy.ts`, `src/lib/membership.ts`
  (`MAX_GROUP_MEMBERS = 20`).
- **RN-13** — Única conversión de tipo permitida: `COUPLE → GROUP`. **[V]** `src/lib/space-policy.ts`.
- **RN-14** — Ciclo de vida: `ACTIVE → SETTLING | ARCHIVED`; `SETTLING → ACTIVE | ARCHIVED`;
  `ARCHIVED` es terminal en la política (`ALLOWED_TRANSITIONS[ARCHIVED] = []`). Solo `ACTIVE` admite
  gastos nuevos (409 `SPACE_NOT_WRITABLE` en otro caso). `archivedAt` se sella al archivar y se limpia
  al volver a `ACTIVE`. **[V]** `src/lib/space-policy.ts`, `src/app/api/spaces/[id]/route.ts`.
  (`AGENTS.md` dice que un archivado es «reopenable»; el código no lo permite — R-11.)
- **RN-15** — Una persona tiene como mucho **una** fila `Membership` por espacio
  (`UNIQUE(groupId, userId)`). Salir y volver a entrar reutiliza la fila: `status = ACTIVE`,
  `leftAt = NULL` (el `joinedAt` original **se conserva**, así que recupera su posición en el orden
  de reparto). **[V]** `src/app/api/couple/join/route.ts` (upsert).
- **RN-16** — Nunca se borra una `Membership`: baja voluntaria ⇒ `LEFT`; expulsión por
  `OWNER`/`ADMIN` ⇒ `REMOVED`; ambas sellan `leftAt`. Un `ADMIN` no puede expulsar a un `OWNER`.
  **[V]** `src/app/api/spaces/[id]/members/[userId]/route.ts`.
- **RN-17** — El creador de un espacio recibe una pertenencia `OWNER` en la misma transacción.
  **[V]** `src/app/api/spaces/route.ts`, `src/app/api/couple/route.ts`.
- **RN-18** — Al salir el último miembro activo por la ruta heredada `couple/unlink`: si el espacio
  tiene gastos o liquidaciones se **archiva**; si no tiene historia se **borra** físicamente.
  **[V]** `src/app/api/couple/unlink/route.ts`.
- **RN-19** — Invitados: un invitado es un `User` con `isGuest = true`, sin email ni contraseña, con
  pertenencia `GUEST` y `guestTokenHash` de recuperación. Solo en espacios `EPHEMERAL`. Convertirse en
  cuenta real actualiza **la misma fila** (`email`, `password`, `isGuest = false`, `upgradedAt`) y
  pasa la pertenencia a `MEMBER` con `guestTokenHash = NULL`.
  **[V]** `src/app/api/invites/claim/route.ts`, `src/app/api/guest/upgrade/route.ts`.
- **RN-20** — Los tokens de invitación solo se guardan como sha256 (`tokenHash`) más un prefijo de 8
  caracteres. Validez, por orden: revocado → caducado → agotado. El canje incrementa `usedCount` con
  `updateMany` condicional dentro de la transacción. **[V]** `src/lib/invite-token.ts`,
  `src/app/api/invites/claim/route.ts`.

### Liquidaciones y libro mayor

- **RN-21** — Una liquidación la crea el deudor (`fromUserId` = usuario actual) hacia un miembro
  activo del espacio, nunca hacia sí mismo. Nace `PENDING`. Importe 0 permitido como «punto de
  control». **[V]** `src/app/api/settle/route.ts`.
- **RN-22** — Solo el receptor (`toUserId`) cambia el estado, y solo `PENDING → CONFIRMED | REJECTED`.
  Los estados resueltos son finales. Solo el creador edita importe/método, y solo mientras está
  `PENDING` (importe > 0 al editar). **[V]** `src/app/api/settle/[id]/status/route.ts`,
  `src/app/api/settle/[id]/route.ts`.
- **RN-23** — Solo las liquidaciones `CONFIRMED` afectan al saldo. **[V]** `src/lib/ledger.ts`,
  `src/app/dashboard/page.tsx`.
- **RN-24** — Libro mayor: cada gasto compartido genera **una** `LedgerTransaction` `EXPENSE` con
  `dedupeKey = expense:<id>`; cada liquidación al confirmarse genera **una** `SETTLEMENT` con
  `dedupeKey = settlement:<id>:confirm`. Los gastos personales y las liquidaciones no confirmadas no
  generan nada («exclusión por inexistencia»). **[V]** `src/lib/ledger.ts`.
- **RN-25** — Asientos de un gasto: para cada usuario de `miembros ∪ pagador ∪ usuarios con reparto`,
  `delta = (pagado) − (su parte)`; los deltas a cero se omiten. Asientos de una liquidación:
  `fromUser +amount`, `toUser −amount`. Liquidaciones de importe 0 o a uno mismo no se contabilizan.
  **[V]** `src/lib/ledger.ts` (`computeExpenseEntries`, `postSettlementLedger`).
- **RN-26** — Toda transacción del libro suma cero; si no, el código lanza excepción y revierte la
  operación completa. **[V]** `src/lib/ledger.ts` (`postTransaction`).
- **RN-27** — La contabilización es idempotente: *upsert* por `dedupeKey` y reconstrucción completa
  de los asientos. Editar un gasto vuelve a contabilizarlo; borrarlo elimina la transacción por
  cascada. **[V]** `src/lib/ledger.ts`, `src/app/api/expenses/[id]/route.ts`.
- **RN-28** — Saldo de un miembro = suma de sus `LedgerEntry.amount` en su `Account` del espacio.
  Positivo = le deben; negativo = debe. El resultado solo incluye miembros `ACTIVE`. Lo usan el panel,
  la pantalla de saldar y `GET /api/spaces/[id]/balance`. La pantalla de analítica aún usa el cálculo
  directo `calculateBalances`. **[V]** `src/lib/ledger-read.ts`, `src/app/dashboard/page.tsx`,
  `src/app/settle/page.tsx`, `src/app/analytics/page.tsx`.
- **RN-29** — Propuesta de pagos: emparejamiento voraz del mayor deudor con el mayor acreedor, con una
  banda muerta de 1 céntimo (saldos en `[-1, 1]` se consideran saldados).
  **[V]** `src/lib/finance.ts` (`resolveMyDebts`).

### Recurrentes

- **RN-30** — Un gasto recurrente es una **plantilla** (`RecurringSeries.templateId` → `Expense`) más
  instancias generadas (`Expense.seriesId`). La plantilla también lleva `seriesId`. Se identifica como
  plantilla el gasto cuyo `series.templateId === expense.id`. **[V]** `src/app/api/expenses/route.ts`,
  `src/lib/recurring.ts`.
- **RN-31** — Las series nunca se borran: se desactivan (`isActive = false`) al borrar la plantilla o
  al quitar la recurrencia; reactivar reutiliza la misma fila. **[V]** `src/app/api/expenses/[id]/route.ts`.
- **RN-32** — Materialización perezosa (sin *cron*; se dispara al cargar vistas **[S]**): por cada serie
  activa con `nextRunDate <= ahora`, se crea una instancia por periodo vencido (máx. 60 iteraciones),
  con `date` = fecha de la ocurrencia, copiando de la **plantilla** importe, categoría, pagador, dueño,
  visibilidad, estrategia, notas, repartos y etiquetas. Cada ocurrencia se reclama con
  `updateMany where nextRunDate = <valor leído>` para evitar duplicados concurrentes.
  **[V]** `src/lib/recurring.ts`.
- **RN-33** — Avance de periodo: semanal +7 días; mensual `setMonth(+1)`; anual `setFullYear(+1)`
  (semántica de `Date` de JavaScript, con su desbordamiento de fin de mes). **[V]** `src/lib/recurring.ts`.

### Presupuestos, importación, listas

- **RN-34** — Un presupuesto es único por (categoría, `periodStart`, ámbito). Crear uno existente
  actualiza su importe (*upsert*). Hoy solo se crean mensuales: `periodStart` = día 1 a medianoche
  **hora local del servidor**, `periodEnd` = día 1 del mes siguiente. **[V]** `src/app/api/budget/route.ts`.
- **RN-35** — El gasto de un presupuesto se mide sobre el mes en curso, por clave de categoría, contra
  gastos personales (ámbito personal) o compartidos del espacio activo (ámbito compartido).
  **[V]** `src/app/api/budget/route.ts`.
- **RN-36** — Importación CSV: solo crea gastos **personales**. Huella
  `sha256("<userId>|<dateISO>|<amountCents>|<descripción en minúsculas y sin espacios extremos>")`,
  única en BD; reimportar no duplica (`skipDuplicates`). Máx. 2000 filas por petición. `date` =
  mediodía local del día indicado. **[V]** `src/app/api/expenses/import/route.ts`.
- **RN-37** — Listas de la compra: sin unicidad de nombres (ni de lista ni de artículo) para evitar
  errores en altas concurrentes; marcar/desmarcar es idempotente (`updateMany` por id). Las listas no
  generan gastos. **[V]** `src/lib/list-crud.ts`, `20260711130000_remove_list_bridge_add_aisle`.
- **RN-38** — Códigos de registro (`InviteCode`): de un solo uso (`usedById` único, canje con
  `updateMany where usedById IS NULL`), caducan a los 7 días. **[V]** `src/app/api/admin/invites/route.ts`,
  `src/app/register/actions.ts`.

---

## 7. Endpoints que escriben el modelo

Solo se detalla lo necesario para entender **qué filas toca cada operación**. Autenticación: cookie
`session_token` (JWT). Todos responden 401 `{ error: 'Unauthorized' }` sin sesión. Los marcados
**[V]** se han leído completos; el resto está inventariado y su contrato detallado corresponde a los
documentos hermanos de esta carpeta.

### 7.1 Gastos

| Método y ruta | Entrada | Salida | Errores | Filas afectadas |
|---|---|---|---|---|
| `GET /api/expenses` **[V]** | `?scope=personal\|shared`, `limit` (1–200, def. 50), `cursor` (id) o `skip` | `{ expenses[], nextCursor }` (orden `date desc`) | 500 | lectura |
| `POST /api/expenses` **[V]** | `description`, `amount` (euros), `category` (clave), `paidById?`, `beneficiaryId?`, `customSplits?[{userId, amount céntimos}]`, `receiptUrl?`, `receiptData?[ReceiptItem en euros]`, `notes?`, `isRecurring?`, `recurringInterval?`, `isPersonal?` / `visibility?` | `{ success, expenseId }` | 400 `No Couple`, `Invalid description`, `Invalid amount`, `Invalid category`, reparto negativo / no miembro / no suma; 409 `SPACE_NOT_WRITABLE`; 500 | `Expense` + `Split[]` + `ReceiptLineItem[]` + (`RecurringSeries`) + `LedgerTransaction`/`LedgerEntry`/`Account` |
| `PATCH /api/expenses/[id]` **[V]** | `description?`, `amount?`, `category?`, `notes?`, `receiptUrl?` (null lo quita), `paidById?`, `customSplits?`, `receiptItems?`, `isRecurring?`, `recurringInterval?` | `{ success, expense }` | 400 validaciones; 403 `No autorizado`; 404; 500 | reescribe `Split`, `ReceiptLineItem`, libro y serie |
| `DELETE /api/expenses/[id]` **[V]** | — | `{ success }` | 403, 404, 500 | borra `Expense` (cascada) y desactiva la serie si era plantilla |
| `POST /api/expenses/[id]/share` **[V]** | — | `{ success }` | 400 sin grupo; 403; 404; 409 ya compartido | `Expense`, `Split`, libro, serie |
| `POST /api/expenses/import` **[V]** | `rows[{dateISO, amountCents, description, category?}]`, `defaultCategory` | `{ created, skipped }` | 400 (JSON, sin filas, >2000, fecha, importe, descripción, categoría); 500 | `Expense` personales |
| `GET /api/expenses/[id]/receipt-lines` | — | líneas del ticket | | lectura |
| `POST`/`DELETE /api/expenses/[id]/tags` | `tagId` **[S]** | | | `ExpenseTag` |
| `POST /api/expenses/recurring` | — | nº materializadas **[S]** | | `Expense`, libro, `RecurringSeries.nextRunDate` |

Autorización de edición/borrado **[V]**: gasto personal ⇒ solo su `ownerId`; gasto compartido ⇒
cualquier miembro `ACTIVE` del espacio del gasto (no solo el autor).

### 7.2 Liquidaciones

| Método y ruta | Entrada | Salida | Errores | Filas |
|---|---|---|---|---|
| `POST /api/settle` **[V]** | `amount` (euros, ≥ 0), `toUserId`, `method?` | `{ success }` | 400 (`toUserId is required`, `Cannot settle with yourself`, `Invalid amount`, `Invalid method`, `No Couple`); 403 no miembro | `Settlement` (`PENDING`) |
| `PATCH /api/settle/[id]` **[V]** | `amount?` (euros, > 0), `method?` | `{ success }` | 400; 403 `Only the creator can edit`; 404; 409 no pendiente | `Settlement` |
| `PATCH /api/settle/[id]/status` **[V]** | `status` | `{ success, settlement }` | 400 estado o transición inválidos; 403 `Only the receiver can update status`; 404 | `Settlement` + libro al confirmar |
| `POST /api/spaces/[id]/settle-up` **[V]** | — | `{ success, status: 'SETTLING', suggested[] }` | 403 rol; 409 archivado | `Couple.status`, `Settlement[]` pendientes del llamante |

### 7.3 Espacios y pertenencia

| Método y ruta | Entrada | Salida | Errores | Filas |
|---|---|---|---|---|
| `GET /api/spaces` **[V]** | — | `{ spaces[], userId }` | | lectura |
| `POST /api/spaces` **[V]** | `type` (`COUPLE`/`GROUP`/`EPHEMERAL`), `name?`, `expiresAt?` | `{ success, space }` + cookie `active_group` | 400 `type…`, `expiresAt inválido` | `Couple` + `Membership` `OWNER` |
| `PATCH /api/spaces/[id]` **[V]** | `status?`, `type?`, `name?` | `{ success, space }` | 400 `INVALID_TRANSITION`, `INVALID_UPGRADE`, `Nada que actualizar`; 403; 404 | `Couple` |
| `DELETE /api/spaces/[id]/members/[userId]` **[V]** | `?anonymize=true` | `{ success, status, anonymized }` | 403; 404 | `Membership`, (`User.name`) |
| `GET`/`POST /api/couple` **[V]** (heredado) | `name?` | `{ couple }` | | `Couple` tipo `COUPLE` + `Membership` |
| `POST /api/couple/join` **[V]** | `code` | `{ success, couple: { id } }` | 400 ya miembro / `SPACE_FULL` / unión no permitida; 404 `Código inválido`; 429 | `Membership` (upsert) |
| `POST /api/couple/unlink` **[V]** | — | `{ success }` | 400; 403 | `Membership` → `LEFT`; archiva o borra el espacio |
| `POST /api/spaces/[id]/rotate-code` | — | nuevo `code` **[S]** | | `Couple.code` |
| `GET`/`POST`/`DELETE /api/spaces/[id]/invites` | | | | `GroupInvite` |
| `GET /api/invites/[token]/preview`, `POST /api/invites/claim` **[V parcial]** | `token`, `name?` | | 400, 403, 404, 429 | `Membership`, `User` invitado, `GroupInvite.usedCount` |
| `POST /api/guest/upgrade` **[V parcial]** | `email`, `password` (≥ 8) | `{ success, groupId }` | 400; 403; 409 | `User`, `Membership` |
| `GET /api/spaces/[id]/balance` | — | saldos | | lectura del libro |
| `POST /api/cron/purge` **[V]** | cabecera `x-cron-secret`, `?dryRun` | resumen | 401; 503 sin `CRON_SECRET` | borra `Couple` archivados antiguos, usuarios sombra huérfanos y ficheros |

### 7.4 Categorías, etiquetas, presupuestos, listas

| Método y ruta | Notas |
|---|---|
| `GET`/`POST`/`PATCH`/`DELETE /api/spaces/[id]/categories`, `…/duplicate` | Categorías de espacio. Errores tipados de `src/lib/category-crud.ts`: `INVALID_LABEL`, `INVALID_EMOJI`, `INVALID_ICON`, `INVALID_COLOR`, `INVALID_KEY`, `RESERVED_KEY`, `REASSIGN_REQUIRED`, `REASSIGN_SELF`, `TARGET_NOT_FOUND` (404), `TARGET_OUT_OF_SCOPE`, `BUDGET_CONFLICT` (409) **[V]** |
| `GET`/`POST`/`PATCH`/`DELETE /api/me/categories`, `…/duplicate` | Lo mismo en ámbito personal |
| `GET /api/tags` **[V]** | Devuelve etiquetas del espacio activo ∪ personales |
| `POST /api/tags` **[V]** | `name`, `color?`, `personal?` → 201 `{ tag }`; 400 `name is required` / `No Couple`; **500** si el nombre ya existe en el espacio (R-07) |
| `DELETE /api/tags/[id]` | 403, 404 |
| `GET /api/budget` **[V]** | `?scope` → `{ budgets[{ budget, spent, percentage }] }` |
| `POST /api/budget` **[V]** | `category`, `amount` (euros), `month?` (`YYYY-MM`), `scope?` → 201 `{ budget }`; 400 |
| `/api/spaces/[id]/lists/**` y `/api/me/lists/**` | CRUD de listas y artículos, reordenación, `clear-checked`. Errores `INVALID_*` de `src/lib/list-crud.ts` (400), 403 ajeno, 404 |

### 7.5 Otros que tocan datos

`POST /api/upload` (imagen de ticket; JPEG/PNG/WEBP/GIF, máx. 8 MB, 413 si excede; guarda en
`public/uploads` y devuelve `{ url: '/uploads/<archivo>' }`) **[V]**; `POST /api/ocr`;
`GET`/`POST`/`DELETE /api/admin/invites` (`InviteCode`, solo `isAdmin`) **[V]**; `POST /api/setup`;
`PATCH /api/user/profile`; `GET /api/export`; `POST /api/me/mcp-token`; `/api/mcp`;
`/api/test/reset` y `/api/test/seed` (solo con `TEST_ROUTES_ENABLED=true`).

---

## 8. Evolución del esquema (migraciones)

Resumen cronológico **[V]**. Explica muchos nombres y rarezas actuales.

| Migración | Cambio |
|---|---|
| `20260125125249_check_sync` | Esquema inicial: `Group`, `User`, `Expense`, `Split`, `Settlement`. Importes en `DOUBLE`, enums como texto |
| `20260125145451_add_group_type` | `Group.type` (`GROUP`/`COUPLE`) |
| `20260125153546_multi_group_v3` | Primer intento multigrupo: `UserGroup` + `User.activeGroupId` |
| `20260128202437_add_invite_codes` | **Marcha atrás a parejas**: se borran `Group` y `UserGroup`; nacen `Couple` e `InviteCode`; `User.coupleId`, `User.isAdmin`; `Expense.receiptData` (JSON) y `receiptUrl`. De aquí viene el nombre `Couple` |
| `20260201143107_link_expenses_to_settlements` | `Expense.settlementId` |
| `20260402000000_add_recurring_tags_budget` | Recurrencia en `Expense`, `Tag`, `ExpenseTag`, `Budget` (por `category` + `month`) |
| `20260615000000_enforce_int_amounts` | Importes `DOUBLE` → `INT` |
| `20260615000200_split_unique` | `UNIQUE(expenseId, userId)` en `Split` |
| `20260615000300_schema_integrity` | FK a `Couple` → `CASCADE`; FK de dinero a `User` → `CASCADE` (luego revertido); `Tag.color` no nulo |
| `20260615000400_string_enums` | Textos libres → enums nativos, normalizando valores desconocidos |
| `20260615000500_capture_schema_drift` | Se elimina `Expense.status`; `UNIQUE(name, coupleId)` en `Tag` |
| `20260616000000_budget_category_enum` | `Budget.category` a enum |
| `20260704000000_add_personal_expenses_and_budgets` | `Expense.visibility`, `Expense.ownerId`, `coupleId` anulable; presupuestos personales |
| `20260704090000_phase0_hygiene_currency` | `createdAt`/`updatedAt`, `currency`, `minorUnit` |
| `20260704093000_phase1_group_membership` | `Membership` + *backfill* desde `User.coupleId` (el miembro más antiguo → `OWNER`) |
| `20260708120000_phase2a_split_strategy` | `Expense.splitStrategy` |
| `20260708130000_phase2b_category_table` | Tabla `Category` + `categoryId` en `Expense` y `Budget` |
| `20260708140000_phase2c_receipt_line_items` | `ReceiptLineItem` (sustituye al JSON) |
| `20260708150000_phase2d_recurring_series` | `RecurringSeries` + `Expense.seriesId` |
| `20260708160000_phase2e_budget_periods` | `Budget.periodStart/periodEnd/periodType` |
| `20260708170000_phase3_ledger` | `Account`, `LedgerTransaction`, `LedgerEntry` |
| `20260708180000_phase4_budget_periods_read` | Índice `Budget(periodStart)` |
| `20260708190000_phase4_recurring_sync` | `RecurringSeries.isActive` |
| `20260708200000_phase4_recurring_template_ptr` | `RecurringSeries.templateId` |
| `20260708220000_phase4_check_constraints` | Las 6 `CHECK` |
| `20260708260000_phase4_budget_unique_swap` | Unicidad de `Budget` pasa a (`categoryId`, `periodStart`, ámbito); FK a categoría → `RESTRICT` |
| `20260709100000_phase5_contract_drops` | **Irreversible**: se eliminan `Expense.receiptData`, campos de recurrencia en `Expense`, `Budget.month`, columnas enum `category` y `User.coupleId` |
| `20260709200000_import_fingerprint` | `Expense.importFingerprint` |
| `20260710000000_add_space_type_lifecycle` | `Couple.type/status/archivedAt/expiresAt/createdById` |
| `20260710000100_add_guest_access` | `Expense.createdById`, rol `GUEST`, `guestTokenHash`, etiquetas personales, `User.isGuest/upgradedAt`, `GroupInvite` |
| `20260711000000_restrict_user_money_cascades` | FK de dinero a `User` → `RESTRICT` |
| `20260711100000_add_category_owner` | Categorías personales (`Category.ownerId`) |
| `20260711120000_add_shopping_lists` | `ShoppingList`, `ShoppingListItem` (con `priceCents` y `linkedExpenseId`) |
| `20260711130000_remove_list_bridge_add_aisle` | Se retira el puente lista→gasto y el precio; se añade `aisle` |

Patrón de trabajo observado: *expand → migrate → contract*, con doble escritura temporal, scripts de
validación previos (`scripts/validate-*.ts`) y de reconciliación (`scripts/reconcile-ledger.ts`).
`docs/data-model-phase1.md` es el plan de la fase 1 y **ya está superado**: describe `User.coupleId`
como fuente de verdad y `Couple` → `Group` como renombrado pendiente; hoy `User.coupleId` no existe y
el renombrado nunca se hizo.

Datos de referencia: las categorías de sistema **no se siembran en ninguna migración**, solo en
`prisma/seed.ts` (y `scripts/prod-backfill-categories.sql` para producción). Una base recién migrada
sin *seed* no puede crear gastos ni presupuestos (toda clave de categoría daría 400).

---

## 9. Flujos de usuario desde el punto de vista de los datos

### 9.1 Crear un gasto compartido fotografiando el ticket

1. El cliente sube la imagen (`POST /api/upload`) y obtiene `receiptUrl`.
2. El OCR (`POST /api/ocr`) devuelve líneas `ReceiptItem` en euros; el usuario asigna líneas a
   personas (`assignedTo`) o las deja comunes.
3. `POST /api/expenses` con `amount`, `category`, `receiptUrl`, `receiptData`.
4. En el servidor: se resuelve el espacio activo y se comprueba que está `ACTIVE`; se cargan los
   miembros activos en orden; se valida la categoría; se decide la estrategia (`ITEMIZED` si alguna
   línea tiene `assignedTo`, si no `EQUAL`) y se calculan los repartos.
5. En **una transacción**: se crea `Expense` con sus `Split` y `ReceiptLineItem` (en céntimos,
   `position` = índice; un `assignedTo` que no sea miembro se guarda como `NULL`), y se contabiliza
   `LedgerTransaction expense:<id>` con sus `LedgerEntry` (creando las `Account` que falten).

### 9.2 Crear un gasto personal

`POST /api/expenses` con `isPersonal: true`: una sola fila `Expense` (`visibility = PERSONAL`,
`coupleId = NULL`, `paidById = ownerId = createdById`), sin repartos ni libro. Las líneas de ticket sí
se guardan si se envían (sin asignaciones, porque no hay miembros).

### 9.3 Saldar cuentas

1. El deudor crea `Settlement` `PENDING` (no afecta al saldo).
2. El acreedor confirma: `status = CONFIRMED` + `LedgerTransaction settlement:<id>:confirm` con dos
   asientos, en una transacción. Si rechaza: `REJECTED`, sin asientos.
3. Variante de cierre (`settle-up`): un `OWNER`/`ADMIN` pasa el espacio a `SETTLING` y se crean las
   liquidaciones pendientes que **le corresponden a él** según el libro (idempotente).

### 9.4 Recurrencia

1. Al crear con `isRecurring` + intervalo: se crea `RecurringSeries` (`nextRunDate` = hoy + 1 periodo),
   luego el `Expense` plantilla con `seriesId`, y por último `series.templateId`.
2. Al llegar la fecha, la materialización crea instancias con `seriesId` y avanza `nextRunDate`.
3. Quitar la recurrencia o borrar la plantilla: `isActive = false`.

### 9.5 Alta, baja y reingreso en un espacio

Crear ⇒ `Couple` + `Membership OWNER`. Unirse por código o enlace ⇒ *upsert* de `Membership` a
`ACTIVE` tras comprobar aforo dentro de la transacción. Salir ⇒ `LEFT` + `leftAt`. Los gastos,
repartos y asientos del ex miembro permanecen.

### 9.6 Presupuesto mensual

`POST /api/budget` ⇒ *upsert* por (categoría, primer día del mes, ámbito). `GET` devuelve los
presupuestos cuyo periodo solapa el mes en curso junto con lo gastado.

---

## 10. Casos límite y cómo se resuelven

| # | Caso | Resolución actual | Evidencia |
|---|---|---|---|
| CL-01 | Total no divisible entre miembros | Céntimos sobrantes a los primeros miembros por orden de alta | **[V]** `src/lib/splits.ts` |
| CL-02 | Gasto de 1 céntimo entre 2 | Repartos `[1, 0]`: un `Split` de 0 es legítimo | **[V]** `src/lib/splits.check-constraints.test.ts` |
| CL-03 | Las líneas del ticket no suman el total | La diferencia se carga al primer miembro; puede dejar su reparto **negativo** | **[V]** mismo test (`-9900`) |
| CL-04 | Línea de ticket negativa (descuento) | Se guarda con `lineTotal < 0` y resta de la parte común o de la persona asignada | **[V]** comentario del esquema; **[S]** efecto en el cálculo |
| CL-05 | `assignedTo` de alguien que no es miembro | Se guarda `assignedToId = NULL`. Pero el cálculo del reparto al crear usa el `receiptData` **en bruto**, por lo que ese importe no se imputa a nadie y acaba en el ajuste del primer miembro | **[V]** `src/lib/receipt.ts` + `src/app/api/expenses/route.ts` |
| CL-06 | Espacio con un solo miembro | Reparto a partes iguales entre 1: un `Split` por el total; el libro no genera asientos (delta 0) | **[V]** `src/lib/splits.ts` (`length < 2`), `src/lib/ledger.ts` |
| CL-07 | El pagador o alguien con reparto abandonó el espacio | Sus asientos se mantienen (el cálculo incluye `pagador ∪ usuarios con reparto`). Su saldo deja de mostrarse porque la lectura solo incluye miembros activos, así que **los saldos visibles pueden no sumar cero** | **[V]** `src/lib/ledger.ts`, `src/lib/ledger-read.ts` |
| CL-08 | Entra un miembro nuevo | Los gastos anteriores no se reparten de nuevo (los repartos están persistidos). Solo se recalculan si alguien edita el gasto, y entonces se reparte entre los miembros **actuales** | **[V]** `src/app/api/expenses/[id]/route.ts` |
| CL-09 | Beneficiario de un gasto `EXCLUSIVE` ya no es miembro al editar | Cae a `EQUAL` entre los actuales | **[V]** idem |
| CL-10 | Doble materialización concurrente de una recurrencia | Reclamación condicional de `nextRunDate`; el perdedor no crea nada | **[V]** `src/lib/recurring.ts` |
| CL-11 | Serie muy atrasada | Máx. 60 instancias por ejecución; el resto en la siguiente | **[V]** idem |
| CL-12 | Plantilla borrada con serie activa | `templateId` queda `NULL` y la serie se omite; además se desactiva al borrar | **[V]** idem |
| CL-13 | Reimportar el mismo extracto | Huella única + `skipDuplicates` ⇒ 0 creados | **[V]** `src/app/api/expenses/import/route.ts` |
| CL-14 | Dos movimientos idénticos el mismo día (misma fecha, importe y concepto) | **Solo se importa uno** (colisión de huella) | **[V]** idem (falso positivo conocido) |
| CL-15 | Carrera al unirse al último hueco | Recuento de activos dentro de la transacción **[S]**: sin bloqueo explícito, dos altas simultáneas podrían superar el aforo | **[V]** código; **[S]** la carrera |
| CL-16 | Carrera en el canje de invitación | `updateMany` condicional sobre `usedCount < maxUses` | **[V]** `src/app/api/invites/claim/route.ts` |
| CL-17 | Borrar categoría con presupuesto que chocaría en destino | 409 `BUDGET_CONFLICT` | **[V]** `src/lib/category-crud.ts` |
| CL-18 | Liquidación de importe 0 | Se guarda (punto de control), se puede confirmar, no genera asientos | **[V]** `src/app/api/settle/route.ts`, `src/lib/ledger.ts` |
| CL-19 | Editar el importe de un gasto en un espacio de un solo miembro sin recalcular repartos | Si los repartos dejan de sumar el total, **no** se vuelve a contabilizar (se evita la excepción de suma cero) | **[V]** `src/app/api/expenses/[id]/route.ts` |
| CL-20 | Unicidad con `NULL` | MySQL trata los `NULL` como distintos: las claves únicas con columna de ámbito anulable no protegen las filas de sistema ni las personales (por eso el código usa `findFirst`) | **[V]** `prisma/seed.ts`, `src/lib/category-db.ts` |

---

## 11. Variables de entorno relacionadas con los datos

Todas verificadas con búsqueda de `process.env` en `src/`, `prisma/` y `scripts/` **[V]**.

| Variable | Obligatoria | Uso |
|---|---|---|
| `DATABASE_URL` | sí | CLI de Prisma (migraciones) y `prisma/seed.ts`. Formato `mysql://usuario:clave@host:puerto/base` |
| `DATABASE_HOST`, `DATABASE_USER`, `DATABASE_PASSWORD`, `DATABASE_NAME` | sí | Conexión en tiempo de ejecución (`src/lib/db.ts`) |
| `DATABASE_PORT` | no (3306) | idem |
| `MYSQL_ROOT_PASSWORD`, `MYSQL_PASSWORD` | solo Docker Compose | Contenedor de base de datos |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_PIN` | no | Credenciales del administrador sembrado (por defecto `admin@killbill.app` / `password123` / `1234`) |
| `EPHEMERAL_SPACES_ENABLED` | no (`false`) | Activa invitados y espacios efímeros |
| `CRON_SECRET` | no | Habilita `POST /api/cron/purge` (sin ella, 503) |
| `PURGE_ARCHIVED_AFTER_DAYS` | no (90) | Antigüedad mínima de `archivedAt` para purgar |
| `TEST_ROUTES_ENABLED` | no | Habilita `/api/test/*` (borrado y siembra de datos) |
| `NODE_ENV` | — | Nivel de *log* de Prisma y reutilización del cliente |

Fuera del modelo de datos (solo para referencia): `JWT_SECRET`, `MCP_TOKEN_TTL_DAYS`, `GEMINI_API_KEY`,
`OPENROUTER_API_KEY`, `OPENROUTER_OCR_MODEL`, `PORT`.

Existe una duplicidad: la aplicación se conecta con las variables sueltas `DATABASE_*` y las
herramientas con `DATABASE_URL`; hay que mantener ambas coherentes a mano.

---

## 12. Deuda técnica y rarezas detectadas

| # | Rareza | Detalle |
|---|---|---|
| R-01 | `Split.amount` puede ser negativo | El ajuste `ITEMIZED` carga la diferencia al primer miembro sin límite; por eso se omitió deliberadamente la `CHECK`. **[V]** |
| R-02 | `Split.userId` sigue en `CASCADE` | La migración que endureció las FK de dinero no incluyó `Split`. Un usuario que solo tenga repartos (no pagó ni posee gastos, y sin `Account`) podría borrarse y dejar gastos cuya suma de repartos ya no cuadra. Igual `RecurringSeries.ownerId/paidById` (`CASCADE`). **[V]** las FK; **[S]** el escenario |
| R-03 | Nomenclatura mezclada | La tabla del espacio se llama `Couple`; la FK se llama `coupleId` en `Expense`, `Settlement`, `Tag`, `Budget`, `RecurringSeries` y `groupId` en `Membership`, `Category`, `Account`, `LedgerTransaction`, `GroupInvite`, `ShoppingList`. La API usa `/spaces` y el producto «espacios». Tres nombres para lo mismo. **[V]** |
| R-04 | Divisa decorativa | `currency` y `minorUnit` existen en cuatro tablas pero nada los lee ni escribe; el formateo fija EUR. **[V]** |
| R-05 | `Expense.settlementId` obsoleto | El modelo de «saldo corriente» ya no enlaza gastos con liquidaciones; solo lo referencian la pantalla de edición de liquidación y la siembra de pruebas. **[V]** comentario en `src/app/api/settle/[id]/route.ts` + grep |
| R-06 | `User.pin` sin uso | Solo lo escribe el *seed*. **[V]** |
| R-07 | Etiquetas duplicadas ⇒ 500 | `POST /api/tags` no captura la violación de `UNIQUE(name, coupleId)`. Además, las etiquetas personales no tienen ninguna unicidad. No se valida longitud ni formato de `name`/`color`. **[V]** |
| R-08 | XOR de ámbito sin garantía en BD | Ni `CHECK` ni *trigger*; la migración lo dejó «aplazado». **[V]** |
| R-09 | `Expense.date` no editable ni informable | `POST` y `PATCH /api/expenses` no aceptan fecha: un gasto manual siempre lleva la fecha de alta. Solo la importación CSV y la materialización fijan `date`. **[V]** |
| R-10 | La purga no filtra por tipo | La documentación dice que purga espacios **efímeros** archivados, pero la consulta solo filtra `status = ARCHIVED` y `archivedAt < umbral`: purgaría también parejas y grupos archivados. Está inactiva mientras no se defina `CRON_SECRET`. **[V]** `src/app/api/cron/purge/route.ts` |
| R-11 | Archivado terminal frente a documentación | `AGENTS.md` dice «reopenable»; la política no permite salir de `ARCHIVED`. **[V]** |
| R-12 | Rutas heredadas conviviendo | `/api/couple*` duplica `/api/spaces*` con reglas distintas (p. ej. `unlink` puede borrar físicamente el espacio; `DELETE members` nunca). Muchas rutas resuelven el espacio por la cookie `active_group` y otras por el recurso. **[V]** |
| R-13 | Liquidaciones sin control de estado del espacio | `POST /api/settle` no comprueba `Couple.status` (permite liquidar en archivado). **[V]**; si es intencionado, **[S]** |
| R-14 | Unidades mixtas en la API | Euros decimales en `amount`, céntimos en `customSplits[].amount` y en la importación; `ReceiptItem` en euros. Fuente fácil de errores. **[V]** |
| R-15 | Compartir un gasto personal conserva su categoría personal | `share` no vuelve a resolver `categoryId`: un gasto compartido puede apuntar a una categoría personal de su dueño, invisible para el resto. **[V]** `src/app/api/expenses/[id]/share/route.ts` (no toca `categoryId`); **[S]** efecto en la interfaz |
| R-16 | Zona horaria implícita | Los periodos de presupuesto y las fechas importadas se construyen en hora local del servidor y se guardan en `DATETIME` sin zona. Cambiar la zona del contenedor desplaza periodos y rompe la unicidad por `periodStart`. **[V]** construcción; **[S]** consecuencia |
| R-17 | Recurrencia mensual con días 29–31 | `setMonth(+1)` desborda (31 ene → 2/3 mar) y la deriva se acumula. **[S]** (semántica estándar de `Date`, sin test que lo cubra a la vista) |
| R-18 | Categorías de sistema fuera de las migraciones | Dependen de ejecutar el *seed*. **[V]** |
| R-19 | Estilo visual en la base de datos | `Category.color`/`bgColor` guardan clases Tailwind e `icon` un nombre de componente React: acopla datos y capa de presentación. **[V]** |
| R-20 | Cascada potencialmente conflictiva | Al borrar un `Couple`, MySQL debe borrar `Category` (cascada) mientras `Budget.categoryId` es `RESTRICT`; funciona solo si `Budget` cae antes por su propia cascada. Orden no garantizado. **[S]** — no he encontrado test que lo ejercite con presupuestos sobre categorías de espacio |
| R-21 | `dedupeKey` de reversión documentado pero no implementado | La migración menciona `settlement:<id>:reverse:<seq>`; el código no lo genera (no se puede deshacer una liquidación confirmada). **[V]** |
| R-22 | Ids heterogéneos en `Membership` | Mezcla de cuid y SHA-224 por el *backfill*. **[V]** |
| R-23 | Límite de 191 caracteres silencioso | `description` y `notes` no se validan en longitud: un texto largo provoca error de BD (500). Solo `ReceiptLineItem.description` se trunca. **[V]** truncado; **[S]** el 500 (depende del modo estricto de MySQL) |
| R-24 | Tipos de `src/types/index.ts` desfasados | Ver §4.16. **[V]** |
| R-25 | `Couple` y `User` sin `updatedAt` | A diferencia del resto de tablas. **[V]** |
| R-26 | Doble fuente de saldo | El libro es la fuente en el panel; `calculateBalances` sigue vivo en analítica. La equivalencia se comprueba con un script manual, no en ejecución. **[V]** |
| R-27 | `quantity` en coma flotante | `ReceiptLineItem.quantity` es `DOUBLE`; no interviene en los cálculos de dinero (se usa `lineTotal`). **[V]** |

---

## 13. Recomendaciones para fogarr

### 13.1 Conservar tal cual

- **Céntimos enteros** en todo importe, con `CHECK` en base de datos (`> 0` gastos y presupuestos,
  `>= 0` liquidaciones).
- **Repartos persistidos** (`Split`, uno por persona y gasto, único por par) junto con la
  **estrategia** (`EQUAL`/`CUSTOM`/`EXCLUSIVE`/`ITEMIZED`): permite reeditar sin adivinar la intención.
- **Regla del céntimo sobrante** determinista por orden estable de miembros (RN-04). Para migrar sin
  descuadres hay que conservar el orden `joinedAt ASC, userId ASC` y los `joinedAt` originales.
- **Líneas de ticket relacionales** en céntimos con `position` y `assignedToId` anulable (base de la
  función estrella: repartir fotografiando el ticket). Mantener que `lineTotal` admita negativos.
- **Libro mayor de partida doble** con `dedupeKey` único, contabilización idempotente y verificación
  de suma cero en la misma transacción que el hecho económico.
- **Pertenencia con baja lógica** (`ACTIVE`/`LEFT`/`REMOVED`, una fila por persona y hogar, reingreso
  por *upsert*) y **FK `RESTRICT` desde la persona hacia el dinero**.
- **Liquidación con confirmación del receptor** y estados finales.
- **Plantilla + serie + instancias** para recurrentes, con desactivación en vez de borrado y
  reclamación condicional de cada ocurrencia.
- **Presupuestos por intervalo semiabierto** `[periodStart, periodEnd)` con `periodType`.
- **Huella de importación** única para idempotencia.
- **Tokens de invitación solo como hash** con caducidad, usos máximos y revocación.
- **Categorías en tres capas** (sistema / hogar / personal) con claves reservadas y reasignación
  obligatoria al borrar.
- Disciplina de migraciones *expand → migrate → contract* con scripts de validación y reconciliación.

### 13.2 Generalizar a hogares de N personas

- **Renombrar** `Couple` → `Household` (tabla `households`) y unificar la FK a `household_id` en todas
  las tablas. Es la entidad del **núcleo** de fogarr, no del módulo de Gastos: listas, mascotas,
  vehículos y mantenimiento colgarán del mismo hogar y de la misma `Membership`.
- **Tipo de espacio**: en fogarr el hogar es uno solo y de N miembros desde el primer día. `COUPLE`
  (aforo 2 estricto) deja de tener sentido como tipo; si se quiere mantener la experiencia de «viaje
  con amigos» (`EPHEMERAL` + invitados), tratarlo como un **grupo de gasto** secundario dentro del
  módulo de Gastos y no como un hogar. Decisión de producto abierta.
- **Ámbito XOR**: sustituir la convención por una garantía real: o bien `CHECK ((household_id IS NULL)
  <> (owner_id IS NULL))` (con el caso «sistema» separado), o bien una columna `scope` explícita. Con
  PostgreSQL, además, índices únicos parciales (`WHERE household_id IS NULL`) que resuelven CL-20 sin
  recurrir a `findFirst`.
- **Reparto**: añadir estrategias habituales en familias de más de dos (por **porcentajes** y por
  **participaciones/pesos**, y reparto solo entre un subconjunto de miembros). Hoy `EQUAL` siempre
  incluye a todos los activos y un subconjunto solo es posible vía `CUSTOM`.
- **Saldos con ex miembros**: mostrar también a quien ya no es miembro pero mantiene saldo distinto de
  cero (CL-07), o exigir saldo cero para salir.
- **Liquidaciones**: permitir que un administrador registre pagos entre terceros y que `settle-up`
  proponga el plan completo del hogar, no solo las deudas del llamante. Implementar la **reversión**
  contable (`…:reverse:<n>`) en lugar de estados finales sin salida.
- **Roles**: `OWNER`/`ADMIN`/`MEMBER` pasan al núcleo y se complementan con permisos por módulo
  (módulos activables por hogar). `GUEST` solo si se conserva el caso efímero.
- **Divisa**: o se elimina, o se hace de verdad (divisa por hogar, validada, usada al formatear). Para
  una aplicación autoalojada y abierta, lo razonable es **una divisa configurable por hogar**.
- **Fecha del gasto**: campo editable e informable al crear (hoy no lo es) y tipo `DATE` para la fecha
  económica; zona horaria del hogar explícita para periodos de presupuesto y recurrencias.
- **Listas de la compra**: en fogarr son un módulo propio (Listas). Generalizar `ShoppingList` a
  listas tipadas (compra, tareas…) manteniendo artículos con `checked`, `checkedBy`, orden y pasillo
  opcional; conservar la decisión de no imponer unicidad de nombres.
- **API en una sola unidad**: céntimos enteros en toda la API (o cadena decimal), nunca mezcla.

### 13.3 Descartar

- Columnas y conceptos muertos: `User.pin`, `Expense.settlementId`, `Couple.code` como enlace eterno
  (sustituido por invitaciones con caducidad), `currency`/`minorUnit` decorativos,
  `dedupeKey` de reversión no implementado, tipos de `src/types/index.ts`.
- Rutas heredadas `/api/couple*` y la resolución de ámbito por cookie `active_group` para autorizar
  (usar siempre el hogar del recurso).
- `SpaceType.INDIVIDUAL` como valor de enum que nunca se persiste.
- Clases Tailwind y nombres de componentes React en la tabla de categorías: guardar solo `key`,
  `label`, `emoji`, un identificador de icono neutro y `hex`.
- Etiquetas de traducción en columnas (`label`/`labelEn`): usar claves de i18n para las de sistema.
- `VARCHAR(191)` generalizado: definir longitudes y validaciones explícitas (`TEXT` para notas).
- Sembrar datos de referencia fuera de las migraciones: en fogarr las categorías de sistema deben
  llegar con la migración, porque la instalación es por Docker y sin pasos manuales.
- `Split.userId` y `RecurringSeries.*` en `CASCADE`: todo lo que referencie a una persona desde datos
  económicos debe ser `RESTRICT`.
- La purga sin filtro de tipo (R-10): si se conserva, debe ser explícita y acotada.

### 13.4 Notas para la migración de datos killbill → fogarr

- Tablas a migrar con historia económica: `User`, `Couple`, `Membership`, `Category` (solo
  personalizadas; mapear las de sistema por `key`), `Expense`, `Split`, `ReceiptLineItem`,
  `RecurringSeries`, `Settlement`, `Tag`, `ExpenseTag`, `Budget`, `ShoppingList`, `ShoppingListItem`.
- El libro (`Account`, `LedgerTransaction`, `LedgerEntry`) es **derivable**: regenerarlo en destino con
  la misma función de asientos y comparar saldos por miembro contra el origen como prueba de paridad
  (equivalente a `scripts/reconcile-ledger.ts`).
- Conservar ids originales (cuid y los SHA-224 de `Membership`) simplifica la trazabilidad y los
  ficheros de ticket (`receiptUrl` = `/uploads/<archivo>`; hay que copiar también `public/uploads`).
- Vigilar antes de migrar: repartos negativos (R-01), gastos cuya suma de repartos no coincide con el
  importe (CL-19), `splitStrategy` nulo en compartidos antiguos, gastos compartidos con categoría
  personal (R-15), `Tag` personales duplicadas, y contraseñas (hash bcrypt, reutilizable tal cual).
- `InviteCode`, `GroupInvite` y `guestTokenHash` no merece la pena migrarlos (credenciales efímeras).
- No he tenido acceso a la base de datos de producción: los volúmenes y la presencia real de estos
  casos son **[S]**. Un comentario de migración menciona «~146 gastos» y «0 presupuestos» en su día.
