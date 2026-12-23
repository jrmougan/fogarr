-- Contraseña antes de las acciones delicadas de `/admin` (docs/spec/01-nucleo.md, RF-NUC-18;
-- docs/cambios/2026-12-20-administracion-de-la-instancia.md).
--
-- Cuándo se confirmó en ESA sesión que quien la usa es su dueño. Vale 10 minutos
-- (`ADMIN_CONFIRMATION_TTL_MS`). Se borra con la sesión, al cambiar la contraseña y al dejar de
-- administrar.
ALTER TABLE "core_session" ADD COLUMN "adminConfirmedAt" TIMESTAMPTZ(3);
