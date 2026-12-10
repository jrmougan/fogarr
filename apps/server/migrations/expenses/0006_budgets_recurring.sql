-- Gastos, cuarta rebanada (docs/cambios/2026-12-10-gastos-presupuestos-y-recurrentes.md):
-- presupuestos mensuales por categoría y gastos recurrentes.
-- Especificación: docs/spec/02-gastos.md, apartados 3.7 y 4.2.
--
-- Cada tabla lleva junto a ella sus CHECK, índices, claves foráneas (compuestas
-- `("householdId", <id>)`) y su política RLS, escrita sin exigirla
-- (docs/arquitectura/04-convenciones.md, apartado 5; nunca `ENABLE ROW LEVEL SECURITY`).

CREATE TYPE "expenses_recurring_unit" AS ENUM ('WEEK', 'MONTH', 'YEAR');
CREATE TYPE "expenses_recurring_status" AS ENUM ('ACTIVE', 'PAUSED', 'ENDED');

-- expenses_budget
-- Presupuesto mensual de una categoría: una REGLA vigente en el intervalo semiabierto de
-- meses [validFrom, validTo), con los dos extremos en el día 1; `validTo` nulo = indefinida
-- (RF-GAS-49). Que las reglas de una misma categoría no se solapen lo garantiza el servicio,
-- que las escribe con la categoría bloqueada.
-- CHECK: amountCents > 0; los dos extremos son día 1; el intervalo no está vacío.
CREATE TABLE "expenses_budget" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    -- Día 1 del primer mes de vigencia.
    "validFrom" DATE NOT NULL,
    -- Día 1 del primer mes SIN vigencia.
    "validTo" DATE,
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_budget_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_budget_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_budget_householdId_categoryId_validFrom_key" UNIQUE ("householdId", "categoryId", "validFrom"),
    CONSTRAINT "expenses_budget_amount_check" CHECK ("amountCents" > 0),
    CONSTRAINT "expenses_budget_month_check" CHECK (EXTRACT(DAY FROM "validFrom") = 1 AND ("validTo" IS NULL OR EXTRACT(DAY FROM "validTo") = 1)),
    CONSTRAINT "expenses_budget_interval_check" CHECK ("validTo" IS NULL OR "validTo" > "validFrom")
);
CREATE INDEX "expenses_budget_categoryId_idx" ON "expenses_budget" ("categoryId");
CREATE INDEX "expenses_budget_householdId_createdByMemberId_idx" ON "expenses_budget" ("householdId", "createdByMemberId");
ALTER TABLE "expenses_budget" ADD CONSTRAINT "expenses_budget_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- `categoryId` NO es compuesta: las categorías de sistema tienen `householdId` nulo (como en
-- `expenses_expense`). Que la categoría sea visible en el hogar lo valida el servicio.
ALTER TABLE "expenses_budget" ADD CONSTRAINT "expenses_budget_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expenses_category" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_budget" ADD CONSTRAINT "expenses_budget_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
CREATE POLICY "expenses_budget_household_isolation" ON "expenses_budget"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_recurring_series
-- Serie de un gasto recurrente (RF-GAS-51): el contenido de cada ocurrencia y la regla. Es la
-- única fuente: no hay gasto «plantilla». Nunca se borra: termina con `status = 'ENDED'`.
-- `startDate` es el ancla original, de la que se calculan TODAS las fechas (sin deriva);
-- `nextRunDate`, la próxima fecha programada, que el trabajo reclama con una actualización
-- condicional. `failureCode`/`failedAt`: por qué no pudo crearse la ocurrencia pendiente
-- (quien paga ya no es miembro…); se limpian al conseguirlo.
-- CHECK: amountCents > 0; every de 1 a 99; anchorDay de 1 a 31 y solo en MONTH y YEAR;
-- «todos» solo con EQUAL o SHARES; nunca ITEMIZED (una ocurrencia no copia líneas).
CREATE TABLE "expenses_recurring_series" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "description" VARCHAR(200) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "categoryId" TEXT NOT NULL,
    "paidByMemberId" TEXT NOT NULL,
    "splitStrategy" "expenses_split_strategy" NOT NULL,
    "notes" VARCHAR(2000),
    -- `true`: cada ocurrencia se reparte entre los participantes por defecto vigentes ese día.
    "allParticipants" BOOLEAN NOT NULL DEFAULT false,
    -- Etiquetas de cada ocurrencia; las que ya no existan al materializar se ignoran.
    "tagIds" TEXT[] NOT NULL DEFAULT '{}',
    "unit" "expenses_recurring_unit" NOT NULL,
    "every" INTEGER NOT NULL DEFAULT 1,
    "anchorDay" INTEGER,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "nextRunDate" DATE NOT NULL,
    "status" "expenses_recurring_status" NOT NULL DEFAULT 'ACTIVE',
    "failureCode" TEXT,
    "failedAt" TIMESTAMPTZ(3),
    "createdByMemberId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_recurring_series_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_recurring_series_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_recurring_series_amount_check" CHECK ("amountCents" > 0),
    CONSTRAINT "expenses_recurring_series_every_check" CHECK ("every" BETWEEN 1 AND 99),
    CONSTRAINT "expenses_recurring_series_anchor_check" CHECK (("unit" = 'WEEK' AND "anchorDay" IS NULL) OR ("unit" <> 'WEEK' AND "anchorDay" BETWEEN 1 AND 31)),
    CONSTRAINT "expenses_recurring_series_all_check" CHECK (NOT "allParticipants" OR "splitStrategy" IN ('EQUAL', 'SHARES')),
    CONSTRAINT "expenses_recurring_series_strategy_check" CHECK ("splitStrategy" <> 'ITEMIZED'),
    CONSTRAINT "expenses_recurring_series_failure_check" CHECK (("failureCode" IS NULL) = ("failedAt" IS NULL))
);
CREATE INDEX "expenses_recurring_series_householdId_status_nextRunDate_idx" ON "expenses_recurring_series" ("householdId", "status", "nextRunDate");
CREATE INDEX "expenses_recurring_series_categoryId_idx" ON "expenses_recurring_series" ("categoryId");
CREATE INDEX "expenses_recurring_series_householdId_paidByMemberId_idx" ON "expenses_recurring_series" ("householdId", "paidByMemberId");
CREATE INDEX "expenses_recurring_series_householdId_createdByMemberId_idx" ON "expenses_recurring_series" ("householdId", "createdByMemberId");
ALTER TABLE "expenses_recurring_series" ADD CONSTRAINT "expenses_recurring_series_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- `categoryId` NO es compuesta (categorías de sistema con `householdId` nulo).
ALTER TABLE "expenses_recurring_series" ADD CONSTRAINT "expenses_recurring_series_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expenses_category" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_recurring_series" ADD CONSTRAINT "expenses_recurring_series_paidByMemberId_fkey" FOREIGN KEY ("householdId", "paidByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "expenses_recurring_series" ADD CONSTRAINT "expenses_recurring_series_createdByMemberId_fkey" FOREIGN KEY ("householdId", "createdByMemberId") REFERENCES "core_member" ("householdId", "id") ON DELETE SET NULL ("createdByMemberId") ON UPDATE CASCADE;
CREATE POLICY "expenses_recurring_series_household_isolation" ON "expenses_recurring_series"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_recurring_split
-- Parte de cada participante en las ocurrencias de una serie. Vacía si `allParticipants`.
-- `amountCents`: la parte, al céntimo, tal como quedó en el gasto del que nació la serie.
CREATE TABLE "expenses_recurring_split" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "amountCents" INTEGER,
    "inputValue" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_recurring_split_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_recurring_split_householdId_id_key" UNIQUE ("householdId", "id"),
    CONSTRAINT "expenses_recurring_split_seriesId_memberId_key" UNIQUE ("seriesId", "memberId"),
    CONSTRAINT "expenses_recurring_split_amount_check" CHECK ("amountCents" IS NULL OR "amountCents" >= 0)
);
CREATE INDEX "expenses_recurring_split_householdId_seriesId_idx" ON "expenses_recurring_split" ("householdId", "seriesId");
CREATE INDEX "expenses_recurring_split_householdId_memberId_idx" ON "expenses_recurring_split" ("householdId", "memberId");
ALTER TABLE "expenses_recurring_split" ADD CONSTRAINT "expenses_recurring_split_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_recurring_split" ADD CONSTRAINT "expenses_recurring_split_seriesId_fkey" FOREIGN KEY ("householdId", "seriesId") REFERENCES "expenses_recurring_series" ("householdId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "expenses_recurring_split" ADD CONSTRAINT "expenses_recurring_split_memberId_fkey" FOREIGN KEY ("householdId", "memberId") REFERENCES "core_member" ("householdId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE POLICY "expenses_recurring_split_household_isolation" ON "expenses_recurring_split"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_expense: ocurrencia de una serie
-- `seriesId`: la serie de la que es ocurrencia (también el gasto del que nació la serie);
-- `occurrenceDate`: su fecha PROGRAMADA, que no cambia aunque se edite la fecha del gasto.
-- La unicidad `(seriesId, occurrenceDate)` es la que impide que dos ejecuciones simultáneas
-- del trabajo creen dos gastos para la misma fecha (RF-GAS-51 CA3). Borrar una ocurrencia no
-- toca la serie (RF-GAS-05 CA3).
ALTER TABLE "expenses_expense" ADD COLUMN "seriesId" TEXT;
ALTER TABLE "expenses_expense" ADD COLUMN "occurrenceDate" DATE;
CREATE UNIQUE INDEX "expenses_expense_householdId_seriesId_occurrenceDate_key" ON "expenses_expense" ("householdId", "seriesId", "occurrenceDate");
ALTER TABLE "expenses_expense" ADD CONSTRAINT "expenses_expense_seriesId_fkey" FOREIGN KEY ("householdId", "seriesId") REFERENCES "expenses_recurring_series" ("householdId", "id") ON DELETE SET NULL ("seriesId") ON UPDATE CASCADE;
