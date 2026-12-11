-- Gastos: huella de la entrada original de un alta con `id` de cliente
-- (docs/cambios/2026-12-11-gastos-concurrencia.md). Especificación: docs/spec/02-gastos.md,
-- RF-GAS-01 CA6.

-- expenses_expense: huella del alta
-- sha256 (hex) de la entrada del alta tal como llegó, sin `id` ni hogar y con las claves
-- ordenadas (`creationFingerprint`). Solo la llevan los gastos creados con `id` de cliente
-- desde esta migración; los demás, NULL (un reenvío de esos se sigue comparando con el
-- estado actual del gasto). Un reenvío con el mismo `id` se compara con ella, no con lo que
-- el gasto sea después de editarlo. No se edita nunca y no entra en la API.
-- CHECK: 64 dígitos hexadecimales en minúscula.
ALTER TABLE "expenses_expense" ADD COLUMN "clientInputHash" TEXT;
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_clientInputHash_check" CHECK ("clientInputHash" IS NULL OR "clientInputHash" ~ '^[0-9a-f]{64}$');
