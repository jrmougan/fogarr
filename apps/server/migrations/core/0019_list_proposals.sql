-- Propuestas a listas (docs/spec/01-nucleo.md, RF-NUC-170 y RF-NUC-171, apartado 4.5;
-- docs/cambios/2026-12-20-propuestas-a-listas.md).
--
-- Un módulo propone («Pienso de Lúa») y una persona confirma: nada entra solo en una lista. El
-- núcleo guarda la propuesta; el módulo que implementa `providers.listTarget` (Listas) añade el
-- elemento al confirmarla. `source*` es la entidad de origen y `item*`, el elemento creado.
CREATE TYPE "core_list_proposal_status" AS ENUM ('PENDING', 'ACCEPTED', 'DISMISSED');

CREATE TABLE "core_list_proposal" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "sourceModule" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "quantity" TEXT,
    "note" TEXT,
    -- La fija el módulo de origen: con la misma clave pendiente de ese módulo no se crea otra.
    "dedupeKey" TEXT NOT NULL,
    "status" "core_list_proposal_status" NOT NULL DEFAULT 'PENDING',
    "itemModule" TEXT,
    "itemType" TEXT,
    "itemId" TEXT,
    -- `NULL`: la originó el sistema (un trabajo) o su autor ya no existe.
    "createdByMemberId" TEXT,
    "decidedByMemberId" TEXT,
    "decidedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_list_proposal_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_list_proposal_text_check" CHECK (char_length("text") BETWEEN 1 AND 120),
    CONSTRAINT "core_list_proposal_quantity_check" CHECK ("quantity" IS NULL OR char_length("quantity") BETWEEN 1 AND 40),
    CONSTRAINT "core_list_proposal_note_check" CHECK ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500),
    CONSTRAINT "core_list_proposal_dedupe_key_check" CHECK (char_length("dedupeKey") BETWEEN 1 AND 200),
    -- Pendiente: sin decisión. Decidida: con su instante. El elemento, solo si se aceptó, y entero.
    CONSTRAINT "core_list_proposal_decided_check" CHECK (("status" = 'PENDING') = ("decidedAt" IS NULL)),
    CONSTRAINT "core_list_proposal_item_check" CHECK (
        ("status" = 'ACCEPTED' AND "itemModule" IS NOT NULL AND "itemType" IS NOT NULL AND "itemId" IS NOT NULL)
        OR ("status" <> 'ACCEPTED' AND "itemModule" IS NULL AND "itemType" IS NULL AND "itemId" IS NULL)
    )
);
-- RF-NUC-170 (d): una sola pendiente por clave, también si dos la proponen a la vez. La clave es
-- de cada módulo de origen: la misma de otro módulo es otra propuesta.
CREATE UNIQUE INDEX "core_list_proposal_householdId_sourceModule_dedupeKey_pending_key" ON "core_list_proposal" ("householdId", "sourceModule", "dedupeKey") WHERE "status" = 'PENDING';
CREATE INDEX "core_list_proposal_householdId_status_createdAt_idx" ON "core_list_proposal" ("householdId", "status", "createdAt" DESC, "id" DESC);
CREATE INDEX "core_list_proposal_householdId_source_idx" ON "core_list_proposal" ("householdId", "sourceModule", "sourceType", "sourceId");
CREATE UNIQUE INDEX "core_list_proposal_householdId_id_key" ON "core_list_proposal" ("householdId", "id");
ALTER TABLE "core_list_proposal" ADD CONSTRAINT "core_list_proposal_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_list_proposal" ADD CONSTRAINT "core_list_proposal_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
ALTER TABLE "core_list_proposal" ADD CONSTRAINT "core_list_proposal_decidedByMemberId_fkey" FOREIGN KEY ("householdId", "decidedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("decidedByMemberId") ON UPDATE CASCADE;

-- Política RLS escrita y sin exigir, como en el resto de tablas de hogar.
CREATE POLICY "core_list_proposal_household_isolation" ON "core_list_proposal"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
