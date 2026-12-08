# killbill — Categorías, presupuestos, recurrentes, etiquetas, importación/exportación y analítica

> Ingeniería inversa del comportamiento **actual** de killbill (`/Users/jeromo/Dev/killbill`), contrastado con código y tests.
> Fecha del análisis: 2026-12-07. Todas las rutas de archivo son relativas a la raíz de killbill.
>
> **Leyenda de fiabilidad**
> - **[V]** verificado leyendo el código (y, cuando se indica, sus tests).
> - **[S]** suposición o inferencia no comprobada ejecutando la app.
>
> Nada de este documento se ha verificado ejecutando killbill: todo lo marcado [V] es lectura estática de código.

---

## 1. Resumen funcional

| Área | Qué hace hoy | Alcance |
|---|---|---|
| **Categorías** | Tabla `Category` con tres capas: 8 de sistema (globales), personalizadas de espacio y personalizadas personales. CRUD con emoji + icono lucide + color de paleta cerrada, reordenación, duplicado y borrado con reasignación obligatoria. | Espacio (solo OWNER/ADMIN) y personal |
| **Presupuestos** | Límite mensual por categoría. Solo se ve y edita **el mes en curso**. Muestra gastado / límite / % con semáforo. | Común (espacio activo) y personal |
| **Gastos recurrentes** | Un gasto «plantilla» genera copias semanales/mensuales/anuales. Materialización **perezosa** al cargar el dashboard (no hay cron). | Compartidos y personales |
| **Etiquetas** | Etiquetas de color, de grupo o personales. Solo crear, listar, borrar y asociar/desasociar a un gasto. No se usan en filtros, analítica ni exportación. | Grupo y personal |
| **Importación CSV bancaria** | Parseo en cliente (papaparse), mapeo manual de columnas, vista previa, alta en lote como gastos **personales** con deduplicación por huella. | Solo personal |
| **Exportación CSV** | Descarga `gastos.csv` de los gastos compartidos del espacio activo, con la parte del usuario. | Solo espacio activo |
| **Analítica** | Página de solo lectura: gasto mensual (6 meses), desglose por categoría (mes actual), evolución del balance, top 5 gastos, top 15 productos de tickets. | Solo espacio activo |
| **Filtros de la lista** | Búsqueda por texto, chips de categoría y periodo; todo en cliente sobre la lista completa. | Solo espacio activo |
| **Cron de purga** | Endpoint protegido por secreto que borra espacios archivados antiguos. Sin planificador que lo invoque. | Instalación |

Convenciones transversales [V]:
- Los importes se guardan en **céntimos enteros**; `toCents(euros) = Math.round(euros * 100)` (`src/lib/currency.ts`).
- El «espacio activo» lo resuelve `getActiveGroup(userId)`: cookie `active_group` si el usuario es miembro ACTIVE de ese grupo; si no, su grupo primario (el más antiguo) (`src/lib/membership.ts`).
- Casi todo recurso tiene un par XOR `coupleId`/`groupId` (de espacio) frente a `ownerId` (personal). La exclusividad es **por convención**, no por restricción de base de datos.

---

## 2. Entidades y campos implicados

Fuente: `prisma/schema.prisma` [V].

### 2.1 `Category`

| Campo | Tipo | Notas |
|---|---|---|
| `id` | cuid | |
| `key` | string | Slug estable. En filas de sistema coincide con el antiguo enum. Nunca se edita. |
| `label` / `labelEn` | string NOT NULL | `labelEn` se copia de `label` si no se envía. |
| `emoji` | string | Exactamente 1 grafema. |
| `icon` | string | **Nombre** de componente lucide (p. ej. `ShoppingBag`). La API lo expone como `iconName`. |
| `color` / `bgColor` | string NOT NULL | Clases tailwind heredadas. Solo las filas de sistema las rellenan; en personalizadas se escribe `""`. No se usan para pintar. |
| `hex` | string | Color real de render (siempre inline). |
| `sortOrder` | int, default 0 | Sistema: 0..7 según orden del seed. Personalizadas: `max(del ámbito) + 1`. |
| `isSystem` | bool | Forzado a `false` en toda escritura por API. |
| `groupId` | FK `Couple`?, Cascade | Personalizada de espacio. |
| `ownerId` | FK `User`?, Cascade | Personalizada personal. |

Índices: `@@unique([groupId, key])`, `@@unique([ownerId, key])`. MySQL no aplica unicidad sobre NULL, así que la unicidad de las filas de sistema (`groupId=null, ownerId=null`) **no** está garantizada por la BD: el seed usa `findFirst` antes de crear.

Las 8 categorías de sistema (`src/lib/categories.ts`, `prisma/seed.ts`) [V]:

| sortOrder | key | label | emoji | icon | hex |
|---|---|---|---|---|---|
| 0 | `shopping` | Compras | 🛍️ | ShoppingBag | `#f472b6` |
| 1 | `food` | Comida | 🍕 | Coffee | `#fb923c` |
| 2 | `rent` | Alquiler | 🏠 | Home | `#60a5fa` |
| 3 | `utilities` | Recibos | 💡 | Lightbulb | `#facc15` |
| 4 | `transport` | Transporte | 🚗 | TramFront | `#4ade80` |
| 5 | `entertainment` | Ocio | 🎬 | Clapperboard | `#c084fc` |
| 6 | `health` | Salud | 💊 | Heart | `#f87171` |
| 7 | `other` | Otro | 📦 | Receipt | `#9ca3af` |

### 2.2 `Budget`

| Campo | Tipo | Notas |
|---|---|---|
| `amount` | int | Límite en céntimos. |
| `periodStart` | DateTime NOT NULL | Inicio del intervalo semiabierto `[periodStart, periodEnd)`. |
| `periodEnd` | DateTime? | |
| `periodType` | enum `MONTH\|WEEK\|YEAR\|CUSTOM`, default `MONTH` | La API solo crea `MONTH`. |
| `categoryId` | FK `Category` NOT NULL, **Restrict** | |
| `coupleId` | FK `Couple`?, Cascade | Presupuesto común. |
| `ownerId` | FK `User`?, Cascade | Presupuesto personal. |
| `currency` / `minorUnit` | `"EUR"` / `2` | Nunca se leen ni se escriben explícitamente. |

Únicos: `(categoryId, periodStart, coupleId)` y `(categoryId, periodStart, ownerId)`.

### 2.3 `RecurringSeries` y campos relacionados de `Expense`

`RecurringSeries`: `description`, `amount`, `categoryId?`, `visibility` (`PERSONAL|SHARED`), `splitStrategy?`, `notes?`, `interval` (`weekly|monthly|yearly`), `nextRunDate`, `isActive` (default true), `coupleId?`, `ownerId`, `paidById`, `currency`, `minorUnit`, `templateId?` (único, FK a `Expense`, SetNull). Índice `(isActive, nextRunDate)`.

En `Expense`: `seriesId?` (FK SetNull) enlaza plantilla e instancias con su serie; `templateForSeries` es la relación inversa de `templateId`. Un gasto es **plantilla** si y solo si `series.templateId === expense.id`.

### 2.4 `Tag` y `ExpenseTag`

`Tag`: `name`, `color` (default `#8b5cf6`), `coupleId?` (Cascade), `ownerId?` (Cascade). Único `(name, coupleId)`.
`ExpenseTag`: clave compuesta `(expenseId, tagId)`, ambas Cascade.

### 2.5 Campos de `Expense` usados por esta área

`categoryId?` (FK sin cascada), `importFingerprint?` (**único global**), `visibility`, `coupleId?`, `ownerId`, `paidById`, `date`, `notes?`.

---

## 3. Reglas de negocio

### 3.1 Categorías

- **RN-01** [V] El conjunto efectivo de un contexto es `sistema ∪ personalizadas del contexto`; una personalizada **sustituye** a la de sistema con la misma `key`. Orden: `(sortOrder, key)`. — `src/lib/category-read.ts` (`mergeCategories`), `src/lib/category-db.ts` (`getEffectiveCategories`), test `category-read.test.ts`.
- **RN-02** [V] La resolución `key → categoryId` es de tres capas y consulta **un solo discriminante**: si hay `groupId` busca `(groupId, key)`; si no, y hay `ownerId`, busca `(ownerId, key)`; por último la fila de sistema. Las personalizadas de espacio y las personales nunca se mezclan. — `src/lib/category-db.ts` (`resolveCategoryId`).
- **RN-03** [V] No hay listas blancas: una `key` desconocida en gastos, presupuestos o importación es **400**, nunca se convierte en `other`. — `src/app/api/expenses/route.ts`, `src/app/api/budget/route.ts`, `src/app/api/expenses/import/route.ts`.
- **RN-04** [V] Al **leer**, la clave efectiva de una fila es `categoryRef.key ?? category ?? "other"` (`categoryKeyOf`), y la etiqueta `categoryRef.label ?? categoryRef.key ?? category ?? "other"` (`categoryLabelOf`). El `"other"` es solo una red de seguridad de lectura. — `src/lib/category-read.ts`.
- **RN-05** [V] Validación de alta — `src/lib/category-crud.ts`:
  - `label`: obligatorio, se recorta, máximo 40 caracteres (`INVALID_LABEL`).
  - `key`: si no se envía, `slugifyKey(label)` (NFD sin acentos, minúsculas, no alfanuméricos → `-`, sin guiones en extremos, 40 caracteres). Debe cumplir `^[a-z0-9][a-z0-9_-]{0,39}$` (`INVALID_KEY`).
  - `key` no puede ser una de las 8 reservadas (`RESERVED_KEY`, 400).
  - `emoji`: string con exactamente 1 grafema (`Intl.Segmenter("es")`; un emoji ZWJ compuesto cuenta como 1) (`INVALID_EMOJI`).
  - `iconName`: debe estar en `ICON_REGISTRY` (`INVALID_ICON`).
  - `hex`: formato `#rrggbb` **y** pertenencia a la paleta cerrada de 20 colores; se guarda en minúsculas (`INVALID_COLOR`).
  - `key` duplicada en el ámbito → **409** `DUPLICATE_KEY`.
  - `isSystem=false` forzado; `color=""`, `bgColor=""`; `sortOrder = max(ámbito) + 1`.
- **RN-06** [V] Edición: solo campos visuales (`label`, `labelEn`, `emoji`, `iconName`, `hex`); la `key` es inmutable. Fila de sistema → 403 `SYSTEM_CATEGORY`; fila de otro ámbito → 403 `OUT_OF_SCOPE`; sin cambios → 400 `NOTHING_TO_UPDATE`. Un `labelEn` vacío se rellena con el `label` (nuevo o actual). — `category-crud.ts` (`updateCategoryForScope`).
- **RN-07** [V] Reordenación: el cuerpo `order` debe contener **exactamente** los ids de las personalizadas del ámbito; se reescribe `sortOrder = 1..n` en una transacción. Las de sistema no se reordenan. — `category-crud.ts` (`reorderCategoriesForScope`).
- **RN-08** [V] Borrado con reasignación obligatoria (`reassignTo`). El destino debe ser distinto, existir y ser visible en el contexto (fila de sistema o personalizada del mismo ámbito). En una transacción se reapuntan `Expense`, `RecurringSeries` y `Budget` y se borra la categoría. — `category-crud.ts` (`deleteCategoryForScope`).
- **RN-09** [V] Si algún presupuesto de la categoría borrada chocaría con uno del destino en el mismo `periodStart` y ámbito, se aborta con **409** `BUDGET_CONFLICT` antes de abrir la transacción; nunca se suman ni se sobrescriben importes. — ídem, test `category-crud.test.ts`.
- **RN-10** [V] Duplicado: copia `emoji`, `icon` y `hex` **sin revalidar**; `label` + ` (copia)`, `labelEn` + ` (copy)` (recortando la base para no pasar de 40); `key` = `<key>-copia`, luego `-copia-2`…`-copia-999`, y como último recurso `<key>-<timestamp base36>`. — `category-crud.ts` (`duplicateCategoryForScope`).
- **RN-11** [V] Permisos: categorías de espacio → lectura para cualquier miembro ACTIVE incluido invitado y espacios archivados; escritura solo `OWNER`/`ADMIN` y solo con el espacio `ACTIVE`. Categorías personales → solo sesión. — `src/app/api/spaces/[id]/categories/route.ts`, `src/app/api/me/categories/route.ts`.
- **RN-12** [V] Iconos: registro cerrado de 40 nombres lucide (`ShoppingBag, Coffee, Home, Lightbulb, TramFront, Clapperboard, Heart, Receipt, ShoppingCart, Gift, Package, Shirt, Utensils, Pizza, Wine, Zap, Wifi, Droplet, Flame, Wrench, Car, Bus, Plane, Fuel, Bike, Film, Music, Gamepad2, Tv, Ticket, HeartPulse, Pill, Stethoscope, Dumbbell, CreditCard, Coins, PiggyBank, Briefcase, GraduationCap, MoreHorizontal`). Nombre desconocido al pintar → `MoreHorizontal`. — `src/lib/category-icons.ts`.
- **RN-13** [V] Paleta cerrada (20): los 8 hex de sistema más `#8b5cf6, #06b6d4, #10b981, #ef4444, #ec4899, #3b82f6, #84cc16, #14b8a6, #f43f5e, #eab308, #a855f7, #0ea5e9`. Color neutro de reserva `#9ca3af`. Los fondos tintados se componen con `hexWithAlpha(hex, alpha)` → `#rrggbbaa`. — `src/lib/category-colors.ts`.

### 3.2 Presupuestos

- **RN-14** [V] Un presupuesto es un límite por **categoría + mes + ámbito**. El alta es un *upsert* por `(categoryId, periodStart, coupleId|ownerId)`: si existe, solo cambia `amount`. — `src/app/api/budget/route.ts` (POST).
- **RN-15** [V] `periodStart` = día 1 del mes a medianoche **en la zona horaria local del servidor**; `periodEnd` = día 1 del mes siguiente; `periodType = MONTH`. El mes viene de `month` (`"YYYY-MM"`) o, por defecto, del mes actual. — ídem.
- **RN-16** [V] `amount` llega en **euros**; debe ser numérico finito y, tras `toCents`, `> 0`. — ídem.
- **RN-17** [V] La lectura devuelve los presupuestos cuyo intervalo **solapa con el mes en curso** (`periodStart < finMes AND periodEnd > inicioMes`), ordenados por `categoryId`. — ídem (GET), `src/app/budget/page.tsx`.
- **RN-18** [V] Gastado = suma de `Expense.amount` del mes en curso, agrupada por clave efectiva de categoría: en común, gastos `SHARED` del espacio (**importe total del gasto, no la parte del usuario**); en personal, gastos `PERSONAL` del usuario. — ídem.
- **RN-19** [V] `percentage = round(gastado / límite * 100)` (0 si límite ≤ 0), sin tope superior. Semáforo en la UI: `> 100` rojo, `>= 80` ámbar (`#C9A227`), resto verde; la barra se recorta visualmente al 100 %. — `src/app/budget/client.tsx`.
- **RN-20** [V] El cruce presupuesto↔gasto se hace por **clave** de categoría, no por id. — `budget/route.ts`.

### 3.3 Gastos recurrentes

- **RN-21** [V] Crear un gasto con `isRecurring=true` y `recurringInterval ∈ {weekly, monthly, yearly}` crea en la misma transacción una `RecurringSeries` y el gasto plantilla, y apunta `series.templateId` al gasto. Intervalo inválido en el alta → **se ignora en silencio** (no se crea serie); en la edición → 400 `Invalid recurring interval`. — `src/app/api/expenses/route.ts`, `src/app/api/expenses/[id]/route.ts`.
- **RN-22** [V] `nextRunDate` inicial = **ahora** + intervalo (semanal: +7×24 h exactas; mensual: `setMonth(+1)`; anual: `setFullYear(+1)`). Se basa en el instante de creación, no en la fecha del gasto. — ídem.
- **RN-23** [V] Materialización (`materializeDueRecurring`): busca series `isActive` con `nextRunDate <= ahora` del ámbito (`coupleId` + `SHARED`, u `ownerId` + `PERSONAL`). Por cada una, mientras la ocurrencia esté vencida y no se superen **60 iteraciones**, crea una instancia y avanza `nextRunDate` con `addInterval`. — `src/lib/recurring.ts`.
- **RN-24** [V] Cada ocurrencia se «reclama» con `updateMany where { id, nextRunDate: <valor leído> }` dentro de la transacción; si `count === 0` otro proceso ganó y se abandona esa serie. Evita duplicados por concurrencia. — ídem.
- **RN-25** [V] La instancia copia **de la plantilla** (no de la serie): `description`, `amount`, `categoryId`, `paidById`, `ownerId`, `visibility`, `splitStrategy`, `coupleId`, `notes`, los `splits` tal cual y las etiquetas. Su `date` es la fecha de la ocurrencia programada, no «ahora». `seriesId` = la serie. No copia `receiptUrl`, líneas de ticket ni `createdById`. — ídem, test `recurring.materialize.test.ts`.
- **RN-26** [V] Una instancia `SHARED` asienta su transacción de libro mayor en la misma transacción; si los splits copiados no cuadran, se revierte la ocurrencia completa (incluida la reclamación). — ídem.
- **RN-27** [V] Serie sin `templateId` o con plantilla borrada → se omite sin materializar. — ídem.
- **RN-28** [V] `addInterval` usa la semántica nativa de `Date`: 31 ene + 1 mes = 3 mar (año no bisiesto); 29 feb + 1 año = 1 mar. Intervalo desconocido → copia sin cambios. Nunca muta la entrada. — `src/lib/recurring.ts`, test `recurring.test.ts`.
- **RN-29** [V] Disparadores de la materialización: (a) carga del dashboard — series compartidas del espacio activo y, si no es invitado, series personales del usuario; los errores se capturan y no bloquean el render; (b) `POST /api/expenses/recurring` (solo compartidas, exige espacio `ACTIVE`). **No hay cron.** — `src/app/dashboard/page.tsx`, `src/app/api/expenses/recurring/route.ts`.
- **RN-30** [V] Edición de la plantilla (`PATCH /api/expenses/[id]`): si sigue siendo recurrente, se copian a la serie `description`, `amount`, `categoryId`, `splitStrategy`, `notes`, `isActive=true` y, si se tocó la recurrencia, `interval` y `nextRunDate = ahora + intervalo`. Desactivar la recurrencia pone `isActive=false` (nunca se borra la serie). Activarla en un gasto sin serie crea una nueva. Editar una **instancia** no toca la serie. — `src/app/api/expenses/[id]/route.ts`.
- **RN-31** [V] Borrar la plantilla desactiva la serie (`isActive=false`) y borra el gasto; las instancias conservan `seriesId`. Borrar una instancia no afecta a la serie. — ídem (DELETE).
- **RN-32** [V] Promover a compartido una plantilla personal (`POST /api/expenses/[id]/share`) pasa la serie a `SHARED` con el `coupleId` destino y reinicia `nextRunDate = ahora + intervalo` para evitar una ráfaga de gastos atrasados. — `src/app/api/expenses/[id]/share/route.ts`.

### 3.4 Etiquetas

- **RN-33** [V] Una etiqueta es de grupo (`coupleId`) o personal (`ownerId`). El listado devuelve las del espacio activo más las personales del usuario, ordenadas por nombre. — `src/app/api/tags/route.ts`.
- **RN-34** [V] Alta: `name` obligatorio; `color` por defecto `#8b5cf6`; `personal: true` crea la variante personal; en caso contrario exige espacio activo. El servidor no recorta, no limita longitud y no valida el color. — ídem.
- **RN-35** [V] Borrado autorizado contra el ámbito **de la etiqueta**: personal → solo el propietario; de grupo → miembro ACTIVE no invitado de ese grupo (permitido aunque el espacio esté archivado). El borrado en cascada la quita de todos los gastos. — `src/app/api/tags/[id]/route.ts`.
- **RN-36** [V] Asociar una etiqueta a un gasto exige `tag.coupleId === expense.coupleId`. Autorización sobre el gasto: personal → propietario; compartido → miembro actual del grupo. — `src/app/api/expenses/[id]/tags/route.ts`.
- **RN-37** [V] Las etiquetas se asocian **después** de crear el gasto, con una llamada por etiqueta; `POST /api/expenses` no acepta etiquetas. En la edición el cliente calcula el diff y hace una llamada por alta o baja. — `src/app/expenses/new/page.tsx`, `src/app/expense/[id]/edit/client.tsx`.
- **RN-38** [V] Paleta de la UI de etiquetas (8): `#8b5cf6` Violeta, `#06b6d4` Cian, `#10b981` Verde, `#f59e0b` Ámbar, `#ef4444` Rojo, `#ec4899` Rosa, `#3b82f6` Azul, `#84cc16` Lima. — `src/app/tags/client.tsx`.

### 3.5 Importación CSV bancaria

- **RN-39** [V] El CSV se parsea **en el navegador** con papaparse (`header: true`, `skipEmptyLines`, cabeceras recortadas). El servidor nunca recibe el archivo, solo filas ya normalizadas. — `src/app/expenses/import/page.tsx`.
- **RN-40** [V] Mapeo configurable: columna de fecha, de importe y de concepto; formato de fecha `DMY|YMD|MDY`; separador decimal `,` o `.`; signo que marca un gasto (`negative|positive`). Valores iniciales: autodetección por expresión regular sobre las cabeceras (`fecha|date`; `importe|amount|euro|cargo|movimiento`; `concepto|descrip|concept|detalle|beneficiario`), `DMY`, `,`, `negative`. — ídem.
- **RN-41** [V] El mapeo se guarda en `localStorage` (clave `equil.csvImportMapping`) tras una importación correcta y se restaura si sus tres columnas siguen existiendo en el nuevo archivo. — ídem.
- **RN-42** [V] `parseDateISO`: separadores `/`, `-` o `.`; exactamente 3 partes; año de 2 dígitos → `20xx`; rangos mes 1–12, día 1–31, año 1900–3000; devuelve `YYYY-MM-DD`. — `src/lib/bank-csv.ts`, test `bank-csv.test.ts`.
- **RN-43** [V] `parseSignedCents`: negativo si va entre paréntesis o contiene un `-` en cualquier posición; se eliminan símbolos y espacios; se quitan los separadores de miles (el carácter contrario al decimal); `Math.round(euros * 100)`. — ídem.
- **RN-44** [V] `normalizeRow` devuelve error (y la fila no se importa) si la fecha es inválida, el importe no es numérico o el concepto está vacío. `isExpense` según el signo configurado; `amountCents` siempre en positivo. Un importe 0 nunca es gasto. — ídem.
- **RN-45** [V] Solo se envían las filas con `isExpense && !error` y no desmarcadas por el usuario. La vista previa muestra las 100 primeras, pero se importan todas. — `import/page.tsx`.
- **RN-46** [V] El servidor valida **todo o nada**: máximo 2000 filas; `dateISO` con forma `YYYY-MM-DD`; `amountCents` entero `> 0`; `description` no vacía; `category` por fila (opcional) y `defaultCategory` (por defecto `other`) dentro del conjunto efectivo **personal**. Un fallo en una fila rechaza el lote. — `src/app/api/expenses/import/route.ts`, test `route.test.ts`.
- **RN-47** [V] Cada fila crea un gasto `PERSONAL`: `paidById = ownerId = usuario`, `coupleId = null`, sin splits, `date = new Date("<dateISO>T12:00:00")` (mediodía local del servidor). — ídem.
- **RN-48** [V] Deduplicación: `importFingerprint = sha256("<userId>|<dateISO>|<amountCents>|<description recortada y en minúsculas>")`. Se omiten las huellas ya guardadas para ese propietario y las repetidas dentro del lote; `createMany({ skipDuplicates: true })` es la última barrera. Respuesta `{ created, skipped }`. — ídem.
- **RN-49** [V] La página `/expenses/import` está vetada a invitados en el *middleware*. — `src/proxy.ts`.

### 3.6 Exportación CSV

- **RN-50** [V] Exporta solo gastos `SHARED` del espacio activo, ordenados por fecha ascendente. Requiere miembro ACTIVE no invitado; se permite en espacios archivados. — `src/app/api/export/route.ts`.
- **RN-51** [V] Filtros opcionales `from` y `to` (`to` inclusivo: se suma un día y se usa `<`). — ídem.
- **RN-52** [V] Columnas: `fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas`. `fecha` = `date.toISOString()` cortado al día (UTC); `importe` y `mi_parte` en euros con 2 decimales y punto; `mi_parte` vacío si el usuario no tiene split; `categoria` = etiqueta legible de la categoría. Líneas separadas por `\n`, sin BOM. Cabeceras `Content-Type: text/csv; charset=utf-8` y `Content-Disposition: attachment; filename=gastos.csv`. — ídem.
- **RN-53** [V] Cada celda pasa por `escapeCsvField`: si empieza por `=`, `+`, `-`, `@`, tabulador o retorno de carro se antepone `'` (anti inyección de fórmulas); si contiene coma, comillas o salto de línea se entrecomilla duplicando las comillas (RFC 4180). — `src/lib/csv.ts`, test `csv.test.ts`.

### 3.7 Analítica y filtros

- **RN-54** [V] Analítica (`src/app/analytics/page.tsx`), siempre sobre gastos `SHARED` del espacio activo de los últimos 12 meses:
  1. **Gasto mensual**, últimos 6 meses naturales: `total` (suma de importes) y `myShare` (suma del split del usuario; si el gasto no tiene split suyo, `floor(importe / nº de miembros)`).
  2. **Por categoría (mes actual)**: importe y número de gastos por clave efectiva, ordenado descendente, con `label` y `hex` del conjunto efectivo del espacio.
  3. **Evolución del balance**: un punto por cada instante distinto de gasto o liquidación `CONFIRMED`, recalculando `calculateBalances` con todo lo anterior a ese instante; se muestra el balance del usuario.
  4. **Tarjetas**: total del mes, media mensual (suma de los 6 meses / nº de meses con gasto > 0), categoría principal, nº de gastos del mes.
  5. **Top 5 gastos del mes** por importe.
  6. **Top 15 productos (últimos 3 meses)** a partir de las líneas de ticket, agrupadas por descripción recortada y en minúsculas: total, unidades (cantidad si > 0, si no 1) y precio medio.
- **RN-55** [V] Lista de gastos (`src/app/expenses/list/page.tsx`, `client.tsx`, `src/components/expenses/filters.tsx`): el servidor carga **todos** los gastos `SHARED` y **todas** las liquidaciones del espacio, los fusiona por fecha descendente y el filtrado es íntegramente en cliente:
  - Búsqueda: subcadena sin distinguir mayúsculas sobre `description`.
  - Categorías: multiselección (OR) por clave. Las liquidaciones llevan la clave ficticia `settlement`, así que desaparecen al filtrar por categoría.
  - Periodo: `all`; `week` = últimos 7 días móviles; `month` = desde el día 1 del mes; `year` = desde el 1 de enero.
  - Resumen: número de resultados e importe total contando solo gastos.
  - Los chips incluyen el conjunto efectivo más las claves huérfanas presentes en los gastos (con metadatos neutros).

### 3.8 Cron de purga

- **RN-56** [V] `POST /api/cron/purge` borra espacios `ARCHIVED` con `archivedAt` anterior al umbral, recogiendo antes las URL de tickets y los usuarios sombra; borra el espacio (cascada), después los invitados totalmente desligados y por último los archivos de `public/uploads` (solo rutas `/uploads/<basename>`). `?dryRun` informa sin borrar. — `src/app/api/cron/purge/route.ts`.
- **RN-57** [V] Protección: cabecera `x-cron-secret` comparada en tiempo constante con `CRON_SECRET`; sin la variable, **503**. Ningún planificador lo invoca. — ídem, `.env.example`.

---

## 4. Endpoints

Autenticación: cookie de sesión JWT salvo donde se indique. Los errores de autorización de espacio provienen de `requireSpaceAccess` (`src/lib/authz.ts`): 401 sin sesión, 400 sin id de espacio, 404 espacio inexistente, 403 no miembro / invitado no permitido / rol insuficiente, 409 `SPACE_NOT_WRITABLE` si el espacio no está `ACTIVE` y la operación no admite archivados.

### 4.1 Categorías de espacio — `/api/spaces/[id]/categories`

| Método | Entrada | Salida | Errores |
|---|---|---|---|
| GET | — | `200 { categories: CategoryListItem[] }` | los de `requireSpaceAccess` (admite invitado y archivado) |
| POST | `{ label, emoji, iconName, hex, key?, labelEn? }` | `201 { category }` (fila Prisma completa) | 400 `INVALID_LABEL`/`INVALID_KEY`/`RESERVED_KEY`/`INVALID_EMOJI`/`INVALID_ICON`/`INVALID_COLOR`; 409 `DUPLICATE_KEY`; 403 rol; 409 espacio no escribible; 500 |
| PATCH (editar) | `{ id, label?, labelEn?, emoji?, iconName?, hex? }` | `200 { category }` | 400 falta `id` / `NOTHING_TO_UPDATE` / validación; 403 `SYSTEM_CATEGORY`/`OUT_OF_SCOPE`; 404 `NOT_FOUND` |
| PATCH (reordenar) | `{ order: string[] }` | `200 { reordered: n }` | 400 `INVALID_ORDER` |
| DELETE | query `?id=<catId>&reassignTo=<catId>` | `200 { deleted, reassignedTo, key }` | 400 falta `id` / `REASSIGN_REQUIRED` / `REASSIGN_SELF` / `TARGET_OUT_OF_SCOPE`; 403 `SYSTEM_CATEGORY`/`OUT_OF_SCOPE`; 404 `NOT_FOUND`/`TARGET_NOT_FOUND`; 409 `BUDGET_CONFLICT` |
| POST `…/duplicate` | `{ sourceId }` | `201 { category }` | 400 `SOURCE_REQUIRED`/`SOURCE_OUT_OF_SCOPE`; 404 `SOURCE_NOT_FOUND` |

`CategoryListItem` = `{ id, key, label, labelEn, emoji, iconName, hex, isSystem, sortOrder, editable }` con `editable = !isSystem`. Cuerpo de error: `{ error: <mensaje en español>, code: <CÓDIGO> }`.

### 4.2 Categorías personales — `/api/me/categories`

Mismas operaciones, cuerpos y códigos que 4.1 (incluido `…/duplicate`), con ámbito `ownerId = usuario` y autorización solo por sesión (401 si no hay). No hay control de rol ni de estado de espacio.

### 4.3 Presupuestos — `/api/budget`

| Método | Entrada | Salida | Errores |
|---|---|---|---|
| GET | query `scope=shared` (defecto) o `personal` | `200 { budgets: [{ budget, spent, percentage }] }`. `budget` es la fila Prisma con `categoryRef` embebido y `category` = clave efectiva; `budget.amount` y `spent` en **céntimos**. Si `scope=shared` y no hay espacio: `{ budgets: [] }`. | 401 |
| POST | `{ category: <key>, amount: <euros>, month?: "YYYY-MM", scope?: "personal" }` | `201 { budget }` | 400 `No Couple` / `category and amount are required` / `amount must be a valid number` / `amount must be greater than 0` / `Invalid category`; 401; 500 `Error al guardar el presupuesto` |

No existen `DELETE` ni `PATCH`.

### 4.4 Etiquetas

| Método y ruta | Entrada | Salida | Errores |
|---|---|---|---|
| GET `/api/tags` | — | `200 { tags: Tag[] }` | 401 |
| POST `/api/tags` | `{ name, color?, personal? }` | `201 { tag }` | 400 `name is required` / `No Couple`; 401; 500 `Error al crear la etiqueta` (incluye nombre duplicado en el grupo) |
| DELETE `/api/tags/[id]` | — | `200 { success: true }` | 401; 403 `No autorizado`; 404 `Tag not found`; errores de `requireSpaceAccess` |
| POST `/api/expenses/[id]/tags` | `{ tagId }` | `201 { success: true }` | 400 `tagId is required`; 401; 403; 404 `Gasto no encontrado` / `Tag not found or not authorized` |
| DELETE `/api/expenses/[id]/tags` | cuerpo `{ tagId }` | `200 { success: true }` | 400; 401; 403; 404 `Gasto no encontrado` / `Tag not found on expense` |

### 4.5 Recurrentes

| Método y ruta | Entrada | Salida | Errores |
|---|---|---|---|
| POST `/api/expenses/recurring` | — | `200 { created: n }` | 401; 400 `No Couple`; errores de `requireSpaceAccess` (exige espacio `ACTIVE`, no invitado) |

La recurrencia se configura mediante los campos `isRecurring` y `recurringInterval` de `POST /api/expenses` y `PATCH /api/expenses/[id]` (documentados en el área de gastos). No hay endpoint para listar, pausar o editar series.

### 4.6 Importación — `POST /api/expenses/import`

- Entrada: `{ rows: [{ dateISO, amountCents, description, category? }], defaultCategory? }`.
- Salida: `200 { created, skipped }`.
- Errores: 401; 400 `Invalid JSON` / `No rows to import` / `Too many rows (max 2000)` / `Categoría desconocida: <key>` / `Invalid date: <v>` / `Invalid amount for "<desc>"` / `A row has an empty description`; 500 `Error al importar`.

### 4.7 Exportación — `GET /api/export`

- Entrada: query `from?`, `to?` (cadenas aceptadas por `new Date`).
- Salida: `200` `text/csv` adjunto `gastos.csv`.
- Errores: 401; 400 `No Couple`; errores de `requireSpaceAccess`.

### 4.8 Purga — `POST /api/cron/purge`

- Entrada: cabecera `x-cron-secret`; query `dryRun` opcional.
- Salida: `200 { dryRun, cutoff, archivedAfterDays, purgedSpaces, candidateSpaces, deletedShadowUsers, deletedFiles, spaces: [{ id, name, archivedAt, deletedShadowUsers, deletedFiles, errored? }] }`.
- Errores: 503 sin `CRON_SECRET`; 401 secreto incorrecto. Los fallos por espacio no abortan: se reportan en `errored`.

### 4.9 Superficie MCP relacionada

[V] `get_budgets` (envuelve `GET /api/budget`, importes en céntimos) y `get_categories` (envuelve 4.1 o 4.2 según `groupId`/`personal`) en `src/mcp/tools/budget-shopping.ts`. `create_expense`/`update_expense` aceptan `isRecurring` y `recurringInterval` (`src/mcp/tools/finance.ts`).

---

## 5. Flujos de usuario

### 5.1 Gestionar categorías (`/categories`, se entra desde Ajustes)

1. La página se sirve con los conjuntos efectivos común y personal ya cargados. Con espacio se muestran las pestañas «Común» y «Personal»; sin espacio, solo personal.
2. En «Común», si el usuario no es OWNER/ADMIN o el espacio no está `ACTIVE`, se muestra un aviso y se ocultan las acciones.
3. **Crear**: botón de alta → editor con nombre, selector de emoji, selector de icono y muestrario de colores. El editor avisa si el nombre generaría una clave reservada.
4. **Editar**: solo personalizadas.
5. **Reordenar**: flechas subir/bajar entre personalizadas; cada pulsación envía el orden completo.
6. **Duplicar**: disponible en cualquier fila, incluidas las de sistema; crea «<nombre> (copia)».
7. **Borrar**: modal que obliga a elegir categoría destino; un 409 por conflicto de presupuestos se muestra en el modal.

### 5.2 Presupuestos (`/budget`)

1. Cabecera con el mes actual. Pestañas «Común»/«Personal» si hay espacio.
2. Lista de categorías con presupuesto: icono, porcentaje, barra, «Gastado» y «Límite». Lápiz para editar el importe en línea.
3. Sección «Sin presupuesto» con las categorías restantes y un botón para fijar importe.
4. Guardar llama a `POST /api/budget` y recarga con `GET /api/budget?scope=…`.
5. Estado vacío: «Sin presupuestos aún».

### 5.3 Gasto recurrente

1. En alta o edición de gasto, interruptor «¿Es un gasto recurrente?» y selector Semanal / Mensual / Anual (por defecto mensual).
2. Texto informativo: «Se creará automáticamente cada …».
3. La siguiente copia aparece cuando alguien abre el dashboard una vez vencido `nextRunDate`.
4. Para parar la serie: desactivar el interruptor en la plantilla o borrarla.

### 5.4 Etiquetas (`/tags`)

1. Formulario con nombre, ámbito (Común/Personal si hay espacio) y 8 colores.
2. Lista con botón de borrar y confirmación nativa: «¿Eliminar etiqueta '…'? Se eliminará de todos los gastos.».
3. En alta/edición de gasto se pueden marcar etiquetas existentes o crear una nueva al vuelo.

### 5.5 Importar CSV (`/expenses/import`, enlace desde el dashboard personal)

1. Elegir archivo `.csv`.
2. Revisar el mapeo de columnas y formatos (autodetectado o recuperado).
3. Elegir la categoría por defecto (selector de categorías personales).
4. Revisar la vista previa: contador «X de Y a importar», «N omitidos» (ingresos y filas con error) y casillas para excluir filas.
5. Pulsar «Importar N gastos».
6. Pantalla final: «N gastos añadidos como personales · M omitidos (duplicados o ingresos)» y enlace al dashboard personal. Desde allí cada gasto puede promoverse a compartido.

### 5.6 Exportar

Enlace de descarga directo a `/api/export` en Ajustes, sin selector de fechas (`src/app/settings/settings-client.tsx`).

### 5.7 Analítica (`/analytics`) y lista (`/expenses/list`)

Páginas de solo lectura descritas en RN-54 y RN-55. Sin espacio muestran un estado «sin grupo».

---

## 6. Casos límite y cómo se resuelven

| Caso | Resolución actual | Fiab. |
|---|---|---|
| Clave de categoría desconocida al escribir | 400 | [V] |
| Gasto con `categoryId` nulo o categoría no resuelta al leer | Se muestra como `other`; en la lista aparece como chip huérfano con metadatos neutros | [V] |
| Borrar categoría con gastos, series o presupuestos | Reasignación obligatoria en transacción | [V] |
| Presupuesto destino ya existente al borrar categoría | 409, sin cambios | [V] |
| Duplicar categoría cuyo `-copia` ya existe | Sufijos `-copia-2`… | [V] |
| Emoji compuesto (ZWJ, banderas) | Cuenta como 1 grafema y se acepta | [V] |
| Presupuesto con importe 0 o negativo | 400 en servidor | [V] |
| Gasto por encima del presupuesto | Porcentaje > 100, barra al 100 % en rojo | [V] |
| App sin abrir durante meses con una serie activa | Se crean todas las ocurrencias atrasadas con su fecha programada, hasta 60 por serie y carga | [V] |
| Dos cargas simultáneas del dashboard | La reclamación condicional evita duplicados | [V] |
| Plantilla recurrente borrada | Serie desactivada; instancias intactas | [V] |
| Serie con día 29–31 | Deriva hacia el mes siguiente y **no vuelve** (31 ene → 3 mar → 3 abr…) | [V] regla; [S] efecto acumulado |
| Miembro que entra o sale tras crear la plantilla | Las instancias siguen copiando los splits originales | [V] |
| Reimportar el mismo extracto | Todas las filas se omiten: `{ created: 0, skipped: n }` | [V] |
| Dos movimientos idénticos el mismo día (mismo importe y concepto) | Se colapsan en uno | [V] |
| Fila de CSV con fecha o importe ilegible | Excluida en cliente, contada como omitida | [V] |
| Fecha imposible como `31/02` | `parseDateISO` la acepta (solo valida rangos); el servidor construye la fecha con `new Date` | [V] aceptación; [S] resultado final |
| Más de 2000 filas | 400; hay que partir el archivo | [V] |
| Texto de CSV que empieza por `=`, `+`, `-`, `@` al exportar | Se antepone `'` | [V] |
| Exportar sin espacio | 400 `No Couple` | [V] |
| Purga sin `CRON_SECRET` | 503 | [V] |

---

## 7. Variables de entorno

| Variable | Uso en esta área | Defecto |
|---|---|---|
| `CRON_SECRET` | Habilita y protege `POST /api/cron/purge` | sin definir → 503 |
| `PURGE_ARCHIVED_AFTER_DAYS` | Antigüedad mínima de `archivedAt` para purgar | 90 (valores no numéricos o negativos → 90) |

[V] Ninguna otra función de esta área lee variables de entorno. Depende implícitamente de la **zona horaria del proceso** (límites de mes de presupuestos y analítica, mediodía local en la importación); no he encontrado `TZ` en `Dockerfile` ni en `docker-compose.yml`, por lo que [S] en producción el proceso corre en UTC.

---

## 8. Deuda técnica y rarezas detectadas

### 8.1 Defectos probables (leídos en código, no reproducidos)

1. **Unidades inconsistentes en presupuestos** [V]. El render de servidor pasa euros (`budget/page.tsx`), pero `GET /api/budget` devuelve céntimos y el cliente pinta ambos con `formatEuros` sin convertir (`budget/client.tsx`). Tras cambiar de pestaña o guardar, los importes se verían multiplicados por 100. La pestaña «Personal» siempre se carga por la API. El porcentaje sí es correcto.
2. **Los presupuestos no se renuevan** [V]. Solo se crean para un mes y solo se listan los que solapan con el mes en curso: cada día 1 la lista queda vacía y hay que volver a fijarlos. No hay copia automática ni selector de mes, aunque el POST acepta `month`.
3. **No se puede borrar un presupuesto** [V]. No hay `DELETE`, y el servidor rechaza importe 0. El cliente acepta 0 y **no comprueba la respuesta**, así que el fallo es silencioso.
4. **Sin control de permisos en presupuestos comunes** [V]. `POST /api/budget` solo usa `getSession` + `getActiveGroup`: no comprueba rol, ni estado del espacio, ni tipo. `allowsBudgetsAndRecurring` (veto en espacios efímeros) está definido y probado en `space-policy.ts`, pero **ningún código de producción lo llama**.
5. **Fuga menor en etiquetas** [V]. Asociar etiqueta solo compara `tag.coupleId === expense.coupleId`; para un gasto personal ambos son `null`, así que se podría asociar la etiqueta personal de **otro usuario** conociendo su id. A la inversa, una etiqueta personal nunca puede ponerse en un gasto compartido.
6. **Etiquetas duplicadas** [V]. `@@unique([name, coupleId])` no aplica a personales (NULL), que admiten duplicados; en grupo, un duplicado provoca un 500 genérico en lugar de 409.
7. **El dashboard materializa sin mirar el estado del espacio** [V]. `POST /api/expenses/recurring` exige espacio `ACTIVE`, pero la carga del dashboard llama al materializador sin esa comprobación: pueden crearse gastos en un espacio `SETTLING` o `ARCHIVED`.
8. **La purga no filtra por tipo** [V]. El comentario y `.env.example` hablan de espacios `EPHEMERAL`, pero la consulta es `status = ARCHIVED AND archivedAt < umbral`: borraría también parejas y grupos archivados.
9. **`month` sin validar en presupuestos** [V]. `month.split('-').map(Number)` sin comprobación; un valor mal formado produce una fecha inválida y [S] un 500.
10. **Orden entremezclado de categorías** [V]. Las de sistema usan `sortOrder` 0..7 y las personalizadas empiezan en 1, así que una personalizada se intercala entre las de sistema (desempate por `key`) en vez de ir al final.

### 8.2 Nombres y estructuras heredadas

- `Couple` es en realidad el **espacio/grupo**; conviven `coupleId` (Expense, Budget, Tag, RecurringSeries, Settlement) y `groupId` (Category, Membership, ShoppingList) para la misma FK. Mensajes como `No Couple` o `Split user is not a member of your couple` persisten en la API.
- `Category.color` y `Category.bgColor` son columnas muertas (NOT NULL, se escriben vacías).
- `categoryKeyOf` conserva un *fallback* al enum `category` que ya no existe en el esquema.
- Comentarios desfasados: `recurring.ts` y `expenses/route.ts` describen un *dual-write* sobre `Expense.isRecurring/nextRecurringDate` que ya no existe; el comentario de `importFingerprint` en el esquema no menciona el `trim().toLowerCase()` real.
- `RecurringSeries` duplica `description`, `amount`, `categoryId`, `splitStrategy`, `notes` y `paidById`, pero el materializador lee de la plantilla: son datos redundantes que pueden quedar obsoletos.
- La clave de `localStorage` `equil.csvImportMapping` conserva el nombre de un rediseño anterior («EQUIL»).
- Mezcla de idiomas en errores (inglés y español) y de formas de error (unos con `code`, otros solo `error`).
- `Budget.periodType` admite `WEEK|YEAR|CUSTOM`, y `currency`/`minorUnit` existen en varias tablas, pero nada los usa.

### 8.3 Limitaciones de diseño

- Recurrentes sin cron: dependen de que alguien abra el dashboard. No hay pantalla de series, ni fecha de inicio o fin, ni pausa, ni elección del día de cobro.
- Lista y analítica cargan **todo** en memoria (sin paginación) y la evolución del balance recalcula el saldo completo en cada punto (coste cuadrático).
- La importación solo crea gastos personales, sin categoría por fila desde la UI (la API sí la admite), sin reglas de autocategorización y sin importar ingresos.
- La exportación no incluye gastos personales, liquidaciones, etiquetas ni líneas de ticket; la fecha sale en UTC y puede diferir un día de la mostrada.
- Etiquetas sin edición (no hay renombrado ni cambio de color), sin filtro y sin presencia en analítica o exportación.
- Analítica solo del espacio activo: no hay vista personal ni selector de rango.
- `myShare` en analítica reparte a partes iguales cuando falta el split del usuario, lo que es incorrecto si el gasto era exclusivo de otro miembro.
- [S] `POST /api/expenses/import`, `/api/budget` y `/api/tags` usan `getSession` sin excluir invitados de forma explícita; solo las páginas están vetadas en el *middleware*. No he comprobado si `getSession` acepta sesiones de invitado.

---

## 9. Recomendaciones para fogarr

### 9.1 Conservar tal cual

- **Modelo de categorías por capas** (sistema + hogar + personal) con resolución por `key`, sustitución por clave y **sin listas blancas** (RN-01 a RN-04).
- **Borrado con reasignación obligatoria** y 409 ante colisión de presupuestos (RN-08, RN-09).
- **Registro cerrado de iconos y paleta cerrada**, con render siempre por `hex` (RN-12, RN-13).
- **Validaciones de categoría** (un grafema de emoji, slug, claves reservadas) y el duplicado con sufijo `-copia` (RN-05, RN-10).
- **Reclamación condicional de ocurrencias** en recurrentes y la copia desde la plantilla con fecha programada (RN-24, RN-25); desactivar en vez de borrar series (RN-31).
- **Importación CSV genérica**: parseo en cliente, mapeo manual con memoria, vista previa, validación todo-o-nada y huella de deduplicación (RN-39 a RN-48). `bank-csv.ts` es puro y portable con sus tests.
- **`escapeCsvField`** con protección contra inyección de fórmulas (RN-53).
- **Semáforo de presupuestos** 80 % / 100 % (RN-19) y el conjunto de gráficos de analítica (RN-54).
- **Importes en céntimos enteros** en toda la API interna.

### 9.2 Generalizar a hogares de N personas y a un ERP modular

- **Nomenclatura única**: `household` y `household_id` en todas las tablas; eliminar `Couple`/`coupleId`. Aplicar el XOR hogar/personal con una restricción `CHECK` real y un índice único parcial para las filas de sistema.
- **Categorías compartidas entre módulos**: los módulos de Mascotas, Vehículos y Mantenimiento generarán gastos; conviene que una categoría pueda declarar el módulo de origen o que cada módulo aporte sus categorías de sistema al activarse. Dar a las de sistema `sortOrder` espaciados (p. ej. múltiplos de 100) para que las personalizadas se ordenen de forma predecible.
- **Presupuestos**:
  - Convertirlos en **regla recurrente** (mensual por defecto) con vigencia desde/hasta, en lugar de una fila por mes; añadir borrado y selector de periodo.
  - Unificar unidades (céntimos en API, conversión solo en la vista).
  - Aplicar permisos por rol y estado del hogar.
  - Para N personas, ofrecer además el consumo **por miembro** (parte de cada uno) y, opcionalmente, presupuestos por miembro dentro del hogar.
- **Recurrentes**:
  - Entidad de primera clase con pantalla propia: fecha de inicio, día del mes fijo (con ajuste a fin de mes sin deriva), fecha de fin, pausa.
  - **Planificador interno** (tarea periódica en el propio contenedor) en lugar de depender del dashboard; mantener la materialización perezosa como respaldo.
  - Recalcular el reparto con los **miembros vigentes** en cada ocurrencia cuando la estrategia sea «a partes iguales»; conservar importes fijos solo en repartos personalizados.
  - Reutilizar el mismo motor para recordatorios de otros módulos (ITV, vacunas, revisiones de caldera).
- **Etiquetas**: edición, unicidad por ámbito con 409, validación de propiedad al asociar, envío de etiquetas en el propio alta del gasto, y uso real en filtros, analítica y exportación. Valorar que sean transversales al ERP (un mismo `#coche` en gastos, mantenimiento y listas).
- **Importación**: permitir destino hogar o personal, categoría por fila, reglas de autocategorización por concepto, y una huella que distinga movimientos idénticos legítimos (p. ej. añadiendo el ordinal de la fila dentro del día o el saldo, si el banco lo aporta).
- **Exportación**: selector de fechas, ámbito personal, columnas por miembro (una por persona en lugar de solo `mi_parte`), liquidaciones y etiquetas; BOM opcional para Excel. Como fogarr es autoalojado, añadir una **exportación/copia completa** del hogar.
- **Analítica y lista**: filtrado y agregación en servidor con paginación; rango configurable; vista personal y por miembro; filtro por etiqueta, pagador y módulo de origen.
- **Zona horaria**: variable de entorno explícita (`TZ` o zona por hogar) y cálculo de límites de periodo con esa zona.
- **Tareas programadas**: sustituir el endpoint con secreto por un planificador interno configurable por entorno; si se mantiene la purga, filtrar por tipo de espacio y dejarla desactivada por defecto.

### 9.3 Descartar

- Columnas muertas `Category.color` y `Category.bgColor`, y el *fallback* al enum `category`.
- Campos sin uso `Budget.periodType` (salvo que se implemente de verdad), y `currency`/`minorUnit` repetidos por tabla: mejor una moneda por hogar.
- La duplicación de datos entre `RecurringSeries` y el gasto plantilla: la serie debe ser la única fuente de la regla y del contenido.
- El endpoint `POST /api/expenses/recurring` como mecanismo de disparo manual.
- El modo «espacio efímero con invitados» y su purga, si fogarr se centra en hogares estables (decisión que corresponde al área de espacios).
- Mensajes y códigos heredados (`No Couple`, mezcla de idiomas): definir un formato de error único `{ error, code }`.

### 9.4 Notas para la migración de datos

- `Category`: migrar las 8 de sistema por `key` (no por id) y las personalizadas conservando `key`, `emoji`, `icon`, `hex` y `sortOrder`; descartar `color`/`bgColor`.
- `Budget`: cada fila es un mes concreto. Si fogarr adopta presupuestos recurrentes, tomar el **último mes** de cada `(categoría, ámbito)` como regla vigente y conservar el resto como histórico (decisión abierta).
- `RecurringSeries`: migrar solo las `isActive` con `templateId` no nulo como reglas vivas; el resto, como histórico o descartar. Conservar `Expense.seriesId` para mantener el linaje.
- `Expense.importFingerprint`: conservarlo para que reimportar extractos antiguos siga sin duplicar; la fórmula incluye el `userId` de killbill, así que hay que **mantener los ids de usuario** o recalcular las huellas.
- `Tag`/`ExpenseTag`: migración directa; resolver antes posibles duplicados de nombre en etiquetas personales.
