import type { EntityRef, ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";
import type { CostCopies, CostProvider, CostTargetProvider, EntityResolver } from "@/core/kernel";

// Lo que el servicio de costes necesita del arranque. El núcleo no importa módulos:
// `src/bootstrap.ts` le entrega los descriptores, los resolutores y el proveedor del registro.

export interface CostsConfig {
  descriptors: readonly ModuleDescriptor[];
  resolver(moduleId: ModuleId, entityType: string): (() => Promise<EntityResolver>) | undefined;
  /** `providers.costTargets` de un módulo: a qué se le puede imputar un gasto (RF-NUC-174). */
  targets(moduleId: ModuleId): (() => Promise<CostTargetProvider>) | undefined;
  /** `providers.costCopies` de un módulo: dónde guarda el importe de sus costes (RF-NUC-128). */
  copies(moduleId: string): (() => Promise<CostCopies>) | undefined;
  /** El módulo que aporta `providers.costs` (solo Gastos). `null`: ninguno en esta instancia. */
  provider: { moduleId: ModuleId; load: () => Promise<CostProvider> } | null;
  /** Módulos retirados de la instancia: un proveedor retirado no se invoca. */
  disabledModules: readonly ModuleId[];
}

let current: CostsConfig | null = null;

/** La llama `src/bootstrap.ts` una vez. */
export function configureCosts(config: CostsConfig): void {
  current = config;
}

export function costsConfig(): CostsConfig {
  if (!current) throw new Error("El servicio de costes no está configurado (falta `configureCosts` en el arranque)");
  return current;
}

/** Clave de bloqueo de un origen (`TenantDb.lockKey` la combina con el hogar). */
export const costLockKey = (source: EntityRef) => `core.cost:${source.moduleId}:${source.entityType}:${source.entityId}`;

/** Clave de una entidad de destino: serializa imputarle un gasto con borrarla (RF-NUC-174). */
export const costSubjectLockKey = (subject: EntityRef) => `core.costSubject:${subject.moduleId}:${subject.entityType}:${subject.entityId}`;
