-- Migración inicial de «vehicles».
-- Módulo Vehículos: tablas `vehicles_*`. Especificación: docs/spec/05-vehiculos.md, apartado 4.
-- Esquema inicial MÍNIMO del esqueleto: la ficha del vehículo.
--
-- TODO(vehicles): resto del apartado 4.2, cada bloque en su propia migración:
-- `vehicles_driver`, `vehicles_odometer_reading`, `vehicles_refuel`, `vehicles_service_plan`,
-- `vehicles_service_record`, `vehicles_issue`, `vehicles_inspection`,
-- `vehicles_insurance_policy`, `vehicles_tax_payment`, `vehicles_fine`,
-- `vehicles_other_cost`, `vehicles_document` y sus enumerados.
--
-- SQL plano aplicado por `fogarr migrate` (docs/arquitectura/04-convenciones.md, apartado 5).
-- Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves
-- foráneas. Las referencias entre tablas de hogar son COMPUESTAS `("householdId", <id>)`:
-- la base de datos rechaza una fila que apunte a un miembro, lista o gasto de otro hogar.

-- Enumerados
CREATE TYPE "vehicles_vehicle_type" AS ENUM ('CAR', 'VAN', 'MOTORHOME', 'MOTORCYCLE', 'MOPED', 'BICYCLE', 'EBIKE', 'KICK_SCOOTER', 'TRAILER', 'OTHER');
CREATE TYPE "vehicles_fuel_type" AS ENUM ('GASOLINE', 'DIESEL', 'ELECTRIC', 'HYBRID_GASOLINE', 'HYBRID_DIESEL', 'PLUGIN_HYBRID_GASOLINE', 'PLUGIN_HYBRID_DIESEL', 'LPG_BIFUEL', 'CNG_BIFUEL', 'HYDROGEN', 'NONE', 'OTHER');
CREATE TYPE "vehicles_ownership_kind" AS ENUM ('OWNED', 'FINANCED', 'LEASED', 'COMPANY');
CREATE TYPE "vehicles_archive_reason" AS ENUM ('SOLD', 'SCRAPPED', 'OTHER');
CREATE TYPE "vehicles_inspection_date_source" AS ENUM ('SUGGESTED', 'FROM_INSPECTION', 'MANUAL');

-- vehicles_vehicle
-- Ficha del vehículo. Índice único parcial:
-- UNIQUE (householdId, plate) WHERE plate IS NOT NULL AND archivedAt IS NULL
-- CHECK: importes y kilómetros >= 0.
CREATE TABLE "vehicles_vehicle" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "type" "vehicles_vehicle_type" NOT NULL,
    -- Alias visible: «León», «Bici de Ana».
    "name" VARCHAR(60) NOT NULL,
    "make" VARCHAR(60),
    "model" VARCHAR(60),
    -- Versión o acabado.
    "trim" VARCHAR(80),
    "modelYear" INTEGER,
    -- Normalizada: mayúsculas, sin separadores.
    "plate" VARCHAR(16),
    -- Bastidor o número de serie del cuadro.
    "vin" VARCHAR(32),
    "fuelType" "vehicles_fuel_type" NOT NULL DEFAULT 'NONE',
    "firstRegistrationDate" DATE,
    -- ISO 3166-1 alfa-2.
    "registrationCountry" CHAR(2),
    -- Clave del perfil de país: "0" | "ECO" | "C" | "B" | "NONE".
    "environmentalLabel" VARCHAR(16),
    "color" VARCHAR(30),
    "displacementCc" INTEGER,
    "powerKw" INTEGER,
    -- Potencia fiscal (CVF), base del IVTM.
    "fiscalHorsepower" DECIMAL(5,2),
    "tankCapacityMl" INTEGER,
    "batteryCapacityWh" INTEGER,
    -- Milésimas de moneda por kWh (0,152 €/kWh → 152).
    "homeElectricityPriceMillis" INTEGER,
    -- Validado con zod: neumáticos, presiones, aceite, notas.
    "quickFacts" JSONB,
    "tracksOdometer" BOOLEAN NOT NULL DEFAULT true,
    "tracksEnergy" BOOLEAN NOT NULL DEFAULT true,
    "hasInspection" BOOLEAN NOT NULL DEFAULT true,
    "hasInsurance" BOOLEAN NOT NULL DEFAULT true,
    "hasTax" BOOLEAN NOT NULL DEFAULT true,
    -- Desnormalizado: lectura de fecha más reciente.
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
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicles_vehicle_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "vehicles_vehicle_non_negative_check" CHECK (COALESCE("currentOdometerKm", 0) >= 0 AND COALESCE("estimatedAnnualKm", 0) >= 0 AND COALESCE("purchaseOdometerKm", 0) >= 0 AND COALESCE("purchasePriceCents", 0) >= 0 AND COALESCE("estimatedValueCents", 0) >= 0 AND COALESCE("salePriceCents", 0) >= 0 AND COALESCE("homeElectricityPriceMillis", 0) >= 0)
);
CREATE INDEX "vehicles_vehicle_householdId_archivedAt_idx" ON "vehicles_vehicle" ("householdId", "archivedAt");
CREATE INDEX "vehicles_vehicle_createdByMemberId_idx" ON "vehicles_vehicle" ("createdByMemberId");
CREATE UNIQUE INDEX "vehicles_vehicle_householdId_plate_key" ON "vehicles_vehicle" ("householdId", "plate") WHERE "plate" IS NOT NULL AND "archivedAt" IS NULL;
ALTER TABLE "vehicles_vehicle" ADD CONSTRAINT "vehicles_vehicle_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "vehicles_vehicle" ADD CONSTRAINT "vehicles_vehicle_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
