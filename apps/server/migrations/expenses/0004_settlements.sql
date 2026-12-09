-- Gastos, segunda rebanada (docs/cambios/2026-12-10-gastos-liquidaciones.md): liquidaciones
-- (pagos entre miembros) y su asiento en el libro mayor.
-- Especificación: docs/spec/02-gastos.md, apartados 3.5 y 4.2.
--
-- La tabla lleva junto a ella sus CHECK, índices, claves foráneas (compuestas
-- `("householdId", <id>)`) y su política RLS, escrita sin exigirla
-- (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL SECURITY`).

CREATE TYPE "expenses_settlement_status" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED', 'CANCELLED', 'VOIDED');
CREATE TYPE "expenses_settlement_method" AS ENUM ('CASH', 'BIZUM', 'TRANSFER', 'OTHER');

-- expenses_settlement
-- Pago a cuenta de `fromMemberId` (deudor) a `toMemberId` (receptor): reduce la deuda neta,
-- no salda gastos concretos. Solo las `CONFIRMED` tienen asiento en el libro mayor.
-- CHECK: deudor y receptor distintos; amountCents > 0 (no existen liquidaciones de 0 €);
-- una liquidación pendiente no tiene quién la resolvió ni cuándo.
-- Los miembros son RESTRICT: quien figura en un pago no se borra (un ex miembro conserva su fila).
CREATE TABLE "expenses_settlement" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "fromMemberId" TEXT NOT NULL,
    "toMemberId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    -- Copia de `Household.currency` al crear.
    "currency" TEXT NOT NULL,
    -- Fecha civil del pago.
    "date" DATE NOT NULL,
    "method" "expenses_settlement_method" NOT NULL DEFAULT 'CASH',
    "status" "expenses_settlement_status" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(500),
    "rejectionReason" VARCHAR(500),
    "createdByMemberId" TEXT,
    "resolvedByMemberId" TEXT,
    "resolvedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_settlement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_settlement_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_settlement_members_check" CHECK ("fromMemberId" <> "toMemberId"),
    CONSTRAINT "expenses_settlement_amount_check" CHECK ("amountCents" > 0),
    CONSTRAINT "expenses_settlement_pending_check" CHECK ("status" <> 'PENDING' OR ("resolvedAt" IS NULL AND "resolvedByMemberId" IS NULL))
);
CREATE INDEX "expenses_settlement_householdId_date_id_idx" ON "expenses_settlement" ("householdId", "date" DESC, "id" DESC);
CREATE INDEX "expenses_settlement_householdId_status_idx" ON "expenses_settlement" ("householdId", "status");
CREATE INDEX "expenses_settlement_householdId_toMemberId_status_idx" ON "expenses_settlement" ("householdId", "toMemberId", "status");
CREATE INDEX "expenses_settlement_householdId_fromMemberId_idx" ON "expenses_settlement" ("householdId", "fromMemberId");
CREATE INDEX "expenses_settlement_householdId_createdByMemberId_idx" ON "expenses_settlement" ("householdId", "createdByMemberId");
CREATE INDEX "expenses_settlement_householdId_resolvedByMemberId_idx" ON "expenses_settlement" ("householdId", "resolvedByMemberId");
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_fromMemberId_fkey" FOREIGN KEY ("householdId", "fromMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_toMemberId_fkey" FOREIGN KEY ("householdId", "toMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
ALTER TABLE "expenses_settlement" ADD CONSTRAINT "expenses_settlement_resolvedByMemberId_fkey" FOREIGN KEY ("householdId", "resolvedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("resolvedByMemberId") ON UPDATE CASCADE;
CREATE POLICY "expenses_settlement_household_isolation" ON "expenses_settlement"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_ledger_transaction: asiento de una liquidación (RF-GAS-34)
-- `settlement:<id>:confirm` al confirmarla y `settlement:<id>:void` al anularla. Borrar la
-- liquidación borra sus asientos. Un asiento es de un gasto o de una liquidación, no de los dos.
ALTER TABLE "expenses_ledger_transaction" ADD COLUMN "settlementId" TEXT;
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_origin_check" CHECK ("expenseId" IS NULL OR "settlementId" IS NULL);
CREATE INDEX "expenses_ledger_transaction_householdId_settlementId_idx" ON "expenses_ledger_transaction" ("householdId", "settlementId");
ALTER TABLE "expenses_ledger_transaction" ADD CONSTRAINT "expenses_ledger_transaction_settlementId_fkey" FOREIGN KEY ("householdId", "settlementId") REFERENCES "expenses_settlement" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
