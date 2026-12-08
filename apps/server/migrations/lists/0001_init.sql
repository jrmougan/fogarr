-- Migración inicial de «lists».
-- Módulo Listas: tablas `lists_*`. Especificación: docs/spec/03-listas.md, apartado 4.
-- Esquema inicial MÍNIMO del esqueleto: listas y elementos (MVP).
--
-- TODO(lists): resto del apartado 4 (v1), cada bloque en su propia migración:
-- `lists_list_member`, `lists_section` (con `ListItem.sectionId`), pasillos del hogar,
-- plantillas, recurrencia e historial.
--
-- SQL plano aplicado por `fogarr migrate` (docs/arquitectura/04-convenciones.md, apartado 5).
-- Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves
-- foráneas. Las referencias entre tablas de hogar son COMPUESTAS `("householdId", <id>)`:
-- la base de datos rechaza una fila que apunte a un miembro, lista o gasto de otro hogar.

-- Enumerados
CREATE TYPE "lists_list_type" AS ENUM ('SHOPPING', 'TODO', 'PACKING', 'WISHLIST', 'GENERIC');
CREATE TYPE "lists_list_visibility" AS ENUM ('HOUSEHOLD', 'RESTRICTED', 'PRIVATE');

-- lists_list
-- Lista. CHECK: (visibility = 'PRIVATE') = (ownerMemberId IS NOT NULL).
-- `ownerMemberId` usa ON DELETE CASCADE como excepción justificada: SET NULL violaría el CHECK.
CREATE TABLE "lists_list" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- Inmutable.
    "type" "lists_list_type" NOT NULL DEFAULT 'SHOPPING',
    "name" VARCHAR(60) NOT NULL,
    "description" VARCHAR(200),
    "icon" TEXT,
    "color" TEXT,
    "visibility" "lists_list_visibility" NOT NULL DEFAULT 'HOUSEHOLD',
    -- Solo en PRIVATE.
    "ownerMemberId" TEXT,
    "dueDate" DATE,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    -- Se incrementa en cada mutación de la lista o de sus elementos.
    "revision" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_list_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_list_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "lists_list_private_owner_check" CHECK (("visibility" = 'PRIVATE') = ("ownerMemberId" IS NOT NULL))
);
CREATE INDEX "lists_list_householdId_archivedAt_sortOrder_idx" ON "lists_list" ("householdId", "archivedAt", "sortOrder");
CREATE INDEX "lists_list_householdId_type_idx" ON "lists_list" ("householdId", "type");
CREATE INDEX "lists_list_ownerMemberId_idx" ON "lists_list" ("ownerMemberId");
CREATE INDEX "lists_list_createdByMemberId_idx" ON "lists_list" ("createdByMemberId");
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_ownerMemberId_fkey" FOREIGN KEY ("householdId", "ownerMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- lists_item
-- Elemento de lista. El `id` puede venir generado por el cliente (cuid2).
-- CHECK: cantidad en (0, 100000]; precio estimado >= 0; coherencia de marcado.
-- No existe columna de precio real ni relación con gastos.
CREATE TABLE "lists_item" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    -- Decimal justificado: «1,5 kg»; no es dinero.
    "quantity" DECIMAL(10,3),
    "unit" VARCHAR(20),
    "note" VARCHAR(500),
    -- Solo SHOPPING.
    "aisleKey" VARCHAR(40),
    "isChecked" BOOLEAN NOT NULL DEFAULT false,
    "checkedByMemberId" TEXT,
    "checkedAt" TIMESTAMPTZ(3),
    "assignedToMemberId" TEXT,
    -- Solo TODO (v1).
    "dueDate" DATE,
    -- Solo WISHLIST (v1).
    "url" VARCHAR(2000),
    -- Solo WISHLIST (v1). Informativo.
    "estimatedPriceCents" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_item_quantity_check" CHECK ("quantity" IS NULL OR ("quantity" > 0 AND "quantity" <= 100000)),
    CONSTRAINT "lists_item_estimated_price_check" CHECK ("estimatedPriceCents" IS NULL OR "estimatedPriceCents" >= 0),
    CONSTRAINT "lists_item_checked_check" CHECK ("isChecked" OR ("checkedAt" IS NULL AND "checkedByMemberId" IS NULL))
);
CREATE INDEX "lists_item_householdId_listId_sortOrder_idx" ON "lists_item" ("householdId", "listId", "sortOrder");
CREATE INDEX "lists_item_listId_isChecked_idx" ON "lists_item" ("listId", "isChecked");
CREATE INDEX "lists_item_householdId_assignedToMemberId_isChecked_idx" ON "lists_item" ("householdId", "assignedToMemberId", "isChecked");
CREATE INDEX "lists_item_checkedByMemberId_idx" ON "lists_item" ("checkedByMemberId");
CREATE INDEX "lists_item_assignedToMemberId_idx" ON "lists_item" ("assignedToMemberId");
CREATE INDEX "lists_item_createdByMemberId_idx" ON "lists_item" ("createdByMemberId");
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_listId_fkey" FOREIGN KEY ("householdId", "listId") REFERENCES "lists_list" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_checkedByMemberId_fkey" FOREIGN KEY ("householdId", "checkedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("checkedByMemberId") ON UPDATE CASCADE;
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_assignedToMemberId_fkey" FOREIGN KEY ("householdId", "assignedToMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("assignedToMemberId") ON UPDATE CASCADE;
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
