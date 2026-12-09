-- Políticas de seguridad a nivel de fila (RLS) de las tablas de hogar de «maintenance».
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

-- maintenance_property
CREATE POLICY "maintenance_property_household_isolation" ON "maintenance_property"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
