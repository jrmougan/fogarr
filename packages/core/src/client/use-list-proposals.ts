import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type { ListProposalAcceptInput, ListProposalAcceptOutput, ListProposalDecidedData, ListProposalStatus } from "../contract/schemas";
import type { EntityRef } from "../kernel/entity-ref";
import { useApiContext } from "./api-provider";
import { useCoreApi } from "./use-api-slice";

/**
 * Módulo que implementa `providers.listTarget` (RF-LIS-36): tras aceptar, caduca lo leído de
 * su rebanada para que el elemento nuevo aparezca. El núcleo no lo importa: solo usa su clave.
 */
const LIST_TARGET_MODULE = "lists";

/**
 * Propuestas PENDIENTES del hogar con los destinos posibles y si el miembro puede decidirlas
 * (`contract.core.listProposals.list`, revisión 32). Con `source`, solo las de esa entidad (la
 * ficha de origen). Quien no puede leer Listas, o sin Listas activo, recibe una página vacía.
 */
export function useListProposals(householdId: string, options: { source?: EntityRef; enabled?: boolean } = {}) {
  const api = useCoreApi();
  const { source } = options;
  return useQuery(
    api.listProposals.list.queryOptions({
      input: {
        householdId,
        limit: 100,
        ...(source && source.moduleId !== "core" ? { sourceModule: source.moduleId, sourceType: source.entityType, sourceId: source.entityId } : {}),
      },
      enabled: options.enabled ?? true,
    }),
  );
}

/**
 * ¿El error es un 409 `PROPOSAL_ALREADY_DECIDED` de una decisión MÍA con el estado esperado?
 * Es el reintento de una petición cuya respuesta se perdió: ya está hecho y se trata como éxito.
 * Si la decidió otra persona, o al revés (yo la descarté y ahora la acepto), es un error.
 */
export function isOwnDecision(error: unknown, expected: ListProposalStatus): boolean {
  const candidate = error as { code?: unknown; data?: Partial<ListProposalDecidedData> | null } | null;
  return candidate?.code === "PROPOSAL_ALREADY_DECIDED" && candidate.data?.decidedByYou === true && candidate.data.status === expected;
}

/** Tras decidir caducan las propuestas (en este hogar y en las fichas de origen). */
function useInvalidateProposals(): () => Promise<void> {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: api.listProposals.key() });
}

/** Resultado de aceptar: la respuesta del servidor o, si era un reintento ya aplicado, `null`. */
export type AcceptListProposalResult = ListProposalAcceptOutput | null;

/**
 * Confirma una propuesta (`listProposals.accept`, RF-NUC-171): añade el elemento a la lista
 * elegida o, sin elegir, a la predeterminada. Exige conexión (RF-LIS-36 CA9): no va por la cola.
 * Caduca las propuestas y lo leído de Listas. Un error (403, 404 `LIST_NOT_FOUND`, 422
 * `ITEM_LIMIT_REACHED`, o decidida por otro) queda en la mutación y la propuesta sigue.
 */
export function useAcceptListProposal(householdId: string) {
  const api = useCoreApi();
  const { utils } = useApiContext();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateProposals();
  const lists = utils[LIST_TARGET_MODULE] as { key(): QueryKey } | undefined;
  return useMutation({
    mutationFn: async (input: { proposalId: string } & ListProposalAcceptInput): Promise<AcceptListProposalResult> => {
      try {
        return await api.listProposals.accept.call({ householdId, ...input });
      } catch (error) {
        if (isOwnDecision(error, "ACCEPTED")) return null;
        throw error;
      }
    },
    onSuccess: () => Promise.all([invalidate(), ...(lists ? [queryClient.invalidateQueries({ queryKey: lists.key() })] : [])]),
    // Decidida por otro: lo que se ve ya no vale.
    onError: (error) => {
      if ((error as { code?: unknown } | null)?.code === "PROPOSAL_ALREADY_DECIDED") void invalidate();
    },
  });
}

/** Descarta una propuesta (`listProposals.dismiss`): no toca ninguna lista. Mismo trato del reintento. */
export function useDismissListProposal(householdId: string) {
  const api = useCoreApi();
  const invalidate = useInvalidateProposals();
  return useMutation({
    mutationFn: async (proposalId: string): Promise<void> => {
      try {
        await api.listProposals.dismiss.call({ householdId, proposalId });
      } catch (error) {
        if (!isOwnDecision(error, "DISMISSED")) throw error;
      }
    },
    onSuccess: invalidate,
    onError: (error) => {
      if ((error as { code?: unknown } | null)?.code === "PROPOSAL_ALREADY_DECIDED") void invalidate();
    },
  });
}
