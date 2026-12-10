-- Gastos, quinta rebanada (docs/cambios/2026-12-10-gastos-csv-y-analitica.md): importación de
-- CSV bancario. Especificación: docs/spec/02-gastos.md, RF-GAS-53 y apartado 4.2.
--
-- La tabla lleva junto a ella sus CHECK, índices, claves foráneas y su política RLS, escrita
-- sin exigirla (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL
-- SECURITY`).

-- expenses_import_tombstone
-- Huella de un gasto importado que ya no está en este hogar: se pasó a un hogar compartido
-- (RF-GAS-08 CA7, v1) o lo dejó así la migración desde killbill. La importación la consulta
-- igual que las huellas de los gastos (RF-GAS-53 CA2), para que reimportar el mismo extracto
-- no vuelva a crear ese gasto. Hoy solo se LEE: nadie la escribe todavía.
-- `movedExpenseId` no lleva clave foránea: el gasto ya está en otro hogar.
CREATE TABLE "expenses_import_tombstone" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- sha256 en hexadecimal, como `expenses_expense.importFingerprint`.
    "importFingerprint" TEXT NOT NULL,
    "movedExpenseId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_import_tombstone_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_import_tombstone_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_import_tombstone_householdId_importFingerprint_key" UNIQUE ("householdId", "importFingerprint"),
    CONSTRAINT "expenses_import_tombstone_fingerprint_check" CHECK ("importFingerprint" ~ '^[0-9a-f]{64}$')
);
ALTER TABLE "expenses_import_tombstone" ADD CONSTRAINT "expenses_import_tombstone_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_import_tombstone_household_isolation" ON "expenses_import_tombstone"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
