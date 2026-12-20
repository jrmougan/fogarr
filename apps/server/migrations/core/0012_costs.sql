-- Núcleo: garantías del enlace «gasto asociado» (docs/cambios/2026-12-20-costes-y-gasto-asociado.md;
-- RF-NUC-126 a RF-NUC-129). La tabla `core_cost` existe desde 0001_init y hasta hoy no la
-- escribía nadie: está vacía en toda instalación.
--
-- `LINKED` si y solo si hay proveedor e identificador; en `UNLINKED` y `DETACHED`, ninguno de los dos.
ALTER TABLE "core_cost" ADD CONSTRAINT "core_cost_provider_check" CHECK (
    ("status" = 'LINKED' AND "providerModule" IS NOT NULL AND "providerRefId" IS NOT NULL)
    OR ("status" <> 'LINKED' AND "providerModule" IS NULL AND "providerRefId" IS NULL)
);

-- Un gasto es de un solo coste. Sustituye al índice normal de las mismas columnas.
DROP INDEX "core_cost_householdId_providerModule_providerRefId_idx";
CREATE UNIQUE INDEX "core_cost_householdId_providerModule_providerRefId_key" ON "core_cost" ("householdId", "providerModule", "providerRefId") WHERE "providerRefId" IS NOT NULL;
