-- Migración inicial de «pets».
-- Módulo Mascotas: tablas `pets_*`. Especificación: docs/spec/04-mascotas.md, apartado 4.
-- Esquema inicial MÍNIMO del esqueleto: la ficha de la mascota.
--
-- TODO(pets): resto del apartado 4, cada bloque en su propia migración: `pets_weight_entry`,
-- `pets_care_plan`, `pets_vaccination`, `pets_deworming`, `pets_medication`,
-- `pets_medication_dose`, `pets_vet_visit`, `pets_contact` (con `Pet.primaryVetContactId`),
-- `pets_document`, `pets_insurance_policy`, `pets_diet`, `pets_supply`,
-- `pets_service_record` y rutinas de cuidados.
--
-- SQL plano aplicado por `fogarr migrate` (docs/arquitectura/04-convenciones.md, apartado 5).
-- Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves
-- foráneas. Las referencias entre tablas de hogar son COMPUESTAS `("householdId", <id>)`:
-- la base de datos rechaza una fila que apunte a un miembro, lista o gasto de otro hogar.

-- Enumerados
CREATE TYPE "pets_sex" AS ENUM ('MALE', 'FEMALE', 'UNKNOWN');
CREATE TYPE "pets_status" AS ENUM ('ACTIVE', 'DECEASED', 'REHOMED', 'LOST');

-- pets_pet
-- Ficha de la mascota. La foto no es una columna: es un adjunto con role = "avatar".
-- Único parcial: (householdId, microchipNumber) WHERE microchipNumber IS NOT NULL.
CREATE TABLE "pets_pet" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    -- Clave del catálogo en código; validada con zod.
    "speciesKey" TEXT NOT NULL,
    -- Obligatorio si speciesKey = "other".
    "speciesCustom" TEXT,
    "breed" TEXT,
    "sex" "pets_sex" NOT NULL DEFAULT 'UNKNOWN',
    -- NULL = no se sabe.
    "isNeutered" BOOLEAN,
    "birthDate" DATE,
    "isBirthDateApproximate" BOOLEAN NOT NULL DEFAULT false,
    "arrivalDate" DATE,
    "description" TEXT,
    -- Normalizado sin espacios, en mayúsculas.
    "microchipNumber" TEXT,
    "microchipDate" DATE,
    "microchipLocation" TEXT,
    "passportNumber" TEXT,
    "registryName" TEXT,
    "registryNumber" TEXT,
    "allergies" TEXT,
    "chronicConditions" TEXT,
    "notes" TEXT,
    "status" "pets_status" NOT NULL DEFAULT 'ACTIVE',
    "statusDate" DATE,
    -- Destinatario por defecto de los recordatorios.
    "primaryCarerMemberId" TEXT,
    "targetWeightGrams" INTEGER,
    -- Se fija al salir de ACTIVE.
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_pet_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "pets_pet_householdId_status_name_idx" ON "pets_pet" ("householdId", "status", "name");
CREATE INDEX "pets_pet_primaryCarerMemberId_idx" ON "pets_pet" ("primaryCarerMemberId");
CREATE INDEX "pets_pet_createdByMemberId_idx" ON "pets_pet" ("createdByMemberId");
CREATE UNIQUE INDEX "pets_pet_householdId_microchipNumber_key" ON "pets_pet" ("householdId", "microchipNumber") WHERE "microchipNumber" IS NOT NULL;
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_primaryCarerMemberId_fkey" FOREIGN KEY ("householdId", "primaryCarerMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("primaryCarerMemberId") ON UPDATE CASCADE;
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
