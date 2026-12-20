// Proveedores `contactUsage` DE PRUEBA para la agenda (RF-NUC-166). Todavía ningún módulo enlaza
// contactos: aquí se añade a Vehículos (y a Mascotas, para el que falla) un proveedor que cuenta y
// lista lo que la prueba registre, sin tocar el módulo. Las referencias son entidades `vehicle` de
// verdad (filas de `vehicles_vehicle`): las resuelve el resolutor real del módulo.
import type { EntityRef, ModuleId } from "@fogarr/core/kernel";
import type { ContactUsageProvider, ServerModuleManifest } from "@/core/kernel";

/** Usos registrados por hogar y contacto, con el módulo que los declara. */
const registered = new Map<string, Array<{ moduleId: ModuleId; ref: EntityRef }>>();
/** Qué falla, por módulo: contar, listar, o las dos cosas. */
const failures = new Map<ModuleId, ReadonlySet<"count" | "list">>();
const keyOf = (householdId: string, contactId: string) => `${householdId}:${contactId}`;

/** Registra que la entidad `ref` (de su módulo) usa el contacto. */
export function registerContactUsage(householdId: string, contactId: string, ref: EntityRef & { moduleId: ModuleId }): void {
  const key = keyOf(householdId, contactId);
  registered.set(key, [...(registered.get(key) ?? []), { moduleId: ref.moduleId, ref }]);
}

/** Hace fallar al proveedor de un módulo al contar, al listar o en ambos (vacío: deja de fallar). */
export function failContactUsage(moduleId: ModuleId, steps: ReadonlyArray<"count" | "list">): void {
  failures.set(moduleId, new Set(steps));
}

/** Olvida todo lo registrado y los fallos. */
export function resetContactUsage(): void {
  registered.clear();
  failures.clear();
}

const usesOf = (moduleId: ModuleId, householdId: string, contactId: string) =>
  (registered.get(keyOf(householdId, contactId)) ?? []).filter((use) => use.moduleId === moduleId).map((use) => use.ref);

const providerOf = (moduleId: ModuleId): ContactUsageProvider => ({
  async count(ctx, contactId) {
    if (failures.get(moduleId)?.has("count")) throw new Error("fallo de prueba al contar");
    return usesOf(moduleId, ctx.householdId, contactId).length;
  },
  async list(ctx, contactId, page) {
    if (failures.get(moduleId)?.has("list")) throw new Error("fallo de prueba al listar");
    return usesOf(moduleId, ctx.householdId, contactId).slice(0, page.limit);
  },
});

/** Los mismos manifiestos, con `providers.contactUsage` de prueba en `modules`. Úsalo con `defineRegistry`. */
export function withContactUsageTestProviders(manifests: readonly ServerModuleManifest[], modules: readonly ModuleId[] = ["vehicles", "pets"]): ServerModuleManifest[] {
  return manifests.map((manifest) =>
    modules.includes(manifest.descriptor.id as ModuleId)
      ? { ...manifest, providers: { ...manifest.providers, contactUsage: async () => providerOf(manifest.descriptor.id as ModuleId) } }
      : manifest,
  );
}
