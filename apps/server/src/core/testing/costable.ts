// Entidad `costable` DE PRUEBA para las pruebas de integración de costes. Todavía ningún
// módulo origina costes y los resolutores de `refuel` y `serviceRecord` (Vehículos) no
// resuelven nada: aquí se sustituyen por uno que resuelve lo que la prueba registre, sin
// tocar el módulo. El sujeto (`vehicles.vehicle`) es una fila real de `vehicles_vehicle`.
import type { EntityRef } from "@fogarr/core/kernel";
import type { EntityResolver, ServerModuleManifest } from "@/core/kernel";

const registered = new Map<string, string>();
const keyOf = (householdId: string, type: string, id: string) => `${householdId}:${type}:${id}`;

/** Registra una entidad de prueba en un hogar y devuelve su referencia. */
export function registerCostSource(householdId: string, id: string, title = "Repostaje de prueba", type: "refuel" | "serviceRecord" = "refuel"): EntityRef {
  registered.set(keyOf(householdId, type, id), title);
  return { moduleId: "vehicles", entityType: type, entityId: id };
}

const resolverOf = (type: string): EntityResolver => async (ctx, ids) =>
  ctx.can("vehicles.vehicle.read")
    ? ids.flatMap((id) => {
        const title = registered.get(keyOf(ctx.householdId, type, id));
        return title === undefined ? [] : [{ id, title }];
      })
    : [];

/** Los mismos manifiestos, con las entidades `costable` de Vehículos resueltas por la prueba. Úsalo con `defineRegistry`. */
export function withCostableTestEntity(manifests: readonly ServerModuleManifest[]): ServerModuleManifest[] {
  return manifests.map((manifest) =>
    manifest.descriptor.id === "vehicles"
      ? { ...manifest, resolvers: { ...manifest.resolvers, refuel: async () => resolverOf("refuel"), serviceRecord: async () => resolverOf("serviceRecord") } }
      : manifest,
  );
}

/**
 * Los mismos manifiestos, con `vehicles.vehicle` como destino DE PRUEBA de gastos imputados
 * (RF-NUC-174): filas reales de `vehicles_vehicle`, el permiso de cambiar el vehículo y su buscador.
 */
export function withAllocatableTestEntity(manifests: readonly ServerModuleManifest[]): ServerModuleManifest[] {
  return manifests.map((manifest) => {
    if (manifest.descriptor.id !== "vehicles") return manifest;
    const entities = manifest.descriptor.entities.map((entity) => (entity.type === "vehicle" ? { ...entity, costAllocationPermission: "vehicles.vehicle.update" } : entity));
    return {
      ...manifest,
      descriptor: { ...manifest.descriptor, entities },
      providers: {
        ...manifest.providers,
        costTargets: async () => ({
          search: async (ctx, { query, limit }) => {
            const rows = await ctx.db.selectFrom("vehicles_vehicle").select("id").where("name", "ilike", `%${query}%`).orderBy("name").limit(limit).execute();
            return rows.map((row) => row.id);
          },
        }),
      },
    };
  });
}
