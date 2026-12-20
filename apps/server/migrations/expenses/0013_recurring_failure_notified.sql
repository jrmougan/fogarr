-- Gastos: cuándo se avisó del último fallo de una serie (RF-GAS-51 CA13, RF-GAS-60 CA4;
-- docs/cambios/2026-12-20-arreglos-nucleo-gastos-listas.md). Nula en toda fila existente, a
-- propósito: una serie que ya estaba marcada (`failureCode`) nunca avisó, y la siguiente pasada
-- del trabajo lo hace una vez. Vive en la serie y no en el aviso porque éste se borra a los
-- 90 días. Solo cuenta mientras haya `failureCode`: no se limpia al recuperarse la serie.
ALTER TABLE "expenses_recurring_series" ADD COLUMN "failureNotifiedAt" TIMESTAMPTZ(3);
