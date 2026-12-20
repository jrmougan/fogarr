import type { ModuleId } from "@fogarr/core/kernel";
import type { SyncProvider } from "@/core/kernel";

/** Lo que la sincronización necesita del arranque: el núcleo no importa módulos. */
export interface SyncConfig {
  /** `providers.sync` de los módulos de nivel `replica`. */
  providers: ReadonlyMap<string, () => Promise<SyncProvider>>;
  /** Módulos retirados de la instancia (`FOGARR_DISABLED_MODULES`): su ámbito no existe. */
  disabledModules: readonly ModuleId[];
}

let current: SyncConfig = { providers: new Map(), disabledModules: [] };

/** La llama `src/bootstrap.ts` una vez, con los proveedores del registro. */
export function configureSync(config: SyncConfig): void {
  current = config;
}

/** Error de PROGRAMACIÓN de quien anota o sirve cambios (no llega a ocurrir por lo que haga un usuario). */
export class SyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncError";
  }
}

export const syncScopes = (): string[] => [...current.providers.keys()];

export function isScopeDisabled(scope: string): boolean {
  return (current.disabledModules as readonly string[]).includes(scope);
}

export async function syncProviderOf(scope: string): Promise<SyncProvider | undefined> {
  return current.providers.get(scope)?.();
}

/**
 * ¿Replica el ámbito `scope` las entidades de tipo `entityType`? Para el núcleo cuando escribe
 * una tabla suya que un módulo replica (las propuestas a listas): solo anota si el módulo la declara.
 */
export async function isSyncEntity(scope: string, entityType: string): Promise<boolean> {
  const provider = await syncProviderOf(scope);
  return provider !== undefined && Object.hasOwn(provider.entities, entityType);
}
