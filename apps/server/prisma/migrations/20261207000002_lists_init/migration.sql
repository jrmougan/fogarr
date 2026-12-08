-- Migración inicial de «lists». Una migración por propietario (04-convenciones.md).
-- Generada con `prisma migrate diff` y completada con SQL manual al final.

-- CreateEnum
CREATE TYPE "lists_list_type" AS ENUM ('SHOPPING', 'TODO', 'PACKING', 'WISHLIST', 'GENERIC');

-- CreateEnum
CREATE TYPE "lists_list_visibility" AS ENUM ('HOUSEHOLD', 'RESTRICTED', 'PRIVATE');

-- CreateTable
CREATE TABLE "lists_list" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "type" "lists_list_type" NOT NULL DEFAULT 'SHOPPING',
    "name" VARCHAR(60) NOT NULL,
    "description" VARCHAR(200),
    "icon" TEXT,
    "color" TEXT,
    "visibility" "lists_list_visibility" NOT NULL DEFAULT 'HOUSEHOLD',
    "ownerMemberId" TEXT,
    "dueDate" DATE,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lists_list_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lists_item" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "quantity" DECIMAL(10,3),
    "unit" VARCHAR(20),
    "note" VARCHAR(500),
    "aisleKey" VARCHAR(40),
    "isChecked" BOOLEAN NOT NULL DEFAULT false,
    "checkedByMemberId" TEXT,
    "checkedAt" TIMESTAMPTZ(3),
    "assignedToMemberId" TEXT,
    "dueDate" DATE,
    "url" VARCHAR(2000),
    "estimatedPriceCents" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lists_item_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lists_list_householdId_archivedAt_sortOrder_idx" ON "lists_list"("householdId", "archivedAt", "sortOrder");

-- CreateIndex
CREATE INDEX "lists_list_householdId_type_idx" ON "lists_list"("householdId", "type");

-- CreateIndex
CREATE INDEX "lists_list_ownerMemberId_idx" ON "lists_list"("ownerMemberId");

-- CreateIndex
CREATE INDEX "lists_list_createdByMemberId_idx" ON "lists_list"("createdByMemberId");

-- CreateIndex
CREATE INDEX "lists_item_householdId_listId_sortOrder_idx" ON "lists_item"("householdId", "listId", "sortOrder");

-- CreateIndex
CREATE INDEX "lists_item_listId_isChecked_idx" ON "lists_item"("listId", "isChecked");

-- CreateIndex
CREATE INDEX "lists_item_householdId_assignedToMemberId_isChecked_idx" ON "lists_item"("householdId", "assignedToMemberId", "isChecked");

-- CreateIndex
CREATE INDEX "lists_item_checkedByMemberId_idx" ON "lists_item"("checkedByMemberId");

-- CreateIndex
CREATE INDEX "lists_item_assignedToMemberId_idx" ON "lists_item"("assignedToMemberId");

-- CreateIndex
CREATE INDEX "lists_item_createdByMemberId_idx" ON "lists_item"("createdByMemberId");

-- AddForeignKey
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_ownerMemberId_fkey" FOREIGN KEY ("ownerMemberId") REFERENCES "core_member"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_listId_fkey" FOREIGN KEY ("listId") REFERENCES "lists_list"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_checkedByMemberId_fkey" FOREIGN KEY ("checkedByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_assignedToMemberId_fkey" FOREIGN KEY ("assignedToMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- SQL manual (Prisma no lo modela). Véase docs/spec/03-listas.md, apartado 8.
-- ---------------------------------------------------------------------------
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_private_owner_check" CHECK (("visibility" = 'PRIVATE') = ("ownerMemberId" IS NOT NULL));
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_quantity_check" CHECK ("quantity" IS NULL OR ("quantity" > 0 AND "quantity" <= 100000));
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_estimated_price_check" CHECK ("estimatedPriceCents" IS NULL OR "estimatedPriceCents" >= 0);
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_checked_check" CHECK ("isChecked" OR ("checkedAt" IS NULL AND "checkedByMemberId" IS NULL));
