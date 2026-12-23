import type { ExportStorage } from "@/core/export";
import type { StorageDriver } from "@/core/attachments";

export interface HouseholdRemovalConfig {
  attachments: Pick<StorageDriver, "deleteHousehold">;
  exports: Pick<ExportStorage, "deleteHousehold">;
  /** Encola `core.household.purgeFiles`. `null` si la cola está parada: lo recoge el pase de cada hora. */
  enqueue: (job: string) => Promise<string | null>;
}

let current: HouseholdRemovalConfig | undefined;

/** Lo llama `src/bootstrap.ts` al arrancar, y las pruebas. */
export function configureHouseholdRemoval(config: HouseholdRemovalConfig): void {
  current = config;
}

export function householdRemovalConfig(): HouseholdRemovalConfig {
  if (!current) throw new Error("El borrado de hogares no está configurado (falta `configureHouseholdRemoval` en el arranque)");
  return current;
}
