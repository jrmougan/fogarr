import type { SyncProvider } from "@/core/kernel";

/**
 * Proveedor de sincronización de Listas (nivel `replica`): ámbito, tipos de entidad y
 * carga de entidades por identificador respetando permisos y visibilidad.
 *
 * TODO(lists): implementar `load` y `snapshot` con el esquema de salida del contrato, y
 * llamar a `recordChange` de `@/core/sync` en TODA escritura de listas y elementos
 * (docs/arquitectura/05-clientes-y-api.md, apartado 6.3).
 */
export const listsSyncProvider: SyncProvider = {
  scope: "lists",
  entityTypes: ["list", "listItem"],
  async load() {
    return [];
  },
  async snapshot() {
    return { changes: [] };
  },
};
