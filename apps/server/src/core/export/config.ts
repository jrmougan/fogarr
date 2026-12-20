import type { HouseholdExporter } from "@/core/kernel";
import type { ExportStorage } from "./storage";

/** Un módulo instalado, tal como lo ve la exportación. */
export interface ExportableModule {
  id: string;
  exporter: () => Promise<HouseholdExporter>;
}

export interface ExportsConfig {
  storage: ExportStorage;
  /** TODOS los módulos del registro, también los desactivados en el hogar o en la instancia (RF-NUC-134). */
  modules: readonly ExportableModule[];
  /** Encola `core.export.run`. Devuelve `null` si la cola está parada: lo recoge el pase de cada minuto. */
  enqueue: (job: string) => Promise<string | null>;
}

let current: ExportsConfig | undefined;

/** Lo llama `src/bootstrap.ts` al arrancar, y las pruebas. */
export function configureExports(config: ExportsConfig): void {
  current = config;
}

export function exportsConfig(): ExportsConfig {
  if (!current) throw new Error("La exportación no está configurada (falta `configureExports` en el arranque)");
  return current;
}
