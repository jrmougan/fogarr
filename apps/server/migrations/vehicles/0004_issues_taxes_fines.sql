-- Averías, impuesto, multas, otros costes y fecha de pago del seguro de «vehicles» (docs/spec/05-vehiculos.md, apartado 4;
-- docs/cambios/2026-12-22-vehiculos-averias-multas-y-coste-total.md). Mismas reglas que la 0003.

CREATE TYPE "vehicles_issue_severity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'IMMOBILIZED');
CREATE TYPE "vehicles_issue_status" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'DISMISSED');
CREATE TYPE "vehicles_fine_status" AS ENUM ('PENDING', 'PAID', 'APPEALED', 'CANCELLED');
CREATE TYPE "vehicles_other_cost_kind" AS ENUM ('PARKING', 'TOLL', 'WASH', 'ACCESSORY', 'FINANCING', 'RENTAL', 'ROADSIDE', 'OTHER');

-- vehicles_issue
-- Averías e incidencias.
CREATE TABLE "vehicles_issue" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "occurredDate" DATE NOT NULL,
    "odometerKm" INTEGER,
    "severity" "vehicles_issue_severity" NOT NULL DEFAULT 'MEDIUM',
    "status" "vehicles_issue_status" NOT NULL DEFAULT 'OPEN',
    "resolvedDate" DATE,
    -- sha256 del alta con `id` de cliente: distingue un reenvío de otra alta.
    "clientInputHash" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_issue_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_issue_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_issue_odometerKm_check" CHECK (COALESCE("odometerKm", 0) >= 0),
    CONSTRAINT "vehicles_issue_resolvedDate_check" CHECK (("resolvedDate" IS NOT NULL) = ("status" = 'RESOLVED'))
);
CREATE INDEX "vehicles_issue_householdId_vehicleId_status_idx" ON "vehicles_issue" ("householdId", "vehicleId", "status");
CREATE INDEX "vehicles_issue_createdByMemberId_idx" ON "vehicles_issue" ("createdByMemberId");
ALTER TABLE "vehicles_issue" ADD CONSTRAINT "vehicles_issue_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_issue" ADD CONSTRAINT "vehicles_issue_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_issue" ADD CONSTRAINT "vehicles_issue_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_service_record: la avería que arregla (RF-VEH-19). Una avería puede tener varias reparaciones.
ALTER TABLE "vehicles_service_record" ADD COLUMN "issueId" TEXT;
CREATE INDEX "vehicles_service_record_householdId_issueId_idx" ON "vehicles_service_record" ("householdId", "issueId");
ALTER TABLE "vehicles_service_record" ADD CONSTRAINT "vehicles_service_record_issueId_fkey" FOREIGN KEY ("householdId", "issueId") REFERENCES "vehicles_issue" ("householdId", "id") ON DELETE SET NULL ("issueId") ON UPDATE CASCADE;

-- vehicles_tax_payment
-- Impuesto de circulación, uno por año. Pendiente mientras `paidOn` sea nulo: su importe es una previsión.
CREATE TABLE "vehicles_tax_payment" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "taxKey" TEXT NOT NULL DEFAULT 'circulation',
    "year" INTEGER NOT NULL,
    "amountCents" INTEGER,
    "isAmountEstimated" BOOLEAN NOT NULL DEFAULT false,
    -- Fin del periodo voluntario.
    "dueDate" DATE,
    "paidOn" DATE,
    "municipality" TEXT,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_tax_payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_tax_payment_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_tax_payment_amountCents_check" CHECK (COALESCE("amountCents", 0) >= 0),
    CONSTRAINT "vehicles_tax_payment_paid_check" CHECK ("paidOn" IS NULL OR ("amountCents" IS NOT NULL AND NOT "isAmountEstimated"))
);
CREATE INDEX "vehicles_tax_payment_householdId_vehicleId_year_idx" ON "vehicles_tax_payment" ("householdId", "vehicleId", "year");
CREATE UNIQUE INDEX "vehicles_tax_payment_vehicleId_taxKey_year_key" ON "vehicles_tax_payment" ("vehicleId", "taxKey", "year");
CREATE INDEX "vehicles_tax_payment_createdByMemberId_idx" ON "vehicles_tax_payment" ("createdByMemberId");
ALTER TABLE "vehicles_tax_payment" ADD CONSTRAINT "vehicles_tax_payment_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_tax_payment" ADD CONSTRAINT "vehicles_tax_payment_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_tax_payment" ADD CONSTRAINT "vehicles_tax_payment_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_fine
-- Multas.
CREATE TABLE "vehicles_fine" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "offenseDate" DATE NOT NULL,
    "notifiedOn" DATE,
    "authority" TEXT,
    "referenceNumber" TEXT,
    "description" TEXT NOT NULL,
    "location" TEXT,
    -- Importe nominal de la sanción.
    "fullAmountCents" INTEGER NOT NULL,
    "reducedAmountCents" INTEGER,
    -- Último día del pronto pago.
    "reducedUntilDate" DATE,
    "pointsDeducted" INTEGER NOT NULL DEFAULT 0,
    "driverMemberId" TEXT,
    "status" "vehicles_fine_status" NOT NULL DEFAULT 'PENDING',
    "paidOn" DATE,
    -- Lo que se pagó de verdad: copia de su coste.
    "amountCents" INTEGER,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_fine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_fine_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_fine_non_negative_check" CHECK ("fullAmountCents" >= 0 AND COALESCE("reducedAmountCents", 0) >= 0 AND COALESCE("amountCents", 0) >= 0),
    CONSTRAINT "vehicles_fine_pointsDeducted_check" CHECK ("pointsDeducted" BETWEEN 0 AND 12),
    CONSTRAINT "vehicles_fine_paid_check" CHECK (("status" = 'PAID') = ("paidOn" IS NOT NULL) AND ("status" = 'PAID') = ("amountCents" IS NOT NULL))
);
CREATE INDEX "vehicles_fine_householdId_vehicleId_offenseDate_idx" ON "vehicles_fine" ("householdId", "vehicleId", "offenseDate");
CREATE INDEX "vehicles_fine_driverMemberId_idx" ON "vehicles_fine" ("driverMemberId");
CREATE INDEX "vehicles_fine_createdByMemberId_idx" ON "vehicles_fine" ("createdByMemberId");
ALTER TABLE "vehicles_fine" ADD CONSTRAINT "vehicles_fine_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_fine" ADD CONSTRAINT "vehicles_fine_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_fine" ADD CONSTRAINT "vehicles_fine_driverMemberId_fkey" FOREIGN KEY ("householdId", "driverMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("driverMemberId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_fine" ADD CONSTRAINT "vehicles_fine_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_other_cost
-- Lo que no es repostaje ni intervención: aparcamiento, peajes, lavados…
CREATE TABLE "vehicles_other_cost" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "kind" "vehicles_other_cost_kind" NOT NULL DEFAULT 'OTHER',
    "costDate" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "odometerKm" INTEGER,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_other_cost_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_other_cost_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_other_cost_non_negative_check" CHECK ("amountCents" >= 0 AND COALESCE("odometerKm", 0) >= 0)
);
CREATE INDEX "vehicles_other_cost_householdId_vehicleId_costDate_idx" ON "vehicles_other_cost" ("householdId", "vehicleId", "costDate");
CREATE INDEX "vehicles_other_cost_createdByMemberId_idx" ON "vehicles_other_cost" ("createdByMemberId");
ALTER TABLE "vehicles_other_cost" ADD CONSTRAINT "vehicles_other_cost_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_other_cost" ADD CONSTRAINT "vehicles_other_cost_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_other_cost" ADD CONSTRAINT "vehicles_other_cost_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- Políticas de seguridad a nivel de fila: escritas, sin exigirlas (0002_household_rls.sql).
CREATE POLICY "vehicles_issue_household_isolation" ON "vehicles_issue"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_tax_payment_household_isolation" ON "vehicles_tax_payment"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_fine_household_isolation" ON "vehicles_fine"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_other_cost_household_isolation" ON "vehicles_other_cost"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- vehicles_insurance_policy: cuándo se paga la prima, que es la fecha de su coste (RF-VEH-23). Hasta
-- ahora era el inicio de la póliza: las que ya existen conservan esa fecha.
ALTER TABLE "vehicles_insurance_policy" ADD COLUMN "paidOn" DATE;
UPDATE "vehicles_insurance_policy" SET "paidOn" = "startDate" WHERE "amountCents" IS NOT NULL;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_paidOn_check" CHECK (("paidOn" IS NULL) = ("amountCents" IS NULL));
