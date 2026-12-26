-- Avisos en Telegram a través de Hermes (docs/spec/01-nucleo.md, RF-NUC-178;
-- docs/cambios/2026-12-26-avisos-por-hermes.md).
--
-- El valor nuevo no se usa en esta migración: PostgreSQL no lo admite hasta confirmarla.
ALTER TYPE "core_notification_channel" ADD VALUE 'CHAT';

-- Las filas anteriores quedan en `SKIPPED`: activar el canal no envía nada antiguo.
ALTER TABLE "core_notification"
    ADD COLUMN "chatStatus" "core_delivery_status" NOT NULL DEFAULT 'SKIPPED',
    -- Entregas que Hermes recibió y no pudo hacer. Va en el identificador del envío: Hermes da por
    -- repetido uno que ya ha visto, aunque fallara.
    ADD COLUMN "chatFailures" INTEGER NOT NULL DEFAULT 0,
    -- Hasta cuándo no se toca: un reintento o la reserva de quien lo está enviando. NULL = ya.
    ADD COLUMN "chatNextAttemptAt" TIMESTAMPTZ(3);

ALTER TABLE "core_notification"
    ADD CONSTRAINT "core_notification_chatFailures_check" CHECK ("chatFailures" >= 0);

-- Lo pendiente de toda la instancia. Parcial: casi ninguna fila entra.
CREATE INDEX "core_notification_chat_pending_idx" ON "core_notification" ("createdAt") WHERE "chatStatus" = 'PENDING';

-- Perfil de Hermes que habla con cada persona. Lo asigna quien administra la instancia.
ALTER TABLE "core_user"
    ADD COLUMN "chatProfile" TEXT;

ALTER TABLE "core_user"
    ADD CONSTRAINT "core_user_chatProfile_check" CHECK ("chatProfile" ~ '^[a-z0-9][a-z0-9_-]{0,63}$');

-- Dos cuentas con el mismo perfil mezclarían los avisos de dos personas.
CREATE UNIQUE INDEX "core_user_chatProfile_key" ON "core_user" ("chatProfile");
