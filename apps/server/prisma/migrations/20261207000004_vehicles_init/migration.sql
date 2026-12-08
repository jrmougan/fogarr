-- Migración inicial de «vehicles». Una migración por propietario (04-convenciones.md).
-- Generada con `prisma migrate diff` y completada con SQL manual al final.

-- CreateEnum
CREATE TYPE "vehicles_vehicle_type" AS ENUM ('CAR', 'VAN', 'MOTORHOME', 'MOTORCYCLE', 'MOPED', 'BICYCLE', 'EBIKE', 'KICK_SCOOTER', 'TRAILER', 'OTHER');

-- CreateEnum
CREATE TYPE "vehicles_fuel_type" AS ENUM ('GASOLINE', 'DIESEL', 'ELECTRIC', 'HYBRID_GASOLINE', 'HYBRID_DIESEL', 'PLUGIN_HYBRID_GASOLINE', 'PLUGIN_HYBRID_DIESEL', 'LPG_BIFUEL', 'CNG_BIFUEL', 'HYDROGEN', 'NONE', 'OTHER');

-- CreateEnum
CREATE TYPE "vehicles_ownership_kind" AS ENUM ('OWNED', 'FINANCED', 'LEASED', 'COMPANY');

-- CreateEnum
CREATE TYPE "vehicles_archive_reason" AS ENUM ('SOLD', 'SCRAPPED', 'OTHER');

-- CreateEnum
CREATE TYPE "vehicles_inspection_date_source" AS ENUM ('SUGGESTED', 'FROM_INSPECTION', 'MANUAL');

-- CreateTable
CREATE TABLE "vehicles_vehicle" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "type" "vehicles_vehicle_type" NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "make" VARCHAR(60),
    "model" VARCHAR(60),
    "trim" VARCHAR(80),
    "modelYear" INTEGER,
    "plate" VARCHAR(16),
    "vin" VARCHAR(32),
    "fuelType" "vehicles_fuel_type" NOT NULL DEFAULT 'NONE',
    "firstRegistrationDate" DATE,
    "registrationCountry" CHAR(2),
    "environmentalLabel" VARCHAR(16),
    "color" VARCHAR(30),
    "displacementCc" INTEGER,
    "powerKw" INTEGER,
    "fiscalHorsepower" DECIMAL(5,2),
    "tankCapacityMl" INTEGER,
    "batteryCapacityWh" INTEGER,
    "homeElectricityPriceMillis" INTEGER,
    "quickFacts" JSONB,
    "tracksOdometer" BOOLEAN NOT NULL DEFAULT true,
    "tracksEnergy" BOOLEAN NOT NULL DEFAULT true,
    "hasInspection" BOOLEAN NOT NULL DEFAULT true,
    "hasInsurance" BOOLEAN NOT NULL DEFAULT true,
    "hasTax" BOOLEAN NOT NULL DEFAULT true,
    "currentOdometerKm" INTEGER,
    "currentOdometerDate" DATE,
    "estimatedAnnualKm" INTEGER,
    "nextInspectionDate" DATE,
    "nextInspectionSource" "vehicles_inspection_date_source",
    "isInspectionExempt" BOOLEAN NOT NULL DEFAULT false,
    "isTaxExempt" BOOLEAN NOT NULL DEFAULT false,
    "ownershipKind" "vehicles_ownership_kind" NOT NULL DEFAULT 'OWNED',
    "purchaseDate" DATE,
    "purchasePriceCents" INTEGER,
    "purchaseOdometerKm" INTEGER,
    "estimatedValueCents" INTEGER,
    "estimatedValueDate" DATE,
    "archivedAt" TIMESTAMPTZ(3),
    "archiveReason" "vehicles_archive_reason",
    "disposalDate" DATE,
    "salePriceCents" INTEGER,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "vehicles_vehicle_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicles_vehicle_householdId_archivedAt_idx" ON "vehicles_vehicle"("householdId", "archivedAt");

-- CreateIndex
CREATE INDEX "vehicles_vehicle_createdByMemberId_idx" ON "vehicles_vehicle"("createdByMemberId");

-- AddForeignKey
ALTER TABLE "vehicles_vehicle" ADD CONSTRAINT "vehicles_vehicle_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles_vehicle" ADD CONSTRAINT "vehicles_vehicle_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- SQL manual (Prisma no lo modela). Véase docs/spec/05-vehiculos.md, apartado 4.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "vehicles_vehicle_householdId_plate_key" ON "vehicles_vehicle" ("householdId", "plate") WHERE "plate" IS NOT NULL AND "archivedAt" IS NULL;
ALTER TABLE "vehicles_vehicle" ADD CONSTRAINT "vehicles_vehicle_non_negative_check" CHECK (
  COALESCE("currentOdometerKm", 0) >= 0
  AND COALESCE("estimatedAnnualKm", 0) >= 0
  AND COALESCE("purchaseOdometerKm", 0) >= 0
  AND COALESCE("purchasePriceCents", 0) >= 0
  AND COALESCE("estimatedValueCents", 0) >= 0
  AND COALESCE("salePriceCents", 0) >= 0
  AND COALESCE("homeElectricityPriceMillis", 0) >= 0
);
