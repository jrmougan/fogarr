-- Seguros, dieta, suministros, compras y servicios de «pets» (docs/spec/04-mascotas.md, apartados 4.12 a
-- 4.15; docs/cambios/2026-12-22-mascotas-seguros-y-suministros.md).
--
-- Lo que cuesta una compra o un servicio vive en `core_cost`. Las propuestas a la lista de la compra son
-- del núcleo (`core_list_proposal`).

CREATE TYPE "pets_insurance_type" AS ENUM ('LIABILITY', 'HEALTH', 'COMBINED', 'OTHER');
CREATE TYPE "pets_payment_frequency" AS ENUM ('MONTHLY', 'QUARTERLY', 'SEMIANNUAL', 'ANNUAL');
CREATE TYPE "pets_policy_status" AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED');
CREATE TYPE "pets_food_type" AS ENUM ('DRY', 'WET', 'RAW', 'HOMEMADE', 'MIXED', 'OTHER');
CREATE TYPE "pets_supply_category" AS ENUM ('FOOD', 'LITTER', 'ANTIPARASITIC', 'HYGIENE', 'TREATS', 'OTHER');
CREATE TYPE "pets_supply_unit" AS ENUM ('GRAM', 'MILLILITER', 'UNIT');
CREATE TYPE "pets_restock_mode" AS ENUM ('ESTIMATED', 'FIXED_INTERVAL', 'MANUAL');
CREATE TYPE "pets_service_kind" AS ENUM ('GROOMING', 'BOARDING', 'DAYCARE', 'WALKING', 'TRAINING', 'INSURANCE_PREMIUM', 'FEE', 'ACCESSORY', 'OTHER');

-- pets_insurance_policy
-- Pólizas: cubren una o varias mascotas (RF-MAS-70). La prima es informativa: el pago es un servicio.
CREATE TABLE "pets_insurance_policy" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "insurerName" TEXT NOT NULL,
    "insurerContactId" TEXT,
    "policyNumber" TEXT,
    "type" "pets_insurance_type" NOT NULL,
    "startDate" DATE,
    "renewalDate" DATE,
    "premiumCents" INTEGER,
    "paymentFrequency" "pets_payment_frequency",
    "coverageLimitCents" INTEGER,
    "deductibleCents" INTEGER,
    "claimsPhone" TEXT,
    "autoRenews" BOOLEAN NOT NULL DEFAULT true,
    "status" "pets_policy_status" NOT NULL DEFAULT 'ACTIVE',
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_insurance_policy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_insurance_policy_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_insurance_policy_premiumCents_check" CHECK ("premiumCents" IS NULL OR "premiumCents" >= 0),
    CONSTRAINT "pets_insurance_policy_coverageLimitCents_check" CHECK ("coverageLimitCents" IS NULL OR "coverageLimitCents" >= 0),
    CONSTRAINT "pets_insurance_policy_deductibleCents_check" CHECK ("deductibleCents" IS NULL OR "deductibleCents" >= 0),
    CONSTRAINT "pets_insurance_policy_renewalDate_check" CHECK ("renewalDate" IS NULL OR "startDate" IS NULL OR "renewalDate" >= "startDate")
);
CREATE INDEX "pets_insurance_policy_householdId_status_renewalDate_idx" ON "pets_insurance_policy" ("householdId", "status", "renewalDate");
CREATE INDEX "pets_insurance_policy_householdId_insurerContactId_idx" ON "pets_insurance_policy" ("householdId", "insurerContactId");
CREATE INDEX "pets_insurance_policy_createdByMemberId_idx" ON "pets_insurance_policy" ("createdByMemberId");
ALTER TABLE "pets_insurance_policy" ADD CONSTRAINT "pets_insurance_policy_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_insurance_policy" ADD CONSTRAINT "pets_insurance_policy_insurerContactId_fkey" FOREIGN KEY ("householdId", "insurerContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("insurerContactId") ON UPDATE CASCADE;
ALTER TABLE "pets_insurance_policy" ADD CONSTRAINT "pets_insurance_policy_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_insurance_policy_pet
-- Qué mascotas cubre cada póliza.
CREATE TABLE "pets_insurance_policy_pet" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_insurance_policy_pet_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_insurance_policy_pet_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_insurance_policy_pet_policyId_petId_key" UNIQUE ("policyId", "petId")
);
CREATE INDEX "pets_insurance_policy_pet_householdId_policyId_idx" ON "pets_insurance_policy_pet" ("householdId", "policyId");
CREATE INDEX "pets_insurance_policy_pet_householdId_petId_idx" ON "pets_insurance_policy_pet" ("householdId", "petId");
ALTER TABLE "pets_insurance_policy_pet" ADD CONSTRAINT "pets_insurance_policy_pet_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_insurance_policy_pet" ADD CONSTRAINT "pets_insurance_policy_pet_policyId_fkey" FOREIGN KEY ("householdId", "policyId") REFERENCES "pets_insurance_policy" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_insurance_policy_pet" ADD CONSTRAINT "pets_insurance_policy_pet_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- pets_supply
-- Suministros recurrentes (RF-MAS-91). `petId` NULL: de todas las mascotas.
CREATE TABLE "pets_supply" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT,
    "name" TEXT NOT NULL,
    "brand" TEXT,
    "category" "pets_supply_category" NOT NULL,
    -- Tamaño del envase, en `packageUnit`.
    "packageQuantity" INTEGER,
    "packageUnit" "pets_supply_unit" NOT NULL,
    -- En `packageUnit` por día.
    "dailyConsumption" INTEGER,
    "restockMode" "pets_restock_mode" NOT NULL,
    "restockIntervalDays" INTEGER,
    "leadDays" INTEGER NOT NULL DEFAULT 7,
    -- Calculadas desde sus compras.
    "lastPurchasedOn" DATE,
    "estimatedRunOutDate" DATE,
    -- Una propuesta por ciclo de compra; se anula al registrar una.
    "restockRequestedAt" TIMESTAMPTZ(3),
    "usualPriceCents" INTEGER,
    "shopContactId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_supply_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_supply_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_supply_packageQuantity_check" CHECK ("packageQuantity" IS NULL OR "packageQuantity" > 0),
    CONSTRAINT "pets_supply_dailyConsumption_check" CHECK ("dailyConsumption" IS NULL OR "dailyConsumption" > 0),
    CONSTRAINT "pets_supply_restockIntervalDays_check" CHECK ("restockIntervalDays" IS NULL OR "restockIntervalDays" >= 1),
    CONSTRAINT "pets_supply_leadDays_check" CHECK ("leadDays" BETWEEN 0 AND 365),
    CONSTRAINT "pets_supply_usualPriceCents_check" CHECK ("usualPriceCents" IS NULL OR "usualPriceCents" >= 0),
    CONSTRAINT "pets_supply_restockMode_check" CHECK (CASE "restockMode"
        WHEN 'ESTIMATED' THEN "packageQuantity" IS NOT NULL AND "dailyConsumption" IS NOT NULL
        WHEN 'FIXED_INTERVAL' THEN "restockIntervalDays" IS NOT NULL
        ELSE true
    END)
);
CREATE INDEX "pets_supply_householdId_isActive_estimatedRunOutDate_idx" ON "pets_supply" ("householdId", "isActive", "estimatedRunOutDate");
CREATE INDEX "pets_supply_householdId_petId_idx" ON "pets_supply" ("householdId", "petId");
CREATE INDEX "pets_supply_householdId_shopContactId_idx" ON "pets_supply" ("householdId", "shopContactId");
CREATE INDEX "pets_supply_createdByMemberId_idx" ON "pets_supply" ("createdByMemberId");
ALTER TABLE "pets_supply" ADD CONSTRAINT "pets_supply_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_supply" ADD CONSTRAINT "pets_supply_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE SET NULL ("petId") ON UPDATE CASCADE;
ALTER TABLE "pets_supply" ADD CONSTRAINT "pets_supply_shopContactId_fkey" FOREIGN KEY ("householdId", "shopContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("shopContactId") ON UPDATE CASCADE;
ALTER TABLE "pets_supply" ADD CONSTRAINT "pets_supply_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_supply_purchase
-- Compras de un suministro (RF-MAS-92).
CREATE TABLE "pets_supply_purchase" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "supplyId" TEXT NOT NULL,
    "purchasedOn" DATE NOT NULL,
    "packages" INTEGER NOT NULL DEFAULT 1,
    -- Los días que cubre, con la regla de cuando se apuntó; NULL si no se sabe.
    "coverageDays" INTEGER,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_supply_purchase_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_supply_purchase_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_supply_purchase_packages_check" CHECK ("packages" BETWEEN 1 AND 1000),
    CONSTRAINT "pets_supply_purchase_coverageDays_check" CHECK ("coverageDays" IS NULL OR "coverageDays" >= 0)
);
CREATE INDEX "pets_supply_purchase_householdId_supplyId_purchasedOn_idx" ON "pets_supply_purchase" ("householdId", "supplyId", "purchasedOn");
CREATE INDEX "pets_supply_purchase_createdByMemberId_idx" ON "pets_supply_purchase" ("createdByMemberId");
ALTER TABLE "pets_supply_purchase" ADD CONSTRAINT "pets_supply_purchase_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_supply_purchase" ADD CONSTRAINT "pets_supply_purchase_supplyId_fkey" FOREIGN KEY ("householdId", "supplyId") REFERENCES "pets_supply" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_supply_purchase" ADD CONSTRAINT "pets_supply_purchase_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_diet
-- Dieta: una abierta por mascota y las anteriores (RF-MAS-90).
CREATE TABLE "pets_diet" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "foodName" TEXT NOT NULL,
    "brand" TEXT,
    "foodType" "pets_food_type" NOT NULL,
    "dailyAmountGrams" INTEGER,
    "mealsPerDay" INTEGER,
    "mealTimes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "supplyId" TEXT,
    "startDate" DATE NOT NULL,
    -- NULL: la vigente.
    "endDate" DATE,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_diet_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_diet_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_diet_dailyAmountGrams_check" CHECK ("dailyAmountGrams" IS NULL OR "dailyAmountGrams" > 0),
    CONSTRAINT "pets_diet_mealsPerDay_check" CHECK ("mealsPerDay" IS NULL OR "mealsPerDay" BETWEEN 1 AND 24),
    CONSTRAINT "pets_diet_endDate_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate")
);
CREATE INDEX "pets_diet_householdId_petId_startDate_idx" ON "pets_diet" ("householdId", "petId", "startDate");
CREATE INDEX "pets_diet_householdId_supplyId_idx" ON "pets_diet" ("householdId", "supplyId");
CREATE INDEX "pets_diet_createdByMemberId_idx" ON "pets_diet" ("createdByMemberId");
CREATE UNIQUE INDEX "pets_diet_petId_open_key" ON "pets_diet" ("petId") WHERE "endDate" IS NULL;
ALTER TABLE "pets_diet" ADD CONSTRAINT "pets_diet_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_diet" ADD CONSTRAINT "pets_diet_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_diet" ADD CONSTRAINT "pets_diet_supplyId_fkey" FOREIGN KEY ("householdId", "supplyId") REFERENCES "pets_supply" ("householdId", "id") ON DELETE SET NULL ("supplyId") ON UPDATE CASCADE;
ALTER TABLE "pets_diet" ADD CONSTRAINT "pets_diet_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_service_record
-- Servicios y otros gastos: peluquería, residencia, tasas… y el pago de una prima (RF-MAS-72, RF-MAS-112).
CREATE TABLE "pets_service_record" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- NULL solo en la prima de una póliza de varias mascotas, o si la mascota se borró.
    "petId" TEXT,
    "policyId" TEXT,
    "kind" "pets_service_kind" NOT NULL,
    "title" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    -- Fin de una estancia.
    "endDate" DATE,
    -- Día en que se canceló la reserva.
    "cancelledOn" DATE,
    "contactId" TEXT,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_service_record_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_service_record_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_service_record_endDate_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate")
);
CREATE INDEX "pets_service_record_householdId_petId_startDate_idx" ON "pets_service_record" ("householdId", "petId", "startDate");
CREATE INDEX "pets_service_record_householdId_policyId_idx" ON "pets_service_record" ("householdId", "policyId");
CREATE INDEX "pets_service_record_householdId_contactId_idx" ON "pets_service_record" ("householdId", "contactId");
CREATE INDEX "pets_service_record_createdByMemberId_idx" ON "pets_service_record" ("createdByMemberId");
ALTER TABLE "pets_service_record" ADD CONSTRAINT "pets_service_record_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_service_record" ADD CONSTRAINT "pets_service_record_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE SET NULL ("petId") ON UPDATE CASCADE;
ALTER TABLE "pets_service_record" ADD CONSTRAINT "pets_service_record_policyId_fkey" FOREIGN KEY ("householdId", "policyId") REFERENCES "pets_insurance_policy" ("householdId", "id") ON DELETE SET NULL ("policyId") ON UPDATE CASCADE;
ALTER TABLE "pets_service_record" ADD CONSTRAINT "pets_service_record_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "pets_service_record" ADD CONSTRAINT "pets_service_record_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- Políticas de seguridad a nivel de fila: escritas, sin exigirlas (0002_household_rls.sql).
CREATE POLICY "pets_insurance_policy_household_isolation" ON "pets_insurance_policy"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_insurance_policy_pet_household_isolation" ON "pets_insurance_policy_pet"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_supply_household_isolation" ON "pets_supply"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_supply_purchase_household_isolation" ON "pets_supply_purchase"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_diet_household_isolation" ON "pets_diet"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_service_record_household_isolation" ON "pets_service_record"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
