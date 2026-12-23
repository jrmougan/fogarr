import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { SearchProvider } from "@/core/kernel";

/** Un `providers.search` del registro, cargado bajo demanda. */
export interface SearchProviderEntry {
  moduleId: ModuleId;
  load: () => Promise<SearchProvider>;
}

/** Lo que la búsqueda necesita del arranque: el núcleo no importa módulos. */
export interface SearchConfig {
  descriptors: readonly ModuleDescriptor[];
  providers: readonly SearchProviderEntry[];
  /** Plazo de cada proveedor; solo las pruebas lo cambian. Por defecto, `SEARCH_PROVIDER_TIMEOUT_MS`. */
  providerTimeoutMs?: number;
}

let current: SearchConfig | null = null;

/** La llama `src/bootstrap.ts` una vez, con los proveedores del registro. */
export function configureSearch(config: SearchConfig): void {
  current = config;
}

export function searchConfig(): SearchConfig {
  if (!current) throw new Error("La búsqueda no está configurada (falta `configureSearch` en el arranque)");
  return current;
}
