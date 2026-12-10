-- Notificaciones push nativas (docs/spec/01-nucleo.md, RF-NUC-91; docs/arquitectura/
-- 05-clientes-y-api.md, apartado 5.4; docs/cambios/2026-12-10-app-notificaciones-y-push.md).
--
-- 1) Reintentos de la entrega push de cada notificación. `notify()` deja `pushStatus` en
--    `PENDING` cuando algún destinatario tiene un dispositivo con avisos activados; el
--    trabajo `core.notifications.deliver` lo pasa a `SENT`, `FAILED` o `SKIPPED`. Un fallo
--    pasajero del servicio push (429, 5xx, red) no lo cierra: suma un intento y fija cuándo
--    se puede volver a probar (espera creciente). No crea tablas: la política RLS de
--    `core_notification` ya está en `0002_household_rls.sql`.
ALTER TABLE "core_notification"
    ADD COLUMN "pushAttempts" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "pushNextAttemptAt" TIMESTAMPTZ(3);

-- Los intentos nunca son negativos.
ALTER TABLE "core_notification"
    ADD CONSTRAINT "core_notification_pushAttempts_check" CHECK ("pushAttempts" >= 0);

-- Lo que le queda por entregar al trabajo, de toda la instancia y por antigüedad. Parcial:
-- casi todas las filas están en `SKIPPED` o `SENT` y no entran.
CREATE INDEX "core_notification_push_pending_idx" ON "core_notification" ("createdAt") WHERE "pushStatus" = 'PENDING';

-- 2) core_push_ticket
-- Justificante de un envío aceptado por el servicio push de Expo («ticket»), pendiente de
-- consultar su recibo de entrega (trabajo `core.notifications.receipts`). Si el recibo dice
-- `DeviceNotRegistered`, se borra el *token* push del dispositivo. NUNCA guarda el *token*
-- ni el contenido del aviso: solo el identificador que devuelve Expo, el dispositivo y
-- cuándo se envió (Expo conserva los recibos 24 horas; después la fila se borra).
--
-- Tabla global (del usuario, no de un hogar): sin `householdId` y sin política RLS, igual
-- que `core_device`. Las filas se borran con su dispositivo.
CREATE TABLE "core_push_ticket" (
    -- Identificador del ticket que devuelve el servicio push.
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_push_ticket_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_push_ticket_deviceId_idx" ON "core_push_ticket" ("deviceId");
CREATE INDEX "core_push_ticket_createdAt_idx" ON "core_push_ticket" ("createdAt");
ALTER TABLE "core_push_ticket" ADD CONSTRAINT "core_push_ticket_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "core_device" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
