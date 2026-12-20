// Módulo DE PRUEBA para el archivador (RF-NUC-167). Ningún módulo declara todavía tipos de
// documento ni `readPermission`: aquí se envuelve el manifiesto de Vehículos para que los
// tenga, sin tocar el módulo. Las entidades se resuelven con lo que la prueba registre (y, si
// quiere exportarlas, con una fila real de `vehicles_vehicle` con el mismo `id`).
//
//  - `vehicle`: `readPermission: "vehicles.vehicle.read"` (desde `LIMITED`).
//  - `serviceRecord`: `readPermission: "vehicles.record.update"` (desde `MEMBER`): lo que un
//    `LIMITED` no ve ni en la ficha ni en el archivador.
//  - Tipos: `vehicles.registration` (sin permiso) y `vehicles.insurance`, que exige
//    `vehicles.settings.manage` (`ADMIN`).
import type { EntityRef } from "@fogarr/core/kernel";
import type { EntityResolver, ServerModuleManifest } from "@/core/kernel";

const registered = new Map<string, string>();
const keyOf = (householdId: string, type: string, id: string) => `${householdId}:${type}:${id}`;

export type DocumentableType = "vehicle" | "serviceRecord";

/** Registra una entidad de prueba en un hogar y devuelve su referencia. */
export function registerDocumentSubject(householdId: string, id: string, type: DocumentableType = "vehicle", title = "Coche de prueba"): EntityRef {
  registered.set(keyOf(householdId, type, id), title);
  return { moduleId: "vehicles", entityType: type, entityId: id };
}

const resolverOf = (type: DocumentableType): EntityResolver => async (ctx, ids) =>
  ids.flatMap((id) => {
    const title = registered.get(keyOf(ctx.householdId, type, id));
    return title === undefined ? [] : [{ id, title }];
  });

/** Los mismos manifiestos, con Vehículos «documentable». Úsalo con `defineRegistry`. */
export function withDocumentableTestModule(manifests: readonly ServerModuleManifest[]): ServerModuleManifest[] {
  return manifests.map((manifest) => {
    if (manifest.descriptor.id !== "vehicles") return manifest;
    const { descriptor } = manifest;
    return {
      ...manifest,
      descriptor: {
        ...descriptor,
        entities: descriptor.entities.map((entity) =>
          entity.type === "vehicle"
            ? { ...entity, readPermission: "vehicles.vehicle.read" }
            : entity.type === "serviceRecord"
              ? { ...entity, readPermission: "vehicles.record.update" }
              : entity,
        ),
        documentKinds: [
          { key: "vehicles.registration", labelKey: "vehicles.entity.vehicle" },
          { key: "vehicles.insurance", labelKey: "vehicles.entity.vehicle", permission: "vehicles.settings.manage" },
        ],
      },
      resolvers: { ...manifest.resolvers, vehicle: async () => resolverOf("vehicle"), serviceRecord: async () => resolverOf("serviceRecord") },
    };
  });
}
