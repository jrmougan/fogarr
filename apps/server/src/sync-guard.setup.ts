// `setupFiles` de las pruebas de integración: instala el guardián de la sincronización
// (`@/core/testing/sync-guard`) en cada base de datos recién creada, con las tablas que declaran
// los módulos de nivel `replica`. Está fuera de `core/` porque conoce el registro de módulos.
import { onFreshDatabase } from "@/core/testing/integration";
import { installSyncGuard } from "@/core/testing/sync-guard";
import { registry } from "@/modules/registry";

onFreshDatabase(async (url) => {
  const tables: Array<{ table: string; scope: string; entityType: string }> = [];
  for (const manifest of registry.manifests) {
    const provider = await manifest.providers?.sync?.();
    if (!provider) continue;
    for (const [entityType, table] of Object.entries(provider.entities)) tables.push({ table, scope: provider.scope, entityType });
  }
  await installSyncGuard(url, tables);
});
