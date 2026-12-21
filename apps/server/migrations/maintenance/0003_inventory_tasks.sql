-- Inventario, tareas e intervenciones de «maintenance» (docs/spec/06-mantenimiento.md, apartado 4;
-- docs/cambios/2026-12-20-modulo-mantenimiento.md). Las incidencias, los contratos y los recibos
-- van en su propia migración.
--
-- Las claves ajenas entre tablas de hogar son compuestas `("householdId", <id>)`. Donde la
-- especificación dice «Restrict» es `NO ACTION`: también impide borrar el padre, pero se comprueba
-- al final de la sentencia y no estorba al borrado en cascada del hogar entero.
-- `searchText` es el texto en minúsculas y sin diacríticos (`normalizeText`) que escribe el servicio.
-- Las «Tareas del hogar» (RF-MAN-61 a RF-MAN-65) no tienen tabla: son series de `core_reminder`.

CREATE TYPE "maintenance_asset_kind" AS ENUM ('APPLIANCE', 'INSTALLATION', 'ELECTRONICS', 'FURNITURE', 'STRUCTURE', 'OTHER');
CREATE TYPE "maintenance_asset_status" AS ENUM ('IN_USE', 'STORED', 'BROKEN', 'RETIRED');
CREATE TYPE "maintenance_warranty_kind" AS ENUM ('LEGAL', 'MANUFACTURER', 'EXTENDED', 'INSTALLER');
CREATE TYPE "maintenance_recurrence_unit" AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');
CREATE TYPE "maintenance_recurrence_anchor" AS ENUM ('DUE', 'COMPLETION');
CREATE TYPE "maintenance_task_status" AS ENUM ('ACTIVE', 'PAUSED', 'DONE', 'ARCHIVED');
CREATE TYPE "maintenance_assignee_mode" AS ENUM ('ANYONE', 'FIXED', 'ROTATION');
CREATE TYPE "maintenance_priority" AS ENUM ('LOW', 'NORMAL', 'HIGH');
CREATE TYPE "maintenance_intervention_kind" AS ENUM ('TASK_COMPLETION', 'REPAIR', 'INSPECTION', 'INSTALLATION', 'REPLACEMENT', 'IMPROVEMENT', 'OTHER');

-- maintenance_property: destino de las claves compuestas de las tablas nuevas.
ALTER TABLE "maintenance_property" ADD CONSTRAINT "maintenance_property_householdId_id_key" UNIQUE ("householdId", "id");

-- maintenance_room
CREATE TABLE "maintenance_room" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    -- Clave del catálogo de tipos de estancia (`domain/catalogs.ts`) o nula.
    "kindKey" TEXT,
    -- 0 = planta baja; negativos = sótano.
    "floor" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_room_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_room_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_room_name_check" CHECK (char_length("name") BETWEEN 1 AND 60)
);
CREATE INDEX "maintenance_room_householdId_propertyId_sortOrder_idx" ON "maintenance_room" ("householdId", "propertyId", "sortOrder");
-- Nombre único por vivienda sin distinguir mayúsculas (RF-MAN-03 b).
CREATE UNIQUE INDEX "maintenance_room_propertyId_name_key" ON "maintenance_room" ("propertyId", lower("name"));
ALTER TABLE "maintenance_room" ADD CONSTRAINT "maintenance_room_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Las estancias se van con su vivienda, que solo se borra vacía (RF-MAN-02 d).
ALTER TABLE "maintenance_room" ADD CONSTRAINT "maintenance_room_propertyId_fkey" FOREIGN KEY ("householdId", "propertyId") REFERENCES "maintenance_property" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- maintenance_asset
CREATE TABLE "maintenance_asset" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "roomId" TEXT,
    "kind" "maintenance_asset_kind" NOT NULL DEFAULT 'OTHER',
    -- Clave del catálogo de categorías (`domain/catalogs.ts`); una desconocida se pinta como `other`.
    "categoryKey" TEXT NOT NULL DEFAULT 'other',
    "name" TEXT NOT NULL,
    "brand" TEXT,
    "model" TEXT,
    "serialNumber" TEXT,
    "purchaseDate" DATE,
    "purchasePriceCents" INTEGER,
    "purchasedFrom" TEXT,
    "contactId" TEXT,
    "installedOn" DATE,
    "expectedLifeYears" INTEGER,
    -- Solo http(s); lo valida el servicio.
    "manualUrl" TEXT,
    -- [{ "label": "Tamaño de filtro", "value": "60×20" }], hasta 30.
    "specs" JSONB NOT NULL DEFAULT '[]',
    "status" "maintenance_asset_status" NOT NULL DEFAULT 'IN_USE',
    "retiredOn" DATE,
    "retiredReason" TEXT,
    -- Elemento al que sustituye (RF-MAN-11).
    "replacesAssetId" TEXT,
    "notes" TEXT,
    -- Nombre, marca, modelo y número de serie normalizados, para buscar.
    "searchText" TEXT NOT NULL,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_asset_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_asset_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_asset_householdId_replacesAssetId_key" UNIQUE ("householdId", "replacesAssetId"),
    CONSTRAINT "maintenance_asset_name_check" CHECK (char_length("name") BETWEEN 1 AND 120),
    CONSTRAINT "maintenance_asset_purchasePriceCents_check" CHECK ("purchasePriceCents" IS NULL OR "purchasePriceCents" >= 0),
    CONSTRAINT "maintenance_asset_expectedLifeYears_check" CHECK ("expectedLifeYears" IS NULL OR "expectedLifeYears" BETWEEN 1 AND 200),
    CONSTRAINT "maintenance_asset_retired_check" CHECK ("status" <> 'RETIRED' OR "retiredOn" IS NOT NULL),
    CONSTRAINT "maintenance_asset_replaces_check" CHECK ("replacesAssetId" IS NULL OR "replacesAssetId" <> "id")
);
CREATE INDEX "maintenance_asset_householdId_propertyId_status_idx" ON "maintenance_asset" ("householdId", "propertyId", "status");
CREATE INDEX "maintenance_asset_householdId_categoryKey_idx" ON "maintenance_asset" ("householdId", "categoryKey");
CREATE INDEX "maintenance_asset_householdId_roomId_idx" ON "maintenance_asset" ("householdId", "roomId");
CREATE INDEX "maintenance_asset_householdId_contactId_idx" ON "maintenance_asset" ("householdId", "contactId");
CREATE INDEX "maintenance_asset_createdByMemberId_idx" ON "maintenance_asset" ("createdByMemberId");
ALTER TABLE "maintenance_asset" ADD CONSTRAINT "maintenance_asset_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_asset" ADD CONSTRAINT "maintenance_asset_propertyId_fkey" FOREIGN KEY ("householdId", "propertyId") REFERENCES "maintenance_property" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "maintenance_asset" ADD CONSTRAINT "maintenance_asset_roomId_fkey" FOREIGN KEY ("householdId", "roomId") REFERENCES "maintenance_room" ("householdId", "id") ON DELETE SET NULL ("roomId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_asset" ADD CONSTRAINT "maintenance_asset_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_asset" ADD CONSTRAINT "maintenance_asset_replacesAssetId_fkey" FOREIGN KEY ("householdId", "replacesAssetId") REFERENCES "maintenance_asset" ("householdId", "id") ON DELETE SET NULL ("replacesAssetId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_asset" ADD CONSTRAINT "maintenance_asset_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- maintenance_warranty
CREATE TABLE "maintenance_warranty" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "kind" "maintenance_warranty_kind" NOT NULL DEFAULT 'LEGAL',
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    -- Quién responde de la garantía.
    "contactId" TEXT,
    "reference" TEXT,
    "coverage" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_warranty_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_warranty_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_warranty_dates_check" CHECK ("endDate" >= "startDate")
);
CREATE INDEX "maintenance_warranty_householdId_endDate_idx" ON "maintenance_warranty" ("householdId", "endDate");
CREATE INDEX "maintenance_warranty_householdId_assetId_idx" ON "maintenance_warranty" ("householdId", "assetId");
CREATE INDEX "maintenance_warranty_householdId_contactId_idx" ON "maintenance_warranty" ("householdId", "contactId");
ALTER TABLE "maintenance_warranty" ADD CONSTRAINT "maintenance_warranty_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_warranty" ADD CONSTRAINT "maintenance_warranty_assetId_fkey" FOREIGN KEY ("householdId", "assetId") REFERENCES "maintenance_asset" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_warranty" ADD CONSTRAINT "maintenance_warranty_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;

-- maintenance_task
CREATE TABLE "maintenance_task" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "assetId" TEXT,
    "roomId" TEXT,
    -- Plantilla de origen; solo informativa (la tarea es una copia independiente).
    "templateKey" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    -- [{ "id": "s1", "text": "Cerrar la llave de paso" }], hasta 30.
    "checklist" JSONB NOT NULL DEFAULT '[]',
    -- Consumibles (RF-MAN-59), hasta 10.
    "supplies" TEXT[] NOT NULL DEFAULT '{}',
    -- Periodicidad: las tres a la vez o ninguna. Sin ellas, la tarea es puntual.
    "recurrenceUnit" "maintenance_recurrence_unit",
    "recurrenceEvery" INTEGER,
    "recurrenceAnchor" "maintenance_recurrence_anchor",
    -- Fecha de la ocurrencia actual. Nula si está en pausa o terminada.
    "nextDueDate" DATE,
    -- Primera fecha de la serie con anclaje DUE: de ella salen todas, y posponer no la mueve.
    "anchorDate" DATE,
    -- Fecha teórica de la ocurrencia actual en esa serie: posponerla o adelantarla no la cambia.
    "seriesDate" DATE,
    "lastCompletedOn" DATE,
    -- Número de la ocurrencia actual; forma parte de la clave de su recordatorio.
    "occurrenceSeq" INTEGER NOT NULL DEFAULT 0,
    -- Antelaciones en minutos; vacío = las del ajuste del módulo.
    "leadTimes" INTEGER[] NOT NULL DEFAULT '{}',
    -- En ROTATION, los miembros, el orden y el turno están en `core_rotation`.
    "assigneeMode" "maintenance_assignee_mode" NOT NULL DEFAULT 'ANYONE',
    "priority" "maintenance_priority" NOT NULL DEFAULT 'NORMAL',
    "estimatedMinutes" INTEGER,
    "requiresProfessional" BOOLEAN NOT NULL DEFAULT false,
    "contactId" TEXT,
    "status" "maintenance_task_status" NOT NULL DEFAULT 'ACTIVE',
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_task_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_task_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_task_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
    CONSTRAINT "maintenance_task_recurrence_check" CHECK (
        ("recurrenceUnit" IS NULL AND "recurrenceEvery" IS NULL AND "recurrenceAnchor" IS NULL)
        OR ("recurrenceUnit" IS NOT NULL AND "recurrenceEvery" IS NOT NULL AND "recurrenceEvery" >= 1 AND "recurrenceAnchor" IS NOT NULL)
    ),
    CONSTRAINT "maintenance_task_due_check" CHECK ("status" <> 'ACTIVE' OR ("nextDueDate" IS NOT NULL AND "anchorDate" IS NOT NULL AND "seriesDate" IS NOT NULL)),
    CONSTRAINT "maintenance_task_rotation_check" CHECK ("assigneeMode" <> 'ROTATION' OR "recurrenceUnit" IS NOT NULL),
    CONSTRAINT "maintenance_task_estimatedMinutes_check" CHECK ("estimatedMinutes" IS NULL OR "estimatedMinutes" > 0)
);
CREATE INDEX "maintenance_task_householdId_status_nextDueDate_idx" ON "maintenance_task" ("householdId", "status", "nextDueDate");
CREATE INDEX "maintenance_task_householdId_propertyId_status_idx" ON "maintenance_task" ("householdId", "propertyId", "status");
CREATE INDEX "maintenance_task_householdId_assetId_idx" ON "maintenance_task" ("householdId", "assetId");
CREATE INDEX "maintenance_task_householdId_roomId_idx" ON "maintenance_task" ("householdId", "roomId");
CREATE INDEX "maintenance_task_householdId_contactId_idx" ON "maintenance_task" ("householdId", "contactId");
CREATE INDEX "maintenance_task_createdByMemberId_idx" ON "maintenance_task" ("createdByMemberId");
ALTER TABLE "maintenance_task" ADD CONSTRAINT "maintenance_task_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_task" ADD CONSTRAINT "maintenance_task_propertyId_fkey" FOREIGN KEY ("householdId", "propertyId") REFERENCES "maintenance_property" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "maintenance_task" ADD CONSTRAINT "maintenance_task_assetId_fkey" FOREIGN KEY ("householdId", "assetId") REFERENCES "maintenance_asset" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_task" ADD CONSTRAINT "maintenance_task_roomId_fkey" FOREIGN KEY ("householdId", "roomId") REFERENCES "maintenance_room" ("householdId", "id") ON DELETE SET NULL ("roomId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_task" ADD CONSTRAINT "maintenance_task_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_task" ADD CONSTRAINT "maintenance_task_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- maintenance_task_assignee: solo asignados fijos (`assigneeMode = FIXED`).
CREATE TABLE "maintenance_task_assignee" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_task_assignee_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_task_assignee_householdId_taskId_memberId_key" UNIQUE ("householdId", "taskId", "memberId")
);
CREATE INDEX "maintenance_task_assignee_householdId_memberId_idx" ON "maintenance_task_assignee" ("householdId", "memberId");
ALTER TABLE "maintenance_task_assignee" ADD CONSTRAINT "maintenance_task_assignee_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_task_assignee" ADD CONSTRAINT "maintenance_task_assignee_taskId_fkey" FOREIGN KEY ("householdId", "taskId") REFERENCES "maintenance_task" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_task_assignee" ADD CONSTRAINT "maintenance_task_assignee_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- maintenance_task_template: catálogo (de sistema, sin hogar; o propias de un hogar).
CREATE TABLE "maintenance_task_template" (
    "id" TEXT NOT NULL,
    "householdId" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "key" TEXT NOT NULL,
    -- Solo en las del hogar; las de sistema se traducen con `maintenance.systemTemplate.<key>.*`.
    "title" TEXT,
    "description" TEXT,
    -- En las de sistema, [{ "id": "s1" }]: el texto sale de i18n.
    "checklist" JSONB NOT NULL DEFAULT '[]',
    -- Categorías de elemento a las que se sugiere. Vacío = tarea de vivienda.
    "assetCategoryKeys" TEXT[] NOT NULL DEFAULT '{}',
    "supplies" TEXT[] NOT NULL DEFAULT '{}',
    "recurrenceUnit" "maintenance_recurrence_unit",
    "recurrenceEvery" INTEGER,
    "recurrenceAnchor" "maintenance_recurrence_anchor",
    -- Mes sugerido para la primera fecha (1..12).
    "suggestedMonth" INTEGER,
    "estimatedMinutes" INTEGER,
    "requiresProfessional" BOOLEAN NOT NULL DEFAULT false,
    "icon" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_task_template_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_task_template_scope_check" CHECK (
        ("isSystem" AND "householdId" IS NULL) OR (NOT "isSystem" AND "householdId" IS NOT NULL AND "title" IS NOT NULL)
    ),
    CONSTRAINT "maintenance_task_template_recurrence_check" CHECK (
        ("recurrenceUnit" IS NULL AND "recurrenceEvery" IS NULL AND "recurrenceAnchor" IS NULL)
        OR ("recurrenceUnit" IS NOT NULL AND "recurrenceEvery" IS NOT NULL AND "recurrenceEvery" >= 1 AND "recurrenceAnchor" IS NOT NULL)
    ),
    CONSTRAINT "maintenance_task_template_suggestedMonth_check" CHECK ("suggestedMonth" IS NULL OR "suggestedMonth" BETWEEN 1 AND 12),
    CONSTRAINT "maintenance_task_template_estimatedMinutes_check" CHECK ("estimatedMinutes" IS NULL OR "estimatedMinutes" > 0)
);
CREATE INDEX "maintenance_task_template_householdId_sortOrder_idx" ON "maintenance_task_template" ("householdId", "sortOrder");
CREATE UNIQUE INDEX "maintenance_task_template_system_key" ON "maintenance_task_template" ("key") WHERE "householdId" IS NULL;
CREATE UNIQUE INDEX "maintenance_task_template_householdId_key_key" ON "maintenance_task_template" ("householdId", "key") WHERE "householdId" IS NOT NULL;
CREATE INDEX "maintenance_task_template_createdByMemberId_idx" ON "maintenance_task_template" ("createdByMemberId");
ALTER TABLE "maintenance_task_template" ADD CONSTRAINT "maintenance_task_template_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_task_template" ADD CONSTRAINT "maintenance_task_template_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- maintenance_intervention: el historial.
CREATE TABLE "maintenance_intervention" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "assetId" TEXT,
    "taskId" TEXT,
    "kind" "maintenance_intervention_kind" NOT NULL,
    "title" TEXT NOT NULL,
    "performedOn" DATE NOT NULL,
    "performedByMemberId" TEXT,
    "contactId" TEXT,
    "notes" TEXT,
    -- Pasos marcados al completar, con su texto de entonces: [{ "id": "s1", "text": "…" }].
    "checklistDone" JSONB NOT NULL DEFAULT '[]',
    "durationMinutes" INTEGER,
    -- Copia de trabajo del importe de `core_cost`, que es la fuente de verdad.
    "costCents" INTEGER,
    -- Ocurrencia de la tarea que la originó: con `taskId`, una sola intervención por ocurrencia.
    "taskOccurrenceSeq" INTEGER,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_intervention_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maintenance_intervention_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "maintenance_intervention_occurrence_key" UNIQUE ("householdId", "taskId", "taskOccurrenceSeq"),
    CONSTRAINT "maintenance_intervention_title_check" CHECK (char_length("title") BETWEEN 1 AND 120),
    CONSTRAINT "maintenance_intervention_costCents_check" CHECK ("costCents" IS NULL OR "costCents" >= 0),
    CONSTRAINT "maintenance_intervention_durationMinutes_check" CHECK ("durationMinutes" IS NULL OR "durationMinutes" > 0)
);
CREATE INDEX "maintenance_intervention_householdId_performedOn_idx" ON "maintenance_intervention" ("householdId", "performedOn", "id");
CREATE INDEX "maintenance_intervention_householdId_propertyId_performedOn_idx" ON "maintenance_intervention" ("householdId", "propertyId", "performedOn");
CREATE INDEX "maintenance_intervention_householdId_assetId_performedOn_idx" ON "maintenance_intervention" ("householdId", "assetId", "performedOn");
CREATE INDEX "maintenance_intervention_householdId_contactId_performedOn_idx" ON "maintenance_intervention" ("householdId", "contactId", "performedOn");
CREATE INDEX "maintenance_intervention_performedByMemberId_idx" ON "maintenance_intervention" ("performedByMemberId");
CREATE INDEX "maintenance_intervention_createdByMemberId_idx" ON "maintenance_intervention" ("createdByMemberId");
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_propertyId_fkey" FOREIGN KEY ("householdId", "propertyId") REFERENCES "maintenance_property" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- Un elemento con historial no se borra (RF-MAN-12 a).
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_assetId_fkey" FOREIGN KEY ("householdId", "assetId") REFERENCES "maintenance_asset" ("householdId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_taskId_fkey" FOREIGN KEY ("householdId", "taskId") REFERENCES "maintenance_task" ("householdId", "id") ON DELETE SET NULL ("taskId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_performedByMemberId_fkey" FOREIGN KEY ("householdId", "performedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("performedByMemberId") ON UPDATE CASCADE;
ALTER TABLE "maintenance_intervention" ADD CONSTRAINT "maintenance_intervention_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- Políticas de seguridad a nivel de fila: escritas, sin exigirlas (0002_household_rls.sql).
CREATE POLICY "maintenance_room_household_isolation" ON "maintenance_room"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_asset_household_isolation" ON "maintenance_asset"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_warranty_household_isolation" ON "maintenance_warranty"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_task_household_isolation" ON "maintenance_task"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_task_assignee_household_isolation" ON "maintenance_task_assignee"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_intervention_household_isolation" ON "maintenance_intervention"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
-- Catálogo: se leen también las de sistema; solo se escriben las del hogar.
CREATE POLICY "maintenance_task_template_household_select" ON "maintenance_task_template" FOR SELECT
    USING ("householdId" IS NULL OR "householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_task_template_household_insert" ON "maintenance_task_template" FOR INSERT
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_task_template_household_update" ON "maintenance_task_template" FOR UPDATE
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "maintenance_task_template_household_delete" ON "maintenance_task_template" FOR DELETE
    USING ("householdId" = current_setting('fogarr.household_id', true));
