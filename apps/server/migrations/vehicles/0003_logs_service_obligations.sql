-- Conductores, kilómetros, repostajes, mantenimiento, ITV y seguros de «vehicles»
-- (docs/spec/05-vehiculos.md, apartado 4; docs/cambios/2026-12-20-modulo-vehiculos.md). Las averías,
-- los impuestos, las multas y los otros costes van en su propia migración.
--
-- Las claves ajenas entre tablas de hogar son compuestas `("householdId", <id>)`. Los registros se van
-- con su vehículo; un contacto o un miembro borrados dejan la referencia vacía.

CREATE TYPE "vehicles_energy_kind" AS ENUM ('GASOLINE', 'DIESEL', 'LPG', 'CNG', 'HYDROGEN', 'ELECTRICITY');
CREATE TYPE "vehicles_charge_kind" AS ENUM ('HOME', 'PUBLIC_AC', 'PUBLIC_DC');
CREATE TYPE "vehicles_odometer_source" AS ENUM ('MANUAL', 'REFUEL', 'SERVICE', 'INSPECTION', 'ISSUE', 'PURCHASE', 'SALE', 'REPLACEMENT');
CREATE TYPE "vehicles_service_kind" AS ENUM ('MAINTENANCE', 'REPAIR', 'TYRES', 'BODYWORK', 'OTHER');
CREATE TYPE "vehicles_inspection_result" AS ENUM ('FAVORABLE', 'FAVORABLE_WITH_DEFECTS', 'UNFAVORABLE', 'NEGATIVE');
CREATE TYPE "vehicles_insurance_coverage" AS ENUM ('THIRD_PARTY', 'THIRD_PARTY_PLUS', 'COMPREHENSIVE_EXCESS', 'COMPREHENSIVE', 'OTHER');
CREATE TYPE "vehicles_payment_frequency" AS ENUM ('ANNUAL', 'SEMIANNUAL', 'QUARTERLY', 'MONTHLY');

-- vehicles_vehicle: destino de las claves compuestas de las tablas nuevas.
ALTER TABLE "vehicles_vehicle" ADD CONSTRAINT "vehicles_vehicle_householdId_id_key" UNIQUE ("householdId", "id");

-- vehicles_driver
-- Conductores habituales. La fila ES la asignación: se va con el miembro.
CREATE TABLE "vehicles_driver" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_driver_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_driver_householdId_id_key" UNIQUE ("householdId", "id")
);
CREATE INDEX "vehicles_driver_householdId_memberId_idx" ON "vehicles_driver" ("householdId", "memberId");
CREATE UNIQUE INDEX "vehicles_driver_vehicleId_memberId_key" ON "vehicles_driver" ("vehicleId", "memberId");
CREATE UNIQUE INDEX "vehicles_driver_vehicleId_key" ON "vehicles_driver" ("vehicleId") WHERE "isPrimary";
ALTER TABLE "vehicles_driver" ADD CONSTRAINT "vehicles_driver_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_driver" ADD CONSTRAINT "vehicles_driver_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_driver" ADD CONSTRAINT "vehicles_driver_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- vehicles_odometer_reading
-- Lecturas del cuentakilómetros. Las derivadas siguen a su registro.
CREATE TABLE "vehicles_odometer_reading" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "readingDate" DATE NOT NULL,
    -- Lo que marcaba. En un cambio de cuentakilómetros, lo que marca el nuevo al ponerlo.
    "odometerKm" INTEGER NOT NULL,
    "source" "vehicles_odometer_source" NOT NULL DEFAULT 'MANUAL',
    -- Registro del que sale (`refuel`, `serviceRecord`, `inspection`); nulos en una manual.
    "sourceType" TEXT,
    "sourceId" TEXT,
    -- Solo en un cambio: lo último que marcó el anterior (RF-VEH-50).
    "previousFinalKm" INTEGER,
    "note" TEXT,
    -- sha256 del alta con `id` de cliente: distingue un reenvío de otra alta.
    "clientInputHash" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_odometer_reading_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_odometer_reading_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_odometer_reading_odometerKm_check" CHECK ("odometerKm" >= 0),
    CONSTRAINT "vehicles_odometer_reading_previousFinalKm_check" CHECK (("previousFinalKm" IS NOT NULL) = ("source" = 'REPLACEMENT') AND COALESCE("previousFinalKm", 0) >= 0),
    CONSTRAINT "vehicles_odometer_reading_source_check" CHECK (("sourceType" IS NULL) = ("sourceId" IS NULL))
);
CREATE INDEX "vehicles_odometer_reading_householdId_vehicleId_readingDate_idx" ON "vehicles_odometer_reading" ("householdId", "vehicleId", "readingDate");
CREATE INDEX "vehicles_odometer_reading_createdByMemberId_idx" ON "vehicles_odometer_reading" ("createdByMemberId");
CREATE UNIQUE INDEX "vehicles_odometer_reading_householdId_sourceType_sourceId_key" ON "vehicles_odometer_reading" ("householdId", "sourceType", "sourceId") WHERE "sourceId" IS NOT NULL;
ALTER TABLE "vehicles_odometer_reading" ADD CONSTRAINT "vehicles_odometer_reading_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_odometer_reading" ADD CONSTRAINT "vehicles_odometer_reading_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_odometer_reading" ADD CONSTRAINT "vehicles_odometer_reading_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_refuel
-- Repostajes y recargas. El consumo no se guarda: se calcula al leer.
CREATE TABLE "vehicles_refuel" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "refuelDate" DATE NOT NULL,
    "energyKind" "vehicles_energy_kind" NOT NULL,
    -- Milésimas de la unidad de su energía (mL, g o Wh).
    "quantityMilli" INTEGER NOT NULL,
    -- Copia de su coste (`core_cost`).
    "amountCents" INTEGER,
    -- Milésimas de moneda por unidad (1,459 €/L = 1459). No es un importe: no se suma.
    "unitPriceMillis" INTEGER,
    "odometerKm" INTEGER,
    "isFullTank" BOOLEAN NOT NULL DEFAULT true,
    "missedPrevious" BOOLEAN NOT NULL DEFAULT false,
    "chargeKind" "vehicles_charge_kind",
    "station" TEXT,
    "notes" TEXT,
    "clientInputHash" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_refuel_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_refuel_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_refuel_quantityMilli_check" CHECK ("quantityMilli" > 0),
    CONSTRAINT "vehicles_refuel_non_negative_check" CHECK (COALESCE("amountCents", 0) >= 0 AND COALESCE("unitPriceMillis", 0) >= 0 AND COALESCE("odometerKm", 0) >= 0),
    CONSTRAINT "vehicles_refuel_chargeKind_check" CHECK ("chargeKind" IS NULL OR "energyKind" = 'ELECTRICITY')
);
CREATE INDEX "vehicles_refuel_householdId_vehicleId_refuelDate_idx" ON "vehicles_refuel" ("householdId", "vehicleId", "refuelDate");
CREATE INDEX "vehicles_refuel_createdByMemberId_idx" ON "vehicles_refuel" ("createdByMemberId");
ALTER TABLE "vehicles_refuel" ADD CONSTRAINT "vehicles_refuel_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_refuel" ADD CONSTRAINT "vehicles_refuel_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_refuel" ADD CONSTRAINT "vehicles_refuel_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_service_plan
-- Planes de mantenimiento: por kilómetros, por tiempo o por los dos.
CREATE TABLE "vehicles_service_plan" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "intervalKm" INTEGER,
    "intervalMonths" INTEGER,
    -- Punto de partida: la última vez, antes de cualquier intervención apuntada.
    "baselineDate" DATE NOT NULL,
    "baselineOdometerKm" INTEGER,
    "isBaselineEstimated" BOOLEAN NOT NULL DEFAULT false,
    -- La última vez de verdad: deducida del punto de partida y de las intervenciones que lo cumplen.
    "lastDoneDate" DATE NOT NULL,
    "lastDoneOdometerKm" INTEGER,
    -- Sube cada vez que cambia la última vez; forma parte de la clave de su recordatorio.
    "cycleNumber" INTEGER NOT NULL DEFAULT 0,
    -- Fecha enviada al recordatorio del ciclo actual (regla de los 7 días, RF-VEH-36).
    "reminderDueDate" DATE,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_service_plan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_service_plan_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_service_plan_interval_check" CHECK (("intervalKm" IS NOT NULL OR "intervalMonths" IS NOT NULL) AND COALESCE("intervalKm", 1) > 0 AND COALESCE("intervalMonths", 1) > 0),
    CONSTRAINT "vehicles_service_plan_odometerKm_check" CHECK (COALESCE("baselineOdometerKm", 0) >= 0 AND COALESCE("lastDoneOdometerKm", 0) >= 0)
);
CREATE INDEX "vehicles_service_plan_householdId_vehicleId_isActive_idx" ON "vehicles_service_plan" ("householdId", "vehicleId", "isActive");
CREATE INDEX "vehicles_service_plan_createdByMemberId_idx" ON "vehicles_service_plan" ("createdByMemberId");
ALTER TABLE "vehicles_service_plan" ADD CONSTRAINT "vehicles_service_plan_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_plan" ADD CONSTRAINT "vehicles_service_plan_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_plan" ADD CONSTRAINT "vehicles_service_plan_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_service_record
-- Intervenciones hechas: mantenimiento, reparaciones, neumáticos…
CREATE TABLE "vehicles_service_record" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "kind" "vehicles_service_kind" NOT NULL DEFAULT 'MAINTENANCE',
    "serviceDate" DATE NOT NULL,
    "odometerKm" INTEGER,
    "title" TEXT NOT NULL,
    "workshopContactId" TEXT,
    "isSelfService" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "amountCents" INTEGER,
    "warrantyUntilDate" DATE,
    "warrantyUntilKm" INTEGER,
    -- Nació al marcar un recordatorio, sin formulario.
    "needsReview" BOOLEAN NOT NULL DEFAULT false,
    -- Ese recordatorio (sin clave ajena): dos entregas del evento no crean dos intervenciones.
    "sourceReminderId" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_service_record_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_service_record_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_service_record_non_negative_check" CHECK (COALESCE("amountCents", 0) >= 0 AND COALESCE("odometerKm", 0) >= 0 AND COALESCE("warrantyUntilKm", 0) >= 0)
);
CREATE INDEX "vehicles_service_record_householdId_vehicleId_serviceDate_idx" ON "vehicles_service_record" ("householdId", "vehicleId", "serviceDate");
CREATE INDEX "vehicles_service_record_householdId_workshopContactId_idx" ON "vehicles_service_record" ("householdId", "workshopContactId");
CREATE INDEX "vehicles_service_record_createdByMemberId_idx" ON "vehicles_service_record" ("createdByMemberId");
CREATE UNIQUE INDEX "vehicles_service_record_householdId_sourceReminderId_key" ON "vehicles_service_record" ("householdId", "sourceReminderId") WHERE "sourceReminderId" IS NOT NULL;
ALTER TABLE "vehicles_service_record" ADD CONSTRAINT "vehicles_service_record_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_record" ADD CONSTRAINT "vehicles_service_record_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_record" ADD CONSTRAINT "vehicles_service_record_workshopContactId_fkey" FOREIGN KEY ("householdId", "workshopContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("workshopContactId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_record" ADD CONSTRAINT "vehicles_service_record_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_service_record_plan
-- Qué planes cumple cada intervención.
CREATE TABLE "vehicles_service_record_plan" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "serviceRecordId" TEXT NOT NULL,
    "servicePlanId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_service_record_plan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_service_record_plan_householdId_id_key" UNIQUE ("householdId", "id")
);
CREATE INDEX "vehicles_service_record_plan_householdId_servicePlanId_idx" ON "vehicles_service_record_plan" ("householdId", "servicePlanId");
CREATE UNIQUE INDEX "vehicles_service_record_plan_serviceRecordId_servicePlanId_key" ON "vehicles_service_record_plan" ("serviceRecordId", "servicePlanId");
ALTER TABLE "vehicles_service_record_plan" ADD CONSTRAINT "vehicles_service_record_plan_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_record_plan" ADD CONSTRAINT "vehicles_service_record_plan_serviceRecordId_fkey" FOREIGN KEY ("householdId", "serviceRecordId") REFERENCES "vehicles_service_record" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_service_record_plan" ADD CONSTRAINT "vehicles_service_record_plan_servicePlanId_fkey" FOREIGN KEY ("householdId", "servicePlanId") REFERENCES "vehicles_service_plan" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- vehicles_inspection
-- Inspecciones técnicas (ITV).
CREATE TABLE "vehicles_inspection" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "inspectionDate" DATE NOT NULL,
    "result" "vehicles_inspection_result" NOT NULL,
    -- Favorable: hasta cuándo vale. No favorable: fecha límite para repetirla.
    "validUntilDate" DATE,
    "recheckByDate" DATE,
    "stationContactId" TEXT,
    "reportNumber" TEXT,
    "odometerKm" INTEGER,
    "defects" TEXT,
    "amountCents" INTEGER,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_inspection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_inspection_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_inspection_non_negative_check" CHECK (COALESCE("amountCents", 0) >= 0 AND COALESCE("odometerKm", 0) >= 0),
    CONSTRAINT "vehicles_inspection_dates_check" CHECK (("validUntilDate" IS NULL OR "validUntilDate" >= "inspectionDate") AND ("recheckByDate" IS NULL OR "recheckByDate" >= "inspectionDate")),
    CONSTRAINT "vehicles_inspection_result_check" CHECK (("result" IN ('FAVORABLE', 'FAVORABLE_WITH_DEFECTS') AND "recheckByDate" IS NULL) OR ("result" IN ('UNFAVORABLE', 'NEGATIVE') AND "validUntilDate" IS NULL))
);
CREATE INDEX "vehicles_inspection_householdId_vehicleId_inspectionDate_idx" ON "vehicles_inspection" ("householdId", "vehicleId", "inspectionDate");
CREATE INDEX "vehicles_inspection_householdId_stationContactId_idx" ON "vehicles_inspection" ("householdId", "stationContactId");
CREATE INDEX "vehicles_inspection_createdByMemberId_idx" ON "vehicles_inspection" ("createdByMemberId");
ALTER TABLE "vehicles_inspection" ADD CONSTRAINT "vehicles_inspection_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_inspection" ADD CONSTRAINT "vehicles_inspection_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_inspection" ADD CONSTRAINT "vehicles_inspection_stationContactId_fkey" FOREIGN KEY ("householdId", "stationContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("stationContactId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_inspection" ADD CONSTRAINT "vehicles_inspection_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- vehicles_insurance_policy
-- Pólizas de seguro.
CREATE TABLE "vehicles_insurance_policy" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    -- Obligatorio al crear; nulo solo si se borra el contacto.
    "insurerContactId" TEXT,
    "policyNumber" TEXT,
    "coverage" "vehicles_insurance_coverage" NOT NULL DEFAULT 'THIRD_PARTY',
    -- Franquicia.
    "excessCents" INTEGER,
    "startDate" DATE NOT NULL,
    -- Último día de cobertura.
    "endDate" DATE NOT NULL,
    -- Prima total del periodo.
    "amountCents" INTEGER,
    "paymentFrequency" "vehicles_payment_frequency" NOT NULL DEFAULT 'ANNUAL',
    "autoRenews" BOOLEAN NOT NULL DEFAULT true,
    "policyholderMemberId" TEXT,
    "assistanceContactId" TEXT,
    "previousPolicyId" TEXT,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_insurance_policy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_insurance_policy_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "vehicles_insurance_policy_dates_check" CHECK ("endDate" > "startDate"),
    CONSTRAINT "vehicles_insurance_policy_non_negative_check" CHECK (COALESCE("amountCents", 0) >= 0 AND COALESCE("excessCents", 0) >= 0)
);
CREATE INDEX "vehicles_insurance_policy_householdId_vehicleId_endDate_idx" ON "vehicles_insurance_policy" ("householdId", "vehicleId", "endDate");
CREATE INDEX "vehicles_insurance_policy_householdId_insurerContactId_idx" ON "vehicles_insurance_policy" ("householdId", "insurerContactId");
CREATE INDEX "vehicles_insurance_policy_householdId_assistanceContactId_idx" ON "vehicles_insurance_policy" ("householdId", "assistanceContactId");
CREATE INDEX "vehicles_insurance_policy_policyholderMemberId_idx" ON "vehicles_insurance_policy" ("policyholderMemberId");
CREATE INDEX "vehicles_insurance_policy_previousPolicyId_idx" ON "vehicles_insurance_policy" ("previousPolicyId");
CREATE INDEX "vehicles_insurance_policy_createdByMemberId_idx" ON "vehicles_insurance_policy" ("createdByMemberId");
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_vehicleId_fkey" FOREIGN KEY ("householdId", "vehicleId") REFERENCES "vehicles_vehicle" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_insurerContactId_fkey" FOREIGN KEY ("householdId", "insurerContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("insurerContactId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_policyholderMemberId_fkey" FOREIGN KEY ("householdId", "policyholderMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("policyholderMemberId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_assistanceContactId_fkey" FOREIGN KEY ("householdId", "assistanceContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("assistanceContactId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_previousPolicyId_fkey" FOREIGN KEY ("householdId", "previousPolicyId") REFERENCES "vehicles_insurance_policy" ("householdId", "id") ON DELETE SET NULL ("previousPolicyId") ON UPDATE CASCADE;
ALTER TABLE "vehicles_insurance_policy" ADD CONSTRAINT "vehicles_insurance_policy_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- Políticas de seguridad a nivel de fila: escritas, sin exigirlas (0002_household_rls.sql).
CREATE POLICY "vehicles_driver_household_isolation" ON "vehicles_driver"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_odometer_reading_household_isolation" ON "vehicles_odometer_reading"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_refuel_household_isolation" ON "vehicles_refuel"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_service_plan_household_isolation" ON "vehicles_service_plan"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_service_record_household_isolation" ON "vehicles_service_record"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_service_record_plan_household_isolation" ON "vehicles_service_record_plan"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_inspection_household_isolation" ON "vehicles_inspection"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "vehicles_insurance_policy_household_isolation" ON "vehicles_insurance_policy"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
