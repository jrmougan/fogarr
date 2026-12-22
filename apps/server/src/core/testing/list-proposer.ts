// Entidad de origen DE PRUEBA para las propuestas a listas (RF-NUC-170 y RF-NUC-171). El
// `supply` («suministro») de Mascotas resuelve y exporta aquí lo que la prueba registre, sin filas
// del módulo. Como `./costable`.
import type { EntityRef } from "@fogarr/core/kernel";
import type { EntityResolver, ServerModuleManifest } from "@/core/kernel";

const registered = new Map<string, string>();
const keyOf = (householdId: string, id: string) => `${householdId}:${id}`;

/** Registra un suministro de prueba en un hogar y devuelve su referencia. */
export function registerSupply(householdId: string, id: string, title = "Pienso de Lúa"): EntityRef {
  registered.set(keyOf(householdId, id), title);
  return { moduleId: "pets", entityType: "supply", entityId: id };
}

const supplyResolver: EntityResolver = async (ctx, ids) =>
  ids.flatMap((id) => {
    const title = registered.get(keyOf(ctx.householdId, id));
    return title === undefined ? [] : [{ id, title }];
  });

/**
 * Los mismos manifiestos, con el suministro de Mascotas resuelto por la prueba y declarado como
 * exportado (los registrados en el hogar que se exporta). Úsalo con `defineRegistry`.
 */
export function withListProposerTestEntity(manifests: readonly ServerModuleManifest[]): ServerModuleManifest[] {
  return manifests.map((manifest) => {
    if (manifest.descriptor.id !== "pets") return manifest;
    const original = manifest.providers?.export;
    const supply = { type: "supply", labelKey: "pets.entity.pet", icon: "Package", attachable: false, remindable: false, costable: false, href: (id: string) => `/pets/supplies/${id}` };
    return {
      ...manifest,
      descriptor: { ...manifest.descriptor, entities: [...manifest.descriptor.entities.filter((entity) => entity.type !== "supply"), supply] },
      resolvers: { ...manifest.resolvers, supply: async () => supplyResolver },
      providers: {
        ...manifest.providers,
        ...(original
          ? {
              export: async () => {
                const exporter = await original();
                return {
                  ...exporter,
                  async export(scope, sink) {
                    await exporter.export(scope, sink);
                    const prefix = `${scope.householdId}:`;
                    sink.entities("supply", [...registered.keys()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)));
                  },
                };
              },
            }
          : {}),
      },
    };
  });
}
