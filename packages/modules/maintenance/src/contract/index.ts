// Contrato de API del módulo «Mantenimiento» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/maintenance. Especificación: docs/spec/06-mantenimiento.md.
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { propertySchema } from "../domain/types";

// TODO(maintenance): resto de procedimientos del contrato de la especificación. Cada uno declara
// `module`, `permission` (o `public`) y `since`; los encolables sin conexión, `offline: true`.
export const maintenanceContract = {
  properties: {
    list: base
      .meta({ module: "maintenance", permission: "maintenance.property.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/maintenance/properties"), summary: "Viviendas del hogar" })
      .input(householdParams.extend(pageQuerySchema.shape))
      .output(pageOf(propertySchema)),
  },
};

export type MaintenanceContract = typeof maintenanceContract;
