// Contrato de API del módulo «Mascotas» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/pets. Especificación: docs/spec/04-mascotas.md.
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { petSchema } from "../domain/types";

// TODO(pets): resto de procedimientos del contrato de la especificación. Cada uno declara
// `module`, `permission` (o `public`) y `since`; los encolables sin conexión, `offline: true`.
export const petsContract = {
  pets: {
    list: base
      .meta({ module: "pets", permission: "pets.pet.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/pets/pets"), summary: "Mascotas del hogar" })
      .input(householdParams.extend(pageQuerySchema.shape))
      .output(pageOf(petSchema)),
  },
};

export type PetsContract = typeof petsContract;
