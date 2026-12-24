-- Gastos: avisos de presupuesto (RF-GAS-50 CA2) y edición de series (RF-GAS-52). Especificación: docs/spec/02-gastos.md; propuesta:
-- docs/cambios/2026-12-24-gastos-comodidad.md.

-- expenses_budget_alert
-- Qué porcentaje de qué categoría ya se dio por avisado en cada mes: su clave única es lo que impide
-- avisar dos veces, aunque se borre el aviso o lo gastado baje y vuelva a subir. CHECK: día 1 del mes.
CREATE TABLE "expenses_budget_alert" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "percent" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_budget_alert_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "expenses_budget_alert_month_check" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "expenses_budget_alert_percent_check" CHECK ("percent" > 0)
);
CREATE UNIQUE INDEX "expenses_budget_alert_householdId_categoryId_month_percent_key" ON "expenses_budget_alert" ("householdId", "categoryId", "month", "percent");
CREATE INDEX "expenses_budget_alert_categoryId_idx" ON "expenses_budget_alert" ("categoryId");
ALTER TABLE "expenses_budget_alert" ADD CONSTRAINT "expenses_budget_alert_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "core_household" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- `categoryId` NO es compuesta (categorías de sistema con `householdId` nulo).
ALTER TABLE "expenses_budget_alert" ADD CONSTRAINT "expenses_budget_alert_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expenses_category" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE POLICY "expenses_budget_alert_household_isolation" ON "expenses_budget_alert"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_recurring_series."firstDate"
-- Fecha del primer gasto de la serie cuando ya no es `startDate`: cambiar cada cuánto se repite mueve el
-- ancla (`startDate`) a la próxima fecha (RF-GAS-52 CA3). Nula: el primero es el de `startDate`.
ALTER TABLE "expenses_recurring_series" ADD COLUMN "firstDate" DATE;
