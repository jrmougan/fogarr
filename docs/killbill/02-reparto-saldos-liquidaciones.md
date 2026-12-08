# killbill — Reparto, saldos y liquidaciones (comportamiento actual)

> Documento de ingeniería inversa. Describe lo que killbill hace **hoy**, leído del código y de los tests (no de su documentación). Sirve de base para reimplementar el módulo de Gastos de fogarr sin volver a abrir killbill.
>
> Convenciones de este documento:
> - **[V]** = verificado leyendo el código o un test de killbill.
> - **[S]** = suposición o inferencia razonable que no he podido confirmar ejecutando nada.
> - Las rutas de archivo son relativas a la raíz del repositorio de killbill.
> - Todos los importes son **céntimos enteros** salvo que se diga «euros».

## Índice

1. Resumen funcional
2. Entidades y campos implicados
3. Reglas de negocio (RN-xx)
4. Algoritmos en detalle
5. Endpoints
6. Interfaz y flujos de usuario
7. Casos límite cubiertos por los tests
8. Variables de entorno
9. Deuda técnica y rarezas detectadas
10. Recomendaciones para fogarr

---

## 1. Resumen funcional

killbill reparte gastos entre los miembros de un «espacio» (tabla `Couple`, que hoy puede tener hasta 20 miembros) y mantiene un **saldo neto por miembro**: lo que ha adelantado menos lo que le toca, corregido por las liquidaciones confirmadas.

Las piezas son cinco:

| Pieza | Qué hace | Archivo principal |
|---|---|---|
| Reparto (splits) | Convierte un gasto en una fila `Split` por persona, según una de cuatro estrategias | `src/lib/splits.ts`, `src/components/expense/split-editor.tsx` |
| Saldos | Calcula el neto de cada miembro | `src/lib/ledger-read.ts` (fuente actual), `src/lib/finance.ts` (fórmula original, hoy solo auditoría) |
| Libro mayor (ledger) | Asiento de suma cero por cada gasto compartido y por cada liquidación confirmada | `src/lib/ledger.ts` |
| Emparejamiento de deudas | A partir de los saldos, calcula «a quién debo y cuánto» | `resolveMyDebts` en `src/lib/finance.ts` |
| Liquidaciones | Pago declarado por el deudor que el acreedor confirma o rechaza | `src/app/api/settle/**` |

Dos ideas que condicionan todo lo demás:

- **Modelo de saldo corrido («running balance»)**. Una liquidación no salda gastos concretos: es un pago a cuenta que reduce la deuda neta. El vínculo `Expense.settlementId` existe en el esquema pero ya no se escribe [V].
- **Un gasto es personal o compartido.** El personal es un apunte privado del usuario: sin reparto, sin asiento, invisible para los demás. Puede «promocionarse» a compartido, y esa conversión no tiene vuelta atrás [V].

---

## 2. Entidades y campos implicados

Fuente: `prisma/schema.prisma` [V].

### `Expense`

| Campo | Tipo | Notas |
|---|---|---|
| `id` | cuid | |
| `description` | string | Obligatorio, no vacío |
| `amount` | int | Céntimos. `CHECK (amount > 0)` en base de datos |
| `date` | datetime | `@default(now())`. **La API no permite fijarla**: siempre es el instante de creación. Solo la importación CSV escribe una fecha distinta |
| `categoryId` | string? | FK a `Category` |
| `receiptUrl` | string? | Imagen del ticket |
| `visibility` | `PERSONAL` \| `SHARED` | Por defecto `SHARED` |
| `splitStrategy` | `EQUAL` \| `CUSTOM` \| `EXCLUSIVE` \| `ITEMIZED` \| null | Null en gastos personales y en filas antiguas |
| `notes` | string? | |
| `paidById` | string | Quién adelantó el dinero. `onDelete: Restrict` |
| `createdById` | string? | Quién lo registró |
| `ownerId` | string | Dueño del apunte. En un personal es el único que lo ve |
| `coupleId` | string? | Espacio. Null en personales |
| `settlementId` | string? | **Heredado, sin uso**: solo lo escribe el seed de tests |
| `seriesId` | string? | Serie recurrente (fuera del alcance de este documento) |
| `importFingerprint` | string? único | Deduplicación de la importación CSV |
| `currency`, `minorUnit` | `"EUR"`, `2` | Nunca los escribe la aplicación |

### `Split`

| Campo | Tipo | Notas |
|---|---|---|
| `expenseId`, `userId` | | `@@unique([expenseId, userId])`: una fila por persona y gasto |
| `amount` | int | Céntimos. **Sin CHECK**: puede valer 0 (legítimo) y, por un defecto conocido, negativo (ver RN-14) |

### `ReceiptLineItem` (líneas del ticket)

`description`, `quantity` (float), `unitPrice` (céntimos), `lineTotal` (céntimos, admite negativos por promociones), `position`, `assignedToId` (null = línea común; un userId = se carga entera a esa persona).

### `Settlement`

| Campo | Tipo | Notas |
|---|---|---|
| `fromUserId` | string | El deudor: quien paga y quien crea el registro |
| `toUserId` | string | El acreedor: quien confirma |
| `coupleId` | string | Espacio (obligatorio) |
| `amount` | int | Céntimos. `CHECK (amount >= 0)`: el 0 está permitido a propósito |
| `status` | `PENDING` \| `CONFIRMED` \| `REJECTED` | Por defecto `PENDING` |
| `method` | `CASH` \| `BIZUM` \| `TRANSFER` | Por defecto `CASH` |
| `date` | datetime | Instante de creación; no se actualiza al confirmar |

### Libro mayor

- `Account`: una por par (`groupId`, `userId`), creada bajo demanda.
- `LedgerTransaction`: `kind` (`EXPENSE` \| `SETTLEMENT`), `dedupeKey` único, `amount` (importe bruto, informativo), `postedAt`, `expenseId?`, `settlementId?`. Se borra en cascada con su gasto o liquidación.
- `LedgerEntry`: `transactionId`, `accountId`, `amount` con signo (positivo = al miembro le deben; negativo = debe). `@@unique([transactionId, accountId])`.

### Contexto que usa esta área

- `Membership` (`role`: `OWNER`/`ADMIN`/`MEMBER`/`GUEST`; `status`: `ACTIVE`/`LEFT`/`REMOVED`; `joinedAt`).
- `Couple.status`: `ACTIVE` → `SETTLING` → `ARCHIVED`. `Couple.type`: `INDIVIDUAL`/`COUPLE`/`GROUP`/`EPHEMERAL`.

---

## 3. Reglas de negocio

### Dinero y redondeo

- **RN-01** Todo importe se guarda y se opera en céntimos enteros. La conversión de entrada es `toCents(euros) = Math.round(euros * 100)`; la de salida, `cents / 100`. [V] `src/lib/currency.ts`
- **RN-02** La moneda es siempre EUR y el formato `es-ES` (`Intl.NumberFormat`). Los campos `currency`/`minorUnit` existen pero no se usan. [V] `src/lib/currency.ts`, `prisma/schema.prisma`
- **RN-03** La entrada de importes acepta coma o punto decimal: se eliminan los caracteres que no sean dígitos, coma o punto, se cambia la **primera** coma por punto y se aplica `parseFloat`. Una entrada vacía o inválida da 0, nunca `NaN`. [V] `parseAmountInput` en `src/lib/currency.ts`
- **RN-04** Regla universal del céntimo sobrante: al dividir a partes iguales, `base = floor(total / n)` y los `total − base·n` céntimos sobrantes se dan de uno en uno a los **primeros miembros** según el orden canónico. [V] `src/lib/splits.ts`, `src/lib/finance.ts`, `src/lib/ledger.ts`, `split-editor.tsx`
- **RN-05** El orden canónico de miembros es: membresías `ACTIVE` ordenadas por `joinedAt` ascendente y, a igualdad, por `userId` ascendente. Es determinante para RN-04 y no debe cambiar. [V] `getGroupMembers` en `src/lib/membership.ts`

### Estrategias de reparto

- **RN-06** Un gasto compartido guarda la estrategia con la que se generaron sus filas `Split`. Los gastos personales no tienen ni estrategia ni filas. [V] `src/app/api/expenses/route.ts`
- **RN-07** Al crear, la estrategia se decide por precedencia estricta: (1) personal; (2) `customSplits` no vacío → `CUSTOM`; (3) `beneficiaryId` → `EXCLUSIVE`; (4) en otro caso `ITEMIZED` si alguna línea del ticket tiene `assignedTo`, y si no `EQUAL`. [V] `src/app/api/expenses/route.ts`
- **RN-08** `EQUAL`: se reparte entre **todos** los miembros activos del espacio con RN-04. No hay forma de repartir a partes iguales entre un subconjunto, salvo enviando un `CUSTOM` con ceros. [V] `calculateSplitAmounts`
- **RN-09** `CUSTOM`: el cliente envía importes en céntimos por persona. Se exige que ninguno sea negativo, que todos los `userId` sean miembros activos y que la suma sea **exactamente** el total. Se admiten importes 0 y no es obligatorio incluir a todos los miembros. [V] `src/app/api/expenses/route.ts`, `src/app/api/expenses/[id]/route.ts`
- **RN-10** `EXCLUSIVE` («favor para alguien»): una única fila `Split` por el total a nombre del beneficiario, que debe ser miembro activo. El pagador no tiene fila. [V] `src/app/api/expenses/route.ts`
- **RN-11** `ITEMIZED`: las líneas sin asignar forman la «parte común», que se reparte entre todos con RN-04; cada línea asignada se suma entera a su persona. Si la suma resultante no coincide con el total del gasto, **la diferencia completa se aplica al primer miembro**. [V] `calculateSplitAmounts` y `calculateSplitAmountsFromLines` en `src/lib/splits.ts`
- **RN-12** Con menos de dos miembros, o sin líneas asignadas, `ITEMIZED` degenera en reparto a partes iguales. [V] `src/lib/splits.ts`, test «<2 members yields the degenerate EQUAL branch»
- **RN-13** Existen dos implementaciones gemelas del reparto por líneas: una sobre el JSON de la petición (euros con decimales) y otra sobre las filas persistidas (céntimos). Deben dar el mismo resultado; lo garantiza `src/lib/splits-lines.test.ts`. [V]
- **RN-14** El ajuste de RN-11 puede dejar **negativa** la parte del primer miembro cuando el total introducido es muy inferior a la suma de las líneas. Es un defecto conocido y fijado por un test; por eso `Split.amount` no tiene `CHECK`. [V] `src/lib/splits.check-constraints.test.ts`, migración `phase4_check_constraints`
- **RN-15** Porcentajes: solo existen en la interfaz. Se convierten a céntimos con `floor(total · p / 100)` y los céntimos sobrantes se dan de uno en uno empezando por el porcentaje **más alto**. Los porcentajes son enteros y deben sumar exactamente 100. Se envían como `CUSTOM`. [V] `percentShares` en `split-editor.tsx`

### Edición de gastos

- **RN-16** Las partes se recalculan solo si el gasto es compartido y la petición trae alguno de `amount`, `receiptItems`, `customSplits` o `splitWithPartner`. Cambiar únicamente el pagador no toca las partes. [V] `src/app/api/expenses/[id]/route.ts`
- **RN-17** Al recalcular: `customSplits` no vacío → `CUSTOM`; si no, `receiptItems` presente → `ITEMIZED` o `EQUAL` según haya asignaciones; si no, se reaplica la **estrategia persistida** (null se trata como `EQUAL`). [V] ídem
- **RN-18** Reaplicar la estrategia persistida con un importe nuevo:
  - `EQUAL`: se reparte de nuevo entre los miembros activos **actuales**.
  - `EXCLUSIVE`: el beneficiario se conserva y recibe el nuevo total. Si ya no es miembro, pasa a `EQUAL`.
  - `ITEMIZED`: se recalcula con las líneas persistidas.
  - `CUSTOM`: se reescala proporcionalmente (RN-19).
  [V] ídem y `route.test.ts` «N-way split rewrite»
- **RN-19** Reescalado proporcional: `floor(parte · nuevoTotal / totalAntiguo)` por persona, y la diferencia al primero. Si el total antiguo es ≤ 0, se reparte a partes iguales. Lista vacía → lista vacía. [V] `rescaleSplits` en `src/lib/splits.ts`
- **RN-20** `splitWithPartner` es un interruptor retirado: se acepta para no romper clientes antiguos, pero solo sirve para forzar el recálculo. [V] comentario y código en `src/app/api/expenses/[id]/route.ts`
- **RN-21** El pagador puede cambiarse a cualquier miembro activo. Al editar, un pagador inválido devuelve 400; **al crear, se ignora en silencio** y se usa el usuario que crea. [V] ambos `route.ts`

### Saldos

- **RN-22** Saldo de un miembro = Σ pagado − Σ sus partes + Σ liquidaciones confirmadas que ha pagado − Σ liquidaciones confirmadas que ha recibido. Positivo = le deben; negativo = debe. [V] `calculateBalances` en `src/lib/finance.ts`
- **RN-23** Solo cuentan los gastos `SHARED` del espacio y las liquidaciones `CONFIRMED`. Las pendientes y rechazadas no mueven el saldo. [V] `scripts/reconcile-ledger.ts`, `src/app/api/settle/[id]/status/route.ts`
- **RN-24** La fuente de verdad de los saldos que se muestran es el libro mayor: Σ `LedgerEntry.amount` de la cuenta de cada miembro activo, con 0 si no tiene cuenta. [V] `getGroupBalances` en `src/lib/ledger-read.ts`
- **RN-25** El resultado se limita a los miembros **activos**. Quien se ha ido conserva su cuenta y sus asientos, pero desaparece del mapa de saldos, por lo que la suma visible puede dejar de ser cero. [V] `src/lib/ledger-read.ts`, `scripts/reconcile-ledger.ts`
- **RN-26** Un gasto sin filas `Split` (dato antiguo) se reparte a partes iguales entre los miembros activos **actuales**, de modo que su efecto cambia si cambia la composición del espacio. [V] `calculateBalances`, `computeExpenseEntries`

### Libro mayor

- **RN-27** Cada gasto compartido genera un asiento con clave `expense:<id>`. La entrada de cada persona es `pagado − parte`, y las entradas a cero se omiten. [V] `computeExpenseEntries` en `src/lib/ledger.ts`
- **RN-28** Las personas del asiento son la unión de miembros activos, pagador y titulares de partes; así un pagador que ya se fue sigue teniendo entrada y el asiento suma cero. [V] ídem, test «keeps a departed payer/split-holder»
- **RN-29** Se rechaza con excepción cualquier asiento cuyas entradas no sumen cero. [V] `postTransaction` en `src/lib/ledger.ts`
- **RN-30** Publicar es idempotente: se hace `upsert` por `dedupeKey` y se borran y recrean las entradas. Editar un gasto vuelve a publicar su asiento. [V] ídem
- **RN-31** Una liquidación genera asiento solo al pasar a `CONFIRMED`, con clave `settlement:<id>:confirm`, entradas `+amount` para el deudor y `−amount` para el acreedor, y `postedAt` = fecha de creación de la liquidación. [V] `postSettlementLedger`
- **RN-32** No se publica asiento para liquidaciones de importe 0 ni para aquellas en las que deudor y acreedor coinciden. [V] ídem
- **RN-33** El asiento se escribe en la misma transacción de base de datos que el gasto o el cambio de estado. [V] rutas de gastos y de estado
- **RN-34** Al editar un gasto solo se vuelve a publicar si las partes suman el importe; en caso contrario el asiento queda como estaba. [V] `src/app/api/expenses/[id]/route.ts`

### Emparejamiento de deudas

- **RN-35** «A quién debo» se calcula con un algoritmo voraz: deudores ordenados de mayor a menor deuda, acreedores de mayor a menor crédito, y se van casando por el mínimo de ambos. Solo se devuelven los pagos del usuario que consulta. [V] `resolveMyDebts` en `src/lib/finance.ts`
- **RN-36** Banda muerta de un céntimo: los saldos de exactamente −1, 0 o +1 se consideran saldados y quedan fuera del emparejamiento. Una deuda de 2 céntimos sí se informa. [V] ídem, tests «1-cent imbalance» y «exactly 2 cents»
- **RN-37** No hay un plan global de transferencias: cada usuario ve únicamente sus propias deudas. [V] ídem, `src/app/api/spaces/[id]/balance/route.ts`

### Liquidaciones

- **RN-38** La crea siempre el deudor (`fromUserId` = usuario de la sesión) hacia otro miembro activo del espacio activo. No puede liquidarse con uno mismo. [V] `src/app/api/settle/route.ts`
- **RN-39** Nace en `PENDING`. Método por defecto `CASH`. [V] ídem y esquema
- **RN-40** El importe se envía en euros y puede ser **0**: es un «punto de control» para archivar la actividad visible cuando no hay deuda. Los negativos se rechazan. [V] ídem, migración `phase4_check_constraints`
- **RN-41** El importe no se compara con la deuda real: se puede pagar de más o de menos. [V] ausencia de comprobación en `src/app/api/settle/route.ts`
- **RN-42** Transiciones de estado: solo `PENDING → CONFIRMED` y `PENDING → REJECTED`. Ambos estados finales son terminales. [V] `src/app/api/settle/[id]/status/route.ts` y su test
- **RN-43** Solo el acreedor (`toUserId`) puede confirmar o rechazar. [V] ídem
- **RN-44** Solo el deudor puede editar importe y método, y únicamente mientras esté `PENDING`. Al editar, el importe debe ser > 0. [V] `src/app/api/settle/[id]/route.ts`
- **RN-45** No existe borrado ni cancelación de liquidaciones para el usuario. Solo desaparecen si se elimina un espacio vacío o en el reinicio de tests. [V] búsqueda de `settlement.delete*` en `src/`
- **RN-46** Los métodos son `CASH`, `BIZUM` y `TRANSFER`. La interfaz solo ofrece dos botones y `BIZUM` y `TRANSFER` comparten la etiqueta «Bizum / Transferencia». [V] `src/lib/settlement-labels.ts`, `src/app/settle/client.tsx`
- **RN-47** Confirmar y editar liquidaciones se permite aunque el espacio esté en `SETTLING` o `ARCHIVED`. [V] `allowArchived: true` en ambas rutas
- **RN-48** «Cerrar para liquidar»: un `OWNER` o `ADMIN` pasa el espacio de `ACTIVE` a `SETTLING` y se crean, en `PENDING` y método `CASH`, las liquidaciones que **el propio usuario que lo ejecuta** debe pagar. Es idempotente: no duplica una pendiente idéntica (mismo acreedor e importe). [V] `src/app/api/spaces/[id]/settle-up/route.ts`

### Personal frente a compartido

- **RN-49** Un gasto es personal si la petición trae `isPersonal: true` o `visibility: "PERSONAL"`. Entonces: `coupleId` null, pagador y dueño = creador, sin partes, sin estrategia, sin asiento. [V] `src/app/api/expenses/route.ts`
- **RN-50** Un gasto personal solo lo ve, edita y borra su dueño. Uno compartido, cualquier miembro activo del espacio, sea o no quien lo creó. [V] `src/app/api/expenses/[id]/route.ts`, `src/app/expense/[id]/page.tsx`
- **RN-51** Quien abandona el espacio pierde el acceso a los gastos compartidos, aunque figure como dueño. [V] test «403 for an EX-member who still owns a shared expense»
- **RN-52** Crear un gasto compartido exige que el espacio esté `ACTIVE`: en `SETTLING` o `ARCHIVED` devuelve 409 `SPACE_NOT_WRITABLE`. [V] `src/app/api/expenses/route.ts`, `src/lib/space-policy.ts`
- **RN-53** Promoción: solo el dueño de un gasto personal puede compartirlo, en el espacio activo o en el indicado por `targetGroupId`, que debe estar `ACTIVE` y del que debe ser miembro no invitado. [V] `src/app/api/expenses/[id]/share/route.ts`
- **RN-54** Al promocionar, el gasto pasa a `SHARED`, recibe `coupleId`, se reparte con las líneas persistidas (`ITEMIZED` si hay alguna asignada, `EQUAL` si no) y se publica su asiento. El pagador sigue siendo el dueño. [V] ídem
- **RN-55** La promoción es irreversible: no hay ninguna ruta que devuelva un gasto a personal. Repetirla devuelve 409. [V] ídem y búsqueda en `src/app/api`
- **RN-56** Borrar un gasto compartido elimina sus partes, sus líneas y su asiento por cascada; el saldo se corrige solo. [V] esquema y `src/app/api/expenses/[id]/route.ts`

---

## 4. Algoritmos en detalle

Pseudocódigo fiel al código. Todo en céntimos.

### 4.1 Reparto a partes iguales

```
equalSplit(total, miembros):            # miembros en orden canónico (RN-05)
  n    = len(miembros)
  base = floor(total / n)
  resto = total - base * n
  para i, m en miembros: parte[m] = base + (1 si i < resto, si no 0)
```

Ejemplos de los tests: 100 entre 3 → 34/33/33. 2067 entre 2 → 1034/1033. 1 entre 2 → 1/0.

### 4.2 Reparto por líneas del ticket (`ITEMIZED`)

```
itemizedSplit(total, lineas, miembros):
  si no hay ninguna línea asignada, o len(miembros) < 2: devolver equalSplit(total, miembros)
  comun = Σ lineTotal de líneas sin asignar
  exclusivo[u] = Σ lineTotal de líneas asignadas a u
  partes = equalSplit(comun, miembros) + exclusivo[u] para cada u
  diff = total - Σ partes
  si diff != 0: partes[primer miembro] += diff
```

En la variante sobre JSON, cada línea se convierte con `toCents(total_en_euros)` antes de sumar.

### 4.3 Reescalado proporcional (`CUSTOM` con importe nuevo)

```
rescale(partes, nuevoTotal):
  si partes vacío: devolver []
  antiguo = Σ partes
  si antiguo <= 0: devolver equalSplit(nuevoTotal, titulares de partes)
  nuevas[u] = floor(partes[u] * nuevoTotal / antiguo)
  nuevas[primero] += nuevoTotal - Σ nuevas
```

Ejemplo: 1000/1000/1000 a 1000 → 334/333/333.

### 4.4 Saldos (fórmula original, `calculateBalances`)

```
para cada miembro activo u (índice i en orden canónico):
  pagado = Σ amount de los gastos cuyo paidById == u
  parte  = Σ por gasto:
             si el gasto tiene splits: el split de u (0 si no tiene)
             si no: equalSplit(amount, miembros)[u]
  saldo[u] = pagado - parte
para cada liquidación (ya filtradas a CONFIRMED por quien llama):
  saldo[from] += amount    # solo si from está en el mapa
  saldo[to]   -= amount    # solo si to está en el mapa
```

El cuarto parámetro (`_currentUserId`) no se usa. La función **no** filtra por estado: es responsabilidad de quien la llama.

### 4.5 Entradas del asiento de un gasto

```
entradas(gasto, miembros):
  parte = splits del gasto, o equalSplit(amount, miembros) si no tiene
  personas = miembros ∪ {pagador} ∪ titulares de splits
  para u en personas:
    delta = (amount si u == pagador, si no 0) - parte[u]
    si delta != 0: emitir (u, delta)
```

Ejemplo: paga u1 1000, partes 400/600 → u1 +600, u2 −600.

### 4.6 Emparejamiento voraz (`resolveMyDebts`)

```
deudores   = saldos < -1, ordenados del más negativo al menos
acreedores = saldos > 1,  ordenados del mayor al menor
si saldo[yo] > -1: devolver {}
i = j = 0
mientras queden deudores y acreedores:
  x = min(|deudor_i|, acreedor_j)
  si deudor_i soy yo: debo[acreedor_j] += x
  deudor_i += x ; acreedor_j -= x
  si |deudor_i| < 1: i++
  si acreedor_j < 1: j++
```

Ejemplo del test (tres personas): saldos Bob +40, Carol +10, Alice −50 → Alice debe 40 a Bob y 10 a Carol.

El resultado depende del orden de inserción cuando hay empates de importe [S]: `Array.prototype.sort` es estable, así que a igualdad manda el orden de las claves del mapa de saldos, que es el orden canónico de miembros.

---

## 5. Endpoints

Autenticación común: cookie de sesión con JWT. Sin sesión, 401 `{ "error": "Unauthorized" }`. Los errores 500 devuelven `{ "error": "<mensaje genérico>" }`. Todos verificados en código [V].

Dos estilos de autorización conviven:

- **Por espacio activo**: el espacio se resuelve con la cookie `active_group` (si el usuario pertenece a él) o, en su defecto, con la membresía activa más antigua. No se comprueba rol ni estado del espacio salvo que se indique.
- **Por espacio del recurso** (`requireSpaceAccess`): se valida contra la fila `Membership` en base de datos. Errores: 400 sin id, 403 no miembro / invitado no permitido / rol insuficiente, 404 espacio inexistente, 409 `SPACE_NOT_WRITABLE` si el espacio no está `ACTIVE` y la ruta no lo permite.

### 5.1 `GET /api/expenses`

- **Query**: `scope` (`personal` \| cualquier otro valor = compartido), `limit` (1–200, por defecto 50), `cursor` (id de gasto) o `skip` (entero > 0).
- **Salida 200**: `{ expenses: [...], nextCursor }`. Cada gasto es la fila completa (importe en céntimos) más `paidBy: { name }` y `payer_name`. Orden: `date` descendente.
- Sin espacio y con alcance compartido: `{ expenses: [], nextCursor: null }`.

### 5.2 `POST /api/expenses`

**Entrada (JSON)**:

| Campo | Tipo | Notas |
|---|---|---|
| `description` | string | Obligatorio |
| `amount` | número | **Euros** |
| `category` | string | Clave de categoría válida en el contexto |
| `isPersonal` / `visibility` | bool / `"PERSONAL"` | Marca el gasto como personal |
| `paidById` | string | Opcional; por defecto, quien crea |
| `customSplits` | `[{ userId, amount }]` | `amount` en **céntimos** |
| `beneficiaryId` | string | Para `EXCLUSIVE` |
| `receiptData` | `[{ description, quantity, price, total, assignedTo }]` | `price` y `total` en **euros** |
| `receiptUrl`, `notes` | string | Opcionales |
| `isRecurring`, `recurringInterval` | bool, `weekly`\|`monthly`\|`yearly` | Opcionales |

**Salida 200**: `{ success: true, expenseId }`.

**Errores, en el orden en que se evalúan**:

| Código | Cuerpo | Cuándo |
|---|---|---|
| 401 | `Unauthorized` | Sin sesión o usuario inexistente |
| 400 | `No Couple` | Gasto compartido sin espacio |
| 409 | mensaje + `code: SPACE_NOT_WRITABLE` | Espacio en `SETTLING` o `ARCHIVED` |
| 400 | `Invalid description` | Vacía o no es texto |
| 400 | `Invalid amount` | No finito o ≤ 0 tras convertir |
| 400 | `Invalid category` | Vacía o desconocida en el contexto |
| 400 | `Split amounts must not be negative` | |
| 400 | `Split user is not a member of your couple` | |
| 400 | `Splits must sum to the total amount` | |
| 400 | `Beneficiary is not a member of your couple` | |
| 500 | `Error al crear el gasto` | Cualquier excepción |

### 5.3 `PATCH /api/expenses/[id]`

**Entrada (JSON, todo opcional)**: `description`, `amount` (euros; se le aplica `parseFloat`), `category`, `notes`, `receiptUrl` (texto para fijar, `null` para quitar), `paidById`, `customSplits` (céntimos), `receiptItems` (mismo formato que `receiptData`), `isRecurring`, `recurringInterval`, `splitWithPartner` (retirado).

**Salida 200**: `{ success: true, expense }` con la fila actualizada (céntimos).

**Errores**:

| Código | Cuerpo | Cuándo |
|---|---|---|
| 401 | `Unauthorized` | |
| 404 | `Gasto no encontrado` | |
| 403 | `No autorizado` | Personal y no dueño, o compartido y no miembro activo |
| 400 | `Payer is not a member of your group` | `paidById` presente e inválido (incluye cualquier valor en un gasto personal) |
| 400 | `Invalid description` | |
| 400 | `Invalid recurring interval` | |
| 400 | `Invalid amount` | |
| 400 | los tres errores de `customSplits` de 5.2 | La suma se compara con el importe nuevo |
| 400 | `Invalid category` | |
| 500 | `Error al actualizar` | |

### 5.4 `DELETE /api/expenses/[id]`

- **Salida 200**: `{ success: true }`.
- **Errores**: 401; 404 `Gasto no encontrado`; 403 `No autorizado`; 500 `Error al eliminar`.
- Si el gasto es la plantilla de una serie recurrente, la serie se desactiva (no se borra).

### 5.5 `POST /api/expenses/[id]/share`

- **Entrada**: cuerpo opcional `{ targetGroupId }`. Sin cuerpo, se usa el espacio activo.
- **Salida 200**: `{ success: true }`.
- **Errores, en orden**: 401; 400 `Necesitas un grupo para compartir un gasto`; los de `requireSpaceAccess` sobre el espacio destino (403, 404, 409); 404 `Gasto no encontrado`; 403 `No autorizado` (no es el dueño); 409 `El gasto ya es compartido`; 500 `Error al compartir el gasto`.
- Efecto extra: si el gasto es plantilla de una serie, la serie pasa a compartida y su próxima ejecución se mueve al futuro.

### 5.6 `GET /api/expenses/[id]/receipt-lines`

- **Salida 200**: `{ expenseId, items: [{ description, quantity, unitPriceCents, lineTotalCents, position, assignedToId }] }`, ordenado por `position`. Sin líneas, `items: []`.
- **Autorización**: personal → solo el dueño (403); compartido → miembro del espacio, invitados y espacios archivados incluidos.
- **Errores**: 401, 404, 403, 500 `Error al obtener el desglose del recibo`.

### 5.7 Otras rutas bajo `/api/expenses` (resumen)

Quedan fuera del núcleo de esta área; se citan para completar el mapa.

- `POST` / `DELETE /api/expenses/[id]/tags` con `{ tagId }`: añade o quita una etiqueta. 201 / 200; 400 `tagId is required`; 404 si la etiqueta no pertenece al mismo espacio o no estaba puesta.
- `POST /api/expenses/recurring`: materializa los gastos recurrentes vencidos del espacio activo. `{ created }`. Exige espacio `ACTIVE`.
- `POST /api/expenses/import` con `{ rows: [{ dateISO, amountCents, description, category? }], defaultCategory? }`: crea gastos **personales** desde un extracto bancario, máximo 2000 filas, todo o nada en validación y deduplicado por huella. `{ created, skipped }`.

### 5.8 `POST /api/settle`

- **Entrada**: `{ toUserId, amount, method? }`. `amount` en **euros**, ≥ 0.
- **Salida 200**: `{ success: true }`. **No devuelve el id** de la liquidación creada.
- **Errores, en orden**: 401; 400 `toUserId is required`; 400 `Cannot settle with yourself`; 400 `Invalid amount`; 400 `Invalid method`; 400 `No Couple`; 403 `toUserId is not a member of your couple`; 500 `Error al registrar el pago`.
- Usa el espacio activo. **No comprueba el estado del espacio.**

### 5.9 `PATCH /api/settle/[id]`

- **Entrada**: `{ amount?, method? }`. `amount` en euros, > 0.
- **Salida 200**: `{ success: true }`.
- **Errores, en orden**: 401; 404 `Not found`; los de `requireSpaceAccess` (permite archivado, no invitados); 403 `Only the creator can edit`; 409 `Only pending settlements can be edited`; 400 `Invalid method`; 400 `Invalid amount`; 500 `Update failed`.

### 5.10 `PATCH /api/settle/[id]/status`

- **Entrada**: `{ status }` con `CONFIRMED`, `REJECTED` o `PENDING` (este último pasa la validación de formato pero nunca la de transición).
- **Salida 200**: `{ success: true, settlement }`.
- **Errores, en orden**: 401; 400 `Invalid status`; 404 `Not found`; los de `requireSpaceAccess` (permite archivado, no invitados); 403 `Only the receiver can update status`; 400 `Invalid status transition from X to Y`; 500 `Update failed`.
- Al confirmar, publica el asiento en la misma transacción.

### 5.11 `GET /api/spaces/[id]/balance`

- **Autorización**: cualquier miembro activo, invitados incluidos, en cualquier estado del espacio.
- **Salida 200**:

```json
{
  "spaceId": "…",
  "type": "COUPLE",
  "status": "ACTIVE",
  "members": [{ "id": "…", "name": "…" }],
  "balances": { "<userId>": 1234 },
  "myDebts": { "<acreedorId>": 1234 }
}
```

- `balances` en céntimos con signo; `myDebts` en céntimos positivos, vacío si quien consulta no debe nada.

### 5.12 `POST /api/spaces/[id]/settle-up`

- **Autorización**: `OWNER` o `ADMIN`. Se puede volver a ejecutar con el espacio ya en `SETTLING`.
- **Salida 200**: `{ success: true, status: "SETTLING", suggested: [{ toUserId, amount }] }`, donde `suggested` contiene solo las liquidaciones **creadas en esta llamada**.
- **Errores**: los de `requireSpaceAccess`; 409 `SPACE_NOT_WRITABLE` si está archivado; 400 `INVALID_TRANSITION`.

### 5.13 Servidor MCP

Las herramientas `create_settlement` y `confirm_settlement` (`src/mcp/tools/finance.ts`) llaman a 5.8 y 5.10 con el JWT del usuario; no añaden reglas. `create_expense` y `update_expense` reciben `customSplits` en euros y los convierten a céntimos antes de llamar a la API [V].

---

## 6. Interfaz y flujos de usuario

### 6.1 Crear un gasto (`/expenses/new`)

1. **Paso «importe»**: teclado numérico propio. Máximo dos decimales y nueve dígitos enteros; válido si 0 < importe ≤ 999 999,99. Desde aquí se puede abrir la cámara para escanear el ticket.
2. **Paso «detalles»**: concepto, categoría, tipo (compartido o personal; `?type=personal` preselecciona personal), «¿Quién pagó?» (cualquier miembro, por defecto yo) y el editor de reparto.
3. **Editor de reparto** (`SplitEditor`), cuatro modos:
   - «A partes iguales» (en un espacio de tipo pareja se rotula «Mitad y mitad»): no envía nada; reparte el servidor.
   - «Importes»: un campo en euros por miembro, con el mensaje «Faltan X» o «Te pasas X» hasta que cuadra.
   - «Porcentajes»: enteros de 0 a 100 por miembro; deben sumar 100.
   - «Favor para alguien»: se elige un beneficiario.
   Al cambiar de modo, los campos se rellenan de nuevo con un reparto equitativo.
4. **Líneas del ticket**: si hay líneas, el importe total pasa a ser su suma. Solo en espacios de **exactamente dos miembros** aparece el selector por línea «½ / Yo / la otra persona».
5. **Envío**: sube la imagen si la hay, hace `POST /api/expenses` y después aplica las etiquetas una a una. Redirige al panel.

Qué estrategia acaba guardada según lo que haga el usuario [V]:

| Situación en la interfaz | Lo que se envía | Estrategia guardada |
|---|---|---|
| Personal | `visibility: "PERSONAL"` | null |
| Dos miembros y hay líneas de ticket (asignadas o no) | `customSplits` con dos filas calculadas en el cliente | `CUSTOM` |
| Modo «A partes iguales» | nada | `EQUAL` |
| Modo «Favor para alguien» | `beneficiaryId` | `EXCLUSIVE` |
| Modos «Importes» o «Porcentajes» | `customSplits` | `CUSTOM` |

Consecuencia: **la interfaz web nunca produce `ITEMIZED` al crear**. Esa estrategia solo se alcanza por la API directa, por MCP o al promocionar un gasto personal con líneas asignadas.

### 6.2 Ver un gasto (`/expense/[id]`)

Muestra importe, pagador, «Añadido por» si difiere del pagador, reparto por persona, etiquetas, desglose del ticket con un resumen «Común / Solo X» y la imagen. Botones de editar, compartir (solo en personales de un usuario con espacio) y eliminar, ocultos si el espacio está en `SETTLING` o `ARCHIVED`.

### 6.3 Editar un gasto (`/expense/[id]/edit`)

- Redirige fuera si el usuario no puede editar o si el espacio no está `ACTIVE`.
- El editor se inicializa según la estrategia guardada: `EXCLUSIVE` → modo favor; `CUSTOM` → modo importes con los valores guardados; `EQUAL`, `ITEMIZED` o null → modo iguales.
- Al guardar, **siempre** envía `customSplits` con una fila por miembro, de modo que cualquier edición desde la web deja el gasto en `CUSTOM` (ver rareza R-04).

### 6.4 Compartir un gasto personal

Botón «Compartir» → diálogo «¿Compartir con el grupo?» → `POST /api/expenses/[id]/share` sin cuerpo (espacio activo) → se refresca la página.

### 6.5 Panel (`/dashboard`)

- Tres «lentes» mediante `?scope=`: todo, común o personal. Sin espacio, solo personal.
- Tarjeta «Tu balance»: saldo propio con signo y color. En espacios de tipo pareja, un balancín con el texto «Te deben X», «Debes X» o «En equilibrio»; en el resto, lista de saldo neto por miembro.
- Bloque «Confirmar Pagos»: liquidaciones pendientes dirigidas a mí, con botones de confirmar y rechazar.
- Botón «Liquidar deuda» → `/settle`.
- «Resumen del mes»: total del mes, categoría principal y variación respecto al mes anterior, solo con gastos compartidos.
- «Recientes»: los 10 últimos elementos entre gastos compartidos posteriores a la **última liquidación confirmada del espacio**, liquidaciones pendientes y gastos personales.
- Al cargar, materializa los gastos recurrentes vencidos.

### 6.6 Liquidar (`/settle`)

Con deuda:

1. Lista «¿A quién quieres pagar?» con cada acreedor y el importe que resulta del emparejamiento.
2. Debajo, a modo de contexto, la «actividad reciente sin pagar» de ese acreedor: gastos que él pagó, posteriores a la última liquidación confirmada **entre nosotros dos**, con mi parte.
3. Paso de pago: importe (por defecto, la deuda completa) y método (Bizum por defecto, o efectivo).
4. `POST /api/settle` y vuelta al panel. La liquidación queda pendiente.

Sin deuda: pantalla «Todo en orden». Si queda actividad visible, el botón «Archivar historial» crea una liquidación de 0 € hacia cada pagador con actividad, para mover el punto de corte (no se ofrece a invitados).

### 6.7 Confirmación

El acreedor ve «X te ha pagado» en el panel o en `/settle/history` y pulsa confirmar o rechazar. Solo al confirmar cambia el saldo.

### 6.8 Detalle, edición e historial

- `/settle/[id]`: importe, estado, de/para, fecha, método y «Gastos cubiertos» (vacío en la práctica: muestra el texto «Esta liquidación se hizo de forma global…»). El botón «Editar» aparece al deudor.
- `/settle/[id]/edit`: importe y método.
- `/settle/history`: todas las liquidaciones del espacio activo, por fecha descendente.
- `/expenses/list`: gastos compartidos y liquidaciones mezclados por fecha, con filtros por categoría.

---

## 7. Casos límite cubiertos por los tests

| Caso | Resultado esperado | Test |
|---|---|---|
| 100 céntimos entre 3 | 34/33/33; la suma se conserva | `finance.test.ts`, `splits.test.ts` |
| Importe impar entre 2 | El céntimo sobrante va al primero | ídem |
| 1 céntimo entre 2 | Partes 1 y 0: el cero es legítimo | `splits.check-constraints.test.ts` |
| Descuadre de exactamente 1 céntimo | Se considera saldado | `finance.test.ts` |
| Deuda de exactamente 2 céntimos | Se informa | ídem |
| Deuda repartida entre varios acreedores | 40 y 10 sobre una deuda de 50 | ídem |
| Varios deudores | Solo se informa lo que debe quien consulta | ídem |
| Quien consulta es acreedor o está saldado | Mapa vacío | ídem |
| Gastos personales | No afectan al saldo si se filtran antes | ídem |
| Sin liquidaciones | La «última fecha» es el 1-1-1970 | ídem |
| Ticket cuya suma no coincide con el total (10,01 frente a 10,00) | La suma de partes iguala el total | `splits.test.ts` |
| Todas las líneas para una persona | Esa persona carga con todo | ídem |
| Líneas exclusivas para ambos | Común a medias más lo propio | ídem |
| Total muy inferior a las líneas | La parte del primero queda negativa (−9900) | `splits.check-constraints.test.ts` |
| Línea de importe negativo (promoción) | Coherente entre ambas implementaciones | `splits-lines.test.ts` |
| Reescalado con total antiguo 0 | Reparto equitativo | `splits.test.ts` |
| Reescalado de 4 miembros | Se conservan los 4 | ídem |
| Pagador que ya no es miembro | Mantiene su entrada; el asiento suma cero | `ledger.test.ts` |
| Entradas con valor cero | Se omiten | ídem |
| Libro mayor frente a fórmula | Idénticos para un conjunto mixto | ídem |
| Porcentajes que no suman 100 | Inválido | `split-editor.test.ts` |
| Favor sin beneficiario | Inválido | ídem |
| Importes que no cuadran | Inválido, con motivo | ídem |
| Editar importe con 3 miembros, estrategia `EQUAL` | Se reparte entre los 3 | `expenses/[id]/route.test.ts` |
| Editar importe con `EXCLUSIVE` | Mismo beneficiario | ídem |
| Editar importe con `CUSTOM` sin partes nuevas | Reescalado proporcional | ídem |
| `customSplits` con un no miembro | 400 | ídem |
| Cambio de pagador | Se vuelve a publicar el asiento con el nuevo pagador | ídem |
| Ex miembro que «posee» un gasto compartido | 403 al borrar | ídem |
| Borrar plantilla recurrente frente a instancia | Solo la plantilla desactiva la serie | ídem |
| Compartir: sin espacio, no dueño, ya compartido | 400, 403, 409 | `share/route.test.ts` |
| Confirmar por quien no es el acreedor | 403 | `settle/[id]/status/route.test.ts` |
| Reactuar sobre una liquidación confirmada | 400 | ídem |
| `PENDING → PENDING` | 400 | ídem |
| Liquidación de otro espacio | 403 | ídem |

Pruebas de extremo a extremo (Playwright, `e2e/`): creación de gasto con importe 0 o concepto vacío bloqueada en la interfaz; saldo positivo y negativo en el panel; liquidación creada por B que aparece pendiente y que A confirma; privacidad y promoción de gastos personales.

**Sin cobertura de test** [V, por ausencia]: `POST /api/settle`, `PATCH /api/settle/[id]`, `GET /api/spaces/[id]/balance`, `POST /api/spaces/[id]/settle-up`, `POST /api/expenses` (creación), `getGroupBalances` y la lógica de fechas de corte de `/settle` y del panel.

---

## 8. Variables de entorno

Ningún archivo de esta área lee `process.env` directamente [V]. Dependencias indirectas:

| Variable | Efecto sobre esta área |
|---|---|
| `DATABASE_URL` (y `DATABASE_HOST`/`USER`/`PASSWORD`/`NAME`) | Conexión de Prisma |
| `JWT_SECRET` | Firma de la sesión que usan todas las rutas |
| `EPHEMERAL_SPACES_ENABLED` | Activa los invitados, que afectan a quién puede ver saldos y a qué botones se muestran |
| `TEST_ROUTES_ENABLED` | Habilita `/api/test/*` (seed y reinicio que crean y borran gastos y liquidaciones) |
| `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENROUTER_OCR_MODEL` | OCR del ticket, que alimenta `receiptData` |

No hay configuración de moneda, de idioma, de banda muerta ni de métodos de pago: todo está fijado en el código.

---

## 9. Deuda técnica y rarezas detectadas

Todas verificadas en código salvo donde se marca [S].

### Nombres heredados

- **R-01** El espacio se llama `Couple` en el esquema y `coupleId` en `Expense`, `Settlement`, `Tag` y `Budget`, pero `groupId` en `Membership`, `Account`, `LedgerTransaction` y `Category`. Los mensajes de error dicen `No Couple` y `your couple` aunque el espacio tenga 20 miembros. Los tipos internos se llaman `CoupleMMember` (con errata).
- **R-02** `Expense.settlementId` y la relación `Settlement.expenses` son restos del modelo anterior (liquidar gastos concretos). La página de detalle sigue teniendo código para listar «gastos cubiertos» que nunca se rellena.
- **R-03** `splitWithPartner` sigue aceptándose en la API. La página de edición todavía calcula `initialSplitMode` e `initialMyPercent` con una heurística de dos miembros.

### Reparto

- **R-04** Editar un gasto desde la web **degrada la estrategia a `CUSTOM`**: el cliente siempre envía `customSplits` con una fila por miembro. Un gasto `EQUAL` deja de recalcularse como tal y un `EXCLUSIVE` pasa a tener N filas con ceros.
- **R-05** La asignación de líneas del ticket a personas solo existe para espacios de exactamente dos miembros, y se resuelve en el cliente con euros decimales (`total / 2`, luego `Math.round(x * 100)`), una tercera implementación distinta de las dos del servidor.
- **R-06** En `ITEMIZED`, toda la diferencia entre líneas y total cae en el primer miembro, sin límite. Puede dejar partes negativas (RN-14) o cargarle impuestos, propinas o descuentos enteros.
- **R-07** Si una línea viene asignada a alguien que no es miembro, su importe no se asigna a nadie y acaba en el primer miembro por el ajuste. Además, al persistir la línea la asignación se anula, de modo que un recálculo posterior la trata como común y da otro resultado.
- **R-08** `hasExclusiveReceiptItems` tolera un objeto `{ items: [...] }`, pero `calculateSplitAmounts` llama a `.some` directamente sobre el valor: con esa forma lanzaría una excepción y la API respondería 500 [S, deducido del código; no ejecutado].
- **R-09** `customSplits` no valida que los importes sean enteros ni que no haya `userId` repetidos. Un decimal o un duplicado superarían la validación y fallarían en base de datos con 500 [S].
- **R-10** Al crear, un `paidById` inválido se sustituye en silencio por el creador; al editar, devuelve 400.
- **R-11** En la edición, `amount: 0` se ignora en silencio: la condición `amount ? … : expense.amount` conserva el importe anterior y la validación posterior no salta.
- **R-12** No hay límite superior de importe en el servidor (la interfaz limita a 999 999,99).
- **R-13** La fecha del gasto no es editable ni se puede fijar al crear: un gasto de ayer registrado hoy queda con fecha de hoy.

### Saldos y libro mayor

- **R-14** La banda muerta de «menos de un céntimo» no tiene sentido con enteros. En la práctica trata ±1 céntimo como saldado en el emparejamiento, mientras que el panel solo trata como cero el 0 exacto: un usuario puede ver «Debes 0,01 €» en el panel y «No tienes deudas pendientes» en `/settle`.
- **R-15** Hay dos motores de saldo: `calculateBalances` (ya solo usado por el script de conciliación y los tests) y el libro mayor. Su igualdad se comprueba con un script manual (`scripts/reconcile-ledger.ts`), no en ejecución.
- **R-16** Los saldos visibles excluyen a quienes han salido del espacio. Si alguien se va con deuda, la suma de saldos mostrados deja de ser cero y no hay forma de saldarla desde la interfaz.
- **R-17** `calculateBalances` recibe un cuarto parámetro que no usa y no filtra las liquidaciones por estado.
- **R-18** `postedAt` del asiento de una liquidación es la fecha de creación, no la de confirmación.
- **R-19** La confirmación lee el estado y luego actualiza sin condición en la consulta: dos confirmaciones simultáneas pasarían ambas la validación. El asiento es idempotente, así que el saldo no se duplica, pero no hay bloqueo optimista [S sobre la concurrencia real].

### Liquidaciones

- **R-20** `POST /api/settle` no comprueba el estado del espacio ni el rol: permite crear liquidaciones en un espacio archivado, y no bloquea a invitados, a diferencia de las rutas de edición y confirmación.
- **R-21** `POST /api/settle` usa el espacio de la cookie `active_group`, no uno explícito. Con varios espacios, la liquidación va al que esté activo en ese momento. Lo mismo ocurre al crear gastos.
- **R-22** La respuesta de creación no devuelve el id, lo que impide a un cliente (por ejemplo MCP) encadenar la confirmación.
- **R-23** Una liquidación pendiente no descuenta nada. El deudor sigue viendo la deuda completa y puede pagar dos veces; «cerrar para liquidar» solo evita duplicados de importe idéntico.
- **R-24** No se puede cancelar una liquidación pendiente ni deshacer una confirmada o rechazada. Un error solo se corrige con otra liquidación en sentido contrario.
- **R-25** El rechazo no guarda motivo ni avisa al deudor.
- **R-26** El «punto de control» de 0 € es un artificio: se crea como liquidación pendiente, de modo que el acreedor ve «X te ha pagado 0.00€» y tiene que confirmarla para que surta efecto. No genera asiento.
- **R-27** Hay dos criterios de corte distintos para «actividad reciente»: `/settle` usa la última liquidación confirmada **entre los dos**; el panel usa la última confirmada **de todo el espacio**. En grupos, liquidar con A oculta en el panel gastos pagados por B.
- **R-28** En la pantalla de liquidar, el envío no comprueba la respuesta: si la API falla, redirige al panel igualmente sin avisar.
- **R-29** `TRANSFER` existe en el enum, pero la interfaz nunca lo envía al crear y lo rotula igual que `BIZUM`.
- **R-30** «Cerrar para liquidar» solo crea las liquidaciones de quien pulsa el botón. Los demás deudores tienen que crear las suyas a mano.

### Autorización y permisos

- **R-31** `PATCH` y `DELETE /api/expenses/[id]` no comprueban el estado del espacio: el bloqueo de `SETTLING` y `ARCHIVED` solo existe en la interfaz y en la creación.
- **R-32** Cualquier miembro activo puede editar o borrar cualquier gasto compartido. El esquema dice que `createdById` existe para que un invitado solo toque los suyos, pero estas rutas no lo comprueban [V en estas rutas; no he revisado si la capa de sesión filtra antes a los invitados].
- **R-33** Conviven dos mecanismos de autorización (espacio activo por cookie frente a espacio del recurso), aplicados de forma desigual entre rutas.

### Promoción

- **R-34** Al compartir un gasto personal no se revisa su categoría ni sus etiquetas: pueden quedar apuntando a una categoría o etiqueta personal del dueño, que el resto del espacio no tiene en su conjunto [S sobre el efecto visible; la ausencia de revisión está verificada].
- **R-35** La promoción reparte siempre con `EQUAL` o `ITEMIZED`; no permite elegir reparto ni pagador en el momento de compartir.

### Datos de pago

- **R-36** El importe de una liquidación en el formulario usa `parseFloat` sobre un campo numérico, no el analizador con coma decimal del resto de la aplicación.

---

## 10. Recomendaciones para fogarr

### Conservar tal cual

1. **Céntimos enteros de extremo a extremo** y un único punto de conversión en el borde (RN-01).
2. **Regla del céntimo sobrante determinista**, con un orden de miembros estable y documentado (RN-04, RN-05). Es lo que hace reproducibles los saldos; debe conservarse idéntica para que los datos migrados den los mismos números.
3. **Estrategia de reparto persistida** junto al gasto, y recálculo a partir de ella al cambiar el importe (RN-06, RN-18, RN-19).
4. **Libro mayor de suma cero** con clave de idempotencia por evento, escrito en la misma transacción que el hecho que lo origina, y rechazo de asientos descuadrados (RN-27 a RN-33). Incluir a quien ya no es miembro para mantener la suma cero (RN-28).
5. **Flujo de liquidación en dos pasos**: el deudor declara, el acreedor confirma, y el saldo solo cambia al confirmar (RN-39, RN-42, RN-43).
6. **Modelo de saldo corrido**: liquidar contra la deuda neta, no contra gastos sueltos.
7. **Separación personal/compartido** con promoción explícita (RN-49 a RN-54).
8. **Autorización contra el espacio del recurso**, validando la membresía en base de datos (el patrón `requireSpaceAccess`).
9. **Los tests de límites** de la sección 7 como batería de regresión de partida: son pequeños, puros y fijan exactamente el comportamiento numérico.

### Generalizar a hogares de N personas

1. **Participantes por gasto.** Hoy `EQUAL` implica a todos los miembros activos. En una familia hace falta «a partes iguales entre estos tres». Propuesta: lista explícita de participantes, y además un modo por **pesos** (por ejemplo, adulto = 2, menor = 1) del que el porcentaje sea un caso particular.
2. **Asignación de líneas del ticket para N.** El requisito principal del usuario (repartir fotografiando el ticket) hoy solo funciona de verdad con dos personas y se calcula en el cliente. Cada línea debería poder asignarse a un subconjunto de miembros, calcularse en el servidor con una sola implementación en céntimos y guardarse como `ITEMIZED`.
3. **Reparto de la diferencia entre líneas y total** (impuestos, descuentos, redondeos) de forma proporcional entre los participantes, con un tope que impida partes negativas, en lugar de cargarlo todo al primero. Con eso ya se puede añadir `CHECK (amount >= 0)` a las partes.
4. **Plan global de transferencias.** Calcular para todo el hogar el conjunto mínimo de pagos «quién paga a quién», visible para todos, en lugar de solo las deudas de quien consulta. «Cerrar para liquidar» debería proponer las liquidaciones de todos.
5. **Miembros que salen con saldo distinto de cero.** Definir la política: impedir la salida hasta saldar, o mantenerlos visibles como «ex miembro» en los saldos.
6. **Espacio explícito en cada escritura** (`householdId` en la ruta o en el cuerpo) en lugar de depender de una cookie de espacio activo.
7. **Fecha del gasto editable** y separada de la fecha de registro.
8. **Permisos por rol** sobre gastos ajenos (quién puede editar o borrar lo que registró otro) como decisión de producto explícita.
9. **Métodos de pago configurables** o, como mínimo, una lista no ligada a España; el campo `currency` debe usarse o eliminarse. Para una aplicación de código abierto conviene que moneda e idioma sean configuración del hogar, aunque se mantenga una sola moneda por hogar.
10. **Liquidaciones pendientes visibles en el cálculo**: mostrar «deuda − pagos pendientes de confirmar» para evitar pagos dobles.
11. **Cancelación y anulación**: que el deudor pueda cancelar una pendiente y que una confirmada pueda anularse con un asiento inverso trazable.

### Descartar

1. **La banda muerta de un céntimo** (R-14). Con enteros y repartos que suman exacto no hace falta; cero es cero.
2. **Las liquidaciones de 0 € como «archivar historial»** (R-26). Si se quiere esa función, modelarla como una marca de «revisado hasta» por usuario, no como un pago ficticio.
3. **El doble motor de saldos** (R-15). Un único origen: el libro mayor, con una comprobación automática en tests en lugar de un script manual.
4. **Las tres implementaciones de reparto por líneas** (R-05, RN-13) y el doble formato euros/céntimos en la API. Una sola, en céntimos.
5. **Campos y parámetros heredados**: `Expense.settlementId`, `splitWithPartner`, `Couple.code`, el parámetro sin uso de `calculateBalances`, las heurísticas de dos miembros (R-02, R-03).
6. **El nombre `Couple`** y la mezcla `coupleId`/`groupId` (R-01). Un único término (`household`) en esquema, código y mensajes.
7. **La degradación a `CUSTOM` al editar** (R-04): el cliente debe enviar la estrategia, no solo importes.
8. **Los dos criterios de corte de «actividad reciente»** (R-27). Elegir uno, o sustituirlo por un filtro de fechas corriente.

### Notas para la migración de datos

- Los saldos se pueden **reconstruir** en fogarr a partir de gastos compartidos, sus partes y las liquidaciones confirmadas; no es imprescindible migrar las tablas del libro mayor. Tras migrar, conviene comparar el saldo recalculado de cada miembro con el que muestra killbill (el script `scripts/reconcile-ledger.ts` describe la comprobación exacta).
- Hay que conservar `Membership.joinedAt` y el orden canónico, porque de él dependen los céntimos sobrantes de cualquier gasto antiguo sin partes (RN-26). Lo más seguro es **materializar las partes de todos los gastos antes de migrar**, para que ningún saldo dependa de ese orden.
- Puede haber partes con valor 0 y, en teoría, negativas (RN-14): la migración debe detectarlas e informar, no fallar.
- Las liquidaciones de importe 0 son puntos de control, no pagos: decidir si se migran como marca o se descartan.
- `splitStrategy` puede ser null en filas antiguas y `CUSTOM` en gastos que el usuario concibió como «a medias» (R-04): no debe tomarse como intención fiable.

### Dudas abiertas para el usuario

1. ¿Se usa de verdad «Archivar historial» y la lista de «actividad reciente sin pagar», o basta con el saldo y un historial filtrable?
2. En un hogar con menores o personas sin ingresos, ¿hace falta reparto por pesos o basta con elegir participantes?
3. ¿Debe poder liquidarse en nombre de otro (por ejemplo, un administrador que registra el pago de un tercero), o siempre declara el deudor?
4. ¿Se quiere mantener el estado «liquidando» del espacio en un hogar permanente, o solo tenía sentido para espacios efímeros como viajes?
5. ¿Una sola moneda por hogar es suficiente?
