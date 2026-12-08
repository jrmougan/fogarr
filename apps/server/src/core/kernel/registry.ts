import {
  validateDescriptors,
  type ModuleDescriptor,
  type ModuleId,
} from "@fogarr/core/kernel";
import type { ServerModuleManifest } from "./module";

export interface ModuleRegistry {
  manifests: readonly ServerModuleManifest[];
  descriptors: readonly ModuleDescriptor[];
  get(id: ModuleId): ServerModuleManifest | undefined;
}

/**
 * Problemas de un conjunto de manifiestos que se pueden detectar sin base de datos:
 * descriptores válidos, un resolutor por tipo de entidad, eventos consumidos que alguien
 * emite, nombres de trabajo con prefijo y `providers.sync` en los módulos `replica`.
 *
 * Lo que necesita más contexto (modelos Prisma, rutas del contrato, widgets) se valida en
 * `apps/server/src/modules/registry.test.ts`.
 */
export function validateManifests(
  manifests: readonly ServerModuleManifest[],
  coreEvents: readonly string[] = CORE_EVENTS,
): string[] {
  const problems = validateDescriptors(manifests.map((manifest) => manifest.descriptor));
  const emitted = new Set<string>(coreEvents);
  for (const manifest of manifests) {
    for (const event of manifest.descriptor.events) emitted.add(event.name);
  }

  for (const manifest of manifests) {
    const { id } = manifest.descriptor;
    for (const entity of manifest.descriptor.entities) {
      if (!manifest.resolvers[entity.type]) problems.push(`${id}: falta el resolutor de "${entity.type}"`);
    }
    for (const type of Object.keys(manifest.resolvers)) {
      if (!manifest.descriptor.entities.some((entity) => entity.type === type)) {
        problems.push(`${id}: resolutor de una entidad no declarada: "${type}"`);
      }
    }
    for (const subscription of manifest.consumes ?? []) {
      if (!emitted.has(subscription.event)) {
        problems.push(`${id}: consume un evento que nadie emite: ${subscription.event}`);
      }
    }
    for (const job of manifest.jobs ?? []) {
      if (!job.name.startsWith(`${id}.`)) problems.push(`${id}: trabajo sin prefijo del módulo: ${job.name}`);
    }
    if (manifest.descriptor.offline.level === "replica" && !manifest.providers?.sync) {
      problems.push(`${id}: el nivel "replica" exige providers.sync`);
    }
    if (manifest.providers?.costs && id !== "expenses") {
      problems.push(`${id}: solo "expenses" puede aportar providers.costs`);
    }
  }
  return problems;
}

/** Eventos que emite el núcleo (02-arquitectura-modular.md, apartado 6). */
export const CORE_EVENTS = [
  "core.household.created",
  "core.household.statusChanged",
  "core.member.joined",
  "core.member.left",
  "core.member.roleChanged",
  "core.module.enabled",
  "core.module.disabled",
  "core.reminder.due",
  "core.reminder.completed",
  "core.reminder.skipped",
  "core.cost.recorded",
  "core.cost.updated",
  "core.cost.removed",
  "core.cost.detached",
] as const;

/** Crea el registro de módulos del servidor. Lanza si algún manifiesto no es válido. */
export function defineRegistry(manifests: readonly ServerModuleManifest[]): ModuleRegistry {
  const problems = validateManifests(manifests);
  if (problems.length > 0) {
    throw new Error(`Registro de módulos no válido:\n- ${problems.join("\n- ")}`);
  }
  const byId = new Map(manifests.map((manifest) => [manifest.descriptor.id, manifest]));
  return {
    manifests,
    descriptors: manifests.map((manifest) => manifest.descriptor),
    get: (id) => byId.get(id),
  };
}
