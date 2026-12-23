-- Borrar un hogar con 7 días para arrepentirse (docs/spec/01-nucleo.md, RF-NUC-28;
-- docs/cambios/2026-12-23-borrar-hogar-con-plazo.md).
--
-- Un hogar a la espera de borrarse conserva su `status`: así vuelve tal como estaba, y ningún cliente
-- publicado recibe un estado que no conoce. Mientras `removalDueAt` no sea NULL está CERRADO.
ALTER TABLE "core_household" ADD COLUMN "removalRequestedAt" TIMESTAMPTZ(3);
ALTER TABLE "core_household" ADD COLUMN "removalDueAt" TIMESTAMPTZ(3);
ALTER TABLE "core_household" ADD COLUMN "removalRequestedByUserId" TEXT;

ALTER TABLE "core_household" ADD CONSTRAINT "core_household_removal_check" CHECK (
    ("removalRequestedAt" IS NULL) = ("removalDueAt" IS NULL)
    AND ("removalDueAt" IS NULL OR ("removalDueAt" > "removalRequestedAt" AND "type" <> 'PERSONAL'))
    AND ("removalRequestedByUserId" IS NULL OR "removalDueAt" IS NOT NULL)
);
ALTER TABLE "core_household" ADD CONSTRAINT "core_household_removalRequestedByUserId_fkey"
    FOREIGN KEY ("removalRequestedByUserId") REFERENCES "core_user" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "core_household_removalDueAt_idx" ON "core_household" ("removalDueAt") WHERE "removalDueAt" IS NOT NULL;
