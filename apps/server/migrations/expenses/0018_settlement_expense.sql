-- Gastos: pago enlazado con un gasto (RF-GAS-79). Especificación: docs/spec/02-gastos.md;
-- propuesta: docs/cambios/2027-01-01-pago-de-un-gasto.md.

-- expenses_settlement: el gasto que se paga
-- Solo informa: no cambia el asiento ni el saldo. Al borrar el gasto, el pago se queda sin enlace.
ALTER TABLE "expenses_settlement" ADD COLUMN "expenseId" TEXT;
CREATE INDEX "expenses_settlement_householdId_expenseId_idx" ON "expenses_settlement" ("householdId", "expenseId");
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE SET NULL ("expenseId") ON UPDATE CASCADE;
