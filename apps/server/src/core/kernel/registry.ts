import {
  CORE_EVENT_DEFS,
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
 * emite, nombres de trabajo con prefijo, `providers.export` en todos y
 * `providers.sync` en los módulos `replica`.
 *
 * Lo que necesita más contexto (tablas, rutas del contrato, widgets) se valida en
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
      for (const form of entity.reminderForms ?? []) {
        if (!entity.remindable || !form.kind.startsWith(`${id}.`)) problems.push(`${id}: reminderForms de "${entity.type}" exige remindable y un kind del módulo: ${form.kind}`);
        if (!manifest.descriptor.permissions.some((permission) => permission.key === form.permission)) problems.push(`${id}: permiso no declarado en reminderForms: ${form.permission}`);
      }
      for (const kind of entity.unskippableReminders ?? []) {
        if (!entity.remindable || !kind.startsWith(`${id}.`)) problems.push(`${id}: unskippableReminders de "${entity.type}" exige remindable y un kind del módulo: ${kind}`);
      }
      if (!manifest.resolvers[entity.type]) problems.push(`${id}: falta el resolutor de "${entity.type}"`);
    }
    for (const type of Object.keys(manifest.resolvers)) {
      if (!manifest.descriptor.entities.some((entity) => entity.type === type)) {
        problems.push(`${id}: resolutor de una entidad no declarada: "${type}"`);
      }
    }
    const consumed = new Set<string>();
    for (const subscription of manifest.consumes ?? []) {
      if (!emitted.has(subscription.event)) {
        problems.push(`${id}: consume un evento que nadie emite: ${subscription.event}`);
      }
      // Una suscripción por evento y módulo: es el nombre de su cola (`event.<evento>.<módulo>`).
      if (consumed.has(subscription.event)) problems.push(`${id}: consume dos veces el mismo evento: ${subscription.event}`);
      consumed.add(subscription.event);
    }
    for (const job of manifest.jobs ?? []) {
      if (!job.name.startsWith(`${id}.`)) problems.push(`${id}: trabajo sin prefijo del módulo: ${job.name}`);
    }
    if (manifest.descriptor.offline.level === "replica" && !manifest.providers?.sync) {
      problems.push(`${id}: el nivel "replica" exige providers.sync`);
    }
    if (!manifest.providers?.export) problems.push(`${id}: falta providers.export (RF-NUC-134)`);
    if (manifest.descriptor.entities.some((entity) => entity.costAllocationPermission !== undefined) !== (manifest.providers?.costTargets !== undefined)) {
      problems.push(`${id}: costAllocationPermission y providers.costTargets van juntos (RF-NUC-174)`);
    }
    if (manifest.providers?.costs && id !== "expenses") {
      problems.push(`${id}: solo "expenses" puede aportar providers.costs`);
    }
  }
  return problems;
}

/** Nombres de los eventos que emite el núcleo (docs/spec/01-nucleo.md, apartado 9.1). */
export const CORE_EVENTS: readonly string[] = CORE_EVENT_DEFS.map((event) => event.name);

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
