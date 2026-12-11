# Correspondencia de pruebas: killbill → fogarr (CE-06)

> Tabla de trazabilidad de `docs/spec/00-vision-y-alcance.md` CE-06: por cada test o caso de
> killbill de la lista de `docs/spec/02-gastos.md` §10.2, punto 1 (la **única lista** de qué se
> porta), qué prueba o vector de fogarr lo cubre. No es normativa: si discrepa de `docs/spec`,
> manda la especificación y se corrige esta tabla.
>
> Fecha de la revisión: 2026-12-11. Fuente de los casos de killbill: `docs/killbill/` (no hay
> acceso a su código desde este repositorio). Donde el documento de killbill no enumera los casos
> de un fichero uno a uno, se listan las reglas (`kbNN RN-xx`) que ese documento atribuye a ese
> test.

## Cómo leer la tabla

- **Estado**:
  - **Cubierto**: fogarr comprueba el mismo comportamiento.
  - **Diferencia**: fogarr comprueba un comportamiento distinto **a propósito** (lo fija
    `docs/spec`); la columna «Nota» dice cuál y dónde.
  - **Hueco**: no hay ninguna prueba en fogarr.
  - **No aplica**: el caso describe algo que fogarr no tiene (y la especificación lo descarta).
- Las pruebas se citan como `fichero › título` (abreviado). Rutas:
  - dominio: `packages/modules/expenses/src/domain/<fichero>.test.ts`;
  - vectores: `packages/modules/expenses/src/domain/__vectors__/<fichero>.json` (los ejecutan
    `splits.test.ts`, `receipt.test.ts`, `ledger.test.ts` y `receipt-scan.test.ts`; los de
    `itemized.json`, también el importador: `apps/server/scripts/import-killbill/import-killbill.test.ts`);
  - integración: `apps/server/src/<fichero>.int.test.ts`;
  - OCR: `apps/server/src/modules/expenses/server/ocr/ocr.test.ts`;
  - dinero: `packages/core/src/lib/money.test.ts`.
- Un vector con campo `killbill` lleva además lo que daba killbill para la misma entrada. Las
  pruebas «correspondencia … con killbill (CE-06)» de `splits.test.ts` y `receipt.test.ts`
  recalculan ese valor con una transcripción del pseudocódigo de `02-reparto-saldos-liquidaciones.md`
  §4.2 y §4.3, así que la columna «killbill» no puede quedarse desfasada sin que falle una prueba.

## 1. `finance.test.ts` (saldos y «a quién debo»)

| Caso de killbill (kb02 §7) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| 100 céntimos entre 3 → 34/33/33, la suma se conserva | `splits.json` › «100 entre 3»; `money.test.ts` › `allocate` «reparte sin perder céntimos» | Cubierto | |
| Importe impar entre 2: el céntimo sobrante al primero | `splits.json` › «2067 entre 2»; `splits.test.ts` › RF-GAS-16 «los céntimos sobrantes van a los primeros miembros en orden canónico» | Cubierto | |
| Descuadre de exactamente 1 céntimo: se considera saldado | `payment-plan.json` › «una deuda de un céntimo aparece» (RF-GAS-36 CA3) | Diferencia | fogarr quita la banda muerta de 1 céntimo (anexo A.6) |
| Deuda de exactamente 2 céntimos: se informa | `payment-plan.json` › «una deuda de un céntimo aparece» | Cubierto | con 1 céntimo ya aparece; 2 es el caso más fácil |
| Deuda repartida entre varios acreedores (40 y 10 sobre 50) | `payment-plan.json` › RF-GAS-36 CA1 `{A: −50, B: 40, C: 10}` | Cubierto | |
| Varios deudores: solo se informa lo que debe quien consulta | `payment-plan.json` (todos) y `expenses.int.test.ts` › «RF-GAS-35, RF-GAS-36: … igual para todos» | Diferencia | fogarr da un único plan del hogar, igual para todos (RF-GAS-36) |
| Quien consulta es acreedor o está saldado: mapa vacío | `payment-plan.json` › «todo en orden» | Diferencia | sin vista «mis deudas»; el plan vacío es el del hogar |
| Gastos personales no afectan al saldo si se filtran antes | `ledger.test.ts` › «RF-GAS-03: un gasto con una única parte por el total de quien paga no genera entradas»; `expenses.int.test.ts` › «RF-GAS-03: en el hogar personal …» | Cubierto | lo personal vive en otro hogar |
| Sin liquidaciones, la «última fecha» es el 1-1-1970 | — | No aplica | fogarr no usa fechas de corte: los saldos salen del libro (RF-GAS-35) |
| Plan de pagos voraz (`resolveMyDebts`) | `payment-plan.json` › «emparejamiento exacto previo: tres pagos donde killbill da cuatro» y «los dos algoritmos coinciden»; `ledger.test.ts` › «con el emparejamiento exacto previo nunca hay más pagos que con el voraz simple de killbill» | Diferencia | caso obligatorio de §10.2 punto 1; el resultado de killbill queda documentado en el vector |
| Saldo = pagado − partes ± liquidaciones confirmadas (kb02 RN-22) | `ledger.test.ts` › RF-GAS-34 «propiedad: … los saldos del libro coinciden con la fórmula directa»; `settlements.test.ts` › «el libro cuadra tras cualquier secuencia de operaciones» | Cubierto | |

## 2. `splits.test.ts` (reparto a partes iguales, por líneas y reescalado)

| Caso de killbill (kb02 §7, kb03 RN-54) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| 100 céntimos entre 3 → `[34, 33, 33]` | `splits.json` › «100 entre 3» | Cubierto | |
| Común 17,74 € + exclusiva de user2 7,18 €, importe 24,92 € → `[887, 1605]` | `itemized.json` › «común 1774 + línea de m2 718» | Cubierto | |
| Común 10 € + 3 € de user1 + 5 € de user2 → `[800, 1000]` («líneas exclusivas para ambos») | `itemized.json` › «común 1000 + 300 de m1 + 500 de m2» | Cubierto | |
| Todas las líneas para una persona → `[0, 1500]` | `itemized.json` › «todo de m2» | Cubierto | |
| Sin líneas asignadas: a partes iguales | `itemized.json` › «sin ninguna línea asignada equivale a partes iguales»; `receipt.test.ts` › «RF-GAS-26 CA6: propiedad: líneas sin asignar ⇒ mismo resultado que EQUAL» | Cubierto | |
| Ticket cuya suma no coincide con el total (10,01 frente a 10,00): la suma de partes es el total | `itemized.json` › los cuatro vectores «ticket 10,01 frente a 10,00 …» y «ticket 10,00 frente a 10,01 …» (**nuevos**) | Cubierto; Diferencia en uno | con común y una línea de m2, killbill daba `[299, 701]` (la diferencia entera al primero) y fogarr da `[300, 700]` (prorrateo, RF-GAS-27). Ese gasto, al migrarse, queda `CUSTOM` con `A-ITEMIZED-AS-CUSTOM` |
| Reescalado `CUSTOM` 1000/1000/1000 a 1000 → 334/333/333 | `splits.json` › «CUSTOM 1000/1000/1000 a 1000» | Cubierto | |
| Reescalado con total antiguo 0: reparto equitativo | `splits.json` › «CUSTOM todo a cero pasa a iguales» y «CUSTOM desde total 0 con 4 miembros pasa a iguales entre los cuatro» (**nuevo**) | Cubierto | |
| Reescalado de 4 miembros: se conservan los 4 | `splits.json` › «CUSTOM con 4 miembros: se conservan los cuatro …», «… a la baja …» y «… con una parte a cero …» (**nuevos**) | Cubierto; Diferencia en el redondeo | killbill da la diferencia del suelo al primero (`[101, 200, 300, 400]`, `[252, 249, 249, 249]`); fogarr usa el mayor resto (`[100, 200, 300, 401]`, `[250, 250, 250, 249]`; anexo A.4). `splits.test.ts` › «RF-GAS-17 (propiedad): … ninguna parte se aleja más de N − 1 céntimos» acota la diferencia |
| Espacio de un solo miembro: todo para él aunque haya líneas asignadas (kb03 §10) | `itemized.json` › «un solo participante con líneas asignadas: todo el importe es suyo» (**nuevo**); `splits.json` › «un solo participante» | Cubierto | |
| `hasExclusiveReceiptItems` (decide `ITEMIZED` o `EQUAL`) | `receipt.test.ts` › «es la estrategia ITEMIZED de `computeExpenseSplit`; las demás no miran el desglose» | Diferencia | en fogarr la estrategia la elige el usuario, no se deduce de las líneas |

## 3. `splits-lines.test.ts` (gemelo en céntimos sobre filas guardadas)

| Caso de killbill (kb02 RN-13, kb03 RN-53) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| Las dos implementaciones (JSON en euros y filas en céntimos) dan lo mismo | `receipt.test.ts` › «RF-GAS-17: propiedad: recalcular con el mismo importe y las mismas líneas es la identidad»; `split-draft.test.ts` › «la vista previa usa la misma función que el servidor» | Diferencia | fogarr tiene una sola función en céntimos (`computeItemizedSplit`) para crear, recalcular y previsualizar; no hay gemelo que comparar |
| Línea de importe negativo (promoción): coherente entre ambas | `itemized.json` › «un descuento es una línea negativa» y «descuento asignado y diferencia: se prorratea por subtotal»; `receipt.test.ts` › «propiedad: con descuentos (líneas negativas) las partes suman el importe o el error es SPLIT_NEGATIVE» | Cubierto | |
| Recalcular sin líneas nuevas (editar solo el importe de un `ITEMIZED`) | `receipt.test.ts` › «RF-GAS-17: ITEMIZED se recalcula desde las líneas guardadas»; `expenses-receipts.int.test.ts` › «RF-GAS-26 (CA1, CA3, CA4), RF-GAS-17: `ITEMIZED` real en el servidor» | Cubierto | |

## 4. `splits.check-constraints.test.ts` (adaptado a «nunca negativo»)

| Caso de killbill (kb01 CL-02, CL-03; kb02 §7) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| 1 céntimo entre 2 → `[1, 0]`: un cero es legítimo | `splits.json` › «1 entre 2»; `splits.test.ts` › RF-GAS-11 «con menos céntimos que participantes, los últimos se quedan a cero pero conservan su fila» | Cubierto | |
| Total muy inferior a las líneas: el primero queda en −9900 | `itemized.json` › «importe muy inferior a las líneas: se prorratea y nadie queda negativo» (**nuevo**, killbill `[-9900, 10000]`, fogarr `[0, 100]`) y «una parte negativa es un error» (`SPLIT_NEGATIVE`) | Diferencia | §10.2 punto 1: «adaptado a nunca negativo». Si el prorrateo no basta (descuentos), `SPLIT_NEGATIVE`; el importador bloquea las partes negativas de origen (`B-SPLIT-NEGATIVE`, `import-killbill.test.ts` › «RF-GAS-59 CA3: detecta partes negativas …») |
| Partes nunca negativas (propiedad) | `splits.test.ts` › «RF-GAS-16 … propiedad: Σ partes = importe y ninguna parte es negativa, de 1 a 20 participantes»; `receipt.test.ts` › «propiedad: Σ partes = importe y ninguna parte negativa, de 1 a 8 participantes» | Cubierto | |

## 5. `ledger.test.ts`

| Caso de killbill (kb02 §7) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| Pagador que ya no es miembro: mantiene su entrada y el asiento suma cero | `ledger.test.ts` › «las personas del asiento son pagador ∪ titulares de partes …» (el dominio no filtra por pertenencia); `expenses.int.test.ts` › «RF-GAS-10 CA2, RF-GAS-17 CA2 y CA3, RF-GAS-35 (ex miembros) …» | Cubierto | |
| Entradas con valor cero: se omiten | `ledger.test.ts` › «… y las entradas a cero se omiten» | Cubierto | |
| Libro mayor frente a fórmula: idénticos para un conjunto mixto | `ledger.test.ts` › «propiedad: todo asiento suma cero y los saldos del libro coinciden con la fórmula directa»; `settlements.test.ts` › «propiedad: con secuencias aleatorias …»; `expenses-settlements.int.test.ts` › «RF-GAS-34 CA5, RF-GAS-35 CA1 (propiedad) …» | Cubierto | |
| Espacio de un solo miembro: sin asientos (kb01 CL-06) | `ledger.test.ts` › «RF-GAS-03: un gasto con una única parte por el total de quien paga no genera entradas» | Cubierto | |
| Liquidación de importe 0: se guarda y no genera asientos (kb01 CL-18) | `settlements.test.ts` › «RF-GAS-37 CA2 y CA5: no hay asiento de un pago … de 0 céntimos»; `expenses-settlements.int.test.ts` › «RF-GAS-37 CA2 y CA5: … un importe 0 … responden 422» | Diferencia | fogarr rechaza las liquidaciones de 0 € (pregunta 4 de §11); el importador las omite (`A-SETTLEMENT-ZERO`) |

## 6. `recurring.test.ts` (y `recurring.materialize.test.ts`)

| Caso de killbill (kb05 RN-23 a RN-28) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| `addInterval` con la semántica de `Date`: 31 ene + 1 mes = 3 mar; 29 feb + 1 año = 1 mar | `recurring.test.ts` › «RF-GAS-51 CA2: «cada N meses» también se calcula desde el ancla» y «una serie anual … la del 29 de febrero cae el 28 los años no bisiestos y vuelve al 29» | Diferencia | fogarr calcula desde el ancla con fin de mes (RF-GAS-51 CA2), sin deriva |
| Intervalo desconocido: copia sin cambios | `recurring.test.ts` › «la regla que llega de fuera se valida (unidad conocida, «cada N» de 1 a 99)» | Diferencia | una regla desconocida se rechaza |
| Nunca muta la entrada | `recurring.test.ts` (todas trabajan con fechas civiles inmutables, `"YYYY-MM-DD"`) | No aplica | no hay `Date` mutable |
| Máximo 60 instancias por ejecución (kb01 CL-11) | `recurring.test.ts` › «RF-GAS-51 CA4: como mucho 60 por serie y ejecución»; `expenses-budgets-recurring.int.test.ts` › «RF-GAS-51 CA4: tras un parón largo …» | Cubierto | |
| La instancia copia la plantilla y lleva la fecha programada (RN-25, `recurring.materialize.test.ts`) | `expenses-budgets-recurring.int.test.ts` › «RF-GAS-51 CA1, CA4, CA5: el trabajo crea cada ocurrencia atrasada con su fecha programada, copiando …» | Cubierto | |
| Doble materialización concurrente (kb01 CL-10) | `expenses-budgets-recurring.int.test.ts` › «RF-GAS-51 CA3: ejecuciones simultáneas … no duplican» | Cubierto | |
| Serie sin plantilla: se omite (RN-27, kb01 CL-12) | `import-killbill.test.ts` › «una serie activa sin plantilla queda ENDED con A-SERIES-NO-TEMPLATE» | Diferencia | en fogarr la serie guarda su contenido; no hay plantilla que pueda faltar |

## 7. `receipt.test.ts` (`buildReceiptLineItems`)

| Caso de killbill (kb03 RN-44, RN-59, RN-60) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| Euros (float) a céntimos por línea | `receipt-scan.test.ts` › «RF-GAS-23 (CA6): los importes decimales del modelo pasan a céntimos sin coma flotante»; `receipt-scan.json` › «respuesta correcta: importes decimales a céntimos» e «importes como texto con coma» | Cubierto | |
| Conserva los totales negativos (promociones) | `itemized.json` › «un descuento es una línea negativa»; `itemized.json` (`lineTotals`) › `2 × −150 = −300` | Cubierto | |
| Conserva un asignado válido y deja a `null` uno desconocido | `receipt.test.ts` › «una línea asignada a quien no participa es un error, no una carga silenciosa a otro (CA4)»; `itemized.json` › «asignar una línea a quien no participa es un error» | Diferencia | fogarr responde `RECEIPT_ASSIGNEE_INVALID`; el importador sí lo deja sin asignado (`A-LINE-ASSIGNEE`, `import-killbill.test.ts` › «RF-GAS-59 CA4: una línea asignada a quien no tiene parte …») |
| Descripción recortada (191), cantidad por defecto 1, `price`/`total` de reserva | `receipt.test.ts` › «RF-GAS-25: desglose editable» (normaliza y rechaza lo que no cabe); `receipt-draft.test.ts` › «la cantidad se teclea con coma o punto; vacía vale 1» | Cubierto (con otros límites) | fogarr: descripción hasta 200 y cantidad con tres decimales (`lineTotals`) |
| Entrada que no es una lista → `[]` | `receipt-scan.json` › «una lista en la raíz», «respuesta vacía» | Cubierto | |

## 8. `receipt-ocr-ai.test.ts` (15 tests en killbill)

`docs/killbill/03-tickets-ocr.md` cita por su nombre ocho de los quince; los otros siete cubren
las reglas RN-24 a RN-30, que se mapean al final.

| Caso de killbill | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| «uses Gemini without calling OpenRouter» | `ocr.test.ts` › «RF-GAS-22: cadena de proveedores › CA1: si el primero responde bien, no se llama al segundo»; `expenses-receipts.int.test.ts` › «RF-GAS-22 (CA1, CA2): la cadena va en orden …» | Cubierto | |
| «can use OpenRouter when Gemini is not configured» | `env.test.ts` (`apps/server/src/core/config/`) › «RF-GAS-22: la lista es ordenada …» y «un proveedor listado sin su configuración no arranca» | Diferencia | la cadena la fija `FOGARR_OCR_PROVIDERS`; no se salta en silencio un proveedor sin clave |
| «falls back after a Gemini HTTP error» | `ocr.test.ts` › «CA2: error HTTP en el primero hace que se pruebe el segundo» | Cubierto | |
| «falls back after … invalid JSON» | `ocr.test.ts` › «CA2: JSON no reparable …» y «CA2: texto que no es JSON …» | Cubierto | |
| «falls back after … empty response» | `ocr.test.ts` › «CA2: respuesta vacía …» | Cubierto | |
| «falls back after … total without line items» | `ocr.test.ts` › «CA2: total sin líneas …»; `receipt-scan.json` › «total mayor que cero sin líneas: fallo del proveedor» | Cubierto | |
| Gemini recibe el esquema sin `additionalProperties`; OpenRouter, completo (2 tests) | `ocr.test.ts` › «gemini: … esquema sin `additionalProperties`», «openrouter: … esquema completo con `strict: true`»; `receipt-scan.test.ts` › «RF-GAS-23 (CA5): … es estricto para OpenRouter y `openai-compatible` y sin `additionalProperties` para Gemini» | Cubierto | |
| «accepts an empty receipt with a zero total» | `receipt-scan.json` › «sin líneas y total 0: no parece un ticket»; `ocr.test.ts` › «RF-GAS-23 (CA4): sin líneas y total 0 es EMPTY, no un fallo» | Diferencia | no es un fallo (como en killbill), pero el resultado es `EMPTY`, no un ticket vacío |
| «repairs a response truncated after a complete item» (RN-25) | `receipt-scan.json` › «JSON truncado: se repara tras la última línea completa y queda PARTIAL»; `ocr.test.ts` › «RF-GAS-23 (CA1): un JSON truncado se repara …» | Cubierto | fogarr además lo marca `PARTIAL` |
| Vallas de Markdown (RN-24) | `receipt-scan.json` › «vallas de Markdown»; `receipt-scan.test.ts` › «las vallas se quitan también si la respuesta se cortó» | Cubierto | |
| Un número en forma de cadena invalida la respuesta (RN-26) | `receipt-scan.json` › «una línea con un importe no numérico invalida la respuesta» e «importes como texto con coma» | Diferencia | fogarr acepta importes como texto decimal y los convierte sin coma flotante (RF-GAS-23 CA6) |
| `store` y `category` tolerantes (RN-27) | `receipt-scan.test.ts` › «tipos inesperados en tienda, fecha y categoría se toleran» | Cubierto | |
| No se comprueba que las líneas sumen el total (RN-30) | `receipt-scan.json` › «no se exige que las líneas sumen el total: se informa la diferencia» | Cubierto | |
| Registro con los 300 primeros caracteres del error (RN-19) | `ocr.test.ts` › «RF-GAS-22 (CA4): qué se registra de un fallo» | Cubierto | fogarr además sanea claves e imágenes |

## 9. `bank-csv.test.ts`

| Caso de killbill (kb05 RN-42 a RN-48) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| `parseDateISO`: separadores `/ - .`, 3 partes, año de 2 dígitos → `20xx`, rangos | `bank-csv.test.ts` › `parseBankDate (RF-GAS-53 CA1)` | Cubierto | fogarr además rechaza fechas imposibles (31 de febrero) |
| `parseSignedCents`: paréntesis o `-` = negativo; miles; `Math.round(euros × 100)` | `bank-csv.test.ts` › `parseBankAmount: céntimos enteros, sin coma flotante` y «los céntimos que la coma flotante estropearía salen exactos» | Cubierto | sin coma flotante |
| `normalizeRow`: fecha, importe o concepto inválidos → error de la fila; importe 0 nunca es gasto | `bank-csv.test.ts` › «RF-GAS-53: las filas inválidas se informan con su motivo, sin abortar» | Cubierto | |
| Signo configurable (`negative`/`positive`) | `bank-csv.test.ts` › «con «los positivos son gastos» se invierte el criterio» | Cubierto | |
| Autodetección de columnas por cabecera | `bank-csv.test.ts` › «detección del mapeo (RF-GAS-53)» | Cubierto | |
| Huella `sha256(usuario|fecha|céntimos|concepto)` y deduplicación (RN-48) | `bank-csv.test.ts` › `importFingerprintSources (RF-GAS-53 CA2 y CA3)`, «RF-GAS-53 CA4: la huella de un concepto con espacios dobles es la de killbill»; `expenses-csv-analytics.int.test.ts` › «RF-GAS-53 CA2: reimportar …» | Cubierto; Diferencia | dos movimientos idénticos del mismo lote ya no colapsan (`|1`, `|2`; kb01 CL-14) |

## 10. `csv.test.ts` (exportación)

| Caso de killbill (kb05 RN-52, RN-53) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| `escapeCsvField`: prefijo `'` ante `= + - @`, tabulador o retorno de carro | `csv-export.test.ts` › «neutralizeFormula y csvCell (RF-GAS-54 CA3)» | Cubierto | |
| Comillas RFC 4180 (coma, comillas, salto de línea) | `csv-export.test.ts` › «RF-GAS-54: comillas según RFC 4180 …» y «una fórmula con comillas y separadores queda neutralizada Y entrecomillada» | Cubierto | |
| Columnas `fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas` | `csv-export.test.ts` › «RF-GAS-54: cabecera con las siete columnas de paridad, etiquetas y las partes» | Cubierto | fogarr añade etiquetas y una columna por miembro |
| Líneas con `\n`, sin BOM | `csv-export.test.ts` › «una línea acaba en CRLF», «la marca BOM es U+FEFF» | Diferencia | CRLF y BOM para Excel (RF-GAS-54 CA4) |

## 11. `category-crud.test.ts`

| Caso de killbill (kb05 RN-05 a RN-10) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| Borrar con reasignación; presupuesto que chocaría → 409 `BUDGET_CONFLICT` (RN-09, kb01 CL-17) | `expenses-budgets-recurring.int.test.ts` › «RF-GAS-46: borrar una categoría reapunta … si el destino ya tiene un presupuesto que solapa, 409 BUDGET…» | Cubierto | |
| Validación del alta: etiqueta, `key` y su patrón, reservadas, emoji de un grafema, icono, color de la paleta | `categories.test.ts` › RF-GAS-45 «la key sale del nombre …», «una key reservada … es RESERVED_KEY», «nombre de 1 a 40, emoji de exactamente un grafema, icono del registro y color de la paleta» | Cubierto | |
| `key` duplicada → 409; edición solo visual; reordenar | `expenses.int.test.ts` › «RF-GAS-45: crear, editar, duplicar y reordenar categorías personalizadas, con cada error y su código» | Cubierto | |
| Duplicar: `<key>-copia`, `-copia-2`… sin pasar de 40 | `categories.test.ts` › «duplicar da <key>-copia, y -copia-2, -copia-3…» | Cubierto | |

## 12. `category-read.test.ts`

| Caso de killbill (kb05 RN-01, RN-12, RN-13) | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| Conjunto efectivo = sistema ∪ personalizadas; la personalizada sustituye; orden `(sortOrder, key)` | `categories.test.ts` › «RF-GAS-44: … es sistema ∪ personalizadas …» | Cubierto | |
| Paleta de 20 colores e iconos de killbill | `categories.test.ts` › «RF-GAS-45 CA1: la paleta es exactamente la de killbill (20 colores) y todo icono de killbill se admite» | Cubierto | |
| Las 8 claves de sistema | `categories.test.ts` › «las 11 claves de sistema son las 8 de killbill más pets, vehicle y home» | Cubierto | |

## 13. `currency` (portado a `@fogarr/core`) y `ocr_parser`

| Caso de killbill | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| `toCents` / conversión a céntimos | `money.test.ts` › `toCents` «acepta coma o punto», «completa los decimales que faltan», «lanza con más de 2 decimales …» | Cubierto | |
| De céntimos a euros y formateo | `money.test.ts` › `fromCents`, `formatMoney` «formatea con el idioma del usuario» | Cubierto | |
| `ocr_parser.test.ts` | — | No aplica | código muerto en killbill; §10.2 punto 1 lo excluye |

## 14. Casos que §10.2 punto 1 añade a los de killbill

| Caso | Prueba o vector de fogarr | Estado | Nota |
|---|---|---|---|
| 3, 4 y 5 miembros | `splits.json` › «3 de un hogar de 5», «importe máximo entre 7» y los reescalados de 4 (**nuevos**); `itemized.json` › «900 asignados a 3 de 4»; `money.test.ts` › «invariante … (3, 4 y 5 miembros)»; `apps/web/e2e/expenses/many-members.spec.ts` › «CE-05 … cinco miembros …» | Cubierto | |
| `PERCENT` | `splits.json` › «33,33 / 33,33 / 33,34 %», «PERCENT con sus puntos»; `splits.test.ts` › RF-GAS-13 | Cubierto | |
| `SHARES` | `splits.json` › «pesos 2/2/1», «SHARES con sus pesos»; `splits.test.ts` › RF-GAS-14 | Cubierto | |
| Líneas con varios asignados | `itemized.json` › «900 asignados a 3 de 4», «las líneas del mismo grupo de asignados se suman antes de repartir», «el céntimo sobrante de una línea va al primero de SUS asignados» | Cubierto | |
| Prorrateo de la diferencia | `itemized.json` › vectores RF-GAS-27 (propina, mayor resto, subtotales a cero o negativos, 10,01 frente a 10,00) | Cubierto | |
| Plan de pagos | `payment-plan.json`; `ledger.test.ts` › RF-GAS-36 (propiedad N − 1 y sobre saldos proyectados) | Cubierto | |
| Tutores (RF-GAS-19) | — | Hueco | RF-GAS-19 es v1 (pregunta 2 de §11); no hay código ni prueba |

## 15. Otros casos de killbill fuera de la lista

`docs/killbill/02-reparto-saldos-liquidaciones.md` §7 cita también pruebas de rutas y del editor
de reparto que §10.2 punto 1 **no** manda portar. Se dejan aquí para que no se pierdan:

| Caso de killbill | Prueba de fogarr | Estado |
|---|---|---|
| `split-editor.test.ts`: porcentajes que no suman 100, favor sin beneficiario, importes que no cuadran | `split-draft.test.ts` › RF-GAS-12 CA1, RF-GAS-13, RF-GAS-15; `splits.test.ts` › RF-GAS-12, RF-GAS-13, RF-GAS-15 | Cubierto |
| `expenses/[id]/route.test.ts`: editar importe con `EQUAL`, `EXCLUSIVE` y `CUSTOM` | `expenses.int.test.ts` › «RF-GAS-04 CA2, RF-GAS-17: cambiar el importe sin enviar reparto reaplica la estrategia guardada …» | Cubierto |
| ídem: `customSplits` con un no miembro → 400 | `expenses.int.test.ts` › «RF-GAS-12: … de un no miembro → 422 con su código» | Cubierto |
| ídem: cambio de pagador vuelve a publicar el asiento | `expenses.int.test.ts` › «RF-GAS-04 CA1: cambiar solo quien paga …» | Cubierto |
| ídem: ex miembro que «posee» un gasto → 403 al borrar | `expenses.int.test.ts` › «RF-GAS-04 CA4, RF-GAS-05 CA1 (permisos por rol …)» | Diferencia (permisos por rol) |
| ídem: borrar plantilla recurrente frente a instancia | `expenses-budgets-recurring.int.test.ts` › «RF-GAS-51 CA8, RF-GAS-05 CA3 …» | Cubierto |
| `share/route.test.ts` (pasar a compartido) | — | Hueco (RF-GAS-08 es v1) |
| `settle/[id]/status/route.test.ts`: confirmar quien no es acreedor, reactuar sobre una confirmada, `PENDING → PENDING`, otro espacio | `settlements.test.ts` › RF-GAS-38 a RF-GAS-41; `expenses-settlements.int.test.ts` › «RF-GAS-38, RF-GAS-34: solo el receptor confirma (otro → 403)», «RNF-NUC-01 (liquidaciones, identificadores cruzados) …» | Cubierto |

## 16. Huecos y avisos

- **Tutores (RF-GAS-19)** y **pasar a compartido (RF-GAS-08)**: sin prueba porque son v1.
- Las siete pruebas de `receipt-ocr-ai.test.ts` que `docs/killbill` no nombra se mapean por sus
  reglas (RN-24 a RN-30); si aparece el código de killbill conviene contrastarlas una a una.
- D7 está aplicada (`CUSTOM` guarda lo tecleado y reescala desde ahí, RF-GAS-17 CA4 y CA5;
  `docs/cambios/2026-12-11-gastos-custom-recuerda-lo-tecleado.md`): los vectores de reescalado
  `CUSTOM` con `inputValues` a `null` describen el caso sin valor tecleado (gastos migrados o
  antiguos) y llevan en `expectedInputValues` lo que queda guardado como tecleado; «CUSTOM
  reescala desde lo tecleado, no desde las partes» cubre el caso con valor.
