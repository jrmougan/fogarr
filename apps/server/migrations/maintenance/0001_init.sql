-- Migración inicial de «maintenance».
-- Módulo Mantenimiento: tablas `maintenance_*`. Especificación: docs/spec/06-mantenimiento.md, apartado 4.
-- Esquema inicial MÍNIMO del esqueleto: las viviendas.
--
-- TODO(maintenance): resto del apartado 4, cada bloque en su propia migración:
-- `maintenance_room`, `maintenance_asset`, `maintenance_warranty`, `maintenance_task`,
-- `maintenance_task_assignee`, `maintenance_task_template`, `maintenance_issue`,
-- `maintenance_issue_comment`, `maintenance_intervention`, `maintenance_provider`,
-- `maintenance_contract`, `maintenance_contract_bill`, sus enumerados y el SQL manual
-- del apartado 4.8.
--
-- SQL plano aplicado por `fogarr migrate` (docs/arquitectura/04-convenciones.md, apartado 5).
-- Cada tabla lleva junto a ella sus CHECK, sus índices (también los parciales) y sus claves
-- foráneas. Las referencias entre tablas de hogar son COMPUESTAS `("householdId", <id>)`:
-- la base de datos rechaza una fila que apunte a un miembro, lista o gasto de otro hogar.

-- Enumerados
CREATE TYPE "maintenance_property_kind" AS ENUM ('MAIN_RESIDENCE', 'SECOND_RESIDENCE', 'RENTED_OUT', 'ANNEX', 'OTHER');
CREATE TYPE "maintenance_property_tenure" AS ENUM ('OWNED', 'RENTED', 'OTHER');

-- maintenance_property
-- Vivienda. `isDefault`: único parcial por hogar entre las no archivadas.
CREATE TABLE "maintenance_property" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- 1..80
    "name" TEXT NOT NULL,
    "kind" "maintenance_property_kind" NOT NULL DEFAULT 'MAIN_RESIDENCE',
    "tenure" "maintenance_property_tenure" NOT NULL DEFAULT 'OWNED',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "addressLine" TEXT,
    "postalCode" TEXT,
    "city" TEXT,
    -- ISO 3166-1 alfa-2.
    "country" TEXT,
    "cadastralRef" TEXT,
    "builtYear" INTEGER,
    "surfaceM2" INTEGER,
    "notes" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_property_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "maintenance_property_householdId_archivedAt_sortOrder_idx" ON "maintenance_property" ("householdId", "archivedAt", "sortOrder");
CREATE INDEX "maintenance_property_createdByMemberId_idx" ON "maintenance_property" ("createdByMemberId");
CREATE UNIQUE INDEX "maintenance_property_householdId_default_key" ON "maintenance_property" ("householdId") WHERE "isDefault" AND "archivedAt" IS NULL;
ALTER TABLE "maintenance_property" ADD CONSTRAINT "maintenance_property_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_property" ADD CONSTRAINT "maintenance_property_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
