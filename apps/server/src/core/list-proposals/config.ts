import type { ModuleId } from "@fogarr/core/kernel";
import type { ListTargetProvider } from "@/core/kernel";

// Lo que el servicio de propuestas necesita del arranque. El núcleo no importa módulos:
// `src/bootstrap.ts` le entrega el proveedor del registro (el módulo con `providers.listTarget`).

export interface ListProposalsConfig {
  /** El módulo que aporta `providers.listTarget` (solo Listas). `null`: ninguno en esta instancia. */
  provider: { moduleId: ModuleId; load: () => Promise<ListTargetProvider> } | null;
  /** Módulos retirados de la instancia: un proveedor retirado no se invoca. */
  disabledModules: readonly ModuleId[];
}

let current: ListProposalsConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. */
export function configureListProposals(config: ListProposalsConfig): void {
  current = config;
}

export function listProposalsConfig(): ListProposalsConfig {
  if (!current) throw new Error("El servicio de propuestas a listas no está configurado (falta `configureListProposals` en el arranque)");
  return current;
}

/** Tipo de entidad de una propuesta en la sincronización, en el ámbito del módulo proveedor. */
export const LIST_PROPOSAL_SYNC_TYPE = "listProposal";

/** Clave de bloqueo de una `dedupeKey`, que es de cada módulo de origen (`TenantDb.lockKey` la combina con el hogar). */
export const proposalLockKey = (sourceModule: string, dedupeKey: string) => `core.listProposal:${sourceModule}:${dedupeKey}`;
