-- Dispositivos: historial de tokens de refresco retirados (docs/spec/01-nucleo.md, RF-NUC-155).
--
-- `core_device` solo recuerda el token de refresco vigente y el anterior. Para reconocer
-- como reutilización CUALQUIER token más antiguo (y revocar el dispositivo), aquí queda el
-- sha256 de cada token que salió de la ventana de gracia. Nunca el token.
--
-- Tabla global (del usuario, no de un hogar): sin `householdId` y sin política RLS, igual
-- que `core_device`. Las filas se borran con su dispositivo y, pasados 90 días, con la
-- limpieza horaria.
CREATE TABLE "core_device_refresh_history" (
    -- sha256 del token retirado.
    "tokenHash" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "retiredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_device_refresh_history_pkey" PRIMARY KEY ("tokenHash")
);
CREATE INDEX "core_device_refresh_history_deviceId_idx" ON "core_device_refresh_history" ("deviceId");
CREATE INDEX "core_device_refresh_history_retiredAt_idx" ON "core_device_refresh_history" ("retiredAt");
ALTER TABLE "core_device_refresh_history" ADD CONSTRAINT "core_device_refresh_history_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "core_device" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
