-- Administración de la instancia (docs/spec/01-nucleo.md, RF-NUC-68 y RF-NUC-77;
-- docs/cambios/2026-12-20-administracion-de-la-instancia.md).
--
-- Cuota de adjuntos propia de un hogar, en MB; NULL: la de la instancia
-- (`core_instance_setting`, clave `defaultAttachmentQuotaMb`). Solo la fija `/admin/households`.
-- `core_user.disabledAt` y `lastSeenAt` existen desde 0001.
ALTER TABLE "core_household" ADD COLUMN "attachmentQuotaMb" INTEGER;
ALTER TABLE "core_household" ADD CONSTRAINT "core_household_attachmentQuotaMb_check" CHECK ("attachmentQuotaMb" > 0);
