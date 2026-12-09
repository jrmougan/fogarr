-- Políticas de seguridad a nivel de fila (RLS) de las tablas de hogar de «core».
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

-- core_member
CREATE POLICY "core_member_household_isolation" ON "core_member"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_household_invite
CREATE POLICY "core_household_invite_household_isolation" ON "core_household_invite"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_household_module
CREATE POLICY "core_household_module_household_isolation" ON "core_household_module"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_member_module_access
CREATE POLICY "core_member_module_access_household_isolation" ON "core_member_module_access"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_attachment
CREATE POLICY "core_attachment_household_isolation" ON "core_attachment"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_attachment_link
CREATE POLICY "core_attachment_link_household_isolation" ON "core_attachment_link"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_reminder
CREATE POLICY "core_reminder_household_isolation" ON "core_reminder"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_reminder_assignee
CREATE POLICY "core_reminder_assignee_household_isolation" ON "core_reminder_assignee"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_notification
CREATE POLICY "core_notification_household_isolation" ON "core_notification"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_notification_preference
CREATE POLICY "core_notification_preference_household_isolation" ON "core_notification_preference"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_calendar_feed
CREATE POLICY "core_calendar_feed_household_isolation" ON "core_calendar_feed"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_activity
CREATE POLICY "core_activity_household_isolation" ON "core_activity"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_cost
CREATE POLICY "core_cost_household_isolation" ON "core_cost"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_sync_change
CREATE POLICY "core_sync_change_household_isolation" ON "core_sync_change"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));

-- core_idempotency_key
CREATE POLICY "core_idempotency_key_household_isolation" ON "core_idempotency_key"
    USING ("householdId" = current_setting('fogarr.household_id', true))
    WITH CHECK ("householdId" = current_setting('fogarr.household_id', true));
