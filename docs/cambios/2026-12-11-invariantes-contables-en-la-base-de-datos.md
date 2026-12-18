# Invariantes contables también en la base de datos y `fogarr verify-ledger`

- **Estado:** aplicado (PR #56)

## Por qué

Las invariantes 1 y 2 de `02-gastos.md` §4.4 (Σ partes = importe; Σ entradas de un asiento = 0)
solo las garantizaba el servicio. Un camino futuro o una edición a mano podrían descuadrar el
libro sin que nada lo impidiera, y no había forma de revisar un libro guardado. Es la mejora
3.2 del análisis de Gastos para el MVP.

## RF afectados

- `RF-GAS-34`: nuevo CA7 (la base de datos respalda las invariantes y existe
  `fogarr verify-ledger`); se edita en `docs/spec/02-gastos.md` en este cambio, junto con §4.2
  (`accountId` pasa a `Restrict`, CHECK de origen y de `resolvedAt`) y una nota en §4.4.

## Alcance

- **Esquema** (`apps/server/migrations/expenses/0010_ledger_invariants.sql`; `schema.ts` no
  cambia, porque ni los disparadores ni los CHECK llegan a los tipos):
  - Disparadores de restricción `DEFERRABLE INITIALLY DEFERRED`, por fila, que al COMMIT
    exigen Σ partes = importe del gasto (al insertar un gasto, al cambiar su importe y al
    insertar, borrar o cambiar una parte) y Σ entradas = 0 con al menos una entrada (al
    insertar un asiento y al insertar, borrar o cambiar una entrada). Un gasto o asiento que ya
    no existe al COMMIT no se comprueba: así funcionan el borrado del gasto (no hay borrado
    lógico; partes y asiento caen en cascada), la republicación del asiento (borrar y volver a
    insertar) y el borrado de un hogar. Error `23514` con la restricción
    `expenses_split_sum_check` o `expenses_ledger_transaction_balanced_check`.
  - `CHECK ((kind = 'EXPENSE') = (expenseId IS NOT NULL))` y
    `CHECK ((kind IN ('SETTLEMENT','SETTLEMENT_VOID')) = (settlementId IS NOT NULL))`.
  - `expenses_ledger_entry.accountId`: de `CASCADE` a `RESTRICT`. Borrar un hogar sigue
    funcionando: las entradas caen por su propia clave a `core_household` en la misma cascada,
    antes de que PostgreSQL compruebe la de la cuenta (probado).
  - `CHECK (status = 'PENDING' OR resolvedAt IS NOT NULL)` en `expenses_settlement`.
- **CLI**: `fogarr verify-ledger [--household <id>]…` (`apps/server/scripts/verify-ledger/`):
  por hogar, en una transacción `REPEATABLE READ` de solo lectura, regenera el libro con
  `expenseLedgerEntries` y `settlementLedgerEntries` del dominio (las mismas que publican) y lo
  compara por `dedupeKey`: `SPLIT_SUM`, `UNBALANCED`, `MISSING`, `UNEXPECTED` y `MISMATCH`
  (tipo, importe, fecha, origen o entradas). Solo ids, claves y céntimos; nunca nombres. Sale
  con 0 si cuadra, 1 si hay diferencias y 3 si la orden está mal escrita.
- **Pruebas**: las de integración de Gastos y del importador pasan también por
  `verify-ledger` al comprobar invariantes.

## Comprobación previa de los datos existentes

Con las restricciones puestas se ejecutó toda la integración (Gastos, recurrentes, CSV,
liquidaciones, núcleo e importador de killbill contra MySQL 8.0): ningún camino legítimo las
incumple y no se ha descartado ninguna. Solo fallaron preparaciones de pruebas que insertaban
gastos sin partes o con las partes en otra transacción (`tenant.int.test.ts`,
`expenses-csv-analytics.int.test.ts`): ahora usan una transacción. La prueba de
`LEDGER_INCONSISTENT` desactiva el disparador (`withTriggersDisabled`) para reproducir un libro
anterior a la migración.

**Rendimiento** (PostgreSQL 18 local, 10 000 gastos de dos partes con sus asientos en una
transacción): el COMMIT pasa de 1 ms a ~0,95 s (unos 16 µs por evento, con índices ya
existentes); un alta suelta, < 0,1 ms; borrar ese hogar, 554 → 600 ms. Los cambios que no tocan
importes no encolan nada.

## Fuera de alcance

- Revisar las filas ya guardadas al migrar: los disparadores solo actúan sobre lo que se
  escriba después; lo anterior se revisa con `fogarr verify-ledger`.
- Corregir el libro: `verify-ledger` no escribe; un «`--fix`» queda para otra propuesta.
- Un libro de solo inserción con asientos de ajuste (RF-GAS-34 CA6).
- El CHECK `seriesId`/`occurrenceDate` (descartado: `ON DELETE SET NULL` es intencionado).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **No validar lo existente al migrar.** Para que ninguna instalación quede sin arrancar por
   un dato antiguo, la migración no comprueba las filas previas; `verify-ledger` las revisa.
2. **Asiento sin entradas = error** (además de Σ ≠ 0): lo pide la invariante 3 («si todas las
   entradas serían cero no se crea transacción»), aunque el encargo solo citaba la suma.
3. **Códigos de salida** de `verify-ledger`: 1 con diferencias y 3 con un error de uso, como el
   resto de la CLI.
4. **Un error de estas restricciones llega como 500 genérico**: solo lo provocaría un fallo
   del servidor, que valida lo mismo antes con su error tipado.

## Tareas

- [x] Migración `expenses/0010_ledger_invariants.sql` y `pnpm db:types:check`.
- [x] `fogarr verify-ledger` con pruebas unitarias de la comparación.
- [x] Integración: rechazo al COMMIT (partes, asiento descuadrado o vacío), CHECK, RESTRICT,
      borrado del hogar y la orden con salida 1/0 sin escribir.
- [x] `docs/spec/02-gastos.md` (RF-GAS-34 CA7, §4.2 y §4.4) y `AGENTS.md`.

## Verificación

- `pnpm check`, `pnpm build` y `pnpm test:int` (con MySQL para el importador) en verde.
- `src/expenses-ledger-invariants.int.test.ts` y `scripts/verify-ledger/compare.test.ts` citan
  `RF-GAS-34 CA7`.
