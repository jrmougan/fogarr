-- Servicio de recordatorios (docs/spec/01-nucleo.md, RF-NUC-80 a RF-NUC-87;
-- docs/cambios/2026-12-20-recordatorios.md). `core_reminder` y `core_reminder_assignee`
-- existen desde `0001_init.sql`, sin uso hasta ahora (ninguna fila): aquí se completan. Sus
-- políticas RLS ya están en `0002_household_rls.sql`.

-- 1) Título: texto del usuario (manuales) o clave i18n del módulo con sus parámetros, que se
--    traduce al idioma de cada destinatario. Exactamente uno de los dos.
ALTER TABLE "core_reminder"
    ALTER COLUMN "title" DROP NOT NULL,
    ADD COLUMN "titleKey" TEXT,
    ADD COLUMN "titleParams" JSONB,
    ADD CONSTRAINT "core_reminder_title_check" CHECK (("title" IS NULL) <> ("titleKey" IS NULL)),
    ADD CONSTRAINT "core_reminder_titleParams_check" CHECK ("titleParams" IS NULL OR "titleKey" IS NOT NULL);

-- 2) Antelaciones: como mucho cinco, nunca negativas.
ALTER TABLE "core_reminder"
    ALTER COLUMN "leadTimes" SET NOT NULL,
    ADD CONSTRAINT "core_reminder_leadTimes_check" CHECK (cardinality("leadTimes") <= 5 AND 0 <= ALL ("leadTimes"));

-- 3) Repetición. Cada ocurrencia es una fila; las de una misma serie comparten `seriesId`.
--    `anchorDate` es la fecha de la que se calculan todas las de la serie (una del día 31 no
--    deriva al 28 tras febrero) y `anchorTime`, la hora de pared en la zona del hogar (un
--    cambio de hora no mueve la cita de las 10:00).
--    La rotación de asignados (fuera de este cambio) cabe sin tocar estas columnas: una tabla
--    nueva con los turnos de cada (`householdId`, `seriesId`).
ALTER TABLE "core_reminder"
    ADD COLUMN "seriesId" TEXT,
    ADD COLUMN "anchorDate" DATE,
    ADD COLUMN "anchorTime" TEXT,
    ADD CONSTRAINT "core_reminder_series_check" CHECK (
        ("recurrence" IS NULL) = ("seriesId" IS NULL)
        AND ("recurrence" IS NULL) = ("anchorDate" IS NULL)
        AND ("anchorTime" IS NOT NULL) = ("recurrence" IS NOT NULL AND "dueAt" IS NOT NULL)
    ),
    ADD CONSTRAINT "core_reminder_anchorTime_check" CHECK ("anchorTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
-- Una serie tiene como mucho UNA ocurrencia pendiente: completar dos veces a la vez no puede
-- dejar dos siguientes (RF-NUC-83).
CREATE UNIQUE INDEX "core_reminder_householdId_seriesId_pending_key" ON "core_reminder" ("householdId", "seriesId") WHERE "status" = 'PENDING' AND "seriesId" IS NOT NULL;

-- 4) Cierre: `completedAt` sella cuándo se cerró (hecho, omitido o cancelado) y `completedOn`,
--    el día en que se hizo de verdad (puede ser anterior).
ALTER TABLE "core_reminder"
    ADD COLUMN "completedOn" DATE,
    ADD CONSTRAINT "core_reminder_closed_check" CHECK (("status" = 'PENDING') = ("completedAt" IS NULL)),
    ADD CONSTRAINT "core_reminder_completedOn_check" CHECK (("completedOn" IS NOT NULL) = ("status" = 'DONE'));
-- Historial, de lo último cerrado a lo más antiguo.
CREATE INDEX "core_reminder_householdId_status_completedAt_idx" ON "core_reminder" ("householdId", "status", "completedAt" DESC, "id" DESC);

-- 5) Avisos: todo lo que tocaba avisar hasta `noticedUntil` está ya enviado o descartado. La
--    fija el alta, un cambio de fecha y cada aviso; al reactivar un módulo o un hogar salta a
--    «ahora», y así no se envían los avisos perdidos (RF-NUC-81, RF-NUC-86).
ALTER TABLE "core_reminder"
    ADD COLUMN "noticedUntil" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
