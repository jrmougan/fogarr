-- Migración inicial de «expenses». Una migración por propietario (04-convenciones.md).
-- Generada con `prisma migrate diff` y completada con SQL manual al final.

-- CreateEnum
CREATE TYPE "expenses_split_strategy" AS ENUM ('EQUAL', 'CUSTOM', 'EXCLUSIVE', 'ITEMIZED', 'PERCENT', 'SHARES');

-- CreateTable
CREATE TABLE "expenses_category" (
    "id" TEXT NOT NULL,
    "householdId" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "key" TEXT NOT NULL,
    "name" TEXT,
    "emoji" TEXT NOT NULL,
    "icon" TEXT NOT NULL,
    "hex" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses_expense" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "categoryId" TEXT NOT NULL,
    "paidByMemberId" TEXT NOT NULL,
    "createdByMemberId" TEXT,
    "splitStrategy" "expenses_split_strategy" NOT NULL,
    "notes" VARCHAR(2000),
    "importFingerprint" TEXT,
    "originModule" TEXT,
    "originType" TEXT,
    "originId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses_split" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "inputValue" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "expenses_split_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "expenses_category_householdId_sortOrder_idx" ON "expenses_category"("householdId", "sortOrder");

-- CreateIndex
CREATE INDEX "expenses_expense_householdId_date_id_idx" ON "expenses_expense"("householdId", "date" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "expenses_expense_householdId_categoryId_date_idx" ON "expenses_expense"("householdId", "categoryId", "date");

-- CreateIndex
CREATE INDEX "expenses_expense_householdId_paidByMemberId_idx" ON "expenses_expense"("householdId", "paidByMemberId");

-- CreateIndex
CREATE INDEX "expenses_expense_householdId_originModule_originType_origin_idx" ON "expenses_expense"("householdId", "originModule", "originType", "originId");

-- CreateIndex
CREATE INDEX "expenses_expense_categoryId_idx" ON "expenses_expense"("categoryId");

-- CreateIndex
CREATE INDEX "expenses_expense_paidByMemberId_idx" ON "expenses_expense"("paidByMemberId");

-- CreateIndex
CREATE INDEX "expenses_expense_createdByMemberId_idx" ON "expenses_expense"("createdByMemberId");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_expense_householdId_importFingerprint_key" ON "expenses_expense"("householdId", "importFingerprint");

-- CreateIndex
CREATE INDEX "expenses_split_householdId_memberId_idx" ON "expenses_split"("householdId", "memberId");

-- CreateIndex
CREATE INDEX "expenses_split_memberId_idx" ON "expenses_split"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_split_expenseId_memberId_key" ON "expenses_split"("expenseId", "memberId");

-- AddForeignKey
ALTER TABLE "expenses_category" ADD CONSTRAINT "expenses_category_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expenses_category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_paidByMemberId_fkey" FOREIGN KEY ("paidByMemberId") REFERENCES "core_member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_createdByMemberId_fkey" FOREIGN KEY ("createdByMemberId") REFERENCES "core_member"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "expenses_expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "core_member"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- SQL manual (Prisma no lo modela). Véase docs/spec/02-gastos.md, apartado 4.2.
-- ---------------------------------------------------------------------------
ALTER TABLE "expenses_category" ADD CONSTRAINT "expenses_category_system_check" CHECK (("householdId" IS NULL) = "isSystem");
CREATE UNIQUE INDEX "expenses_category_system_key_key" ON "expenses_category" ("key") WHERE "isSystem";
CREATE UNIQUE INDEX "expenses_category_householdId_key_key" ON "expenses_category" ("householdId", "key") WHERE NOT "isSystem";
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_amount_check" CHECK ("amountCents" > 0);
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_origin_check" CHECK (
  ("originModule" IS NULL AND "originType" IS NULL AND "originId" IS NULL)
  OR ("originModule" IS NOT NULL AND "originType" IS NOT NULL AND "originId" IS NOT NULL)
);
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_amount_check" CHECK ("amountCents" >= 0);
