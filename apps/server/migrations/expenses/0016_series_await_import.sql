-- Gastos: las series que vinieron de killbill esperan al cambio definitivo (RF-GAS-59). Especificación:
-- docs/spec/02-gastos.md; propuesta: docs/cambios/2026-12-24-importador-solo-killbill-crea.md.

-- expenses_recurring_series."awaitsImport"
-- Sus gastos los crea killbill y llegan con cada importación: el trabajo de recurrentes no la toca. La pone el
-- importador y la quita `fogarr import-killbill --finalize`. Una serie creada en fogarr nunca la lleva.
ALTER TABLE "expenses_recurring_series" ADD COLUMN "awaitsImport" BOOLEAN NOT NULL DEFAULT false;

-- expenses_shared_expense."seriesId", "occurrenceDate"
-- De qué serie y fecha era el gasto que se pasó: si lo había creado fogarr, el de killbill para esa fecha tiene otro
-- identificador, y sin esto volvería al hogar personal. Sin clave foránea: es un rastro.
ALTER TABLE "expenses_shared_expense" ADD COLUMN "seriesId" TEXT;
ALTER TABLE "expenses_shared_expense" ADD COLUMN "occurrenceDate" DATE;

-- Instalaciones que ya importaron y no han hecho el cambio definitivo: sus series, por los identificadores que guarda la
-- importación. Lo que fogarr no pudo crear de ellas deja de estar pendiente. `updatedAt` no se mueve: nadie las ha cambiado.
UPDATE "expenses_recurring_series"
SET "awaitsImport" = true, "failureCode" = NULL, "failedAt" = NULL, "failureNotifiedAt" = NULL
WHERE "id" IN (
    SELECT jsonb_array_elements_text("value" -> 'ids' -> 'expenses_recurring_series')
    FROM "core_instance_setting"
    WHERE "key" = 'import.killbill' AND COALESCE(("value" ->> 'sealed')::boolean, false) = false
);
