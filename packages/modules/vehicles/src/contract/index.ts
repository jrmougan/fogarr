// Contrato de API del módulo «Vehículos» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/vehicles. Especificación: docs/spec/05-vehiculos.md.
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { vehicleSchema } from "../domain/types";

// TODO(vehicles): resto de procedimientos del contrato de la especificación. Cada uno declara
// `module`, `permission` (o `public`) y `since`; los encolables sin conexión, `offline: true`.
export const vehiclesContract = {
  vehicles: {
    list: base
      .meta({ module: "vehicles", permission: "vehicles.vehicle.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/vehicles/vehicles"), summary: "Vehículos del hogar (garaje)" })
      .input(householdParams.extend(pageQuerySchema.shape))
      .output(pageOf(vehicleSchema)),
  },
};

export type VehiclesContract = typeof vehiclesContract;
