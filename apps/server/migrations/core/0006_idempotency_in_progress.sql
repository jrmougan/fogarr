-- Idempotencia general de los procedimientos `offline: true` (docs/spec/01-nucleo.md,
-- RF-NUC-160; docs/arquitectura/05-clientes-y-api.md, apartado 6.4). Hasta ahora la clave
-- se guardaba junto con la respuesta, dentro de la transacción de la subida de adjuntos. Al
-- pasar a la cadena de guardas de `@/core/http`, la clave se RESERVA antes de ejecutar el
-- procedimiento y se completa después:
--
--   * `requestHash`: sha256 de la petición (procedimiento y entrada). La misma clave con
--     otra petición se rechaza en vez de devolver una respuesta que no le corresponde. Las
--     filas anteriores a esta migración no lo tienen (NULL: valen para cualquier petición).
--   * `lockedUntil`: hasta cuándo vale la reserva de una petición EN CURSO. Una fila en
--     curso no tiene respuesta todavía; una completada no tiene reserva.
--
-- No crea tablas: la política RLS de `core_idempotency_key` ya está en `0002_household_rls.sql`.
ALTER TABLE "core_idempotency_key"
    ADD COLUMN "requestHash" TEXT,
    ADD COLUMN "lockedUntil" TIMESTAMPTZ(3),
    ALTER COLUMN "responseStatus" DROP NOT NULL;

-- CHECK: en curso (sin respuesta, con reserva) o completada (con respuesta, sin reserva).
ALTER TABLE "core_idempotency_key"
    ADD CONSTRAINT "core_idempotency_key_state_check"
    CHECK (("responseStatus" IS NULL) = ("lockedUntil" IS NOT NULL));
