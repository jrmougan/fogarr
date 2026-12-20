-- Sincronización por revisión de hogar (RF-NUC-161; docs/cambios/2026-12-20-sincronizacion-y-replica.md).
-- `core_household.syncRevision` y `core_sync_change` existen desde `0001_init`; nadie los
-- escribía. Esta migración añade lo que falta para servirlos.

-- Suelo del registro: los cambios de revisión menor o igual ya no se conservan enteros. Un
-- cursor por debajo no se puede poner al día con el registro y recibe una instantánea completa.
-- Lo escrito antes de esta migración no se anotó: los hogares que ya existen suben una revisión y
-- el suelo arranca en ella, así que ningún cursor anterior (tampoco el 0) da por hecho que está al día.
ALTER TABLE "core_household" ADD COLUMN "syncFloorRevision" INTEGER NOT NULL DEFAULT 0;
UPDATE "core_household" SET "syncRevision" = "syncRevision" + 1, "syncFloorRevision" = "syncRevision" + 1;
ALTER TABLE "core_household" ADD CONSTRAINT "core_household_sync_floor_check"
    CHECK ("syncFloorRevision" >= 0 AND "syncFloorRevision" <= "syncRevision");

-- Lo mismo para cada miembro: la revisión del hogar cuando entró (o volvió). Lo anotado antes no
-- es para él: le daría identificadores de listas que ya eran privadas cuando llegó.
ALTER TABLE "core_member" ADD COLUMN "syncFloorRevision" INTEGER NOT NULL DEFAULT 0;

-- A quién se le entrega el cambio: identificadores de miembro, o NULL para todo el hogar. Sin
-- esta columna, un cambio en una lista privada llegaría a los demás como una retirada de algo
-- que nunca vieron, con su identificador.
ALTER TABLE "core_sync_change" ADD COLUMN "audience" TEXT[];
ALTER TABLE "core_sync_change" ADD CONSTRAINT "core_sync_change_audience_check"
    CHECK ("audience" IS NULL OR cardinality("audience") > 0);

-- Compactación: cambios de la misma entidad, del más reciente al más antiguo.
CREATE INDEX "core_sync_change_entity_idx" ON "core_sync_change" ("householdId", "scope", "entityType", "entityId", "revision" DESC);
-- Purga de los cambios de más de 90 días (`core.sync.prune`).
CREATE INDEX "core_sync_change_createdAt_idx" ON "core_sync_change" ("createdAt");
