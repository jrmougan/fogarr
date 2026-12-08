-- Migración inicial de «expenses».
-- Módulo Gastos: tablas `expenses_*`. Especificación: docs/spec/02-gastos.md, apartado 4.
-- Esquema inicial MÍNIMO del esqueleto: gasto, partes y categorías.
--
-- TODO(expenses): resto del apartado 4.2, cada bloque en su propia migración
-- `expenses_<descripcion>`: `expenses_receipt_line_item`, `expenses_receipt_line_assignee`,
-- `expenses_receipt_scan`, `expenses_settlement`, libro mayor (`expenses_ledger_*`),
-- `expenses_budget`, `expenses_recurring_series` (con `Expense.seriesId` y
-- `Expense.occurrenceDate`), `expenses_tag` y `expenses_expense_tag`.
--
-- SQL plano aplicado por `fogarr migrate` (docs/arquitectura/04-convenciones.md, apartado 5).
-- Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves
-- foráneas. Las referencias entre tablas de hogar son COMPUESTAS `("householdId", <id>)`:
-- la base de datos rechaza una fila que apunte a un miembro, lista o gasto de otro hogar.

-- Enumerados
CREATE TYPE "expenses_split_strategy" AS ENUM ('EQUAL', 'CUSTOM', 'EXCLUSIVE', 'ITEMIZED', 'PERCENT', 'SHARES');

-- expenses_category
-- Categoría. ÚNICA excepción a `householdId NOT NULL`: las de sistema (catálogo global).
-- CHECK: (householdId IS NULL) = isSystem.
-- Únicos parciales: (key) WHERE isSystem; (householdId, key) WHERE NOT isSystem.
CREATE TABLE "expenses_category" (
    "id" TEXT NOT NULL,
    "householdId" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    -- Inmutable. Las de sistema se traducen con `expenses.systemCategory.<key>`.
    "key" TEXT NOT NULL,
    -- NULL en las de sistema.
    "name" TEXT,
    "emoji" TEXT NOT NULL,
    -- Nombre lucide.
    "icon" TEXT NOT NULL,
    -- "#rrggbb".
    "hex" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_category_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_category_system_check" CHECK (("householdId" IS NULL) = "isSystem")
);
CREATE INDEX "expenses_category_householdId_sortOrder_idx" ON "expenses_category" ("householdId", "sortOrder");
CREATE UNIQUE INDEX "expenses_category_system_key_key" ON "expenses_category" ("key") WHERE "isSystem";
CREATE UNIQUE INDEX "expenses_category_householdId_key_key" ON "expenses_category" ("householdId", "key") WHERE NOT "isSystem";
ALTER TABLE "expenses_category" ADD CONSTRAINT "expenses_category_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- expenses_expense
-- Gasto. Importes en céntimos; `date` es una fecha civil.
-- CHECK: amountCents > 0; origin*: los tres o ninguno.
CREATE TABLE "expenses_expense" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    -- Copia de `Household.currency` al crear.
    "currency" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "categoryId" TEXT NOT NULL,
    "paidByMemberId" TEXT NOT NULL,
    "createdByMemberId" TEXT,
    "splitStrategy" "expenses_split_strategy" NOT NULL,
    "notes" VARCHAR(2000),
    -- sha256 de fila importada (CSV bancario).
    "importFingerprint" TEXT,
    -- `EntityRef` de procedencia (costes de otros módulos).
    "originModule" TEXT,
    "originType" TEXT,
    "originId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_expense_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_expense_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_expense_amount_check" CHECK ("amountCents" > 0),
    CONSTRAINT "expenses_expense_origin_check" CHECK (("originModule" IS NULL AND "originType" IS NULL AND "originId" IS NULL) OR ("originModule" IS NOT NULL AND "originType" IS NOT NULL AND "originId" IS NOT NULL))
);
CREATE INDEX "expenses_expense_householdId_date_id_idx" ON "expenses_expense" ("householdId", "date" DESC, "id" DESC);
CREATE INDEX "expenses_expense_householdId_categoryId_date_idx" ON "expenses_expense" ("householdId", "categoryId", "date");
CREATE INDEX "expenses_expense_householdId_paidByMemberId_idx" ON "expenses_expense" ("householdId", "paidByMemberId");
CREATE INDEX "expenses_expense_householdId_originModule_originType_origin_idx" ON "expenses_expense" ("householdId", "originModule", "originType", "originId");
CREATE INDEX "expenses_expense_categoryId_idx" ON "expenses_expense" ("categoryId");
CREATE INDEX "expenses_expense_paidByMemberId_idx" ON "expenses_expense" ("paidByMemberId");
CREATE INDEX "expenses_expense_createdByMemberId_idx" ON "expenses_expense" ("createdByMemberId");
CREATE UNIQUE INDEX "expenses_expense_householdId_importFingerprint_key" ON "expenses_expense" ("householdId", "importFingerprint");
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- `categoryId` NO es compuesta: las categorías de sistema tienen `householdId` nulo (catálogo
-- global). Que la categoría sea de sistema o del propio hogar lo valida el servicio.
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expenses_category" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_paidByMemberId_fkey" FOREIGN KEY ("householdId", "paidByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- expenses_split
-- Parte de un reparto: una fila por participante.
-- CHECK: amountCents >= 0. Invariante (servicio + test): Σ partes = importe.
CREATE TABLE "expenses_split" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    -- Valor introducido: puntos básicos (PERCENT) o peso (SHARES); nulo en el resto.
    "inputValue" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_split_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_split_amount_check" CHECK ("amountCents" >= 0)
);
CREATE INDEX "expenses_split_householdId_memberId_idx" ON "expenses_split" ("householdId", "memberId");
CREATE INDEX "expenses_split_memberId_idx" ON "expenses_split" ("memberId");
CREATE UNIQUE INDEX "expenses_split_expenseId_memberId_key" ON "expenses_split" ("expenseId", "memberId");
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_expenseId_fkey" FOREIGN KEY ("householdId", "expenseId") REFERENCES "expenses_expense" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_split" ADD CONSTRAINT "expenses_split_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
