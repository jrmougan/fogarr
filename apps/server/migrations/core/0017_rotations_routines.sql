-- fogarr:no-transaction
-- Turnos y recordatorios de rutina (docs/spec/01-nucleo.md, RF-NUC-168 y RF-NUC-169;
-- docs/cambios/2026-12-20-turnos-y-rutinas.md). Sin transacción solo por el valor nuevo del
-- enumerado: PostgreSQL no deja usar `UNCONFIRMED` en la misma transacción que lo añade. La
-- segunda sentencia es UNA consulta con varias órdenes, que PostgreSQL ejecuta en una sola
-- transacción implícita: o entra entera o no entra nada. La primera se puede repetir.

ALTER TYPE "core_reminder_status" ADD VALUE IF NOT EXISTS 'UNCONFIRMED';

-- fogarr:statement

CREATE TYPE "core_rotation_mode" AS ENUM ('OCCURRENCE', 'DAY', 'WEEK');
CREATE TYPE "core_reminder_missed_policy" AS ENUM ('KEEP', 'SKIP', 'CONFIRM');

-- core_rotation
-- Turno entre varios miembros. Dueña: una entidad de un módulo (una por entidad) o, sin ella,
-- la serie de un recordatorio manual. `currentMemberId` es a quién le toca en `OCCURRENCE`; en
-- `DAY` y `WEEK` el turno sale de la fecha y `anchorDate`.
CREATE TABLE "core_rotation" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "refModule" TEXT,
    "refType" TEXT,
    "refId" TEXT,
    "mode" "core_rotation_mode" NOT NULL,
    "anchorDate" DATE,
    "currentMemberId" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_rotation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_rotation_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "core_rotation_ref_check" CHECK (("refModule" IS NULL AND "refType" IS NULL AND "refId" IS NULL) OR ("refModule" IS NOT NULL AND "refType" IS NOT NULL AND "refId" IS NOT NULL)),
    CONSTRAINT "core_rotation_anchorDate_check" CHECK ("mode" = 'OCCURRENCE' OR "anchorDate" IS NOT NULL),
    CONSTRAINT "core_rotation_currentMemberId_check" CHECK ("mode" = 'OCCURRENCE' OR "currentMemberId" IS NULL)
);
CREATE UNIQUE INDEX "core_rotation_householdId_ref_key" ON "core_rotation" ("householdId", "refModule", "refType", "refId") WHERE "refId" IS NOT NULL;
CREATE INDEX "core_rotation_householdId_currentMemberId_idx" ON "core_rotation" ("householdId", "currentMemberId");
ALTER TABLE "core_rotation" ADD CONSTRAINT "core_rotation_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_rotation" ADD CONSTRAINT "core_rotation_currentMemberId_fkey" FOREIGN KEY ("householdId", "currentMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("currentMemberId") ON UPDATE CASCADE;
ALTER TABLE "core_rotation" ADD CONSTRAINT "core_rotation_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
CREATE POLICY "core_rotation_household_isolation" ON "core_rotation"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_rotation_member
-- Lista ordenada (`position`) de quienes tienen turno. Quien sale del hogar sale de aquí.
CREATE TABLE "core_rotation_member" (
    "householdId" TEXT NOT NULL,
    "rotationId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "core_rotation_member_pkey" PRIMARY KEY ("rotationId", "memberId"),
    CONSTRAINT "core_rotation_member_position_check" CHECK ("position" >= 0)
);
CREATE INDEX "core_rotation_member_householdId_rotationId_position_idx" ON "core_rotation_member" ("householdId", "rotationId", "position");
CREATE INDEX "core_rotation_member_householdId_memberId_idx" ON "core_rotation_member" ("householdId", "memberId");
ALTER TABLE "core_rotation_member" ADD CONSTRAINT "core_rotation_member_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_rotation_member" ADD CONSTRAINT "core_rotation_member_rotationId_fkey" FOREIGN KEY ("householdId", "rotationId") REFERENCES "core_rotation" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_rotation_member" ADD CONSTRAINT "core_rotation_member_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "core_rotation_member_household_isolation" ON "core_rotation_member"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_reminder: columnas ADITIVAS. Con sus valores por defecto, un recordatorio se comporta
-- exactamente como antes. Las comparaciones con `UNCONFIRMED` van sobre `"status"::text`: en
-- esta transacción el valor nuevo del enumerado todavía no se puede usar como tal.
ALTER TABLE "core_reminder"
    ADD COLUMN "rotationId" TEXT,
    ADD COLUMN "missedPolicy" "core_reminder_missed_policy" NOT NULL DEFAULT 'KEEP',
    ADD COLUMN "showInCalendar" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "overdueNotifyMinutes" INTEGER,
    ADD CONSTRAINT "core_reminder_missedPolicy_check" CHECK (
        ("missedPolicy" <> 'SKIP' OR "recurrence" IS NOT NULL)
        AND ("missedPolicy" <> 'CONFIRM' OR ("dueAt" IS NOT NULL AND "overdueNotifyMinutes" IS NOT NULL))
    ),
    ADD CONSTRAINT "core_reminder_overdueNotifyMinutes_check" CHECK ("overdueNotifyMinutes" IS NULL OR ("overdueNotifyMinutes" > 0 AND "dueAt" IS NOT NULL)),
    ADD CONSTRAINT "core_reminder_unconfirmed_check" CHECK ("status"::text <> 'UNCONFIRMED' OR "missedPolicy" = 'CONFIRM');
-- `completedAt` es nulo con `PENDING` y con `UNCONFIRMED` (abiertos); `completedOn`, solo con `DONE`.
ALTER TABLE "core_reminder" DROP CONSTRAINT "core_reminder_closed_check";
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_closed_check" CHECK (("status"::text IN ('PENDING', 'UNCONFIRMED')) = ("completedAt" IS NULL));
CREATE INDEX "core_reminder_householdId_rotationId_idx" ON "core_reminder" ("householdId", "rotationId");
-- Las sin confirmar se leen por `core_reminder_householdId_status_dueAt_idx` (0001), que ya
-- empieza por hogar y estado: un índice parcial no puede filtrar por el valor nuevo aquí.
ALTER TABLE "core_reminder" ADD CONSTRAINT "core_reminder_rotationId_fkey" FOREIGN KEY ("householdId", "rotationId") REFERENCES "core_rotation" ("householdId", "id") ON DELETE SET NULL ("rotationId") ON UPDATE CASCADE;
