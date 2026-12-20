-- Agenda del hogar y suscripción ICS (docs/spec/01-nucleo.md, RF-NUC-100 a RF-NUC-105;
-- docs/cambios/2026-12-20-agenda-del-hogar.md).
--
-- `core_calendar_feed` existe desde `0001_init` y nadie la había escrito: se le añaden las
-- restricciones que el servicio da por supuestas. El token del feed nunca se guarda: solo su
-- sha256 en hexadecimal y los primeros caracteres, para reconocerlo en la lista.
ALTER TABLE "core_calendar_feed"
    ADD CONSTRAINT "core_calendar_feed_name_check" CHECK (char_length("name") BETWEEN 1 AND 60),
    ADD CONSTRAINT "core_calendar_feed_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "core_calendar_feed_tokenPrefix_check" CHECK (char_length("tokenPrefix") BETWEEN 1 AND 16),
    ADD CONSTRAINT "core_calendar_feed_filters_check" CHECK (jsonb_typeof("filters") = 'object');

-- Feeds vivos de un miembro: la lista y el máximo por miembro.
CREATE INDEX "core_calendar_feed_householdId_memberId_live_idx" ON "core_calendar_feed" ("householdId", "memberId", "createdAt") WHERE "revokedAt" IS NULL;
