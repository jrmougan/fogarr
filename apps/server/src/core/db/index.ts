// API pública de `@/core/db`.
// El Kysely SIN acotar no se exporta aquí: está en `@/core/db/root`, que solo pueden
// importar `core/**` y `scripts/**` (regla de dependency-cruiser).
export type { DB } from "./schema";
export { lockHouseholdKey, tenantDb, type TenantDatabase, type TenantDb, type TenantTransactionOptions } from "./tenant";
export { TenantScopeError } from "./tenant-plugin";
export {
  ALL_TABLES,
  APPEND_ONLY_TABLES,
  TABLE_SCOPES,
  tableScope,
  tablesWithScope,
  type CatalogTable,
  type ReadableTable,
  type TableName,
  type TableScope,
  type TenantTable,
  type WritableTable,
} from "./tables";
export { instantFromDb, jsonb, keysetPage, toPage, type KeysetOrder } from "./mapping";
export { sumInt } from "./aggregates";
export { unstorableText } from "./unstorable-text";
