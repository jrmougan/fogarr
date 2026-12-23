-- Última pausa por archivado de un hogar (docs/spec/01-nucleo.md, RF-NUC-86, RF-NUC-114 y
-- RF-NUC-169 m; docs/cambios/2026-12-20-actividad-y-busqueda.md).
--
-- `archivedAt` se borra al reabrir, así que cuándo estuvo archivado solo quedaba en la actividad,
-- que ahora se purga. Las dos fechas las fija quien reabre el hogar y las lee `reminderPauses`:
-- las tomas que tocaban entretanto no se crean.
ALTER TABLE "core_household" ADD COLUMN "lastArchivedAt" TIMESTAMPTZ(3);
ALTER TABLE "core_household" ADD COLUMN "lastReopenedAt" TIMESTAMPTZ(3);
ALTER TABLE "core_household" ADD CONSTRAINT "core_household_last_archive_check" CHECK (
    ("lastArchivedAt" IS NULL) = ("lastReopenedAt" IS NULL)
    AND ("lastArchivedAt" IS NULL OR "lastArchivedAt" <= "lastReopenedAt")
);

-- Los hogares que ya se reabrieron, con la misma regla con la que se leía de la actividad: de sus
-- 20 últimos cambios de estado, la reapertura más reciente y, de los anteriores a ella, el
-- archivado más reciente.
WITH "change" AS (
    SELECT
        "householdId",
        "createdAt",
        "summaryParams" -> 'from' ->> 'i18n' AS "from",
        "summaryParams" -> 'to' ->> 'i18n' AS "to",
        row_number() OVER (PARTITION BY "householdId" ORDER BY "createdAt" DESC, "id" DESC) AS "position"
    FROM "core_activity"
    WHERE "event" = 'core.household.statusChanged'
),
"reopened" AS (
    SELECT DISTINCT ON ("householdId") "householdId", "createdAt", "position"
    FROM "change"
    WHERE "position" <= 20 AND "from" = 'core.activity.status.ARCHIVED'
    ORDER BY "householdId", "position"
),
"pause" AS (
    SELECT DISTINCT ON ("reopened"."householdId")
        "reopened"."householdId",
        "archived"."createdAt" AS "archivedAt",
        "reopened"."createdAt" AS "reopenedAt"
    FROM "reopened"
    JOIN "change" AS "archived" ON "archived"."householdId" = "reopened"."householdId" AND "archived"."position" > "reopened"."position"
    WHERE "archived"."position" <= 20 AND "archived"."to" = 'core.activity.status.ARCHIVED'
    ORDER BY "reopened"."householdId", "archived"."position"
)
UPDATE "core_household"
SET "lastArchivedAt" = "pause"."archivedAt", "lastReopenedAt" = "pause"."reopenedAt"
FROM "pause"
WHERE "pause"."householdId" = "core_household"."id";
