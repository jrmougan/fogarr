-- Migración inicial de «pets». Una migración por propietario (04-convenciones.md).
-- Generada con `prisma migrate diff` y completada con SQL manual al final.

-- CreateEnum
CREATE TYPE "pets_sex" AS ENUM ('MALE', 'FEMALE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "pets_status" AS ENUM ('ACTIVE', 'DECEASED', 'REHOMED', 'LOST');

-- CreateTable
CREATE TABLE "pets_pet" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "speciesKey" TEXT NOT NULL,
    "speciesCustom" TEXT,
    "breed" TEXT,
    "sex" "pets_sex" NOT NULL DEFAULT 'UNKNOWN',
    "isNeutered" BOOLEAN,
    "birthDate" DATE,
    "isBirthDateApproximate" BOOLEAN NOT NULL DEFAULT false,
    "arrivalDate" DATE,
    "description" TEXT,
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
    "primaryCarerMemberId" TEXT,
    "targetWeightGrams" INTEGER,
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pets_pet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pets_pet_householdId_status_name_idx" ON "pets_pet"("householdId", "status", "name");

-- CreateIndex
CREATE INDEX "pets_pet_primaryCarerMemberId_idx" ON "pets_pet"("primaryCarerMemberId");

-- CreateIndex
CREATE INDEX "pets_pet_createdByMemberId_idx" ON "pets_pet"("createdByMemberId");

-- AddForeignKey
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_primaryCarerMemberId_fkey" FOREIGN KEY ("primaryCarerMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- SQL manual (Prisma no lo modela). Véase docs/spec/04-mascotas.md.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "pets_pet_householdId_microchipNumber_key" ON "pets_pet" ("householdId", "microchipNumber") WHERE "microchipNumber" IS NOT NULL;
