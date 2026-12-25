// `setupFiles` de las pruebas de integración: instala el guardián de la sincronización
// (`@/core/testing/sync-guard`) en cada base de datos recién creada, con las tablas que declaran
// los módulos de nivel `replica`. Está fuera de `core/` porque conoce el registro de módulos.
import { onFreshDatabase } from "@/core/testing/integration";
import { installSyncGuard } from "@/core/testing/sync-guard";
import { registry } from "@/modules/registry";

/**
 * Destinatarios de los cambios de Listas: los que veían la lista y los que la ven, y nadie más; al
 * cambiar quién la ve, también están anotados TODOS sus elementos y secciones; y un elemento o una
 * sección llegan, como mínimo, a los mismos que su lista. Es `listAudience` escrito otra vez, en SQL, a propósito.
 */
const LISTS_AUDIENCE_GUARD = `
  CREATE FUNCTION fogarr_test_list_audience(visibility TEXT, owner TEXT, creator TEXT, shared TEXT[]) RETURNS text[] LANGUAGE sql AS $$
    SELECT CASE visibility WHEN 'HOUSEHOLD' THEN NULL WHEN 'PRIVATE' THEN ARRAY[coalesce(owner, '-')] WHEN 'RESTRICTED' THEN CASE WHEN creator IS NULL AND cardinality(shared) = 0 THEN ARRAY['-'] ELSE array_remove(creator || shared, NULL) END ELSE ARRAY['-'] END
  $$;
  CREATE FUNCTION fogarr_test_sync_audience_of(household TEXT, entity_type TEXT, entity TEXT, OUT recorded BOOLEAN, OUT audience TEXT[]) LANGUAGE plpgsql AS $$
  BEGIN
    SELECT change."audience" INTO audience FROM "core_sync_change" change
      WHERE change."householdId" = household AND change."scope" = 'lists' AND change."entityType" = entity_type AND change."entityId" = entity
        AND change.xmin::text::bigint >= (pg_current_xact_id()::xid)::text::bigint
      ORDER BY change."revision" DESC LIMIT 1;
    recorded := FOUND;
  END $$;
  CREATE FUNCTION fogarr_test_list_audience_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    previous TEXT[]; present TEXT[]; expected TEXT[]; list RECORD; item RECORD; recorded RECORD;
  BEGIN
    SELECT * INTO list FROM fogarr_test_sync_audience_of(NEW."householdId", 'list', NEW."id");
    IF NOT list.recorded THEN RETURN NULL; END IF; -- Sin anotar: lo dice el otro guardián, o es un reinicio.
    present := fogarr_test_list_audience(NEW."visibility"::text, NEW."ownerMemberId", NEW."createdByMemberId", NEW."sharedWithMemberIds");
    IF TG_OP = 'UPDATE' THEN previous := fogarr_test_list_audience(OLD."visibility"::text, OLD."ownerMemberId", OLD."createdByMemberId", OLD."sharedWithMemberIds");
    ELSE previous := present; END IF;
    expected := CASE WHEN previous IS NULL OR present IS NULL THEN NULL ELSE previous || present END;
    IF (list.audience IS NULL) <> (expected IS NULL) OR (expected IS NOT NULL AND NOT (list.audience @> expected AND list.audience <@ expected)) THEN
      RAISE EXCEPTION 'sincronización: los destinatarios de la lista no son quienes la veían y la ven (anotados: %)', list.audience;
    END IF;
    IF previous IS DISTINCT FROM present THEN
      FOR item IN
        SELECT 'listItem' AS kind, "id" FROM "lists_item" WHERE "householdId" = NEW."householdId" AND "listId" = NEW."id"
        UNION ALL SELECT 'listSection', "id" FROM "lists_section" WHERE "householdId" = NEW."householdId" AND "listId" = NEW."id"
      LOOP
        SELECT * INTO recorded FROM fogarr_test_sync_audience_of(NEW."householdId", item.kind, item."id");
        IF NOT recorded.recorded OR (recorded.audience IS NOT NULL AND (expected IS NULL OR NOT recorded.audience @> expected)) THEN
          RAISE EXCEPTION 'sincronización: cambia quién ve la lista y no se ha anotado cada elemento y sección para los de antes y los de ahora';
        END IF;
      END LOOP;
    END IF;
    RETURN NULL;
  END $$;
  CREATE FUNCTION fogarr_test_item_audience_guard() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    list RECORD; recorded RECORD;
  BEGIN
    SELECT * INTO list FROM fogarr_test_sync_audience_of(NEW."householdId", 'list', NEW."listId");
    SELECT * INTO recorded FROM fogarr_test_sync_audience_of(NEW."householdId", TG_ARGV[0], NEW."id");
    IF list.recorded AND recorded.recorded AND recorded.audience IS NOT NULL AND (list.audience IS NULL OR NOT recorded.audience @> list.audience) THEN
      RAISE EXCEPTION 'sincronización: el elemento o la sección no se entrega a todos los que ven su lista';
    END IF;
    RETURN NULL;
  END $$;
  CREATE CONSTRAINT TRIGGER "lists_list_audience_guard" AFTER INSERT OR UPDATE ON "lists_list" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fogarr_test_list_audience_guard();
  CREATE CONSTRAINT TRIGGER "lists_item_audience_guard" AFTER INSERT OR UPDATE ON "lists_item" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fogarr_test_item_audience_guard('listItem');
  CREATE CONSTRAINT TRIGGER "lists_section_audience_guard" AFTER INSERT OR UPDATE ON "lists_section" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fogarr_test_item_audience_guard('listSection');
`;

onFreshDatabase(async (url) => {
  const tables: Array<{ table: string; scope: string; entityType: string }> = [];
  for (const manifest of registry.manifests) {
    const provider = await manifest.providers?.sync?.();
    if (!provider) continue;
    for (const [entityType, table] of Object.entries(provider.entities)) tables.push({ table, scope: provider.scope, entityType });
  }
  await installSyncGuard(url, tables, LISTS_AUDIENCE_GUARD);
});
