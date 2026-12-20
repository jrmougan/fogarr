-- Gastos: un solo gasto por entidad de origen (docs/cambios/2026-12-20-costes-y-gasto-asociado.md;
-- RF-GAS-57, RF-NUC-127). Es la red de seguridad de la idempotencia de `CostProvider.create`:
-- dos peticiones a la vez no pueden crear dos gastos del mismo coste. Hasta hoy nadie
-- escribía `origin*` (nulas en toda fila). Sustituye al índice normal de las mismas columnas.
DROP INDEX "expenses_expense_householdId_originModule_originType_origin_idx";
CREATE UNIQUE INDEX "expenses_expense_householdId_origin_key" ON "expenses_expense" ("householdId", "originModule", "originType", "originId") WHERE "originId" IS NOT NULL;
