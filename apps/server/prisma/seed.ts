// Semillas de SISTEMA (idempotentes): ejecuta el `seed` de cada módulo que lo declare.
// Es la orden `fogarr seed` (`pnpm db:seed`) y se lanza en cada arranque del contenedor
// (docker/entrypoint.sh). No crea datos de demostración.
import { disconnectRootDb, getRootDb } from "@/core/db/root";
import { registry } from "@/modules/registry";

export async function runSeed(log: (message: string) => void = console.log): Promise<void> {
  const db = getRootDb();
  try {
    for (const manifest of registry.manifests) {
      if (!manifest.seed) continue;
      const seed = await manifest.seed();
      await seed({ db });
      log(`semilla aplicada: ${manifest.descriptor.id}`);
    }
  } finally {
    await disconnectRootDb();
  }
}
