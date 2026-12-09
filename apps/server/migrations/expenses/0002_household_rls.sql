-- Políticas de seguridad a nivel de fila (RLS) de las tablas de hogar de «expenses».
-- ESCRITAS, SIN EXIGIRLAS (docs/decisiones/0008-decisiones-de-alcance.md, punto 1; forma en
-- docs/arquitectura/03-tenancy-y-seguridad.md, apartado 4, y 04-convenciones.md, apartado 5).
--
-- Cada política expresa la misma regla que el cliente acotado (`ctx.db`): una fila solo es
-- visible y escribible para el hogar de la sesión, que se leerá de la variable de sesión
-- `fogarr.household_id`. Sin la variable, `current_setting(…, true)` devuelve NULL y la
-- política no deja pasar ninguna fila (falla en cerrado).
--
-- Quedan INACTIVAS: esta migración NO ejecuta `ALTER TABLE … ENABLE ROW LEVEL SECURITY`, y
-- PostgreSQL ignora las políticas de una tabla que no lo tiene activado. Activarlas será
-- otra migración (ENABLE + FORCE por tabla), con un rol de aplicación distinto del
-- propietario y la variable fijada en `TenantDb.transaction()`.

-- expenses_category (catálogo: las filas de sistema, con hogar nulo, son legibles; solo se escriben las del hogar)
CREATE POLICY "expenses_category_household_select" ON "expenses_category" FOR SELECT
    USING ("householdId" IS NULL OR "householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "expenses_category_household_insert" ON "expenses_category" FOR INSERT
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "expenses_category_household_update" ON "expenses_category" FOR UPDATE
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
CREATE POLICY "expenses_category_household_delete" ON "expenses_category" FOR DELETE
    USING ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_expense
CREATE POLICY "expenses_expense_household_isolation" ON "expenses_expense"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- expenses_split
CREATE POLICY "expenses_split_household_isolation" ON "expenses_split"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
