-- Exportación de un hogar a un ZIP (docs/spec/01-nucleo.md, RF-NUC-134 y apartado 4.5;
-- docs/cambios/2026-12-20-exportacion-por-hogar.md).
--
-- Una fila por petición. El fichero vive en `${FOGARR_DATA_DIR}/exports/<storageKey>` y
-- caduca: la limpieza horaria lo borra y deja la fila en `EXPIRED`. `error` es un código de
-- una lista cerrada, nunca el mensaje de un fallo interno.
CREATE TYPE "core_household_export_status" AS ENUM ('PENDING', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');

CREATE TABLE "core_household_export" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- Quien la pidió. El ZIP lleva SUS listas privadas: solo esta persona lo descarga.
    "requestedByMemberId" TEXT,
    "status" "core_household_export_status" NOT NULL DEFAULT 'PENDING',
    -- Intentos empezados; identifica además al intento en curso.
    "attempts" INTEGER NOT NULL DEFAULT 0,
    -- Latido del intento en curso: si se para unos minutos, su proceso ha muerto.
    "heartbeatAt" TIMESTAMPTZ(3),
    -- <householdId>/<id>.zip
    "storageKey" TEXT,
    "sizeBytes" BIGINT,
    "error" TEXT,
    -- Módulos cuyos datos no se pudieron leer tras agotar los intentos: el ZIP sale sin ellos.
    "missingModules" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readyAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),

    CONSTRAINT "core_household_export_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "core_household_export_attempts_check" CHECK ("attempts" >= 0),
    CONSTRAINT "core_household_export_running_check" CHECK ("status" <> 'RUNNING' OR "heartbeatAt" IS NOT NULL),
    CONSTRAINT "core_household_export_ready_check" CHECK (
        "status" <> 'READY'
        OR ("storageKey" IS NOT NULL AND "sizeBytes" > 0 AND "readyAt" IS NOT NULL AND "expiresAt" > "readyAt")
    ),
    CONSTRAINT "core_household_export_error_check" CHECK (("status" = 'FAILED') = ("error" IS NOT NULL))
);
-- Como mucho una en preparación y una lista para descargar por hogar.
CREATE UNIQUE INDEX "core_household_export_in_progress_key" ON "core_household_export" ("householdId") WHERE "status" IN ('PENDING', 'RUNNING');
CREATE UNIQUE INDEX "core_household_export_ready_key" ON "core_household_export" ("householdId") WHERE "status" = 'READY';
CREATE INDEX "core_household_export_householdId_createdAt_idx" ON "core_household_export" ("householdId", "createdAt" DESC, "id" DESC);
CREATE INDEX "core_household_export_status_createdAt_idx" ON "core_household_export" ("status", "createdAt");
ALTER TABLE "core_household_export" ADD CONSTRAINT "core_household_export_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "core_household_export" ADD CONSTRAINT "core_household_export_requestedByMemberId_fkey" FOREIGN KEY ("householdId", "requestedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("requestedByMemberId") ON UPDATE CASCADE;

-- Política RLS escrita y sin exigir, como en el resto de tablas de hogar.
CREATE POLICY "core_household_export_household_isolation" ON "core_household_export"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
