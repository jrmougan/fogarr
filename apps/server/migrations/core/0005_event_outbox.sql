-- Bus de eventos: entregas pendientes a los suscriptores (02-arquitectura-modular.md,
-- apartado 6.11; docs/cambios/2026-12-09-eventos-y-actividad.md).
--
-- `emit` inserta aquí UNA fila por suscriptor, en la MISMA transacción que la escritura que
-- origina el evento: si la transacción se deshace, no hay nada que entregar. Tras confirmar,
-- el núcleo convierte cada fila en un trabajo de la cola (`event.<evento>.<consumidor>`) y la
-- borra. Mientras la cola no esté en marcha, las filas esperan aquí.
--
-- El payload lleva solo identificadores, enumerados y cambios de ajustes (los esquemas de los
-- eventos son estrictos): nunca tokens, contraseñas ni importes con nombres.
CREATE TABLE "core_event_outbox" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- <ownerId>.<entidad>.<verboEnPasado>
    "event" TEXT NOT NULL,
    -- Identificador del módulo suscriptor.
    "consumer" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "actorMemberId" TEXT,
    -- user | guest | api | system
    "actorKind" TEXT NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "core_event_outbox_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "core_event_outbox_householdId_createdAt_idx" ON "core_event_outbox" ("householdId", "createdAt");
CREATE INDEX "core_event_outbox_createdAt_id_idx" ON "core_event_outbox" ("createdAt", "id");
ALTER TABLE "core_event_outbox" ADD CONSTRAINT "core_event_outbox_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_event_outbox" ADD CONSTRAINT "core_event_outbox_actorMemberId_fkey" FOREIGN KEY ("householdId", "actorMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("actorMemberId") ON UPDATE CASCADE;

-- Política RLS escrita y sin exigir, como en el resto de tablas de hogar
-- (03-tenancy-y-seguridad.md, apartado 4): no hay `ENABLE ROW LEVEL SECURITY`.
CREATE POLICY "core_event_outbox_household_isolation" ON "core_event_outbox"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
