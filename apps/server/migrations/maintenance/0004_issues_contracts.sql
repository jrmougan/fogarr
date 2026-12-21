-- Incidencias, contratos y recibos de «maintenance» (docs/spec/06-mantenimiento.md, apartados 4.6 y
-- 4.7; docs/cambios/2026-12-21-mantenimiento-incidencias-y-contratos.md).
--
-- Como en 0003, las claves ajenas entre tablas de hogar son compuestas y donde la especificación
-- dice «Restrict» es `NO ACTION`: se comprueba al final de la sentencia y no estorba al borrado en
-- cascada del hogar entero.

CREATE TYPE "maintenance_issue_severity" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');
CREATE TYPE "maintenance_issue_status" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'DISCARDED');
CREATE TYPE "maintenance_contract_kind" AS ENUM ('ELECTRICITY', 'GAS', 'WATER', 'INTERNET', 'HOME_INSURANCE', 'ALARM', 'COMMUNITY_FEES', 'SERVICE_CONTRACT', 'TAX', 'OTHER');
CREATE TYPE "maintenance_contract_status" AS ENUM ('ACTIVE', 'ENDED');
CREATE TYPE "maintenance_billing_period" AS ENUM ('MONTHLY', 'BIMONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'YEARLY', 'OTHER');

-- maintenance_issue
CREATE TABLE "maintenance_issue" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "assetId" TEXT,
    "roomId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "severity" "maintenance_issue_severity" NOT NULL DEFAULT 'NORMAL',
    "status" "maintenance_issue_status" NOT NULL DEFAULT 'OPEN',
    -- A qué se espera cuando `status = 'WAITING'` («recambio pedido»).
    "waitingFor" TEXT,
    "reportedByMemberId" TEXT,
    "assignedToMemberId" TEXT,
    "contactId" TEXT,
    -- Cita con el profesional: genera un recordatorio con hora.
    "appointmentAt" TIMESTAMPTZ(3),
    "isUnderWarranty" BOOLEAN NOT NULL DEFAULT false,
    "estimatedCostCents" INTEGER,
    "resolvedOn" DATE,
    "resolution" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_issue_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_issue_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_issue_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
    CONSTRAINT "maintenance_issue_estimatedCostCents_check" CHECK ("estimatedCostCents" IS NULL OR "estimatedCostCents" >= 0),
    CONSTRAINT "maintenance_issue_resolvedOn_check" CHECK (("status" = 'RESOLVED') = ("resolvedOn" IS NOT NULL)),
    CONSTRAINT "maintenance_issue_waitingFor_check" CHECK ("waitingFor" IS NULL OR "status" = 'WAITING')
);
CREATE INDEX "maintenance_issue_householdId_status_severity_idx" ON "maintenance_issue" ("householdId", "status", "severity");
CREATE INDEX "maintenance_issue_householdId_propertyId_status_idx" ON "maintenance_issue" ("householdId", "propertyId", "status");
CREATE INDEX "maintenance_issue_householdId_assetId_idx" ON "maintenance_issue" ("householdId", "assetId");
CREATE INDEX "maintenance_issue_householdId_roomId_idx" ON "maintenance_issue" ("householdId", "roomId");
CREATE INDEX "maintenance_issue_householdId_contactId_idx" ON "maintenance_issue" ("householdId", "contactId");
CREATE INDEX "maintenance_issue_reportedByMemberId_idx" ON "maintenance_issue" ("reportedByMemberId");
CREATE INDEX "maintenance_issue_assignedToMemberId_idx" ON "maintenance_issue" ("assignedToMemberId");
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_propertyId_fkey" FOREIGN KEY ("householdId", "propertyId") REFERENCES "maintenance_property" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- Un elemento con incidencias tiene historial y no se borra (RF-MAN-12 a).
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_assetId_fkey" FOREIGN KEY ("householdId", "assetId") REFERENCES "maintenance_asset" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_roomId_fkey" FOREIGN KEY ("householdId", "roomId") REFERENCES "maintenance_room" ("householdId", "id") ON DELETE SET NULL ("roomId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_reportedByMemberId_fkey" FOREIGN KEY ("householdId", "reportedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("reportedByMemberId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue" ADD CONSTRAINT "maintenance_issue_assignedToMemberId_fkey" FOREIGN KEY ("householdId", "assignedToMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("assignedToMemberId") ON UPDATE CASCADE;

-- maintenance_issue_comment
CREATE TABLE "maintenance_issue_comment" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "authorMemberId" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_issue_comment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_issue_comment_body_check" CHECK (char_length("body") BETWEEN 1 AND 2000)
);
CREATE INDEX "maintenance_issue_comment_householdId_issueId_createdAt_idx" ON "maintenance_issue_comment" ("householdId", "issueId", "createdAt");
CREATE INDEX "maintenance_issue_comment_authorMemberId_idx" ON "maintenance_issue_comment" ("authorMemberId");
ALTER TABLE "maintenance_issue_comment" ADD CONSTRAINT "maintenance_issue_comment_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue_comment" ADD CONSTRAINT "maintenance_issue_comment_issueId_fkey" FOREIGN KEY ("householdId", "issueId") REFERENCES "maintenance_issue" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_issue_comment" ADD CONSTRAINT "maintenance_issue_comment_authorMemberId_fkey" FOREIGN KEY ("householdId", "authorMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("authorMemberId") ON UPDATE CASCADE;

-- maintenance_intervention: la incidencia que resolvió o en la que se trabajó (RF-MAN-36).
ALTER TABLE "maintenance_intervention" ADD COLUMN "issueId" TEXT;
CREATE INDEX "maintenance_intervention_householdId_issueId_idx" ON "maintenance_intervention" ("householdId", "issueId");
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_issueId_fkey" FOREIGN KEY ("householdId", "issueId") REFERENCES "maintenance_issue" ("householdId", "id") ON DELETE SET NULL ("issueId") ON UPDATE CASCADE;

-- maintenance_contract
CREATE TABLE "maintenance_contract" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "kind" "maintenance_contract_kind" NOT NULL,
    "name" TEXT NOT NULL,
    "contactId" TEXT,
    "contractNumber" TEXT,
    "holderMemberId" TEXT,
    -- Titular que no es miembro del hogar.
    "holderName" TEXT,
    "startDate" DATE,
    -- Próxima renovación o vencimiento.
    "renewalDate" DATE,
    "autoRenews" BOOLEAN NOT NULL DEFAULT true,
    "termMonths" INTEGER NOT NULL DEFAULT 12,
    "noticeDays" INTEGER NOT NULL DEFAULT 0,
    -- Fin de permanencia, si la hay.
    "commitmentEndDate" DATE,
    "billingPeriod" "maintenance_billing_period",
    -- Importe orientativo por periodo de cobro.
    "amountCents" INTEGER,
    -- Elemento cubierto (contratos de mantenimiento).
    "coveredAssetId" TEXT,
    -- Campos por tipo, validados con zod: CUPS, potencia, tarifa, capitales asegurados, teléfono de asistencia.
    "details" JSONB NOT NULL DEFAULT '{}',
    "status" "maintenance_contract_status" NOT NULL DEFAULT 'ACTIVE',
    "endedOn" DATE,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_contract_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_contract_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_contract_name_check" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "maintenance_contract_holder_check" CHECK ("holderMemberId" IS NULL OR "holderName" IS NULL),
    CONSTRAINT "maintenance_contract_termMonths_check" CHECK ("termMonths" BETWEEN 1 AND 600),
    CONSTRAINT "maintenance_contract_noticeDays_check" CHECK ("noticeDays" BETWEEN 0 AND 366),
    CONSTRAINT "maintenance_contract_amountCents_check" CHECK ("amountCents" IS NULL OR "amountCents" >= 0),
    CONSTRAINT "maintenance_contract_endedOn_check" CHECK (("status" = 'ENDED') = ("endedOn" IS NOT NULL))
);
CREATE INDEX "maintenance_contract_householdId_status_renewalDate_idx" ON "maintenance_contract" ("householdId", "status", "renewalDate");
CREATE INDEX "maintenance_contract_householdId_propertyId_kind_idx" ON "maintenance_contract" ("householdId", "propertyId", "kind");
CREATE INDEX "maintenance_contract_householdId_contactId_idx" ON "maintenance_contract" ("householdId", "contactId");
CREATE INDEX "maintenance_contract_householdId_coveredAssetId_idx" ON "maintenance_contract" ("householdId", "coveredAssetId");
CREATE INDEX "maintenance_contract_holderMemberId_idx" ON "maintenance_contract" ("holderMemberId");
CREATE INDEX "maintenance_contract_createdByMemberId_idx" ON "maintenance_contract" ("createdByMemberId");
ALTER TABLE "maintenance_contract" ADD CONSTRAINT "maintenance_contract_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract" ADD CONSTRAINT "maintenance_contract_propertyId_fkey" FOREIGN KEY ("householdId", "propertyId") REFERENCES "maintenance_property" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract" ADD CONSTRAINT "maintenance_contract_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract" ADD CONSTRAINT "maintenance_contract_coveredAssetId_fkey" FOREIGN KEY ("householdId", "coveredAssetId") REFERENCES "maintenance_asset" ("householdId", "id") ON DELETE SET NULL ("coveredAssetId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract" ADD CONSTRAINT "maintenance_contract_holderMemberId_fkey" FOREIGN KEY ("householdId", "holderMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("holderMemberId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract" ADD CONSTRAINT "maintenance_contract_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- maintenance_contract_bill
CREATE TABLE "maintenance_contract_bill" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "periodStart" DATE,
    "periodEnd" DATE,
    "issuedOn" DATE NOT NULL,
    -- Copia de trabajo del importe de `core_cost`, que es la fuente de verdad.
    "amountCents" INTEGER NOT NULL,
    -- Milésimas de unidad, para no usar decimales (12,345 kWh → 12345).
    "consumptionMilli" INTEGER,
    -- 'kWh' o 'm3'.
    "consumptionUnit" TEXT,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_contract_bill_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_contract_bill_period_check" CHECK ("periodEnd" IS NULL OR "periodStart" IS NULL OR "periodEnd" >= "periodStart"),
    CONSTRAINT "maintenance_contract_bill_amountCents_check" CHECK ("amountCents" >= 0),
    CONSTRAINT "maintenance_contract_bill_consumption_check" CHECK (("consumptionMilli" IS NULL) = ("consumptionUnit" IS NULL) AND ("consumptionMilli" IS NULL OR "consumptionMilli" >= 0))
);
CREATE INDEX "maintenance_contract_bill_householdId_contractId_issuedOn_idx" ON "maintenance_contract_bill" ("householdId", "contractId", "issuedOn");
CREATE INDEX "maintenance_contract_bill_createdByMemberId_idx" ON "maintenance_contract_bill" ("createdByMemberId");
ALTER TABLE "maintenance_contract_bill" ADD CONSTRAINT "maintenance_contract_bill_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract_bill" ADD CONSTRAINT "maintenance_contract_bill_contractId_fkey" FOREIGN KEY ("householdId", "contractId") REFERENCES "maintenance_contract" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_contract_bill" ADD CONSTRAINT "maintenance_contract_bill_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- Políticas de seguridad a nivel de fila: escritas, sin exigirlas (0002_household_rls.sql).
CREATE POLICY "maintenance_issue_household_isolation" ON "maintenance_issue"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_issue_comment_household_isolation" ON "maintenance_issue_comment"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_contract_household_isolation" ON "maintenance_contract"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_contract_bill_household_isolation" ON "maintenance_contract_bill"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
