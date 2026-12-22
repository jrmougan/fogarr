-- Cartilla, medicación, visitas y rutinas de «pets» (docs/spec/04-mascotas.md, apartado 4;
-- docs/cambios/2026-12-20-modulo-mascotas.md).
--
-- Los contactos (`core_contact`), los documentos (`core_document`), los costes (`core_cost`), los
-- recordatorios y los turnos son del núcleo: aquí solo hay referencias a contactos. Las tablas que
-- anunciaba el comentario de la 0001 (`pets_contact`, `pets_document`) no existen.

CREATE TYPE "pets_interval_unit" AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');
CREATE TYPE "pets_care_plan_kind" AS ENUM ('VACCINATION', 'DEWORMING_INTERNAL', 'DEWORMING_EXTERNAL', 'CHECKUP', 'OTHER');
CREATE TYPE "pets_deworming_type" AS ENUM ('INTERNAL', 'EXTERNAL', 'BOTH');
CREATE TYPE "pets_medication_schedule" AS ENUM ('DAILY_TIMES', 'EVERY_N_HOURS', 'EVERY_N_DAYS', 'AS_NEEDED');
CREATE TYPE "pets_medication_status" AS ENUM ('ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED');
CREATE TYPE "pets_dose_status" AS ENUM ('GIVEN', 'SKIPPED');
CREATE TYPE "pets_visit_status" AS ENUM ('SCHEDULED', 'COMPLETED', 'CANCELLED');
CREATE TYPE "pets_visit_reason" AS ENUM ('CHECKUP', 'VACCINATION', 'ILLNESS', 'EMERGENCY', 'SURGERY', 'DENTAL', 'FOLLOW_UP', 'OTHER');
CREATE TYPE "pets_care_task_kind" AS ENUM ('FEEDING', 'WALK', 'LITTER', 'GROOMING', 'PLAY', 'OTHER');
CREATE TYPE "pets_care_assignment" AS ENUM ('FIXED', 'ROTATION', 'ANYONE');
CREATE TYPE "pets_care_log_status" AS ENUM ('DONE', 'SKIPPED');

-- pets_pet: clave para las referencias compuestas y el veterinario habitual (RF-MAS-61).
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_householdId_id_key" UNIQUE ("householdId", "id");
ALTER TABLE "pets_pet" ADD COLUMN "primaryVetContactId" TEXT;
CREATE INDEX "pets_pet_householdId_primaryVetContactId_idx" ON "pets_pet" ("householdId", "primaryVetContactId");
ALTER TABLE "pets_pet" ADD CONSTRAINT "pets_pet_primaryVetContactId_fkey" FOREIGN KEY ("householdId", "primaryVetContactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("primaryVetContactId") ON UPDATE CASCADE;

-- pets_care_plan
-- Pautas preventivas: «a esta mascota le toca X cada N» (RF-MAS-30).
CREATE TABLE "pets_care_plan" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "kind" "pets_care_plan_kind" NOT NULL,
    "name" TEXT NOT NULL,
    -- Plantilla de origen, si la hay.
    "templateKey" TEXT,
    "intervalValue" INTEGER NOT NULL,
    "intervalUnit" "pets_interval_unit" NOT NULL,
    "isRequired" BOOLEAN NOT NULL DEFAULT false,
    -- La última vez que se indicó a mano; la de los registros enlazados sale de ellos.
    "baselineDoneOn" DATE,
    -- Próxima fecha puesta a mano: manda hasta el siguiente registro.
    "manualDueDate" DATE,
    -- Calculadas por el servidor: la última vez de verdad y la próxima.
    "lastDoneOn" DATE,
    "nextDueDate" DATE,
    "leadTimeDays" INTEGER[] NOT NULL DEFAULT ARRAY[14, 3],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_care_plan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_care_plan_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_care_plan_intervalValue_check" CHECK ("intervalValue" >= 1)
);
CREATE INDEX "pets_care_plan_householdId_petId_isActive_idx" ON "pets_care_plan" ("householdId", "petId", "isActive");
CREATE INDEX "pets_care_plan_householdId_nextDueDate_idx" ON "pets_care_plan" ("householdId", "nextDueDate");
CREATE INDEX "pets_care_plan_createdByMemberId_idx" ON "pets_care_plan" ("createdByMemberId");
ALTER TABLE "pets_care_plan" ADD CONSTRAINT "pets_care_plan_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_plan" ADD CONSTRAINT "pets_care_plan_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_plan" ADD CONSTRAINT "pets_care_plan_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_vet_visit
-- Visitas al veterinario, programadas y hechas (RF-MAS-50, RF-MAS-51). Su coste vive en `core_cost`.
CREATE TABLE "pets_vet_visit" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "status" "pets_visit_status" NOT NULL,
    "visitDate" DATE NOT NULL,
    -- Solo si la cita tiene hora; su día en la zona del hogar es `visitDate`.
    "startsAt" TIMESTAMPTZ(3),
    "reason" "pets_visit_reason" NOT NULL,
    "reasonText" TEXT,
    "contactId" TEXT,
    "vetName" TEXT,
    "diagnosis" TEXT,
    "notes" TEXT,
    -- «Volver el…» (RF-MAS-52).
    "followUpDate" DATE,
    "carePlanId" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_vet_visit_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_vet_visit_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_vet_visit_followUpDate_check" CHECK ("followUpDate" IS NULL OR "followUpDate" >= "visitDate")
);
CREATE INDEX "pets_vet_visit_householdId_petId_visitDate_idx" ON "pets_vet_visit" ("householdId", "petId", "visitDate");
CREATE INDEX "pets_vet_visit_householdId_status_visitDate_idx" ON "pets_vet_visit" ("householdId", "status", "visitDate");
CREATE INDEX "pets_vet_visit_householdId_contactId_idx" ON "pets_vet_visit" ("householdId", "contactId");
CREATE INDEX "pets_vet_visit_householdId_carePlanId_idx" ON "pets_vet_visit" ("householdId", "carePlanId");
CREATE INDEX "pets_vet_visit_createdByMemberId_idx" ON "pets_vet_visit" ("createdByMemberId");
ALTER TABLE "pets_vet_visit" ADD CONSTRAINT "pets_vet_visit_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_vet_visit" ADD CONSTRAINT "pets_vet_visit_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_vet_visit" ADD CONSTRAINT "pets_vet_visit_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "pets_vet_visit" ADD CONSTRAINT "pets_vet_visit_carePlanId_fkey" FOREIGN KEY ("householdId", "carePlanId") REFERENCES "pets_care_plan" ("householdId", "id") ON DELETE SET NULL ("carePlanId") ON UPDATE CASCADE;
ALTER TABLE "pets_vet_visit" ADD CONSTRAINT "pets_vet_visit_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_weight_entry
-- Pesajes, en gramos (RF-MAS-06). Uno por visita como mucho.
CREATE TABLE "pets_weight_entry" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "measuredOn" DATE NOT NULL,
    "weightGrams" INTEGER NOT NULL,
    "visitId" TEXT,
    "notes" TEXT,
    "recordedByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_weight_entry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_weight_entry_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_weight_entry_visitId_key" UNIQUE ("visitId"),
    CONSTRAINT "pets_weight_entry_weightGrams_check" CHECK ("weightGrams" > 0)
);
CREATE INDEX "pets_weight_entry_householdId_petId_measuredOn_idx" ON "pets_weight_entry" ("householdId", "petId", "measuredOn");
CREATE INDEX "pets_weight_entry_householdId_visitId_idx" ON "pets_weight_entry" ("householdId", "visitId");
CREATE INDEX "pets_weight_entry_recordedByMemberId_idx" ON "pets_weight_entry" ("recordedByMemberId");
ALTER TABLE "pets_weight_entry" ADD CONSTRAINT "pets_weight_entry_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_weight_entry" ADD CONSTRAINT "pets_weight_entry_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_weight_entry" ADD CONSTRAINT "pets_weight_entry_visitId_fkey" FOREIGN KEY ("householdId", "visitId") REFERENCES "pets_vet_visit" ("householdId", "id") ON DELETE SET NULL ("visitId") ON UPDATE CASCADE;
ALTER TABLE "pets_weight_entry" ADD CONSTRAINT "pets_weight_entry_recordedByMemberId_fkey" FOREIGN KEY ("householdId", "recordedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("recordedByMemberId") ON UPDATE CASCADE;

-- pets_vaccination
-- Vacunas puestas (RF-MAS-20).
CREATE TABLE "pets_vaccination" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "administeredOn" DATE NOT NULL,
    "name" TEXT NOT NULL,
    -- Enfermedades cubiertas: claves o texto libre, sin semántica.
    "targets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "productName" TEXT,
    "manufacturer" TEXT,
    "batchNumber" TEXT,
    -- Manda sobre la periodicidad de la pauta.
    "validUntilDate" DATE,
    "carePlanId" TEXT,
    "visitId" TEXT,
    "contactId" TEXT,
    "administeredBy" TEXT,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_vaccination_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_vaccination_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_vaccination_validUntilDate_check" CHECK ("validUntilDate" IS NULL OR "validUntilDate" >= "administeredOn")
);
CREATE INDEX "pets_vaccination_householdId_petId_administeredOn_idx" ON "pets_vaccination" ("householdId", "petId", "administeredOn");
CREATE INDEX "pets_vaccination_householdId_carePlanId_idx" ON "pets_vaccination" ("householdId", "carePlanId");
CREATE INDEX "pets_vaccination_householdId_visitId_idx" ON "pets_vaccination" ("householdId", "visitId");
CREATE INDEX "pets_vaccination_householdId_contactId_idx" ON "pets_vaccination" ("householdId", "contactId");
CREATE INDEX "pets_vaccination_createdByMemberId_idx" ON "pets_vaccination" ("createdByMemberId");
ALTER TABLE "pets_vaccination" ADD CONSTRAINT "pets_vaccination_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_vaccination" ADD CONSTRAINT "pets_vaccination_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_vaccination" ADD CONSTRAINT "pets_vaccination_carePlanId_fkey" FOREIGN KEY ("householdId", "carePlanId") REFERENCES "pets_care_plan" ("householdId", "id") ON DELETE SET NULL ("carePlanId") ON UPDATE CASCADE;
ALTER TABLE "pets_vaccination" ADD CONSTRAINT "pets_vaccination_visitId_fkey" FOREIGN KEY ("householdId", "visitId") REFERENCES "pets_vet_visit" ("householdId", "id") ON DELETE SET NULL ("visitId") ON UPDATE CASCADE;
ALTER TABLE "pets_vaccination" ADD CONSTRAINT "pets_vaccination_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "pets_vaccination" ADD CONSTRAINT "pets_vaccination_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_deworming
-- Desparasitaciones (RF-MAS-21).
CREATE TABLE "pets_deworming" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "administeredOn" DATE NOT NULL,
    "type" "pets_deworming_type" NOT NULL,
    "productName" TEXT,
    -- Presentación: comprimido, pipeta, collar, inyectable.
    "form" TEXT,
    "weightGrams" INTEGER,
    -- Manda sobre la periodicidad de la pauta.
    "protectedUntilDate" DATE,
    "carePlanId" TEXT,
    "visitId" TEXT,
    "contactId" TEXT,
    "notes" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_deworming_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_deworming_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_deworming_weightGrams_check" CHECK ("weightGrams" IS NULL OR "weightGrams" > 0),
    CONSTRAINT "pets_deworming_protectedUntilDate_check" CHECK ("protectedUntilDate" IS NULL OR "protectedUntilDate" >= "administeredOn")
);
CREATE INDEX "pets_deworming_householdId_petId_administeredOn_idx" ON "pets_deworming" ("householdId", "petId", "administeredOn");
CREATE INDEX "pets_deworming_householdId_carePlanId_idx" ON "pets_deworming" ("householdId", "carePlanId");
CREATE INDEX "pets_deworming_householdId_visitId_idx" ON "pets_deworming" ("householdId", "visitId");
CREATE INDEX "pets_deworming_householdId_contactId_idx" ON "pets_deworming" ("householdId", "contactId");
CREATE INDEX "pets_deworming_createdByMemberId_idx" ON "pets_deworming" ("createdByMemberId");
ALTER TABLE "pets_deworming" ADD CONSTRAINT "pets_deworming_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_deworming" ADD CONSTRAINT "pets_deworming_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_deworming" ADD CONSTRAINT "pets_deworming_carePlanId_fkey" FOREIGN KEY ("householdId", "carePlanId") REFERENCES "pets_care_plan" ("householdId", "id") ON DELETE SET NULL ("carePlanId") ON UPDATE CASCADE;
ALTER TABLE "pets_deworming" ADD CONSTRAINT "pets_deworming_visitId_fkey" FOREIGN KEY ("householdId", "visitId") REFERENCES "pets_vet_visit" ("householdId", "id") ON DELETE SET NULL ("visitId") ON UPDATE CASCADE;
ALTER TABLE "pets_deworming" ADD CONSTRAINT "pets_deworming_contactId_fkey" FOREIGN KEY ("householdId", "contactId") REFERENCES "core_contact" ("householdId", "id") ON DELETE SET NULL ("contactId") ON UPDATE CASCADE;
ALTER TABLE "pets_deworming" ADD CONSTRAINT "pets_deworming_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_medication
-- Tratamientos y medicación con su pauta (RF-MAS-40). La dosis es texto de quien la escribe.
CREATE TABLE "pets_medication" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT,
    "dose" TEXT,
    "route" TEXT,
    "schedule" "pets_medication_schedule" NOT NULL,
    -- "HH:mm" en la zona del hogar, ordenadas.
    "timesOfDay" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "intervalHours" INTEGER,
    "intervalDays" INTEGER,
    "startDate" DATE NOT NULL,
    -- Ancla de las pautas por intervalo.
    "firstDoseAt" TIMESTAMPTZ(3),
    -- Solo en las que van de una en una (cada N días, o cada N horas que no dividen el día): la próxima
    -- toma prevista, la del recordatorio `…:next`. NULL: ninguna (pausada, terminada o fuera de fechas).
    "nextDoseAt" TIMESTAMPTZ(3),
    "endDate" DATE,
    "withFood" BOOLEAN,
    "instructions" TEXT,
    "status" "pets_medication_status" NOT NULL DEFAULT 'ACTIVE',
    "visitId" TEXT,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_medication_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_medication_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_medication_endDate_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate"),
    CONSTRAINT "pets_medication_schedule_check" CHECK (CASE "schedule"
        WHEN 'DAILY_TIMES' THEN cardinality("timesOfDay") BETWEEN 1 AND 12 AND "intervalHours" IS NULL AND "intervalDays" IS NULL
        WHEN 'EVERY_N_HOURS' THEN "intervalHours" >= 1 AND "intervalHours" IS NOT NULL AND "intervalDays" IS NULL AND "firstDoseAt" IS NOT NULL AND cardinality("timesOfDay") = 0
        WHEN 'EVERY_N_DAYS' THEN "intervalDays" >= 1 AND "intervalDays" IS NOT NULL AND "intervalHours" IS NULL AND "firstDoseAt" IS NOT NULL AND cardinality("timesOfDay") = 0
        ELSE "intervalHours" IS NULL AND "intervalDays" IS NULL AND cardinality("timesOfDay") = 0
    END)
);
CREATE INDEX "pets_medication_householdId_petId_status_idx" ON "pets_medication" ("householdId", "petId", "status");
CREATE INDEX "pets_medication_householdId_visitId_idx" ON "pets_medication" ("householdId", "visitId");
CREATE INDEX "pets_medication_createdByMemberId_idx" ON "pets_medication" ("createdByMemberId");
ALTER TABLE "pets_medication" ADD CONSTRAINT "pets_medication_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_medication" ADD CONSTRAINT "pets_medication_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_medication" ADD CONSTRAINT "pets_medication_visitId_fkey" FOREIGN KEY ("householdId", "visitId") REFERENCES "pets_vet_visit" ("householdId", "id") ON DELETE SET NULL ("visitId") ON UPDATE CASCADE;
ALTER TABLE "pets_medication" ADD CONSTRAINT "pets_medication_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_medication_dose
-- Tomas dadas u omitidas (RF-MAS-42). Una sin confirmar NO tiene fila: es un recordatorio `UNCONFIRMED`.
-- La clave única hace que dos personas que marcan la misma toma dejen una sola.
CREATE TABLE "pets_medication_dose" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "medicationId" TEXT NOT NULL,
    -- NULL: toma no programada.
    "scheduledAt" TIMESTAMPTZ(3),
    "status" "pets_dose_status" NOT NULL,
    -- Hora real de la toma u omisión.
    "loggedAt" TIMESTAMPTZ(3) NOT NULL,
    "loggedByMemberId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_medication_dose_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_medication_dose_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_medication_dose_medicationId_scheduledAt_key" UNIQUE ("medicationId", "scheduledAt")
);
CREATE INDEX "pets_medication_dose_householdId_petId_loggedAt_idx" ON "pets_medication_dose" ("householdId", "petId", "loggedAt");
CREATE INDEX "pets_medication_dose_householdId_medicationId_loggedAt_idx" ON "pets_medication_dose" ("householdId", "medicationId", "loggedAt");
CREATE INDEX "pets_medication_dose_loggedByMemberId_idx" ON "pets_medication_dose" ("loggedByMemberId");
ALTER TABLE "pets_medication_dose" ADD CONSTRAINT "pets_medication_dose_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_medication_dose" ADD CONSTRAINT "pets_medication_dose_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_medication_dose" ADD CONSTRAINT "pets_medication_dose_medicationId_fkey" FOREIGN KEY ("householdId", "medicationId") REFERENCES "pets_medication" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_medication_dose" ADD CONSTRAINT "pets_medication_dose_loggedByMemberId_fkey" FOREIGN KEY ("householdId", "loggedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("loggedByMemberId") ON UPDATE CASCADE;

-- pets_care_task
-- Rutinas de cuidado (RF-MAS-100). Los turnos y las series de avisos son del núcleo.
CREATE TABLE "pets_care_task" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    -- NULL: todas las mascotas activas.
    "petId" TEXT,
    "kind" "pets_care_task_kind" NOT NULL,
    "title" TEXT NOT NULL,
    -- 1 = lunes … 7 = domingo.
    "daysOfWeek" INTEGER[] NOT NULL,
    -- "HH:mm": cada hora es un `slot`.
    "timesOfDay" TEXT[] NOT NULL,
    "assignment" "pets_care_assignment" NOT NULL DEFAULT 'ANYONE',
    -- NULL: sin aviso si no se marca.
    "notifyAfterMinutes" INTEGER,
    "showInCalendar" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_care_task_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_care_task_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_care_task_daysOfWeek_check" CHECK (cardinality("daysOfWeek") BETWEEN 1 AND 7 AND "daysOfWeek" <@ ARRAY[1, 2, 3, 4, 5, 6, 7]),
    CONSTRAINT "pets_care_task_timesOfDay_check" CHECK (cardinality("timesOfDay") BETWEEN 1 AND 12),
    CONSTRAINT "pets_care_task_notifyAfterMinutes_check" CHECK ("notifyAfterMinutes" IS NULL OR "notifyAfterMinutes" >= 5)
);
CREATE INDEX "pets_care_task_householdId_isActive_idx" ON "pets_care_task" ("householdId", "isActive");
CREATE INDEX "pets_care_task_householdId_petId_idx" ON "pets_care_task" ("householdId", "petId");
CREATE INDEX "pets_care_task_createdByMemberId_idx" ON "pets_care_task" ("createdByMemberId");
ALTER TABLE "pets_care_task" ADD CONSTRAINT "pets_care_task_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_task" ADD CONSTRAINT "pets_care_task_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_task" ADD CONSTRAINT "pets_care_task_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;

-- pets_care_task_assignee
-- Responsables de una rutina de asignación fija (`FIXED`).
CREATE TABLE "pets_care_task_assignee" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "careTaskId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_care_task_assignee_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_care_task_assignee_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_care_task_assignee_careTaskId_memberId_key" UNIQUE ("careTaskId", "memberId")
);
CREATE INDEX "pets_care_task_assignee_householdId_careTaskId_idx" ON "pets_care_task_assignee" ("householdId", "careTaskId");
CREATE INDEX "pets_care_task_assignee_householdId_memberId_idx" ON "pets_care_task_assignee" ("householdId", "memberId");
ALTER TABLE "pets_care_task_assignee" ADD CONSTRAINT "pets_care_task_assignee_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_task_assignee" ADD CONSTRAINT "pets_care_task_assignee_careTaskId_fkey" FOREIGN KEY ("householdId", "careTaskId") REFERENCES "pets_care_task" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_task_assignee" ADD CONSTRAINT "pets_care_task_assignee_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- pets_care_log
-- Cuidados hechos u omitidos a propósito (RF-MAS-102, RF-MAS-103). La clave única hace que dos personas que
-- marcan la misma ocurrencia dejen una sola fila.
CREATE TABLE "pets_care_log" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "petId" TEXT,
    -- NULL: cuidado suelto, o rutina ya borrada.
    "careTaskId" TEXT,
    "kind" "pets_care_task_kind" NOT NULL,
    "title" TEXT,
    "forDate" DATE NOT NULL,
    "slot" TEXT,
    "status" "pets_care_log_status" NOT NULL,
    "loggedAt" TIMESTAMPTZ(3) NOT NULL,
    "loggedByMemberId" TEXT,
    "notes" TEXT,
    -- Desmarcada: la fila se queda para que un evento atrasado del recordatorio no la vuelva a marcar.
    "undoneAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pets_care_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pets_care_log_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "pets_care_log_careTaskId_forDate_slot_key" UNIQUE ("careTaskId", "forDate", "slot"),
    CONSTRAINT "pets_care_log_slot_check" CHECK ("careTaskId" IS NULL OR "slot" IS NOT NULL)
);
CREATE INDEX "pets_care_log_householdId_forDate_idx" ON "pets_care_log" ("householdId", "forDate");
CREATE INDEX "pets_care_log_householdId_petId_forDate_idx" ON "pets_care_log" ("householdId", "petId", "forDate");
CREATE INDEX "pets_care_log_loggedByMemberId_idx" ON "pets_care_log" ("loggedByMemberId");
ALTER TABLE "pets_care_log" ADD CONSTRAINT "pets_care_log_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_log" ADD CONSTRAINT "pets_care_log_petId_fkey" FOREIGN KEY ("householdId", "petId") REFERENCES "pets_pet" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pets_care_log" ADD CONSTRAINT "pets_care_log_careTaskId_fkey" FOREIGN KEY ("householdId", "careTaskId") REFERENCES "pets_care_task" ("householdId", "id") ON DELETE SET NULL ("careTaskId") ON UPDATE CASCADE;
ALTER TABLE "pets_care_log" ADD CONSTRAINT "pets_care_log_loggedByMemberId_fkey" FOREIGN KEY ("householdId", "loggedByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("loggedByMemberId") ON UPDATE CASCADE;

-- Políticas de seguridad a nivel de fila: escritas, sin exigirlas (0002_household_rls.sql).
CREATE POLICY "pets_care_plan_household_isolation" ON "pets_care_plan"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_vet_visit_household_isolation" ON "pets_vet_visit"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_weight_entry_household_isolation" ON "pets_weight_entry"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_vaccination_household_isolation" ON "pets_vaccination"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_deworming_household_isolation" ON "pets_deworming"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_medication_household_isolation" ON "pets_medication"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_medication_dose_household_isolation" ON "pets_medication_dose"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_care_task_household_isolation" ON "pets_care_task"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_care_task_assignee_household_isolation" ON "pets_care_task_assignee"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "pets_care_log_household_isolation" ON "pets_care_log"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
