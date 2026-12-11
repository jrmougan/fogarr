-- Gastos: lápida al borrar un gasto importado (docs/cambios/2026-12-11-gastos-lapida-al-borrar.md).
-- Especificación: docs/spec/02-gastos.md, RF-GAS-05 CA6, RF-GAS-53 CA2 y apartado 4.2.

-- expenses_import_tombstone: motivo de la lápida
-- `MOVED`: el gasto importado se pasó a otro hogar (RF-GAS-08 CA7, v1) o así lo dejó la
-- migración desde killbill; reimportar el extracto no lo vuelve a crear y no hay forma de
-- incluirlo (el gasto existe en otro hogar). `DELETED`: el gasto importado se borró aquí
-- (RF-GAS-05 CA6); reimportar tampoco lo crea, pero la vista previa lo marca como «borrado
-- antes» y la importación lo vuelve a crear si la fila llega con `includeDeleted`, y entonces
-- la lápida desaparece. Las lápidas ya escritas son todas de la migración: `MOVED`.
-- CHECK: uno de los dos motivos.
ALTER TABLE "expenses_import_tombstone" ADD COLUMN "reason" TEXT NOT NULL DEFAULT 'MOVED';
ALTER TABLE "expenses_import_tombstone" ADD CONSTRAINT "expenses_import_tombstone_reason_check" CHECK ("reason" IN ('MOVED', 'DELETED'));
