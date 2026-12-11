# Gastos: presupuestos sin solapes, pertenencia congelada y reintentos por huella

- **Estado:** aplicado (PR pendiente de número)

## Por qué

Tres carreras del informe de Gastos para el MVP (§3.4, §3.7 y §3.8), todas de severidad baja,
que el usuario pidió cerrar para priorizar la consistencia de los cálculos:

- **Presupuestos** (conc-3): `lockRules` bloqueaba con `FOR UPDATE` las reglas que ya
  existían, pero no los huecos. Dos presupuestos fijados a la vez en una categoría sin reglas
  (o desde meses distintos) podían dejar dos reglas abiertas que se solapan. Lo mismo al borrar
  una categoría hacia otra mientras alguien fijaba el presupuesto del destino.
- **Miembros** (conc-5): la clave ajena del pagador y de las partes solo impide borrar la
  fila del miembro, no cambiar su estado. Un gasto que se cruzaba con la baja de quien paga
  quedaba a nombre de alguien que ya había salido.
- **Reintento del alta** (conc-6): el reenvío con el mismo `id` de cliente se comparaba con el
  estado ACTUAL del gasto y después de `requireActiveHousehold`. Si alguien lo había editado o
  el hogar había pasado a `SETTLING`, la cola de la aplicación recibía 409 por un alta que sí
  se había guardado.

## RF afectados

- `RF-GAS-01`: cambia CA6 (la huella de la entrada original) y nace CA7 (pertenencia congelada).
- `RF-GAS-46`: nace CA3 (borrado simultáneo con un presupuesto del destino).
- `RF-GAS-49`: nace CA6 (las reglas de una categoría nunca se solapan).
- `RF-GAS-37` CA6: solo se aclara que las liquidaciones no guardan huella.
- §4.2 de `02-gastos.md`: columna `expenses_expense.clientInputHash`.

## Alcance

- **Núcleo** (`core/db/tenant.ts`): `TenantDb.lockKey(key)`, un `pg_advisory_xact_lock`
  sobre `hashtextextended("<hogar>:<clave>", 0)`. Solo dentro de una transacción; dos hogares
  nunca se esperan por la misma clave. Es la forma de bloquear un hueco con `ctx.db` sin SQL
  crudo en el módulo.
- **Esquema**: migración `expenses/0009_expense_client_input_hash.sql` (columna nula con
  CHECK de 64 hexadecimales). Sin EXCLUDE en `expenses_budget` (no aprobado).
- **Servidor** (`modules/expenses/server/`):
  - `locks.ts`: `budgetLockKey(categoryId)` y `lockActiveMembers(tx)`.
  - `setBudget` y `removeBudget` toman la clave de la categoría ANTES de leer la categoría y
    sus reglas; `removeCategory` toma las dos claves (origen y destino) en orden fijo.
  - `createExpense` y `updateExpense` llaman a `lockActiveMembers` antes de leer a los
    miembros: `FOR KEY SHARE` del hogar (mismo orden que las escrituras del núcleo, que
    bloquean el hogar y después `core_member`; sin él, una baja y un alta se interbloquean
    por la clave ajena `householdId`) y `FOR SHARE` de los miembros activos.
  - `createExpense` calcula la huella (`creation-fingerprint.ts`: sha256 de la entrada sin `id`
    ni hogar, claves ordenadas, sin campos ausentes), la guarda y, si el `id` ya existe, compara
    con ella ANTES de `requireActiveHousehold`. Sin huella (gastos anteriores), como antes.

## Fuera de alcance

- Liquidaciones y materialización de recurrentes: también validan miembros activos y no
  bloquean; no estaban en el encargo.
- El estado del hogar (`SETTLING`) leído del contexto al principio de la petición: un gasto
  que empieza justo antes del cambio de estado puede guardarse después.
- Hogar archivado: el núcleo rechaza toda escritura antes de llegar a Gastos (RF-NUC-25),
  también el reenvío de un alta ya guardada.

## Decisiones conservadoras PENDIENTES DE CONFIRMAR

1. La huella es estricta: cualquier diferencia en lo que la petición envía (valores del
   reparto, espacios de la nota, orden de `tagIds` o de las líneas del ticket) es otra alta y
   responde 409. Antes solo se comparaban algunos campos (los participantes, sin sus valores, y
   los totales de las líneas). La cola reenvía siempre el mismo cuerpo, así que no la afecta.
2. Se bloquean TODOS los miembros activos, no solo pagador y participantes: quién participa no
   se sabe hasta haber leído a los miembros (reparto predeterminado). Una baja o un cambio de
   rol esperan a los gastos en curso del hogar (milisegundos).

## Tareas

- [x] `TenantDb.lockKey` con su prueba (`tenant.int.test.ts`) y la lista de claves de `tenant.test.ts`.
- [x] Migración, `pnpm db:types` y `schema.ts`.
- [x] Servicios de presupuestos, categorías y gastos.
- [x] `docs/spec/02-gastos.md`, este documento y `AGENTS.md`.

## Verificación

- Integración, con la carrera fijada por la prueba (una transacción aparte retiene el bloqueo
  y la prueba espera a ver las sesiones bloqueadas en `pg_stat_activity`; sin el arreglo, nadie
  espera y la prueba falla):
  - `expenses-budgets-recurring.int.test.ts`: `RF-GAS-49 CA6` (dos presupuestos simultáneos y
    una ráfaga de fijar y quitar, sin solapes) y `RF-GAS-46 CA3` (borrado frente a presupuesto
    del destino; presupuesto de la categoría que se borra → 404).
  - `expenses.int.test.ts`: `RF-GAS-01 CA7, RF-GAS-04 CA3` (alta y edición frente a una baja
    sin confirmar → 422), `RF-GAS-01 CA7, RF-NUC-38` (bajas por la API a la vez que altas, sin
    interbloqueos) y `RF-GAS-01 CA6` (huella: tras editar, en `SETTLING`, claves en otro orden,
    gastos sin huella).
- `pnpm check` y `pnpm build` en verde.
