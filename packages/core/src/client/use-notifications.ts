import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCoreApi } from "./use-api-slice";

/** Cada cuánto se vuelve a pedir el contador de la campana mientras la pantalla está abierta. */
export const NOTIFICATION_POLL_MS = 60_000;

/**
 * Mis notificaciones sin leer en el hogar (`contract.core.notifications.unreadCount`,
 * revisión 9): el contador de la campana. No hay tiempo real todavía: se sondea cada minuto
 * y al volver a la ventana.
 */
export function useUnreadNotificationCount(householdId: string, options: { refetchInterval?: number | false } = {}) {
  const api = useCoreApi();
  return useQuery(
    api.notifications.unreadCount.queryOptions({
      input: { householdId },
      staleTime: 0,
      refetchInterval: options.refetchInterval ?? NOTIFICATION_POLL_MS,
      refetchOnWindowFocus: true,
    }),
  );
}

/**
 * Mi bandeja en el hogar, de la más reciente a la más antigua, paginada por cursor
 * (`contract.core.notifications.list`, revisión 9). Título y cuerpo llegan ya traducidos.
 */
export function useNotifications(householdId: string, options: { unread?: boolean; limit?: number } = {}) {
  const api = useCoreApi();
  return useInfiniteQuery(
    api.notifications.list.infiniteOptions({
      input: (cursor: string | undefined) => ({
        householdId,
        ...(options.unread ? { unread: true } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: 0,
    }),
  );
}

/**
 * Marca como leídas las notificaciones indicadas o, sin `ids`, todas las mías del hogar
 * (`contract.core.notifications.markRead`). Caducan la bandeja, el contador y la lista de
 * hogares (el punto del selector).
 */
export function useMarkNotificationsRead() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(
    api.notifications.markRead.mutationOptions({
      onSuccess: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: api.notifications.key() }),
          queryClient.invalidateQueries({ queryKey: api.households.list.key() }),
        ]),
    }),
  );
}
