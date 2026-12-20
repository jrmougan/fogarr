-- Retira `core_calendar_feed` (docs/spec/01-nucleo.md, RF-NUC-105, DESCARTADO el 2026-12-21;
-- docs/cambios/2026-12-20-agenda-del-hogar.md).
--
-- La tabla de los feeds ICS existía desde `0001_init` y nadie la llegó a escribir: la agenda
-- vive dentro de fogarr (web y aplicación) y avisa por push, sin suscripción de calendarios de
-- terceros. Con ella se van su política RLS (`0002_household_rls`), sus índices y sus claves
-- foráneas.
DROP POLICY "core_calendar_feed_household_isolation" ON "core_calendar_feed";
DROP TABLE "core_calendar_feed";
