-- Migración inicial de «maintenance». Una migración por propietario (04-convenciones.md).
-- Generada con `prisma migrate diff` y completada con SQL manual al final.

-- CreateEnum
CREATE TYPE "maintenance_property_kind" AS ENUM ('MAIN_RESIDENCE', 'SECOND_RESIDENCE', 'RENTED_OUT', 'ANNEX', 'OTHER');

-- CreateEnum
CREATE TYPE "maintenance_property_tenure" AS ENUM ('OWNED', 'RENTED', 'OTHER');

-- CreateTable
CREATE TABLE "maintenance_property" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "maintenance_property_kind" NOT NULL DEFAULT 'MAIN_RESIDENCE',
    "tenure" "maintenance_property_tenure" NOT NULL DEFAULT 'OWNED',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "addressLine" TEXT,
    "postalCode" TEXT,
    "city" TEXT,
    "country" TEXT,
    "cadastralRef" TEXT,
    "builtYear" INTEGER,
    "surfaceM2" INTEGER,
    "notes" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_property_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_property_householdId_archivedAt_sortOrder_idx" ON "maintenance_property"("householdId", "archivedAt", "sortOrder");

-- CreateIndex
CREATE INDEX "maintenance_property_createdByMemberId_idx" ON "maintenance_property"("createdByMemberId");

-- AddForeignKey
ALTER TABLE "maintenance_property" ADD CONSTRAINT "maintenance_property_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_property" ADD CONSTRAINT "maintenance_property_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- SQL manual (Prisma no lo modela). Véase docs/spec/06-mantenimiento.md.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX "maintenance_property_householdId_default_key" ON "maintenance_property" ("householdId") WHERE "isDefault" AND "archivedAt" IS NULL;
