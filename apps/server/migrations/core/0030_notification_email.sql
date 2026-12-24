-- Correo de las notificaciones (docs/spec/01-nucleo.md, RF-NUC-92;
-- docs/cambios/2026-12-20-correo-y-preferencias.md).
--
-- Reintentos del canal `EMAIL`, aparte de los del push. `emailStatus` ya existía y todas las filas
-- anteriores están en `SKIPPED`: activar el correo no envía nada antiguo.
ALTER TABLE "core_notification"
    ADD COLUMN "emailAttempts" INTEGER NOT NULL DEFAULT 0,
    -- Hasta cuándo no se toca: la espera por si se lee antes, la de un reintento o la reserva de
    -- quien lo está enviando. NULL = ya.
    ADD COLUMN "emailNextAttemptAt" TIMESTAMPTZ(3);

ALTER TABLE "core_notification"
    ADD CONSTRAINT "core_notification_emailAttempts_check" CHECK ("emailAttempts" >= 0);

-- Lo pendiente de toda la instancia. Parcial: casi ninguna fila entra.
CREATE INDEX "core_notification_email_pending_idx" ON "core_notification" ("createdAt") WHERE "emailStatus" = 'PENDING';
