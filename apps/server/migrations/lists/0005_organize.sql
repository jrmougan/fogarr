-- «Organizar» (docs/spec/03-listas.md, RF-LIS-21, 22, 23 y 26; apartados 4.2, 4.4 y 4.7;
-- docs/cambios/2026-12-24-listas-organizar.md): listas compartidas con algunos, plantillas y
-- recurrencia. La fecha de una tarea ya tenía columna.

-- lists_list: con quién se comparte una lista RESTRICTED (RF-LIS-26), además de quien la creó.
-- Va en la fila, y no en una tabla aparte, para que quién ve la lista cambie siempre con ella.
-- Sin clave ajena (es una colección): el servicio valida a los miembros y su baja los quita.
ALTER TABLE "lists_list" ADD COLUMN "sharedWithMemberIds" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "lists_list" ADD CONSTRAINT "lists_list_shared_check" CHECK ("visibility" = 'RESTRICTED' OR cardinality("sharedWithMemberIds") = 0);

CREATE TYPE "lists_recurrence_mode" AS ENUM ('RESET', 'APPEND_TEMPLATE');
CREATE TYPE "lists_recurrence_unit" AS ENUM ('DAY', 'WEEK', 'MONTH');

-- lists_template
-- Plantilla del hogar (RF-LIS-21): la ve cualquiera con acceso al módulo.
CREATE TABLE "lists_template" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "type" "lists_list_type" NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "description" VARCHAR(200),
    "icon" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_template_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_template_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "lists_template_name_check" CHECK (btrim("name") <> '')
);
CREATE INDEX "lists_template_householdId_type_idx" ON "lists_template" ("householdId", "type");
CREATE INDEX "lists_template_createdByMemberId_idx" ON "lists_template" ("createdByMemberId");
ALTER TABLE "lists_template" ADD CONSTRAINT "lists_template_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_template" ADD CONSTRAINT "lists_template_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
CREATE POLICY "lists_template_household_isolation" ON "lists_template"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- lists_template_item
-- Sin marcas, asignaciones ni fechas (CA1). La sección va por su nombre: las de una lista son suyas.
CREATE TABLE "lists_template_item" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "quantity" DECIMAL(10,3),
    "unit" VARCHAR(20),
    "note" VARCHAR(500),
    "aisleKey" VARCHAR(40),
    "sectionName" VARCHAR(60),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "lists_template_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_template_item_quantity_check" CHECK ("quantity" IS NULL OR ("quantity" > 0 AND "quantity" <= 100000))
);
CREATE INDEX "lists_template_item_householdId_templateId_sortOrder_idx" ON "lists_template_item" ("householdId", "templateId", "sortOrder");
ALTER TABLE "lists_template_item" ADD CONSTRAINT "lists_template_item_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_template_item" ADD CONSTRAINT "lists_template_item_templateId_fkey" FOREIGN KEY ("householdId", "templateId") REFERENCES "lists_template" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "lists_template_item_household_isolation" ON "lists_template_item"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- lists_recurrence
-- Como mucho una por lista (RF-LIS-22). Sin plantilla, una regla APPEND_TEMPLATE está en pausa (CA5).
CREATE TABLE "lists_recurrence" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "mode" "lists_recurrence_mode" NOT NULL,
    "templateId" TEXT,
    "unit" "lists_recurrence_unit" NOT NULL,
    "every" INTEGER NOT NULL,
    "anchorDate" DATE NOT NULL,
    -- Próximo día (en la zona del hogar) en que toca. Avanza con una actualización condicional.
    "nextRunDate" DATE NOT NULL,
    "lastRunAt" TIMESTAMPTZ(3),
    "isPaused" BOOLEAN NOT NULL DEFAULT false,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_recurrence_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_recurrence_householdId_listId_key" UNIQUE ("householdId", "listId"),
    CONSTRAINT "lists_recurrence_every_check" CHECK ("every" BETWEEN 1 AND 52),
    -- No exige aquí que una regla activa tenga plantilla (lo hace el servicio): al borrar el hogar, la
    -- plantilla puede caer antes que la regla, y el CHECK impediría el borrado.
    CONSTRAINT "lists_recurrence_template_check" CHECK ("mode" = 'APPEND_TEMPLATE' OR "templateId" IS NULL)
);
CREATE INDEX "lists_recurrence_householdId_nextRunDate_idx" ON "lists_recurrence" ("householdId", "nextRunDate") WHERE NOT "isPaused";
CREATE INDEX "lists_recurrence_templateId_idx" ON "lists_recurrence" ("templateId");
CREATE INDEX "lists_recurrence_createdByMemberId_idx" ON "lists_recurrence" ("createdByMemberId");
ALTER TABLE "lists_recurrence" ADD CONSTRAINT "lists_recurrence_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_recurrence" ADD CONSTRAINT "lists_recurrence_listId_fkey" FOREIGN KEY ("householdId", "listId") REFERENCES "lists_list" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_recurrence" ADD CONSTRAINT "lists_recurrence_templateId_fkey" FOREIGN KEY ("householdId", "templateId") REFERENCES "lists_template" ("householdId", "id") ON DELETE SET NULL ("templateId") ON UPDATE CASCADE;
ALTER TABLE "lists_recurrence" ADD CONSTRAINT "lists_recurrence_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
CREATE POLICY "lists_recurrence_household_isolation" ON "lists_recurrence"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
