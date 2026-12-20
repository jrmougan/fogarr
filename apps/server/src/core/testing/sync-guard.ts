import { createDatabase } from "@/core/db/root";

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * GUARDIÁN de la sincronización (RF-NUC-161), SOLO para pruebas: disparadores diferidos que, al
 * confirmar cada transacción, exigen que toda fila insertada, cambiada o borrada de una tabla
 * replicada tenga su cambio anotado en esa misma transacción, y con la operación que
 * corresponde a cómo ha quedado la fila. Olvidar `recordChange` hace fallar la escritura en
 * CUALQUIER prueba que la ejecute, la haga quien la haga (un servicio, un trabajo, un
 * suscriptor, una herramienta MCP), también las filas que caen en cascada.
 *
 * Mira la transacción por `xmin`: las filas del registro que ha escrito la transacción en curso,
 * también dentro de un punto de guardado (su número es siempre mayor que el de la transacción).
 * Los destinatarios (`audience`) dependen de cada módulo: los de Listas los vigila
 * `src/sync-guard.setup.ts`, con sus propios disparadores (`extraSql`).
 * Se libran el borrado del hogar entero y quien reinicia el registro (`resetSyncLog`).
 */
export async function installSyncGuard(url: string, tables: ReadonlyArray<{ table: string; scope: string; entityType: string }>, extraSql: string): Promise<void> {
  const { db, pool } = createDatabase(url);
  try {
    await pool.query(`
      CREATE FUNCTION fogarr_test_sync_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        household TEXT;
        entity TEXT;
        home RECORD;
        present BOOLEAN;
        recorded TEXT;
      BEGIN
        IF TG_OP = 'DELETE' THEN household := OLD."householdId"; entity := OLD."id";
        ELSE household := NEW."householdId"; entity := NEW."id"; END IF;
        SELECT "syncFloorRevision" > 0 AND "syncRevision" = "syncFloorRevision" AND xmin = pg_current_xact_id()::xid AS reset INTO home FROM "core_household" WHERE "id" = household;
        IF NOT FOUND OR home.reset THEN RETURN NULL; END IF;
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE "householdId" = $1 AND "id" = $2)', TG_TABLE_NAME) INTO present USING household, entity;
        SELECT "op"::text INTO recorded FROM "core_sync_change"
          WHERE "householdId" = household AND "scope" = TG_ARGV[0] AND "entityType" = TG_ARGV[1] AND "entityId" = entity AND xmin::text::bigint >= (pg_current_xact_id()::xid)::text::bigint
          ORDER BY "revision" DESC LIMIT 1;
        IF recorded IS DISTINCT FROM (CASE WHEN present THEN 'UPSERT' ELSE 'DELETE' END) THEN
          RAISE EXCEPTION 'sincronización: % de % sin su recordChange (anotado: %)', TG_OP, TG_TABLE_NAME, coalesce(recorded, 'nada');
        END IF;
        RETURN NULL;
      END $$;`);
    for (const { table, scope, entityType } of tables) {
      const call = `FOR EACH ROW EXECUTE FUNCTION fogarr_test_sync_guard(${literal(scope)}, ${literal(entityType)})`;
      const deferred = `DEFERRABLE INITIALLY DEFERRED`;
      await pool.query(`
        CREATE CONSTRAINT TRIGGER "${table}_sync_guard" AFTER INSERT OR DELETE ON "${table}" ${deferred} ${call};
        CREATE CONSTRAINT TRIGGER "${table}_sync_guard_update" AFTER UPDATE ON "${table}" ${deferred} FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
          EXECUTE FUNCTION fogarr_test_sync_guard(${literal(scope)}, ${literal(entityType)});`);
    }
    await pool.query(extraSql);
  } finally {
    await db.destroy();
  }
}
