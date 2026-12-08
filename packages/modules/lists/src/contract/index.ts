// Contrato de API del módulo «Listas» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/lists. Especificación: docs/spec/03-listas.md.
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { listSummarySchema } from "../domain/types";

// TODO(lists): resto de procedimientos del contrato de la especificación. Cada uno declara
// `module`, `permission` (o `public`) y `since`; los encolables sin conexión, `offline: true`.
export const listsContract = {
  lists: {
    list: base
      .meta({ module: "lists", permission: "lists.list.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/lists/lists"), summary: "Listas visibles del hogar" })
      .input(householdParams.extend(pageQuerySchema.shape))
      .output(pageOf(listSummarySchema)),
  },
};

export type ListsContract = typeof listsContract;
