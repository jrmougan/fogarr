// API pública de `@/core/db`.
// El cliente SIN acotar no se exporta aquí: está en `@/core/db/root`, que solo pueden
// importar `core/**`, `scripts/**` y `prisma/seed.ts` (regla de dependency-cruiser).
export { scopeArgs, tenantDb, type TenantDb } from "./tenant";
export { CATALOG_MODELS, TENANT_MODELS } from "./tenant-models";
export { cursorArgs, instantFromDb, plainDateFromDb, plainDateToDb, toPage } from "./mapping";
