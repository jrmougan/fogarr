-- «Comprar mejor» (docs/spec/03-listas.md, RF-LIS-19, 20, 24, 25, 27 y 28; apartados 4.3 y 4.5 a 4.7;
-- docs/cambios/2026-12-24-listas-comprar-mejor.md): secciones, pasillos por hogar, artículos
-- frecuentes y foto de un elemento. La dirección y el precio estimado ya tenían columna.

-- lists_section
-- Sección con nombre de una lista de tareas, equipaje o genérica (RF-LIS-24).
CREATE TABLE "lists_section" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_section_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_section_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "lists_section_name_check" CHECK (btrim("name") <> '')
);
CREATE INDEX "lists_section_householdId_listId_sortOrder_idx" ON "lists_section" ("householdId", "listId", "sortOrder");
ALTER TABLE "lists_section" ADD CONSTRAINT "lists_section_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lists_section" ADD CONSTRAINT "lists_section_listId_fkey" FOREIGN KEY ("householdId", "listId") REFERENCES "lists_list" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "lists_section_household_isolation" ON "lists_section"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- lists_item: sección y foto
-- Que la sección sea de la misma lista lo comprueba el servicio, con la lista bloqueada.
ALTER TABLE "lists_item" ADD COLUMN "sectionId" TEXT;
-- Adjunto del núcleo enlazado al elemento con `role: "photo"` (RF-LIS-28). Sin clave ajena (es de otro
-- propietario): el servicio lo valida y lo escribe en la misma transacción que el enlace.
ALTER TABLE "lists_item" ADD COLUMN "photoAttachmentId" TEXT;
CREATE INDEX "lists_item_householdId_sectionId_idx" ON "lists_item" ("householdId", "sectionId") WHERE "sectionId" IS NOT NULL;
CREATE INDEX "lists_item_householdId_photoAttachmentId_idx" ON "lists_item" ("householdId", "photoAttachmentId") WHERE "photoAttachmentId" IS NOT NULL;
ALTER TABLE "lists_item" ADD CONSTRAINT "lists_item_sectionId_fkey" FOREIGN KEY ("householdId", "sectionId") REFERENCES "lists_section" ("householdId", "id") ON DELETE SET NULL ("sectionId") ON UPDATE CASCADE;

-- lists_aisle
-- Ajustes de los pasillos de sistema y pasillos propios de un hogar (RF-LIS-27). Sin filas, el hogar
-- ve el vocabulario de sistema, que vive en el código. `lists_item.aisleKey` no es clave ajena.
CREATE TABLE "lists_aisle" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- Clave de sistema, o `c_<cuid2>` en los propios.
    "key" VARCHAR(40) NOT NULL,
    -- Obligatorio en los propios; NULL en los de sistema, cuya etiqueta se traduce.
    "label" VARCHAR(40),
    "emoji" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isHidden" BOOLEAN NOT NULL DEFAULT false,
    "keywords" TEXT[] NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_aisle_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_aisle_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "lists_aisle_householdId_key_key" UNIQUE ("householdId", "key"),
    CONSTRAINT "lists_aisle_label_check" CHECK ((left("key", 2) = 'c_') = ("label" IS NOT NULL))
);
ALTER TABLE "lists_aisle" ADD CONSTRAINT "lists_aisle_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "lists_aisle_household_isolation" ON "lists_aisle"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- lists_item_history
-- Artículos usados en las listas que ve TODO el hogar, para sugerirlos (RF-LIS-20). Las privadas y las
-- restringidas nunca escriben aquí. No guarda quién lo añadió.
CREATE TABLE "lists_item_history" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "type" "lists_list_type" NOT NULL,
    "normalizedName" VARCHAR(120) NOT NULL,
    "displayName" VARCHAR(120) NOT NULL,
    "aisleKey" VARCHAR(40),
    -- El pasillo lo eligió una persona: gana a las palabras clave. Con `aisleKey` NULL, eligió «Sin pasillo».
    "isAisleManual" BOOLEAN NOT NULL DEFAULT false,
    "unit" VARCHAR(20),
    "lastQuantity" DECIMAL(10,3),
    "useCount" INTEGER NOT NULL DEFAULT 1,
    "lastUsedAt" TIMESTAMPTZ(3) NOT NULL,
    -- «No sugerir más».
    "isHidden" BOOLEAN NOT NULL DEFAULT false,
    -- Listas en las que se ha usado. Si una deja de verla todo el hogar, se olvida lo que solo se aprendió
    -- en ella. Uso interno: no sale por la API, la réplica ni la exportación.
    "sourceListIds" TEXT[] NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lists_item_history_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "lists_item_history_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "lists_item_history_householdId_type_normalizedName_key" UNIQUE ("householdId", "type", "normalizedName"),
    CONSTRAINT "lists_item_history_type_check" CHECK ("type" IN ('SHOPPING', 'PACKING')),
    CONSTRAINT "lists_item_history_useCount_check" CHECK ("useCount" >= 1)
);
CREATE INDEX "lists_item_history_householdId_type_useCount_lastUsedAt_idx" ON "lists_item_history" ("householdId", "type", "useCount" DESC, "lastUsedAt" DESC);
ALTER TABLE "lists_item_history" ADD CONSTRAINT "lists_item_history_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "lists_item_history_household_isolation" ON "lists_item_history"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
