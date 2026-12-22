import { useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import { useAcceptListProposal, useDismissListProposal } from "@fogarr/core/client";
import { usePetsApi } from "./api";
import { useInvalidatePets } from "./use-invalidate";

// «Añadir a la lista» (RF-MAS-93 b y c): nada se crea hasta confirmar. Entonces el módulo crea la propuesta
// (o recupera la pendiente) y el núcleo la acepta. Mascotas no sabe nada de Listas.

export interface RestockValues {
  listId: string;
  text: string;
  quantity: string | null;
}
/** `ADDED`: está en la lista. `DECIDED`: otra persona se adelantó. `UNAVAILABLE`: el hogar ya no usa Listas. */
export type RestockResult = "ADDED" | "DECIDED" | "UNAVAILABLE";

/** `pendingProposalId`: la propuesta que se veía al abrir la confirmación. */
export function useAddSupplyToList({ householdId, supplyId, pendingProposalId }: { householdId: string; supplyId: string; pendingProposalId: string | null }) {
  const api = usePetsApi();
  const invalidate = useInvalidatePets();
  const accept = useAcceptListProposal(householdId);
  const dismiss = useDismissListProposal(householdId);
  const seen = useRef(pendingProposalId);
  /** La que se está confirmando: un reintento va sobre la MISMA; pedir otra añadiría dos veces lo mismo. */
  const current = useRef<string | null>(null);
  const created = useRef(false);

  const add = useMutation({
    mutationFn: async (values: RestockValues): Promise<RestockResult> => {
      if (current.current === null) {
        const { available, proposalId, created: isNew } = await api.supplies.requestRestock.call({ householdId, supplyId });
        if (!available || proposalId === null) return "UNAVAILABLE";
        const expected = seen.current;
        current.current = proposalId;
        created.current = isNew;
        seen.current = null;
        // La que se veía ya no está pendiente: alguien la decidió, y esta es nueva.
        if (expected !== null && proposalId !== expected) return "DECIDED";
      }
      try {
        await accept.mutateAsync({ proposalId: current.current, ...values });
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== "PROPOSAL_ALREADY_DECIDED") throw error;
        current.current = null;
        created.current = false;
        return "DECIDED";
      }
      current.current = null;
      created.current = false;
      return "ADDED";
    },
    onSettled: invalidate,
  });

  return {
    add,
    /** Cancelar no deja nada nuevo: si se llegó a crear la propuesta, se retira; la que ya había sigue como estaba. */
    cancel: () => {
      if (created.current && current.current !== null) dismiss.mutate(current.current, { onSettled: () => void invalidate() });
    },
  };
}
